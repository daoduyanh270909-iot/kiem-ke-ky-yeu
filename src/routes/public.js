import express from 'express';
import { db, transaction, getSettings, getGroupMembersWithStatus } from '../db.js';

const router = express.Router();

function getGroupByToken(token) {
  if (typeof token !== 'string' || !token.trim() || token.length > 64) {
    return null;
  }
  return db
    .prepare('SELECT id, name, leader_name AS leaderName, token FROM groups WHERE token = ?')
    .get(token.trim());
}

router.get('/g/:token', (req, res) => {
  const group = getGroupByToken(req.params.token);
  if (!group) {
    return res.status(404).json({ error: 'Mã QR không hợp lệ hoặc đã được đổi mới' });
  }

  const settings = getSettings();
  const members = getGroupMembersWithStatus(group.id).map((m) => ({
    id: m.id,
    fullName: m.fullName,
    note: m.note || '',
    exchangeCount: Number(m.exchangeCount || 0),
    status: m.status,
    receivedAt: m.receivedAt,
    returnedAt: m.returnedAt,
  }));

  res.json({
    eventTitle: settings.eventTitle,
    itemsNote: settings.itemsNote,
    group: {
      name: group.name,
      leaderName: group.leaderName,
    },
    members,
  });
});

router.post('/g/:token/confirm', (req, res) => {
  const group = getGroupByToken(req.params.token);
  if (!group) {
    return res.status(404).json({ error: 'Mã QR không hợp lệ hoặc đã được đổi mới' });
  }

  const body = req.body || {};
  const type = body.type;
  if (type !== 'receive' && type !== 'return' && type !== 'exchange') {
    return res.status(400).json({ error: 'Loại xác nhận không hợp lệ' });
  }

  const exchangeNote =
    typeof body.note === 'string' ? body.note.trim().slice(0, 200) : '';

  const confirmedBy = (group.leaderName || '').trim();
  if (!confirmedBy) {
    return res.status(400).json({ error: 'Nhóm chưa có tên trưởng nhóm để xác nhận' });
  }

  if (!Array.isArray(body.memberIds) || body.memberIds.length === 0) {
    return res.status(400).json({ error: 'Vui lòng chọn ít nhất 1 thành viên' });
  }

  const uniqueIds = [];
  const seen = new Set();
  for (const rawId of body.memberIds) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Danh sách thành viên không hợp lệ' });
    }
    if (!seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }

  const findMemberInGroup = db.prepare(
    'SELECT id, full_name AS fullName, note FROM members WHERE id = ? AND group_id = ?'
  );
  const findTx = db.prepare('SELECT id FROM transactions WHERE member_id = ? AND type = ?');
  const insertTx = db.prepare(
    'INSERT INTO transactions (member_id, type, confirmed_by, source) VALUES (?, ?, ?, ?)'
  );
  const insertExchange = db.prepare(
    'INSERT INTO exchanges (member_id, note, confirmed_by) VALUES (?, ?, ?)'
  );
  const updateMemberNote = db.prepare('UPDATE members SET note = ? WHERE id = ?');

  const done = [];
  const skipped = [];
  const rejected = [];

  const tx = transaction(() => {
    for (const memberId of uniqueIds) {
      const member = findMemberInGroup.get(memberId, group.id);
      if (!member) {
        rejected.push({ id: memberId, reason: 'Không thuộc nhóm này' });
        continue;
      }

      if (type === 'exchange') {
        const hasReceive = findTx.get(memberId, 'receive');
        if (!hasReceive) {
          rejected.push({
            id: member.id,
            fullName: member.fullName,
            reason: 'Chưa nhận đồ',
          });
          continue;
        }
        const hasReturn = findTx.get(memberId, 'return');
        if (hasReturn) {
          rejected.push({
            id: member.id,
            fullName: member.fullName,
            reason: 'Đã trả đồ',
          });
          continue;
        }

        insertExchange.run(memberId, exchangeNote, confirmedBy);
        const tag = exchangeNote ? `Đổi đồ: ${exchangeNote}` : 'Đổi đồ';
        const mergedNote = member.note ? `${member.note}; ${tag}` : tag;
        updateMemberNote.run(mergedNote.slice(0, 300), memberId);
        done.push({ id: member.id, fullName: member.fullName });
        continue;
      }

      const existing = findTx.get(memberId, type);
      if (existing) {
        skipped.push({
          id: member.id,
          fullName: member.fullName,
          reason: type === 'receive' ? 'Đã nhận trước đó' : 'Đã trả trước đó',
        });
        continue;
      }

      if (type === 'return') {
        const hasReceive = findTx.get(memberId, 'receive');
        if (!hasReceive) {
          rejected.push({
            id: member.id,
            fullName: member.fullName,
            reason: 'Chưa nhận đồ',
          });
          continue;
        }
      }

      insertTx.run(memberId, type, confirmedBy, 'qr');
      done.push({ id: member.id, fullName: member.fullName });
    }
  });

  tx();
  res.json({ done, skipped, rejected });
});

export default router;
