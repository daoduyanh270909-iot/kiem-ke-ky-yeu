import express from 'express';
import QRCode from 'qrcode';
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
        SUM(CASE WHEN ret.id IS NOT NULL THEN 1 ELSE 0 END) AS returned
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

  let members = [];
  if (body.members !== undefined) {
    if (!Array.isArray(body.members)) {
      return res.status(400).json({ error: 'Danh sách thành viên không hợp lệ' });
    }
    members = body.members
      .map((m) => cleanStr(m, 120))
      .filter((m) => m.length > 0);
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

// Undo transaction (admin)
router.delete('/members/:id/transactions/:type', (req, res) => {
  const memberId = parsePositiveInt(req.params.id);
  if (!memberId) return res.status(400).json({ error: 'ID thành viên không hợp lệ' });

  const type = req.params.type;
  if (type !== 'receive' && type !== 'return') {
    return res.status(400).json({ error: 'Loại giao dịch không hợp lệ' });
  }

  const member = db.prepare('SELECT id FROM members WHERE id = ?').get(memberId);
  if (!member) return res.status(404).json({ error: 'Không tìm thấy thành viên' });

  if (type === 'receive') {
    const hasReturn = db
      .prepare("SELECT id FROM transactions WHERE member_id = ? AND type = 'return'")
      .get(memberId);
    if (hasReturn) {
      return res.status(400).json({
        error: 'Cần hoàn tác lượt trả trước khi hoàn tác lượt nhận',
      });
    }
  }

  const info = db
    .prepare('DELETE FROM transactions WHERE member_id = ? AND type = ?')
    .run(memberId, type);

  if (info.changes === 0) {
    return res.status(404).json({ error: 'Không tìm thấy giao dịch để hoàn tác' });
  }

  res.json({ deleted: true, memberId, type });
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

// Export CSV
router.get('/export.csv', (_req, res) => {
  const rows = db
    .prepare(
      `
      SELECT
        g.name AS groupName,
        g.leader_name AS leaderName,
        m.full_name AS fullName,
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

  const header = [
    'Nhóm',
    'Trưởng nhóm',
    'Họ tên',
    'Đã nhận lúc',
    'Người xác nhận nhận',
    'Đã trả lúc',
    'Người xác nhận trả',
    'Trạng thái',
  ];

  const csvLines = [header.map(csvCell).join(',')];
  for (const r of rows) {
    if (!r.fullName) continue;
    const status = deriveStatus(Boolean(r.receivedAt), Boolean(r.returnedAt));
    csvLines.push(
      [
        r.groupName,
        r.leaderName,
        r.fullName,
        r.receivedAt || '',
        r.receivedBy || '',
        r.returnedAt || '',
        r.returnedBy || '',
        statusLabel(status),
      ]
        .map(csvCell)
        .join(',')
    );
  }

  const csv = '\uFEFF' + csvLines.join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="kiem-ke-ky-yeu.csv"');
  res.send(csv);
});

export default router;
