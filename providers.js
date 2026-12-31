'use strict';

/**
 * Lớp gọi API thay đồ.
 * Hỗ trợ: gemini (nano-banana), openai (gpt-image-1), replicate, demo (offline).
 * Không có dependency ngoài — dùng fetch/FormData/Blob có sẵn của Node 18+.
 */

const PROVIDERS = {
  gemini: {
    label: 'Google Gemini 2.5 Flash Image',
    env: 'GEMINI_API_KEY',
    model: process.env.GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image'
  },
  openai: {
    label: 'OpenAI gpt-image-1',
    env: 'OPENAI_API_KEY',
    model: process.env.OPENAI_IMAGE_MODEL || 'gpt-image-1'
  },
  replicate: {
    label: 'Replicate google/nano-banana',
    env: 'REPLICATE_API_TOKEN',
    model: process.env.REPLICATE_MODEL || 'google/nano-banana'
  },
  demo: {
    label: 'Demo (không gọi mạng)',
    env: null,
    model: 'demo'
  }
};

function hasKey(envName) {
  return Boolean(envName && process.env[envName]);
}

function detectProvider() {
  const forced = process.env.TRYON_PROVIDER;
  if (forced && PROVIDERS[forced]) return forced;
  for (const id of ['gemini', 'openai', 'replicate']) {
    if (hasKey(PROVIDERS[id].env)) return id;
  }
  return 'demo';
}

function parseDataUrl(dataUrl) {
  const m = /^data:([^;,]+);base64,([\s\S]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('Ảnh không đúng định dạng data URL base64');
  return { mime: m[1], base64: m[2] };
}

function bufFromDataUrl(dataUrl) {
  const p = parseDataUrl(dataUrl);
  return { mime: p.mime, buf: Buffer.from(p.base64, 'base64') };
}

/* ------------------------------- GEMINI ------------------------------- */

async function geminiGenerate({ model, prompt, person, garment }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('Thiếu biến môi trường GEMINI_API_KEY');
  const mdl = model || PROVIDERS.gemini.model;
  const p = parseDataUrl(person);

  const parts = [{ text: prompt }, { inline_data: { mime_type: p.mime, data: p.base64 } }];
  if (garment) {
    const g = parseDataUrl(garment);
    parts.push({ inline_data: { mime_type: g.mime, data: g.base64 } });
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mdl)}:generateContent?key=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'] }
    })
  });

  const raw = await res.text();
  if (!res.ok) throw new Error('Gemini ' + res.status + ': ' + raw.slice(0, 300));

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('Gemini trả dữ liệu không phải JSON: ' + raw.slice(0, 200));
  }

  const cand = data && data.candidates && data.candidates[0];
  const outParts = (cand && cand.content && cand.content.parts) || [];
  const imgPart = outParts.find((x) => x.inlineData || x.inline_data);
  if (!imgPart) throw new Error('Gemini không trả ảnh (thiếu quyền hoặc prompt bị chặn): ' + raw.slice(0, 300));

  const inline = imgPart.inlineData || imgPart.inline_data;
  return {
    dataUrl: `data:${inline.mimeType || inline.mime_type || 'image/png'};base64,${inline.data}`,
    model: mdl
  };
}

/* ------------------------------- OPENAI ------------------------------- */

async function openaiGenerate({ model, prompt, person, garment }) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('Thiếu biến môi trường OPENAI_API_KEY');
  const mdl = model || PROVIDERS.openai.model;

  const fd = new FormData();
  fd.append('model', mdl);
  fd.append('prompt', prompt);
  fd.append('size', 'auto');

  const p = bufFromDataUrl(person);
  fd.append('image[]', new Blob([p.buf], { type: p.mime }), 'person.' + (p.mime.split('/')[1] || 'png'));
  if (garment) {
    const g = bufFromDataUrl(garment);
    fd.append('image[]', new Blob([g.buf], { type: g.mime }), 'garment.' + (g.mime.split('/')[1] || 'png'));
  }

  const res = await fetch('https://api.openai.com/v1/images/edits', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key },
    body: fd
  });

  const raw = await res.text();
  if (!res.ok) throw new Error('OpenAI ' + res.status + ': ' + raw.slice(0, 300));

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('OpenAI trả dữ liệu không phải JSON: ' + raw.slice(0, 200));
  }

  const item = data && data.data && data.data[0];
  if (!item) throw new Error('OpenAI không trả ảnh: ' + raw.slice(0, 300));

  if (item.b64_json) return { dataUrl: 'data:image/png;base64,' + item.b64_json, model: mdl };
  if (item.url) {
    const imgRes = await fetch(item.url);
    const buf = Buffer.from(await imgRes.arrayBuffer());
    const mime = imgRes.headers.get('content-type') || 'image/png';
    return { dataUrl: `data:${mime};base64,${buf.toString('base64')}`, model: mdl };
  }
  throw new Error('OpenAI trả về định dạng lạ');
}

/* ------------------------------ REPLICATE ------------------------------ */

async function replicateGenerate({ model, prompt, person, garment }) {
  const token = process.env.REPLICATE_API_TOKEN;
  if (!token) throw new Error('Thiếu biến môi trường REPLICATE_API_TOKEN');
  const mdl = model || PROVIDERS.replicate.model;

  const input = { prompt };
  input.image_input = [person, garment].filter(Boolean);

  let res = await fetch(`https://api.replicate.com/v1/models/${mdl}/predictions`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      Prefer: 'wait=60'
    },
    body: JSON.stringify({ input })
  });

  let pred = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error('Replicate ' + res.status + ': ' + JSON.stringify(pred).slice(0, 300));

  let guard = 0;
  while (pred.status && ['starting', 'processing'].includes(pred.status) && guard++ < 80) {
    await new Promise((r) => setTimeout(r, 1500));
    const pr = await fetch(pred.urls.get, { headers: { Authorization: 'Bearer ' + token } });
    pred = await pr.json();
  }

  if (pred.status !== 'succeeded') {
    throw new Error('Replicate thất bại: ' + (pred.error || pred.status || 'không rõ'));
  }

  const out = Array.isArray(pred.output) ? pred.output[0] : pred.output;
  if (typeof out !== 'string') throw new Error('Replicate không trả URL ảnh');

  const imgRes = await fetch(out);
  const buf = Buffer.from(await imgRes.arrayBuffer());
  const mime = imgRes.headers.get('content-type') || 'image/jpeg';
  return { dataUrl: `data:${mime};base64,${buf.toString('base64')}`, model: mdl };
}

/* -------------------------------- DEMO -------------------------------- */

function demoGenerate({ person }) {
  // Trả lại nguyên ảnh gốc để test toàn bộ luồng UI/ghép ảnh offline.
  return { dataUrl: person, model: 'demo' };
}

/* ------------------------------- ENTRY -------------------------------- */

async function generate({ provider, model, prompt, person, garment }) {
  const id = provider && PROVIDERS[provider] ? provider : detectProvider();
  const args = { model, prompt, person, garment };

  if (id === 'gemini') return geminiGenerate(args);
  if (id === 'openai') return openaiGenerate(args);
  if (id === 'replicate') return replicateGenerate(args);
  if (id === 'demo') return demoGenerate(args);
  throw new Error('Provider không hỗ trợ: ' + id);
}

module.exports = { generate, detectProvider, PROVIDERS, parseDataUrl, hasKey };
