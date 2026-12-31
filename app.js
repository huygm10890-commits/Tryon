'use strict';

/* ============================================================
   Thay Đồ Ảo — client
   Luồng: chọn vùng quần áo -> crop -> gọi /api/generate
          -> ghép kết quả trở lại ảnh gốc qua mask mềm
   Ngoài vùng chọn: giữ NGUYÊN PIXEL ảnh gốc (mặt, nền, tay…)
   Không giới hạn lượt: mỗi lần bấm là một lần gọi.
   ============================================================ */

const $ = (s) => document.querySelector(s);

const els = {
  personFile: $('#personFile'),
  personHint: $('#personHint'),
  stageWrap: $('#stageWrap'),
  stage: $('#stage'),
  personImg: $('#personImg'),
  sel: $('#sel'),
  garmentFile: $('#garmentFile'),
  garmentHint: $('#garmentHint'),
  garmentImg: $('#garmentImg'),
  desc: $('#desc'),
  btnGo: $('#btnGo'),
  progress: $('#progress'),
  status: $('#status'),
  resultCard: $('#resultCard'),
  resultCanvas: $('#resultCanvas'),
  btnCompare: $('#btnCompare'),
  btnDownload: $('#btnDownload'),
  btnAgain: $('#btnAgain'),
  historyCard: $('#historyCard'),
  historyStrip: $('#historyStrip'),
  feather: $('#feather'),
  footInfo: $('#footInfo'),
  badgeUnlimited: $('#badgeUnlimited')
};

const state = {
  person: null,      // HTMLImageElement
  garment: null,     // HTMLImageElement | null
  rect: { x: 0.20, y: 0.24, w: 0.60, h: 0.46 }, // theo tỉ lệ 0..1
  busy: false,
  config: null,
  lastUrl: null
};

/* ---------------------------- tiện ích ---------------------------- */

function setStatus(msg) {
  els.status.textContent = msg;
}

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Không đọc được ảnh'));
      img.src = fr.result;
    };
    fr.onerror = () => reject(new Error('Không đọc được tệp'));
    fr.readAsDataURL(file);
  });
}

