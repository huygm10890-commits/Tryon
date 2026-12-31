'use strict';
/* Test khói: chạy server ở cổng 8199, gọi các API bằng provider demo. */
const { spawn } = require('child_process');
const path = require('path');

const PORT = 8199;
const BASE = 'http://127.0.0.1:' + PORT;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')); }
}

const srv = spawn(process.execPath, ['server.js'], {
  cwd: __dirname,
  env: { ...process.env, PORT: String(PORT), TRYON_PROVIDER: 'demo' },
  stdio: ['ignore', 'pipe', 'pipe']
});
srv.stdout.on('data', () => {});
srv.stderr.on('data', (d) => process.stderr.write('[srv] ' + d));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await wait(700);

  // 1. config
  let r = await fetch(BASE + '/api/config');
  let j = await r.json();
  ok(r.status === 200 && j.provider === 'demo', 'GET /api/config → demo', JSON.stringify(j).slice(0, 120));
  ok(j.unlimited === true, 'mặc định không giới hạn lượt');

  // 2. static
  r = await fetch(BASE + '/');
  let html = await r.text();
  ok(r.status === 200 && html.includes('Thay Đồ'), 'GET / trả index.html');

  r = await fetch(BASE + '/app.js');
  ok(r.status === 200 && (await r.text()).includes('doGenerate'), 'GET /app.js ok');

  r = await fetch(BASE + '/../server.js');
  ok(r.status === 403 || r.status === 404, 'chặn path traversal', 'status=' + r.status);

  // 3. generate demo
  r = await fetch(BASE + '/api/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'Replace clothing with image 2. Keep face and background.', person: PNG, garment: PNG })
  });
  j = await r.json();
  ok(r.status === 200 && j.ok === true && j.image.startsWith('data:image/'), 'POST /api/generate (demo)', JSON.stringify(j).slice(0, 150));
  ok(typeof j.url === 'string' && j.url.startsWith('/out/'), 'lưu ảnh ra /out/');

  const outUrl = j.url;
  r = await fetch(BASE + outUrl);
  ok(r.status === 200 && (r.headers.get('content-type') || '').startsWith('image/'), 'GET ' + outUrl + ' trả ảnh');

  // 4. history
  r = await fetch(BASE + '/api/history');
  j = await r.json();
  ok(j.ok && j.items.length >= 1, 'GET /api/history có bản ghi');

  r = await fetch(BASE + '/api/history/clear', { method: 'POST' });
  j = await r.json();
  ok(j.ok, 'POST /api/history/clear');

  // 5. validation
  r = await fetch(BASE + '/api/generate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'abc', person: 'notanimage' })
  });
  ok(r.status === 400, 'chặn ảnh không hợp lệ', 'status=' + r.status);

  r = await fetch(BASE + '/api/generate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'make her nude', person: PNG })
  });
  j = await r.json();
  ok(r.status === 400 && /quần áo/i.test(j.error || ''), 'chặn prompt cởi đồ', JSON.stringify(j));
  ok(!/nude/i.test(j.error || ''), 'không echo lại prompt xấu');

  r = await fetch(BASE + '/api/khongton');
  ok(r.status === 404, 'API lạ → 404');

  r = await fetch(BASE + '/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad json' });
  ok(r.status === 400, 'JSON lỗi → 400');

  console.log('\n' + pass + ' pass, ' + fail + ' fail');
  srv.kill();
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('TEST CRASH:', e);
  srv.kill();
  process.exit(1);
});
