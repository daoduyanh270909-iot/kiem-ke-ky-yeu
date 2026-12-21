import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import adminRoutes from './routes/admin.js';
import publicRoutes from './routes/public.js';
import { dbPath } from './db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '..', 'public');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';

app.set('trust proxy', true);
app.use(express.json({ limit: '1mb' }));

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function optionalAdminAuth(req, res, next) {
  if (!ADMIN_PASSWORD) return next();

  const header = req.headers.authorization || '';
  if (header.startsWith('Basic ')) {
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    const pass = sep >= 0 ? decoded.slice(sep + 1) : decoded;
    if (safeEqual(pass, ADMIN_PASSWORD)) {
      return next();
    }
  }

  res.setHeader('WWW-Authenticate', 'Basic realm="Kiem ke ky yeu - Admin"');
  res.status(401).send('Cần đăng nhập quản trị');
}

app.use('/api/public', publicRoutes);
app.use('/api/admin', optionalAdminAuth, adminRoutes);

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/g/:token', (_req, res) => {
  res.sendFile(path.join(publicDir, 'g.html'));
});

app.use('/admin', optionalAdminAuth, express.static(path.join(publicDir, 'admin')));
app.use('/css', express.static(path.join(publicDir, 'css')));
app.use('/js', express.static(path.join(publicDir, 'js')));

app.get('/', (_req, res) => {
  res.redirect('/admin');
});

app.use((err, req, res, _next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Dữ liệu JSON không hợp lệ' });
  }
  console.error(err);
  if (req.path.startsWith('/api/')) {
    return res.status(500).json({ error: 'Lỗi máy chủ nội bộ' });
  }
  res.status(500).send('Lỗi máy chủ nội bộ');
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server đang chạy tại http://0.0.0.0:${PORT}`);
  console.log(`Database: ${dbPath}`);
  console.log(`Mật khẩu admin: ${ADMIN_PASSWORD ? 'ĐÃ BẬT' : 'TẮT (ai có link đều vào được /admin)'}`);
});