/** Vẽ ảnh vào canvas theo kiểu cover (lấp đầy, giữ tỉ lệ). */
function drawCover(ctx, img, w, h) {
  const ir = img.width / img.height;
  const cr = w / h;
  let sw, sh, sx, sy;
  if (ir > cr) {
    sh = img.height;
    sw = sh * cr;
    sx = (img.width - sw) / 2;
    sy = 0;
  } else {
    sw = img.width;
    sh = sw / cr;
    sx = 0;
    sy = (img.height - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
}

/** Xuất dataURL đã thu nhỏ (tiết kiệm token + băng thông). */
function exportScaled(img, maxDim, quality) {
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  return c.toDataURL('image/jpeg', quality);
}

/** Cắt vùng rect (toạ độ tỉ lệ) từ ảnh gốc, có viền nới rộng thêm. */
function cropRegion(img, rect, pad) {
  const W = img.width;
  const H = img.height;
  let x = Math.round(rect.x * W) - pad;
  let y = Math.round(rect.y * H) - pad;
  let w = Math.round(rect.w * W) + pad * 2;
  let h = Math.round(rect.h * H) + pad * 2;

  x = Math.max(0, x);
  y = Math.max(0, y);
  w = Math.min(W - x, w);
  h = Math.min(H - y, h);

  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  c.getContext('2d').drawImage(img, x, y, w, h, 0, 0, w, h);
  return c;
}

/** Mask chữ nhật viền mềm — dùng gradient để chạy được trên mọi Safari. */
function buildMask(w, h, f) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d');
  f = Math.max(0, Math.min(f, Math.min(w, h) / 2 - 1));

  x.fillStyle = '#fff';
  x.fillRect(f, f, Math.max(0, w - 2 * f), Math.max(0, h - 2 * f));

  if (f > 0) {
    let g = x.createLinearGradient(0, 0, 0, f);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(1, 'rgba(255,255,255,1)');
    x.fillStyle = g;
    x.fillRect(f, 0, Math.max(0, w - 2 * f), f);

    g = x.createLinearGradient(0, h - f, 0, h);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g;
    x.fillRect(f, h - f, Math.max(0, w - 2 * f), f);

    g = x.createLinearGradient(0, 0, f, 0);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(1, 'rgba(255,255,255,1)');
    x.fillStyle = g;
    x.fillRect(0, f, f, Math.max(0, h - 2 * f));

    g = x.createLinearGradient(w - f, 0, w, 0);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g;
    x.fillRect(w - f, f, f, Math.max(0, h - 2 * f));
  }
  return c;
}

/* ------------------------- khung chọn vùng ------------------------- */

function syncSel() {
  const r = state.rect;
  els.sel.style.left = (r.x * 100) + '%';
  els.sel.style.top = (r.y * 100) + '%';
  els.sel.style.width = (r.w * 100) + '%';
  els.sel.style.height = (r.h * 100) + '%';
}

function clampRect(r) {
  r.w = Math.min(1, Math.max(0.08, r.w));
  r.h = Math.min(1, Math.max(0.08, r.h));
  r.x = Math.min(1 - r.w, Math.max(0, r.x));
  r.y = Math.min(1 - r.h, Math.max(0, r.y));
  return r;
}

function dragSel(ev, mode) {
  ev.preventDefault();
  ev.stopPropagation();
  const stageRect = els.stage.getBoundingClientRect();
  const startX = ev.clientX;
  const startY = ev.clientY;
  const r0 = { ...state.rect };

  function onMove(e) {
    const dx = (e.clientX - startX) / stageRect.width;
    const dy = (e.clientY - startY) / stageRect.height;
    const r = { ...r0 };

    if (mode === 'move') {
      r.x += dx;
      r.y += dy;
    } else {
      if (mode.includes('l')) {
        r.x += dx;
        r.w -= dx;
      }
      if (mode.includes('r')) r.w += dx;
      if (mode.includes('t')) {
        r.y += dy;
        r.h -= dy;
      }
      if (mode.includes('b')) r.h += dy;
      if (r.w < 0.08) {
        r.x = r0.x + r0.w - 0.08;
        r.w = 0.08;
      }
      if (r.h < 0.08) {
        r.y = r0.y + r0.h - 0.08;
        r.h = 0.08;
      }
    }
    state.rect = clampRect(r);
    syncSel();
  }

  function onUp() {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
  }

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

els.sel.addEventListener('pointerdown', (e) => {
  if (e.target.classList.contains('h')) return;
  dragSel(e, 'move');
});

els.sel.querySelectorAll('.h').forEach((h) => {
  h.addEventListener('pointerdown', (e) => dragSel(e, h.dataset.h));
});

/* ------------------------------ form ------------------------------ */

els.personFile.addEventListener('change', async () => {
  const f = els.personFile.files[0];
  if (!f) return;
  try {
    setStatus('Đang đọc ảnh…');
    const img = await loadImageFromFile(f);
    state.person = img;
    els.personImg.src = img.src;
    els.stageWrap.hidden = false;
    els.personHint.textContent = img.width + '×' + img.height;
    if (img.width < img.height) {
      state.rect = { x: 0.18, y: 0.30, w: 0.64, h: 0.40 };
    } else {
      state.rect = { x: 0.26, y: 0.22, w: 0.48, h: 0.52 };
    }
    syncSel();
    setStatus('Kéo khung tới vùng quần áo cần thay');
  } catch (err) {
    setStatus('Lỗi: ' + err.message);
  }
});

els.garmentFile.addEventListener('change', async () => {
  const f = els.garmentFile.files[0];
  if (!f) return;
  try {
    const img = await loadImageFromFile(f);
    state.garment = img;
    els.garmentImg.src = img.src;
    els.garmentImg.hidden = false;
    els.garmentHint.textContent = 'Đã chọn trang phục';
  } catch (err) {
    setStatus('Lỗi ảnh trang phục: ' + err.message);
  }
});

$('#btnPresetTorso').addEventListener('click', () => {
  state.rect = { x: 0.20, y: 0.20, w: 0.60, h: 0.42 };
  syncSel();
});

$('#btnPresetFull').addEventListener('click', () => {
  state.rect = { x: 0.02, y: 0.02, w: 0.96, h: 0.96 };
  syncSel();
});

$('#btnPresetLower').addEventListener('click', () => {
  state.rect = { x: 0.22, y: 0.46, w: 0.56, h: 0.50 };
  syncSel();
});

/* --------------------------- prompt --------------------------- */

function buildPrompt(hasGarment) {
  const extra = els.desc.value.trim();
  let p = hasGarment
    ? 'Image 1 shows the clothing area of a person. Replace ONLY the clothing in image 1 with the garment shown in image 2.'
    : 'Image 1 shows the clothing area of a person. Dress this person in the following outfit: ' + (extra || 'a clean modern casual outfit') + '.';

  if (hasGarment && extra) {
    p += ' Extra detail: ' + extra + '.';
  }

  p += ' Keep the same body shape, body proportions, pose, skin tone, hands and arms, lighting direction, shadows, camera angle and background.';
  p += ' Photorealistic result with natural fabric folds, realistic seams and correct lighting integration.';
  p += ' Do not change the face or identity. Do not add text, borders or watermarks.';
  return p;
}

/* --------------------------- generate --------------------------- */

async function doGenerate() {
  if (state.busy) return;
  if (!state.person) {
    setStatus('Chưa có ảnh người');
    return;
  }

  state.busy = true;
  els.btnGo.disabled = true;
  els.progress.hidden = false;
  setStatus('Đang thay đồ… (10–30 giây)');

  try {
    const img = state.person;
    const W = img.width;
    const H = img.height;

    // Vùng ghép (toạ độ pixel ảnh gốc)
    const rx = Math.round(state.rect.x * W);
    const ry = Math.round(state.rect.y * H);
    const rw = Math.max(1, Math.round(state.rect.w * W));
    const rh = Math.max(1, Math.round(state.rect.h * H));

    // Gửi cho model phần ảnh đã crop + viền nới 6% để có ngữ cảnh
    const pad = Math.round(Math.min(W, H) * 0.06);
    const cropCanvas = cropRegion(img, state.rect, pad);
    const cropImg = new Image();
    await new Promise((res, rej) => {
      cropImg.onload = res;
      cropImg.onerror = () => rej(new Error('Lỗi crop ảnh'));
      cropImg.src = cropCanvas.toDataURL('image/jpeg', 0.95);
    });

    const personPayload = exportScaled(cropImg, 1024, 0.92);
    const garmentPayload = state.garment ? exportScaled(state.garment, 768, 0.92) : null;

    const res = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: buildPrompt(Boolean(garmentPayload)),
        person: personPayload,
        garment: garmentPayload
      })
    });

    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'API trả lỗi');

    state.lastUrl = data.url || null;

    // Nạp ảnh kết quả
    const outImg = new Image();
    await new Promise((ok, no) => {
      outImg.onload = ok;
      outImg.onerror = () => no(new Error('Không đọc được ảnh kết quả'));
      outImg.src = data.image;
    });

    composite({ outImg, rx, ry, rw, rh });
    await showHistoryThumb(data.image);

    setStatus('Xong! ' + (data.provider || '') + ' · ' + (data.ms ? (data.ms / 1000).toFixed(1) + 's' : ''));
    els.resultCard.hidden = false;
    els.resultCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    setStatus('Lỗi: ' + err.message);
  } finally {
    state.busy = false;
    els.btnGo.disabled = false;
    els.progress.hidden = true;
  }
}

