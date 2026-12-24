import express from 'express';
import QRCode from 'qrcode';
import ExcelJS from 'exceljs';
import {
  db,
  transaction,
  generateToken,
  getSettings,
  updateSettings,
  getStats,
  getGroupMembersWithStatus,
  deriveStatus,
} from '../db.js';

const router = express.Router();

function parsePositiveInt(val) {
  const n = Number(val);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

function cleanStr(val, maxLen = 150) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function csvCell(val) {
  const s = val == null ? '' : String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function csvRow(cells) {
  return cells.map(csvCell).join(',');
}

function formatVnDateTime(val) {
  if (!val) return '';
  const iso = val.includes('T') ? val : `${val.replace(' ', 'T')}Z`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(val);
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

function statusLabel(status) {
  if (status === 'returned') return 'Đã trả';
  if (status === 'holding') return 'Đang giữ';
  return 'Chưa nhận';
}

function getBaseUrl(req) {
  const envUrl = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (envUrl) return envUrl;
  return `${req.protocol}://${req.get('host')}`;
}

function createUniqueGroupToken() {
  for (let i = 0; i < 10; i++) {
    const token = generateToken();
    const existing = db.prepare('SELECT 1 FROM groups WHERE token = ?').get(token);
    if (!existing) return token;
  }
  throw new Error('Không thể tạo mã token duy nhất');
}

// Settings
router.get('/settings', (_req, res) => {
  res.json(getSettings());
});

router.put('/settings', (req, res) => {
  const body = req.body || {};
  const updates = {};
  if (body.eventTitle !== undefined) {
    if (typeof body.eventTitle !== 'string') {
      return res.status(400).json({ error: 'Tiêu đề sự kiện không hợp lệ' });
    }
    const title = body.eventTitle.trim();
    if (!title) {
      return res.status(400).json({ error: 'Tiêu đề sự kiện không được để trống' });
    }
    if (title.length > 150) {
      return res.status(400).json({ error: 'Tiêu đề sự kiện tối đa 150 ký tự' });
    }
    updates.eventTitle = title;
  }
  if (body.itemsNote !== undefined) {
    if (typeof body.itemsNote !== 'string') {
      return res.status(400).json({ error: 'Mô tả bộ đồ không hợp lệ' });
    }
    if (body.itemsNote.length > 1000) {
      return res.status(400).json({ error: 'Mô tả bộ đồ tối đa 1000 ký tự' });
    }
    updates.itemsNote = body.itemsNote.trim();
  }
  res.json(updateSettings(updates));
});

// Stats
router.get('/stats', (_req, res) => {
  res.json(getStats());
});

// Groups list
router.get('/groups', (req, res) => {
  const q = cleanStr(req.query.q, 100).toLowerCase();
  const rows = db
    .prepare(
      `
      SELECT
        g.id,
        g.name,
        g.leader_name AS leaderName,
        g.token,
        g.created_at AS createdAt,
        COUNT(m.id) AS total,
        SUM(CASE WHEN rec.id IS NOT NULL THEN 1 ELSE 0 END) AS received,
        SUM(CASE WHEN ret.id IS NOT NULL THEN 1 ELSE 0 END) AS returned,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM exchanges ex WHERE ex.member_id = m.id) THEN 1 ELSE 0 END) AS exchanged
      FROM groups g
      LEFT JOIN members m ON m.group_id = g.id
      LEFT JOIN transactions rec ON rec.member_id = m.id AND rec.type = 'receive'
      LEFT JOIN transactions ret ON ret.member_id = m.id AND ret.type = 'return'
      GROUP BY g.id
      ORDER BY g.id ASC
    `
    )
    .all();

  const normalized = rows.map((r) => ({
    id: r.id,
    name: r.name,
    leaderName: r.leaderName,
    token: r.token,
    createdAt: r.createdAt,
    total: r.total || 0,
    received: r.received || 0,
    returned: r.returned || 0,
    exchanged: r.exchanged || 0,
  }));

  if (!q) {
    return res.json(normalized);
  }

  const matchedMemberRows = db
    .prepare(
      `
      SELECT
        m.id,
        m.group_id AS groupId,
        m.full_name AS fullName,
        rec.created_at AS receivedAt,
        ret.created_at AS returnedAt
      FROM members m
      LEFT JOIN transactions rec ON rec.member_id = m.id AND rec.type = 'receive'
      LEFT JOIN transactions ret ON ret.member_id = m.id AND ret.type = 'return'
      WHERE LOWER(m.full_name) LIKE ?
      ORDER BY m.id ASC
    `
    )
    .all(`%${q}%`);

  const membersByGroup = new Map();
  for (const m of matchedMemberRows) {
    if (!membersByGroup.has(m.groupId)) membersByGroup.set(m.groupId, []);
    membersByGroup.get(m.groupId).push({
      id: m.id,
      fullName: m.fullName,
      status: deriveStatus(Boolean(m.receivedAt), Boolean(m.returnedAt)),
    });
  }

  const filtered = normalized
    .filter(
      (g) =>
        g.name.toLowerCase().includes(q) ||
        g.leaderName.toLowerCase().includes(q) ||
        membersByGroup.has(g.id)
    )
    .map((g) => ({
      ...g,
      matchedMembers: membersByGroup.get(g.id) || [],
    }));

  res.json(filtered);
});

// Create group
router.post('/groups', (req, res) => {
  const body = req.body || {};
  const name = cleanStr(body.name, 120);
  const leaderName = cleanStr(body.leaderName, 120);

  if (!name) {
    return res.status(400).json({ error: 'Vui lòng nhập tên nhóm' });
  }
  if (!leaderName) {
    return res.status(400).json({ error: 'Vui lòng nhập tên trưởng nhóm' });
  }

  if (!Array.isArray(body.members) || body.members.length === 0) {
    return res.status(400).json({ error: 'Vui lòng nhập ít nhất 1 thành viên' });
  }
  const members = body.members.map((m) => cleanStr(m, 120));
  if (members.some((m) => !m)) {
    return res.status(400).json({ error: 'Vui lòng nhập đầy đủ họ tên cho tất cả thành viên' });
  }

  const token = createUniqueGroupToken();
  const insertGroup = db.prepare(
    'INSERT INTO groups (name, leader_name, token) VALUES (?, ?, ?)'
  );
  const insertMember = db.prepare(
    'INSERT INTO members (group_id, full_name) VALUES (?, ?)'
  );

  const tx = transaction(() => {
    const result = insertGroup.run(name, leaderName, token);
    const groupId = Number(result.lastInsertRowid);
    for (const fullName of members) {
      insertMember.run(groupId, fullName);
    }
    return groupId;
  });

  const id = tx();
  const group = db
    .prepare(
      'SELECT id, name, leader_name AS leaderName, token, created_at AS createdAt FROM groups WHERE id = ?'
    )
    .get(id);

  res.status(201).json({
    ...group,
    members: getGroupMembersWithStatus(id),
  });
});

// Group detail
router.get('/groups/:id', (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'ID nhóm không hợp lệ' });

  const group = db
    .prepare(
      'SELECT id, name, leader_name AS leaderName, token, created_at AS createdAt FROM groups WHERE id = ?'
    )
    .get(id);

  if (!group) return res.status(404).json({ error: 'Không tìm thấy nhóm' });

  res.json({
    ...group,
    publicUrl: `${getBaseUrl(req)}/g/${group.token}`,
    members: getGroupMembersWithStatus(id),
  });
});

// Update group
router.put('/groups/:id', (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'ID nhóm không hợp lệ' });

  const existing = db.prepare('SELECT id, name, leader_name AS leaderName FROM groups WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy nhóm' });

  const body = req.body || {};
  const name = body.name !== undefined ? cleanStr(body.name, 120) : existing.name;
  const leaderName =
    body.leaderName !== undefined ? cleanStr(body.leaderName, 120) : existing.leaderName;

  if (!name) {
    return res.status(400).json({ error: 'Tên nhóm không được để trống' });
  }
  if (!leaderName) {
    return res.status(400).json({ error: 'Tên trưởng nhóm không được để trống' });
  }

  db.prepare('UPDATE groups SET name = ?, leader_name = ? WHERE id = ?').run(
    name,
    leaderName,
    id
  );

  const updated = db
    .prepare(
      'SELECT id, name, leader_name AS leaderName, token, created_at AS createdAt FROM groups WHERE id = ?'
    )
    .get(id);
  res.json(updated);
});

