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
  if (type !== 'receive' && type !== 'return') {
    return res.status(400).json({ error: 'Loại xác nhận không hợp lệ' });
  }

  if (typeof body.confirmedBy !== 'string' || !body.confirmedBy.trim()) {
    return res.status(400).json({ error: 'Vui lòng nhập tên người xác nhận' });
  }
  const confirmedBy = body.confirmedBy.trim();
  if (confirmedBy.length > 100) {
    return res.status(400).json({ error: 'Tên người xác nhận tối đa 100 ký tự' });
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
    'SELECT id, full_name AS fullName FROM members WHERE id = ? AND group_id = ?'
  );
  const findTx = db.prepare('SELECT id FROM transactions WHERE member_id = ? AND type = ?');
  const insertTx = db.prepare(
    'INSERT INTO transactions (member_id, type, confirmed_by, source) VALUES (?, ?, ?, ?)'
  );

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