/** Ghép ảnh AI vào vùng chọn, giữ nguyên phần còn lại của ảnh gốc. */
function composite({ outImg, rx, ry, rw, rh }) {
  const img = state.person;
  const W = img.width;
  const H = img.height;

  const out = els.resultCanvas;
  out.width = W;
  out.height = H;
  const octx = out.getContext('2d');
  octx.drawImage(img, 0, 0);

  // Lớp kết quả, phủ kín vùng chọn
  const layer = document.createElement('canvas');
  layer.width = rw;
  layer.height = rh;
  const lctx = layer.getContext('2d');
  drawCover(lctx, outImg, rw, rh);

  // Mask mềm theo slider (pixel)
  const fpx = Math.round(Number(els.feather.value) / 100 * Math.min(rw, rh));
  const mask = buildMask(rw, rh, fpx);
  lctx.globalCompositeOperation = 'destination-in';
  lctx.drawImage(mask, 0, 0);
  lctx.globalCompositeOperation = 'source-over';

  octx.clearRect(rx, ry, rw, rh);
  octx.drawImage(layer, rx, ry);

  // Giảm cỡ nếu ảnh quá lớn (giữ bộ nhớ iPhone)
  if (Math.max(W, H) > 2400) {
    const s = 2400 / Math.max(W, H);
    const tmp = document.createElement('canvas');
    tmp.width = Math.round(W * s);
    tmp.height = Math.round(H * s);
    tmp.getContext('2d').drawImage(out, 0, 0, tmp.width, tmp.height);
    out.width = tmp.width;
    out.height = tmp.height;
    out.getContext('2d').drawImage(tmp, 0, 0);
  }
}

/* ------------------------ so sánh / tải ------------------------ */