// Delete group
router.delete('/groups/:id', (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'ID nhóm không hợp lệ' });

  const info = db.prepare('DELETE FROM groups WHERE id = ?').run(id);
  if (info.changes === 0) {
    return res.status(404).json({ error: 'Không tìm thấy nhóm' });
  }
  res.json({ deleted: true });
});

// Rotate token
router.post('/groups/:id/rotate-token', (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'ID nhóm không hợp lệ' });

  const existing = db.prepare('SELECT id FROM groups WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy nhóm' });

  const newToken = createUniqueGroupToken();
  db.prepare('UPDATE groups SET token = ? WHERE id = ?').run(newToken, id);

  res.json({
    id,
    token: newToken,
    publicUrl: `${getBaseUrl(req)}/g/${newToken}`,
  });
});

// QR PNG
router.get('/groups/:id/qr.png', async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'ID nhóm không hợp lệ' });

  const group = db.prepare('SELECT id, name, token FROM groups WHERE id = ?').get(id);
  if (!group) return res.status(404).json({ error: 'Không tìm thấy nhóm' });

  try {
    const url = `${getBaseUrl(req)}/g/${group.token}`;
    const png = await QRCode.toBuffer(url, {
      type: 'png',
      width: 600,
      margin: 2,
      errorCorrectionLevel: 'M',
    });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.send(png);
  } catch (err) {
    console.error('QR generation error:', err);
    res.status(500).json({ error: 'Không thể tạo mã QR' });
  }
});

