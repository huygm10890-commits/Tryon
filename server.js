'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { generate, detectProvider, PROVIDERS, parseDataUrl, hasKey } = require('./providers');

const PORT = Number(process.env.PORT || 8080);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const OUT_DIR = path.join(ROOT, 'out');
const DATA_DIR = path.join(ROOT, 'data');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const MAX_BODY = Number(process.env.TRYON_MAX_BODY || 30 * 1024 * 1024);
const DAILY_LIMIT = Number(process.env.TRYON_DAILY_LIMIT || 0); // 0 = không giới hạn
const HISTORY_MAX = 60;

for (const d of [OUT_DIR, DATA_DIR]) fs.mkdirSync(d, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json'
};

// Chặn prompt có ý định lột đồ / nội dung người lớn — web này chỉ thay quần áo mặc ngoài.
const BLOCKED = [
  /\bnude\b/i,
  /\bnaked\b/i,
  /\btopless\b/i,
  /\bundress/i,
  /\bremove (all|the)? ?cloth/i,
  /\bno clothes\b/i,
  /\blingerie\b/i,
  /\bunderwear\b/i,
  /\bpanties\b/i,
  /\bbra only\b/i,
  /khỏa thân/i,
  /cởi trần/i,
  /cởi truồng/i,
  /cởi hết/i,
  /cởi quần áo/i,
  /không mặc gì/i,
  /đồ lót/i,
  /nội y/i,
  /khêu gợi|khiêu dâm/i
];

function sendJson(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('Ảnh quá lớn (giới hạn ' + Math.round(limit / 1024 / 1024) + 'MB)'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readHistory() {
  try {
    const arr = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeHistory(items) {
  try {
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(items.slice(0, HISTORY_MAX), null, 1));
  } catch (e) {
    console.error('Không ghi được history:', e.message);
  }
}

function extFromMime(mime) {
  if (!mime) return '.png';
  if (mime.includes('jpeg') || mime.includes('jpg')) return '.jpg';
  if (mime.includes('webp')) return '.webp';
  return '.png';
}

function saveImage(dataUrl) {
  const { mime, base64 } = parseDataUrl(dataUrl);
  const buf = Buffer.from(base64, 'base64');
  const id = Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
  const name = id + extFromMime(mime);
  fs.writeFileSync(path.join(OUT_DIR, name), buf);
  return { id, name, url: '/out/' + name, bytes: buf.length };
}

const usage = new Map();

function limitExceeded(ip) {
  if (!DAILY_LIMIT) return false;
  const day = new Date().toISOString().slice(0, 10);
  const key = ip + '|' + day;
  const n = usage.get(key) || 0;
  if (n >= DAILY_LIMIT) return true;
  usage.set(key, n + 1);
  return false;
}

function configPayload() {
  const provider = detectProvider();
  return {
    provider,
    providers: Object.fromEntries(
      Object.entries(PROVIDERS).map(([k, v]) => [k, { label: v.label, model: v.model, hasKey: v.env ? hasKey(v.env) : true, env: v.env }])
    ),
    model: PROVIDERS[provider].model,
    needKey: provider !== 'demo',
    dailyLimit: DAILY_LIMIT,
    unlimited: DAILY_LIMIT === 0,
    maxBodyMB: Math.round(MAX_BODY / 1024 / 1024)
  };
}

async function handleGenerate(req, res) {
  let body;
  try {
    const raw = await readBody(req, MAX_BODY);
    body = JSON.parse(raw.toString('utf8'));
  } catch (e) {
    return sendJson(res, 400, { ok: false, error: e.message || 'Body không hợp lệ' });
  }

  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();
  if (limitExceeded(ip)) {
    return sendJson(res, 429, { ok: false, error: 'Hết lượt hôm nay' });
  }

  const prompt = String(body.prompt || '').slice(0, 1200);
  const person = String(body.person || '');
  const garment = body.garment ? String(body.garment) : null;
  const provider = body.provider || undefined;
  const model = body.model || undefined;

  if (!person.startsWith('data:image/')) {
    return sendJson(res, 400, { ok: false, error: 'Thiếu ảnh người dùng' });
  }
  if (garment && !garment.startsWith('data:image/')) {
    return sendJson(res, 400, { ok: false, error: 'Ảnh trang phục không hợp lệ' });
  }
  if (!prompt.trim()) {
    return sendJson(res, 400, { ok: false, error: 'Thiếu mô tả trang phục' });
  }
  if (BLOCKED.some((re) => re.test(prompt))) {
    return sendJson(res, 400, { ok: false, error: 'Chỉ hỗ trợ thay quần áo mặc ngoài' });
  }

  const t0 = Date.now();
  try {
    const out = await generate({ provider, model, prompt, person, garment });
    const saved = saveImage(out.dataUrl);
    const item = {
      id: saved.id,
      url: saved.url,
      provider: provider || detectProvider(),
      model: out.model,
      prompt,
      ts: Date.now(),
      ms: Date.now() - t0
    };
    writeHistory([item, ...readHistory()]);

    return sendJson(res, 200, {
      ok: true,
      image: out.dataUrl,
      url: saved.url,
      provider: item.provider,
      model: out.model,
      ms: item.ms
    });
  } catch (e) {
    console.error('[generate]', e.message);
    return sendJson(res, 502, { ok: false, error: e.message || 'Lỗi khi gọi API ảnh' });
  }
}

function handleStatic(res, base, relPath) {
  let rel;
  try {
    rel = decodeURIComponent(relPath);
  } catch {
    rel = relPath;
  }
  if (!rel || rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(base, rel));
  if (file !== base && !file.startsWith(base + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Forbidden');
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found');
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=600'
    });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && u.pathname === '/api/config') return sendJson(res, 200, configPayload());
  if (req.method === 'GET' && u.pathname === '/api/history') return sendJson(res, 200, { ok: true, items: readHistory() });
  if (req.method === 'POST' && u.pathname === '/api/history/clear') {
    writeHistory([]);
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === 'POST' && u.pathname === '/api/generate') return handleGenerate(req, res);
  if (u.pathname.startsWith('/out/')) return handleStatic(res, OUT_DIR, u.pathname.slice(4));
  if (u.pathname.startsWith('/api/')) return sendJson(res, 404, { ok: false, error: 'API không tồn tại' });

  return handleStatic(res, PUBLIC_DIR, u.pathname);
});

server.listen(PORT, () => {
  const p = detectProvider();
  console.log('Server chạy tại http://localhost:' + PORT);
  console.log('Provider: ' + p + ' | ' + PROVIDERS[p].label);
  if (p === 'demo') {
    console.log('(!) Chưa có API key — đang chạy chế độ demo (trả lại ảnh gốc).');
    console.log('    Đặt GEMINI_API_KEY hoặc OPENAI_API_KEY hoặc REPLICATE_API_TOKEN để bật thay đồ thật.');
  }
  console.log('Giới hạn lượt: ' + (DAILY_LIMIT ? DAILY_LIMIT + '/ngày' : 'KHÔNG GIỚI HẠN'));
});