let compareState = false;

function renderOriginal() {
  const img = state.person;
  if (!img) return;
  const c = els.resultCanvas;
  c.width = img.width;
  c.height = img.height;
  c.getContext('2d').drawImage(img, 0, 0);
}

els.btnCompare.addEventListener('pointerdown', () => {
  if (compareState) return;
  compareState = true;
  const current = els.resultCanvas.toDataURL('image/png');
  els.resultCanvas.dataset.current = current;
  renderOriginal();
});
['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => {
  els.btnCompare.addEventListener(ev, () => {
    if (!compareState) return;
    compareState = false;
    const cur = els.resultCanvas.dataset.current;
    if (cur) {
      const i = new Image();
      i.onload = () => {
        const c = els.resultCanvas;
        c.width = i.width;
        c.height = i.height;
        c.getContext('2d').drawImage(i, 0, 0);
      };
      i.src = cur;
    }
  });
});

els.btnDownload.addEventListener('click', () => {
  const a = document.createElement('a');
  a.download = 'thaydo-' + Date.now() + '.jpg';
  a.href = els.resultCanvas.toDataURL('image/jpeg', 0.95);
  document.body.appendChild(a);
  a.click();
  a.remove();
});

els.btnAgain.addEventListener('click', () => {
  els.resultCard.hidden = true;
  window.scrollTo({ top: 0, behavior: 'smooth' });
  setStatus('Chọn lại vùng quần áo rồi bấm Thay đồ');
});

els.btnGo.addEventListener('click', doGenerate);

/* -------------------------- lịch sử -------------------------- */

const HKEY = 'tryon_history_v1';

function readLocalHistory() {
  try {
    const a = JSON.parse(localStorage.getItem(HKEY) || '[]');
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

function writeLocalHistory(items) {
  try {
    localStorage.setItem(HKEY, JSON.stringify(items.slice(0, 12)));
  } catch {
    // localStorage đầy — bỏ qua
  }
}

function thumbFromDataUrl(dataUrl) {
  return new Promise((resolve) => {
    const i = new Image();
    i.onload = () => {
      const s = Math.min(1, 320 / Math.max(i.width, i.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(i.width * s));
      c.height = Math.max(1, Math.round(i.height * s));
      c.getContext('2d').drawImage(i, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', 0.6));
    };
    i.onerror = () => resolve('');
    i.src = dataUrl;
  });
}

async function showHistoryThumb(dataUrl) {
  const thumb = await thumbFromDataUrl(dataUrl);
  if (!thumb) return;
  const items = readLocalHistory();
  items.unshift({ thumb, t: Date.now() });
  writeLocalHistory(items);
  renderHistory();
}

function renderHistory() {
  const items = readLocalHistory();
  if (!items.length) {
    els.historyCard.hidden = true;
    return;
  }
  els.historyCard.hidden = false;
  els.historyStrip.innerHTML = '';
  items.forEach((it) => {
    const img = document.createElement('img');
    img.src = it.thumb;
    img.alt = 'kết quả';
    img.addEventListener('click', () => {
      const i = new Image();
      i.onload = () => {
        const c = els.resultCanvas;
        c.width = i.width;
        c.height = i.height;
        c.getContext('2d').drawImage(i, 0, 0);
        els.resultCard.hidden = false;
        els.resultCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
      i.src = it.thumb;
    });
    els.historyStrip.appendChild(img);
  });
}

/* -------------------------- khởi động -------------------------- */

async function boot() {
  try {
    const res = await fetch('/api/config');
    const cfg = await res.json();
    state.config = cfg;
    const p = cfg.providers[cfg.provider];
    els.footInfo.textContent = 'Provider: ' + (p ? p.label : cfg.provider) +
      (cfg.unlimited ? ' · Không giới hạn lượt' : ' · ' + cfg.dailyLimit + ' lượt/ngày');

    if (cfg.provider === 'demo') {
      els.badgeUnlimited.textContent = 'Chế độ demo';
      els.badgeUnlimited.style.color = '#ffcf5c';
      els.badgeUnlimited.style.borderColor = 'rgba(255,207,92,.35)';
      els.badgeUnlimited.style.background = 'rgba(255,207,92,.12)';
      setStatus('Chưa cấu hình API key — đang chạy demo (ảnh trả lại y nguyên).');
    }
  } catch {
    els.footInfo.textContent = 'Không lấy được cấu hình server';
  }
  renderHistory();
  syncSel();
}

boot();