// Add members to group
router.post('/groups/:id/members', (req, res) => {
  const groupId = parsePositiveInt(req.params.id);
  if (!groupId) return res.status(400).json({ error: 'ID nhóm không hợp lệ' });

  const group = db.prepare('SELECT id FROM groups WHERE id = ?').get(groupId);
  if (!group) return res.status(404).json({ error: 'Không tìm thấy nhóm' });

  const body = req.body || {};
  if (!Array.isArray(body.names)) {
    return res.status(400).json({ error: 'Danh sách tên không hợp lệ' });
  }

  const names = body.names.map((n) => cleanStr(n, 120)).filter((n) => n.length > 0);
  if (names.length === 0) {
    return res.status(400).json({ error: 'Vui lòng nhập ít nhất 1 thành viên' });
  }

  const insertMember = db.prepare('INSERT INTO members (group_id, full_name) VALUES (?, ?)');
  const tx = transaction(() => {
    const ids = [];
    for (const fullName of names) {
      const info = insertMember.run(groupId, fullName);
      ids.push(Number(info.lastInsertRowid));
    }
    return ids;
  });

  const ids = tx();
  res.status(201).json({ added: ids.length, ids });
});

// Update member
router.put('/members/:id', (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'ID thành viên không hợp lệ' });

  const existing = db
    .prepare('SELECT id, full_name AS fullName, note FROM members WHERE id = ?')
    .get(id);
  if (!existing) return res.status(404).json({ error: 'Không tìm thấy thành viên' });

  const body = req.body || {};
  const fullName =
    body.fullName !== undefined ? cleanStr(body.fullName, 120) : existing.fullName;
  const note = body.note !== undefined ? cleanStr(body.note, 300) : existing.note;

  if (!fullName) {
    return res.status(400).json({ error: 'Họ tên không được để trống' });
  }

  db.prepare('UPDATE members SET full_name = ?, note = ? WHERE id = ?').run(
    fullName,
    note,
    id
  );
  res.json({ id, fullName, note });
});

// Delete member
router.delete('/members/:id', (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'ID thành viên không hợp lệ' });

  const info = db.prepare('DELETE FROM members WHERE id = ?').run(id);
  if (info.changes === 0) {
    return res.status(404).json({ error: 'Không tìm thấy thành viên' });
  }
  res.json({ deleted: true });
});

// Record transaction (admin)
router.post('/members/:id/transactions', (req, res) => {
  const memberId = parsePositiveInt(req.params.id);
  if (!memberId) return res.status(400).json({ error: 'ID thành viên không hợp lệ' });

  const type = req.body?.type;
  if (type !== 'receive' && type !== 'return') {
    return res.status(400).json({ error: 'Loại giao dịch không hợp lệ (receive hoặc return)' });
  }

  const confirmedBy = cleanStr(req.body?.confirmedBy, 100) || 'Admin';

  const member = db.prepare('SELECT id FROM members WHERE id = ?').get(memberId);
  if (!member) return res.status(404).json({ error: 'Không tìm thấy thành viên' });

  const existing = db
    .prepare('SELECT id FROM transactions WHERE member_id = ? AND type = ?')
    .get(memberId, type);
  if (existing) {
    return res.status(400).json({
      error: type === 'receive' ? 'Thành viên đã được đánh dấu nhận đồ' : 'Thành viên đã được đánh dấu trả đồ',
    });
  }

  if (type === 'return') {
    const hasReceive = db
      .prepare("SELECT id FROM transactions WHERE member_id = ? AND type = 'receive'")
      .get(memberId);
    if (!hasReceive) {
      return res.status(400).json({ error: 'Không thể trả đồ khi chưa nhận đồ' });
    }
  }

  db.prepare(
    'INSERT INTO transactions (member_id, type, confirmed_by, source) VALUES (?, ?, ?, ?)'
  ).run(memberId, type, confirmedBy, 'admin');

  res.status(201).json({ ok: true, memberId, type });
});

