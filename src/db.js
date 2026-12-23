import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const dataDir = path.resolve(process.env.DATA_DIR || './data');
fs.mkdirSync(dataDir, { recursive: true });

const dbPath = path.join(dataDir, 'app.db');
const db = new DatabaseSync(dbPath);

db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

export function transaction(fn) {
  return (...args) => {
    db.exec('BEGIN');
    try {
      const result = fn(...args);
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure if transaction was already aborted
      }
      throw err;
    }
  };
}

db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    leader_name TEXT NOT NULL DEFAULT '',
    token TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    full_name TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_members_group_id ON members(group_id);

  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK(type IN ('receive', 'return')),
    confirmed_by TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL CHECK(source IN ('qr', 'admin')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(member_id, type)
  );

  CREATE INDEX IF NOT EXISTS idx_transactions_member_id ON transactions(member_id);

  CREATE TABLE IF NOT EXISTS exchanges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    note TEXT NOT NULL DEFAULT '',
    confirmed_by TEXT NOT NULL DEFAULT '',
    received_back_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_exchanges_member_id ON exchanges(member_id);
`);

try {
  db.exec('ALTER TABLE exchanges ADD COLUMN received_back_at TEXT');
} catch {
  // column already exists
}

const insertSettingDefault = db.prepare(
  'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
);
insertSettingDefault.run('event_title', 'Kiểm kê đồ kỷ yếu');
insertSettingDefault.run('items_note', '');

export function generateToken() {
  return crypto.randomBytes(9).toString('base64url');
}

export function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    eventTitle: map.event_title ?? 'Kiểm kê đồ kỷ yếu',
    itemsNote: map.items_note ?? '',
  };
}

export function updateSettings({ eventTitle, itemsNote }) {
  const upsert = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  const tx = transaction(() => {
    if (eventTitle !== undefined) {
      upsert.run('event_title', eventTitle);
    }
    if (itemsNote !== undefined) {
      upsert.run('items_note', itemsNote);
    }
  });
  tx();
  return getSettings();
}

export function deriveStatus(hasReceive, hasReturn) {
  if (hasReturn) return 'returned';
  if (hasReceive) return 'holding';
  return 'not_received';
}

export function getStats() {
  const row = db
    .prepare(
      `
      SELECT
        COUNT(m.id) AS totalMembers,
        SUM(CASE WHEN rec.id IS NOT NULL THEN 1 ELSE 0 END) AS received,
        SUM(CASE WHEN ret.id IS NOT NULL THEN 1 ELSE 0 END) AS returned,
        SUM(CASE WHEN rec.id IS NOT NULL AND ret.id IS NULL THEN 1 ELSE 0 END) AS holding,
        SUM(CASE WHEN rec.id IS NULL THEN 1 ELSE 0 END) AS notReceived,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM exchanges ex WHERE ex.member_id = m.id) THEN 1 ELSE 0 END) AS exchanged,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM exchanges ex WHERE ex.member_id = m.id AND ex.received_back_at IS NOT NULL) THEN 1 ELSE 0 END) AS exchangeReceived,
        (SELECT COUNT(*) FROM exchanges) AS exchangeCount
      FROM members m
      LEFT JOIN transactions rec ON rec.member_id = m.id AND rec.type = 'receive'
      LEFT JOIN transactions ret ON ret.member_id = m.id AND ret.type = 'return'
    `
    )
    .get();

  const exchangedMembers = db
    .prepare(
      `
      SELECT DISTINCT
        m.id,
        m.full_name AS fullName,
        g.name AS groupName,
        CASE WHEN EXISTS (
          SELECT 1 FROM exchanges ex2 WHERE ex2.member_id = m.id AND ex2.received_back_at IS NOT NULL
        ) THEN 1 ELSE 0 END AS receivedBack
      FROM exchanges ex
      JOIN members m ON m.id = ex.member_id
      JOIN groups g ON g.id = m.group_id
      ORDER BY g.id ASC, m.id ASC
    `
    )
    .all()
    .map((r) => ({
      id: r.id,
      fullName: r.fullName,
      groupName: r.groupName,
      receivedBack: Boolean(r.receivedBack),
    }));

  return {
    totalMembers: row.totalMembers || 0,
    received: row.received || 0,
    returned: row.returned || 0,
    holding: row.holding || 0,
    notReceived: row.notReceived || 0,
    exchanged: row.exchanged || 0,
    exchangeReceived: row.exchangeReceived || 0,
    exchangeCount: row.exchangeCount || 0,
    exchangedMembers,
  };
}

export function getGroupMembersWithStatus(groupId) {
  const rows = db
    .prepare(
      `
      SELECT
        m.id,
        m.group_id AS groupId,
        m.full_name AS fullName,
        m.note,
        m.created_at AS createdAt,
        rec.created_at AS receivedAt,
        rec.confirmed_by AS receivedBy,
        rec.source AS receivedSource,
        ret.created_at AS returnedAt,
        ret.confirmed_by AS returnedBy,
        ret.source AS returnedSource,
        (SELECT COUNT(*) FROM exchanges ex WHERE ex.member_id = m.id) AS exchangeCount,
        (SELECT COUNT(*) FROM exchanges ex WHERE ex.member_id = m.id AND ex.received_back_at IS NOT NULL) AS exchangeReceivedCount
      FROM members m
      LEFT JOIN transactions rec ON rec.member_id = m.id AND rec.type = 'receive'
      LEFT JOIN transactions ret ON ret.member_id = m.id AND ret.type = 'return'
      WHERE m.group_id = ?
      ORDER BY m.id ASC
    `
    )
    .all(groupId);

  return rows.map((r) => ({
    ...r,
    status: deriveStatus(Boolean(r.receivedAt), Boolean(r.returnedAt)),
  }));
}

export { db, dbPath };