// Mark exchange received back (admin)
router.post('/members/:id/exchange-received', (req, res) => {
  const memberId = parsePositiveInt(req.params.id);
  if (!memberId) return res.status(400).json({ error: 'ID thành viên không hợp lệ' });

  const member = db.prepare('SELECT id FROM members WHERE id = ?').get(memberId);
  if (!member) return res.status(404).json({ error: 'Không tìm thấy thành viên' });

  const info = db
    .prepare(
      'UPDATE exchanges SET received_back_at = CURRENT_TIMESTAMP WHERE member_id = ? AND received_back_at IS NULL'
    )
    .run(memberId);

  if (info.changes === 0) {
    return res.status(400).json({ error: 'Thành viên chưa có yêu cầu đổi đồ đang chờ nhận lại' });
  }

  res.json({ ok: true, memberId, updated: info.changes });
});

// Bulk import
router.post('/import', (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  if (!text.trim()) {
    return res.status(400).json({ error: 'Vui lòng nhập dữ liệu cần thêm' });
  }
  if (text.length > 200000) {
    return res.status(400).json({ error: 'Dữ liệu quá lớn' });
  }

  const lines = text.split(/\r?\n/);
  const findGroup = db.prepare('SELECT id, leader_name AS leaderName FROM groups WHERE name = ?');
  const insertGroup = db.prepare(
    'INSERT INTO groups (name, leader_name, token) VALUES (?, ?, ?)'
  );
  const updateLeader = db.prepare('UPDATE groups SET leader_name = ? WHERE id = ?');
  const insertMember = db.prepare('INSERT INTO members (group_id, full_name) VALUES (?, ?)');

  let groupsCreated = 0;
  let membersCreated = 0;
  const skippedLines = [];

  const tx = transaction(() => {
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i].trim();
      if (!raw) continue;

      const delimiter = raw.includes('\t') ? '\t' : ',';
      const parts = raw.split(delimiter).map((p) => p.trim());
      if (parts.length < 2) {
        skippedLines.push({ line: i + 1, content: raw, reason: 'Thiếu tên nhóm hoặc họ tên' });
        continue;
      }

      const groupName = parts[0].slice(0, 120);
      const fullName = parts[1].slice(0, 120);
      const leaderFlag = (parts[2] || '').toLowerCase();
      const isLeader = leaderFlag === 'x' || leaderFlag === '1';

      if (!groupName || !fullName) {
        skippedLines.push({ line: i + 1, content: raw, reason: 'Tên nhóm hoặc họ tên rỗng' });
        continue;
      }

      let group = findGroup.get(groupName);
      if (!group) {
        const token = createUniqueGroupToken();
        const info = insertGroup.run(groupName, isLeader ? fullName : '', token);
        group = { id: Number(info.lastInsertRowid), leaderName: isLeader ? fullName : '' };
        groupsCreated++;
      } else if (isLeader) {
        updateLeader.run(fullName, group.id);
      }

      insertMember.run(group.id, fullName);
      membersCreated++;
    }
  });

  tx();
  res.status(201).json({ groupsCreated, membersCreated, skippedLines });
});

function buildReportData() {
  const settings = getSettings();
  const stats = getStats();
  const rows = db
    .prepare(
      `
      SELECT
        g.id AS groupId,
        g.name AS groupName,
        g.leader_name AS leaderName,
        m.id AS memberId,
        m.full_name AS fullName,
        m.note AS note,
        rec.created_at AS receivedAt,
        rec.confirmed_by AS receivedBy,
        ret.created_at AS returnedAt,
        ret.confirmed_by AS returnedBy
      FROM groups g
      LEFT JOIN members m ON m.group_id = g.id
      LEFT JOIN transactions rec ON rec.member_id = m.id AND rec.type = 'receive'
      LEFT JOIN transactions ret ON ret.member_id = m.id AND ret.type = 'return'
      ORDER BY g.id ASC, m.id ASC
    `
    )
    .all();

  const groupMap = new Map();
  const memberRows = [];

  for (const r of rows) {
    if (!groupMap.has(r.groupId)) {
      groupMap.set(r.groupId, {
        groupName: r.groupName,
        leaderName: r.leaderName || '',
        total: 0,
        received: 0,
        returned: 0,
        holding: 0,
        notReceived: 0,
      });
    }
    if (!r.memberId) continue;

    const status = deriveStatus(Boolean(r.receivedAt), Boolean(r.returnedAt));
    const gSummary = groupMap.get(r.groupId);
    gSummary.total++;
    if (status === 'returned') {
      gSummary.received++;
      gSummary.returned++;
    } else if (status === 'holding') {
      gSummary.received++;
      gSummary.holding++;
    } else {
      gSummary.notReceived++;
    }

    memberRows.push({
      groupId: r.groupId,
      groupName: r.groupName,
      leaderName: r.leaderName || '',
      fullName: r.fullName,
      statusCode: status,
      status: statusLabel(status),
      note: r.note || '',
      receivedAt: formatVnDateTime(r.receivedAt),
      receivedBy: r.receivedBy || '',
      returnedAt: formatVnDateTime(r.returnedAt),
      returnedBy: r.returnedBy || '',
    });
  }

  const totalMembers = Number(stats.totalMembers || 0);
  const received = Number(stats.received || 0);
  const returned = Number(stats.returned || 0);
  const holding = Number(stats.holding || 0);
  const notReceived = Number(stats.notReceived || 0);
  const returnRate =
    received > 0 ? `${Math.round((returned / received) * 100)}%` : '0%';
  const exportedAt = formatVnDateTime(new Date().toISOString());

  const groupRows = [];
  let groupIdx = 0;
  for (const g of groupMap.values()) {
    groupIdx++;
    let groupStatus = 'Chưa có thành viên';
    if (g.total > 0) {
      if (g.returned === g.total) {
        groupStatus = 'Đã trả đủ';
      } else if (g.holding > 0) {
        groupStatus = `Còn ${g.holding} đang giữ`;
      } else if (g.notReceived === g.total) {
        groupStatus = 'Chưa nhận';
      } else {
        groupStatus = `Còn ${g.notReceived} chưa nhận`;
      }
    }
    groupRows.push({
      stt: groupIdx,
      ...g,
      groupStatus,
    });
  }

  return {
    settings,
    exportedAt,
    summary: { totalMembers, received, returned, holding, notReceived, returnRate },
    groupRows,
    memberRows,
  };
}

// Export CSV
router.get('/export.csv', (_req, res) => {
  const { settings, exportedAt, summary, groupRows, memberRows } = buildReportData();

  const csvLines = [];

  // 1. Tiêu đề báo cáo
  csvLines.push(csvRow(['BÁO CÁO KIỂM KÊ ĐỒ KỶ YẾU']));
  csvLines.push(csvRow(['Sự kiện', settings.eventTitle || 'Kiểm kê đồ kỷ yếu']));
  if (settings.itemsNote) {
    csvLines.push(csvRow(['Bộ đồ gồm', settings.itemsNote]));
  }
  csvLines.push(csvRow(['Thời gian xuất', `${exportedAt} (GMT+7)`]));
  csvLines.push('');

  // 2. Tổng hợp chung
  csvLines.push(csvRow(['1. TỔNG HỢP CHUNG']));
  csvLines.push(
    csvRow([
      'Tổng số người',
      'Đã nhận đồ',
      'Đã trả đủ',
      'Đang giữ (chưa trả)',
      'Chưa nhận',
      'Tỷ lệ hoàn trả',
    ])
  );
  csvLines.push(
    csvRow([
      summary.totalMembers,
      summary.received,
      summary.returned,
      summary.holding,
      summary.notReceived,
      summary.returnRate,
    ])
  );
  csvLines.push('');

  // 3. Tổng hợp theo nhóm
  csvLines.push(csvRow(['2. TỔNG HỢP THEO NHÓM']));
  csvLines.push(
    csvRow([
      'STT',
      'Nhóm',
      'Trưởng nhóm',
      'Tổng số người',
      'Đã nhận',
      'Đã trả',
      'Đang giữ (chưa trả)',
      'Chưa nhận',
      'Tình trạng nhóm',
    ])
  );

  for (const g of groupRows) {
    csvLines.push(
      csvRow([
        g.stt,
        g.groupName,
        g.leaderName,
        g.total,
        g.received,
        g.returned,
        g.holding,
        g.notReceived,
        g.groupStatus,
      ])
    );
  }
  csvLines.push(
    csvRow([
      '',
      'TỔNG CỘNG',
      '',
      summary.totalMembers,
      summary.received,
      summary.returned,
      summary.holding,
      summary.notReceived,
      '',
    ])
  );
  csvLines.push('');

  // 4. Danh sách chi tiết
  csvLines.push(csvRow(['3. CHI TIẾT THEO THÀNH VIÊN']));
  csvLines.push(
    csvRow([
      'STT',
      'Nhóm',
      'Trưởng nhóm',
      'Họ tên',
      'Trạng thái',
      'Ghi chú',
      'Đã nhận lúc',
      'Người xác nhận nhận',
      'Đã trả lúc',
      'Người xác nhận trả',
    ])
  );

  memberRows.forEach((m, idx) => {
    csvLines.push(
      csvRow([
        idx + 1,
        m.groupName,
        m.leaderName,
        m.fullName,
        m.status,
        m.note,
        m.receivedAt,
        m.receivedBy,
        m.returnedAt,
        m.returnedBy,
      ])
    );
  });

  const csv = '\uFEFF' + csvLines.join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="kiem-ke-ky-yeu.csv"');
  res.send(csv);
});

// Export XLSX
router.get('/export.xlsx', async (_req, res, next) => {
  try {
    const { settings, exportedAt, summary, groupRows, memberRows } = buildReportData();

    const wb = new ExcelJS.Workbook();
    wb.creator = 'Kiểm kê đồ kỷ yếu';
    wb.created = new Date();

    const thinBorder = {
      top: { style: 'thin', color: { argb: 'FFD1D5DB' } },
      left: { style: 'thin', color: { argb: 'FFD1D5DB' } },
      bottom: { style: 'thin', color: { argb: 'FFD1D5DB' } },
      right: { style: 'thin', color: { argb: 'FFD1D5DB' } },
    };

    const headerStyle = {
      font: { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } },
      fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } },
      alignment: { vertical: 'middle', horizontal: 'center', wrapText: true },
      border: thinBorder,
    };

    const statusBadgeStyles = {
      returned: {
        fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCFCE7' } },
        font: { name: 'Arial', size: 10, bold: true, color: { argb: 'FF166534' } },
      },
      holding: {
        fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } },
        font: { name: 'Arial', size: 10, bold: true, color: { argb: 'FF92400E' } },
      },
      not_received: {
        fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } },
        font: { name: 'Arial', size: 10, bold: true, color: { argb: 'FF475569' } },
      },
    };

    // Sheet 1: Tổng hợp
    const wsSummary = wb.addWorksheet('Tổng hợp', {
      views: [{ showGridLines: true }],
    });

    wsSummary.mergeCells('A1:I1');
    const titleCell = wsSummary.getCell('A1');
    titleCell.value = 'BÁO CÁO KIỂM KÊ ĐỒ KỶ YẾU';
    titleCell.font = { name: 'Arial', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
    titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
    wsSummary.getRow(1).height = 30;

    let rIdx = 2;
    const addMetaRow = (label, value) => {
      const row = wsSummary.getRow(rIdx++);
      row.getCell(1).value = label;
      row.getCell(1).font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF334155' } };
      wsSummary.mergeCells(row.number, 2, row.number, 9);
      row.getCell(2).value = value;
      row.getCell(2).font = { name: 'Arial', size: 10, color: { argb: 'FF0F172A' } };
      row.height = 20;
    };

    addMetaRow('Sự kiện:', settings.eventTitle || 'Kiểm kê đồ kỷ yếu');
    if (settings.itemsNote) {
      addMetaRow('Bộ đồ gồm:', settings.itemsNote);
    }
    addMetaRow('Thời gian xuất:', `${exportedAt} (GMT+7)`);
    rIdx++; // blank row

    // 1. Tổng hợp chung
    const sec1Title = wsSummary.getRow(rIdx++);
    sec1Title.getCell(1).value = '1. TỔNG HỢP CHUNG';
    sec1Title.getCell(1).font = { name: 'Arial', size: 11, bold: true, color: { argb: 'FF0F172A' } };
    sec1Title.height = 22;

    const overallHeaders = [
      'Tổng số người',
      'Đã nhận đồ',
      'Đã trả đủ',
      'Đang giữ (chưa trả)',
      'Chưa nhận',
      'Tỷ lệ hoàn trả',
    ];
    const overallHeaderRow = wsSummary.getRow(rIdx++);
    overallHeaderRow.height = 24;
    overallHeaders.forEach((h, i) => {
      const cell = overallHeaderRow.getCell(i + 1);
      cell.value = h;
      Object.assign(cell, headerStyle);
    });

    const overallValRow = wsSummary.getRow(rIdx++);
    overallValRow.height = 24;
    const overallVals = [
      summary.totalMembers,
      summary.received,
      summary.returned,
      summary.holding,
      summary.notReceived,
      summary.returnRate,
    ];
    overallVals.forEach((v, i) => {
      const cell = overallValRow.getCell(i + 1);
      cell.value = v;
      cell.font = { name: 'Arial', size: 11, bold: true, color: { argb: 'FF0F172A' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
      cell.border = thinBorder;
      if (i === 2) Object.assign(cell, { fill: statusBadgeStyles.returned.fill, font: { ...cell.font, color: statusBadgeStyles.returned.font.color } });
      if (i === 3 && summary.holding > 0) Object.assign(cell, { fill: statusBadgeStyles.holding.fill, font: { ...cell.font, color: statusBadgeStyles.holding.font.color } });
    });

    rIdx++; // blank row

    // 2. Tổng hợp theo nhóm
    const sec2Title = wsSummary.getRow(rIdx++);
    sec2Title.getCell(1).value = '2. TỔNG HỢP THEO NHÓM';
    sec2Title.getCell(1).font = { name: 'Arial', size: 11, bold: true, color: { argb: 'FF0F172A' } };
    sec2Title.height = 22;

    const groupHeaders = [
      'STT',
      'Nhóm',
      'Trưởng nhóm',
      'Tổng số người',
      'Đã nhận',
      'Đã trả',
      'Đang giữ (chưa trả)',
      'Chưa nhận',
      'Tình trạng nhóm',
    ];
    const groupHeaderRow = wsSummary.getRow(rIdx++);
    groupHeaderRow.height = 24;
    groupHeaders.forEach((h, i) => {
      const cell = groupHeaderRow.getCell(i + 1);
      cell.value = h;
      Object.assign(cell, headerStyle);
    });

    groupRows.forEach((g, idx) => {
      const row = wsSummary.getRow(rIdx++);
      row.height = 21;
      const vals = [
        g.stt,
        g.groupName,
        g.leaderName,
        g.total,
        g.received,
        g.returned,
        g.holding,
        g.notReceived,
        g.groupStatus,
      ];
      vals.forEach((v, i) => {
        const cell = row.getCell(i + 1);
        cell.value = v;
        cell.font = { name: 'Arial', size: 10, color: { argb: 'FF0F172A' } };
        cell.border = thinBorder;
        cell.alignment = {
          vertical: 'middle',
          horizontal: i === 1 || i === 2 || i === 8 ? 'left' : 'center',
        };
        if (idx % 2 === 1) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
        }
        if (i === 8 && g.total > 0) {
          const badge =
            g.returned === g.total
              ? statusBadgeStyles.returned
              : g.holding > 0
                ? statusBadgeStyles.holding
                : statusBadgeStyles.not_received;
          Object.assign(cell, badge);
        }
      });
    });

    const totalRow = wsSummary.getRow(rIdx++);
    totalRow.height = 22;
    const totalVals = [
      '',
      'TỔNG CỘNG',
      '',
      summary.totalMembers,
      summary.received,
      summary.returned,
      summary.holding,
      summary.notReceived,
      '',
    ];
    totalVals.forEach((v, i) => {
      const cell = totalRow.getCell(i + 1);
      cell.value = v;
      cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF0F172A' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
      cell.border = thinBorder;
      cell.alignment = {
        vertical: 'middle',
        horizontal: i === 1 ? 'left' : 'center',
      };
    });

    wsSummary.columns = [
      { width: 16 },
      { width: 20 },
      { width: 22 },
      { width: 18 },
      { width: 14 },
      { width: 14 },
      { width: 20 },
      { width: 14 },
      { width: 22 },
    ];

    // Sheet 2: Chi tiết thành viên
    const wsDetail = wb.addWorksheet('Chi tiết thành viên', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });

    const detailHeaders = [
      'STT',
      'Nhóm',
      'Trưởng nhóm',
      'Họ tên',
      'Trạng thái',
      'Ghi chú',
      'Đã nhận lúc',
      'Người xác nhận nhận',
      'Đã trả lúc',
      'Người xác nhận trả',
    ];
    const detailHeaderRow = wsDetail.getRow(1);
    detailHeaderRow.height = 26;
    detailHeaders.forEach((h, i) => {
      const cell = detailHeaderRow.getCell(i + 1);
      cell.value = h;
      Object.assign(cell, headerStyle);
    });

    memberRows.forEach((m, idx) => {
      const row = wsDetail.getRow(idx + 2);
      row.height = 20;
      const vals = [
        idx + 1,
        m.groupName,
        m.leaderName,
        m.fullName,
        m.status,
        m.note,
        m.receivedAt,
        m.receivedBy,
        m.returnedAt,
        m.returnedBy,
      ];
      vals.forEach((v, i) => {
        const cell = row.getCell(i + 1);
        cell.value = v;
        cell.font = { name: 'Arial', size: 10, color: { argb: 'FF0F172A' } };
        cell.border = thinBorder;
        cell.alignment = {
          vertical: 'middle',
          horizontal: i === 0 || i === 1 || i === 4 || i === 6 || i === 8 ? 'center' : 'left',
          wrapText: i === 1 || i === 2 || i === 5,
        };
        if (idx % 2 === 1) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
        }
        if (i === 4) {
          Object.assign(cell, statusBadgeStyles[m.statusCode] || statusBadgeStyles.not_received);
        }
      });
    });

    // Merge vertical cells with common values within each group (Nhóm, Trưởng nhóm, và thời gian/người xác nhận nếu giống nhau)
    const groupBottomBorder = {
      ...thinBorder,
      bottom: { style: 'medium', color: { argb: 'FF94A3B8' } },
    };

    const mergeSameRun = (colIdx, startIdx, endIdx, keyFn, centerHoriz = false) => {
      let runStart = startIdx;
      while (runStart <= endIdx) {
        const key = keyFn(memberRows[runStart]);
        let runEnd = runStart;
        while (runEnd + 1 <= endIdx && key && keyFn(memberRows[runEnd + 1]) === key) {
          runEnd++;
        }
        if (runEnd > runStart) {
          const r1 = runStart + 2;
          const r2 = runEnd + 2;
          wsDetail.mergeCells(r1, colIdx, r2, colIdx);
          const topCell = wsDetail.getCell(r1, colIdx);
          topCell.alignment = {
            vertical: 'middle',
            horizontal: centerHoriz ? 'center' : 'left',
            wrapText: true,
          };
          topCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
        }
        runStart = runEnd + 1;
      }
    };

    let gStart = 0;
    while (gStart < memberRows.length) {
      const gid = memberRows[gStart].groupId;
      let gEnd = gStart;
      while (gEnd + 1 < memberRows.length && memberRows[gEnd + 1].groupId === gid) {
        gEnd++;
      }

      // Merge Nhóm (col 2) & Trưởng nhóm (col 3) across the whole group
      mergeSameRun(2, gStart, gEnd, () => String(gid), true);
      mergeSameRun(3, gStart, gEnd, (m) => m.leaderName || '', true);

      // Merge consecutive identical non-empty values within the group for receive/return columns
      mergeSameRun(7, gStart, gEnd, (m) => m.receivedAt, true);
      mergeSameRun(8, gStart, gEnd, (m) => m.receivedBy, false);
      mergeSameRun(9, gStart, gEnd, (m) => m.returnedAt, true);
      mergeSameRun(10, gStart, gEnd, (m) => m.returnedBy, false);

      // Subtle group divider border on the bottom of the group's last row
      const lastRow = wsDetail.getRow(gEnd + 2);
      for (let c = 1; c <= detailHeaders.length; c++) {
        const cell = lastRow.getCell(c);
        cell.border = groupBottomBorder;
      }

      gStart = gEnd + 1;
    }

    wsDetail.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: Math.max(1, memberRows.length + 1), column: detailHeaders.length },
    };

    wsDetail.columns = [
      { width: 9 },
      { width: 16 },
      { width: 22 },
      { width: 24 },
      { width: 15 },
      { width: 24 },
      { width: 20 },
      { width: 24 },
      { width: 20 },
      { width: 24 },
    ];

    const buffer = await wb.xlsx.writeBuffer();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', 'attachment; filename="kiem-ke-ky-yeu.xlsx"');
    res.send(Buffer.from(buffer));
  } catch (err) {
    next(err);
  }
});

export default router;
