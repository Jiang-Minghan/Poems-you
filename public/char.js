const app = {
  token: '',
  name: '',
  code: '',
  state: null,
  me: null,
  timer: null,
  error: '',
  busy: false,
  draft: '',
  cfg: null,
};

const $ = sel => document.querySelector(sel);

function esc(value) {
  return String(value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

function newToken() {
  return crypto.randomUUID().replace(/-/g, '');
}

function store(key, value) { try { localStorage.setItem(key, value); } catch {} }
function load(key) { try { return localStorage.getItem(key); } catch { return null; } }

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: options.body ? { 'content-type': 'application/json' } : {},
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message || '请求失败');
  return data;
}

async function initConfig() {
  const res = await fetch('/char-config.json');
  app.cfg = await res.json();
}

const images = new Map();
function loadImage(src) {
  if (!images.has(src)) {
    images.set(src, new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    }));
  }
  return images.get(src);
}

async function ensureFonts() {
  try {
    await Promise.all([
      document.fonts.load('40px HuiwenMincho'),
      document.fonts.load('40px MaoKeHeavy'),
    ]);
    await document.fonts.ready;
  } catch {}
}

function paletteByName(name) {
  return app.cfg.palettes.find(p => p.name === name) || app.cfg.palettes[0];
}

function wrapText(ctx, text, width) {
  const chars = [...text];
  const lines = [];
  let line = '';
  const closing = '，。！？；：、）》”』…';
  for (const ch of chars) {
    if (line && ctx.measureText(line + ch).width > width) {
      if (closing.includes(ch)) {
        lines.push(line + ch);
        line = '';
        continue;
      }
      lines.push(line);
      line = ch;
    } else {
      line += ch;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function drawEntry(ctx, box, entry, palette) {
  const c = app.cfg;
  const body = c.body;
  let size = body.minSize;
  let lines = [];
  let lineHeight = 0;
  let nameSize = 0;
  try {
    for (let s = body.maxSize; s >= body.minSize; s -= 2) {
      ctx.font = `${s}px HuiwenMincho`;
      const content = wrapText(ctx, entry.text, box.w);
      const lh = Math.round(s * body.lineHeight);
      const total = (1 + content.length) * lh;
      const lastLen = content.length ? [...content[content.length - 1]].length : 0;
      const orphan = content.length > 1 && lastLen <= 2 && s > body.minSize;
      if (total > box.h || orphan) continue;
      size = s;
      lines = content;
      lineHeight = lh;
      nameSize = Math.round(s * 0.92);
      throw { done: true };
    }
  } catch (e) {
    if (!e || !e.done) throw e;
  }
  if (!lines.length) {
    // 最小字号兜底
    size = body.minSize;
    ctx.font = `${size}px HuiwenMincho`;
    lines = wrapText(ctx, entry.text, box.w);
    lineHeight = Math.round(size * body.lineHeight);
    nameSize = Math.round(size * 0.92);
  }
  const total = (1 + lines.length) * lineHeight;
  const top = box.y + Math.max(0, Math.round((box.h - total) / 2));
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  let y = top;
  ctx.fillStyle = palette.accent;
  ctx.font = `${nameSize}px HuiwenMincho`;
  ctx.fillText(`${entry.name}：`, box.x, y);
  y += lineHeight;
  ctx.fillStyle = palette.ink;
  ctx.font = `${size}px HuiwenMincho`;
  for (const line of lines) {
    ctx.fillText(line, box.x, y);
    y += lineHeight;
  }
  return lines.length;
}

async function drawBoard(canvas, { theme, palette, entries, scale = 1 }) {
  await initReady();
  const c = app.cfg;
  canvas.width = Math.round(c.width * scale);
  canvas.height = Math.round(c.height * scale);
  const ctx = canvas.getContext('2d');
  if (scale !== 1) ctx.scale(scale, scale);
  const img = await loadImage('/char-templates/' + palette.file);
  ctx.drawImage(img, 0, 0, c.width, c.height);

  // 与好友共写一个字：
  const label = c.label;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = palette.label;
  ctx.font = `${label.size}px HuiwenMincho`;
  ctx.fillText(label.text, label.x, label.y);

  // 主题字：大，压住上下宣纸框
  ctx.textAlign = 'center';
  ctx.fillStyle = palette.theme;
  ctx.font = `${c.char.size}px MaoKeHeavy`;
  ctx.fillText(theme, c.char.x, c.char.y);

  drawEntry(ctx, c.upper, entries[0] || { name: '', text: '' }, palette);
  drawEntry(ctx, c.lower, entries[1] || { name: '', text: '' }, palette);
}

let readyPromise = null;
function initReady() {
  if (!readyPromise) {
    readyPromise = (async () => {
      if (!app.cfg) await initConfig();
      await ensureFonts();
    })();
  }
  return readyPromise;
}

function boot() {
  app.token = load('sg.char.token') || newToken();
  store('sg.char.token', app.token);
  app.name = load('sg.char.name') || load('sg.name') || '';
  initReady().then(() => renderHome()).catch(() => renderHome());
}

function renderHome() {
  clearInterval(app.timer);
  const params = new URLSearchParams(location.search);
  $('#app').innerHTML = `
    <section class="card">
      <h1>诗联双壁</h1>
      <label for="name">雅号</label>
      <input id="name" type="text" maxlength="12" value="${esc(app.name || '')}" placeholder="留一个雅号">
      <div class="row"><button class="primary" id="create">开一席</button><button class="quiet" id="how">怎么玩</button></div>
      <label for="code">邀请码</label>
      <input id="code" type="text" maxlength="6" placeholder="四位邀请码" value="${esc(params.get('room') || '')}">
      <div class="row"><button id="join">入席</button></div>
      <p class="error" id="error">${esc(app.error)}</p>
    </section>`;
  $('#create').addEventListener('click', createRoom);
  $('#how')?.addEventListener('click', openRules);
  $('#join').addEventListener('click', () => joinRoom($('#code').value));
  $('#code').addEventListener('keydown', e => { if (e.key === 'Enter') joinRoom($('#code').value); });
}

function openRules() {
  const mask = document.createElement('div');
  mask.className = 'rules-mask';
  mask.innerHTML = `<div class="rules-box" role="dialog" aria-modal="true">
    <h3>怎么玩</h3>
    <p>两人共看一个字，各写一段，写好之后合成一张图。</p>
    <p>席主在开局前可以随机换字，也可以自己指定一个汉字；配色可在十二种方案里选。</p>
    <p>正文最多 ${app.cfg?.maxChars || 160} 个字，不能手动换行。</p>
    <div class="rules-close"><button class="primary" type="button">知道了</button></div>
  </div>`;
  mask.addEventListener('click', event => {
    if (event.target === mask || event.target.closest('.rules-close')) mask.remove();
  });
  document.body.appendChild(mask);
}

function readName() {
  const name = ($('#name')?.value || '').trim().replace(/\s+/g, ' ').slice(0, 12);
  if (!name) throw new Error('先留一个雅号。');
  app.name = name;
  store('sg.char.name', name);
  store('sg.name', name);
  return name;
}

async function createRoom() {
  try {
    const name = readName();
    const data = await api('/api/char/rooms', { method: 'POST', body: JSON.stringify({ name, token: app.token }) });
    enter(data);
  } catch (err) {
    app.error = err.message;
    renderHome();
  }
}

async function joinRoom(code) {
  try {
    if (!code) throw new Error('先填邀请码。');
    const name = ($('#name') ? readName() : app.name);
    if (!name) { renderHome(); throw new Error('先留一个雅号。'); }
    const data = await api(`/api/char/rooms/${encodeURIComponent(code.toUpperCase())}/join`, {
      method: 'POST',
      body: JSON.stringify({ name, token: app.token }),
    });
    enter(data);
  } catch (err) {
    app.error = err.message;
    if (app.code) render(); else renderHome();
  }
}

function enter(data) {
  app.me = data.you.id;
  app.code = data.state.code;
  app.state = data.state;
  app.error = '';
  app.sig = stateSignature(app.state);
  history.replaceState({}, '', `/?room=${encodeURIComponent(app.code)}`);
  render();
  clearInterval(app.timer);
  app.timer = setInterval(refresh, 2000);
}

async function refresh() {
  if (!app.code) return;
  if (document.activeElement?.id === 'content' || document.activeElement?.id === 'theme-input') return;
  if (document.activeElement?.tagName === 'SELECT') return;
  try {
    const data = await api(`/api/char/rooms/${encodeURIComponent(app.code)}?token=${encodeURIComponent(app.token)}`);
    app.state = data.state;
    const sig = stateSignature(app.state);
    if (sig === app.sig) return;
    app.sig = sig;
    render();
  } catch (err) {
    if (/不在了|不在这一席/.test(err.message)) {
      clearInterval(app.timer);
      app.code = '';
      app.state = null;
      renderHome();
    }
  }
}

async function act(action, body = {}) {
  if (app.busy) return;
  app.busy = true;
  try {
    const data = await api(`/api/char/rooms/${encodeURIComponent(app.code)}/${action}`, {
      method: 'POST',
      body: JSON.stringify({ token: app.token, ...body }),
    });
    app.state = data.state;
    app.error = '';
    if (action === 'theme') {
      app.sig = stateSignature(app.state);
      const el = $('#theme-show');
      if (el) el.textContent = app.state.theme;
      return;
    }
    app.sig = stateSignature(app.state);
    render();
  } catch (err) {
    app.error = err.message;
    render();
  } finally {
    app.busy = false;
  }
}

function stateSignature(st) {
  if (st.phase === 'lobby') {
    return JSON.stringify([st.phase, st.code, st.palette, st.theme, st.hostId, st.isHost,
      st.players.map(p => [p.id, p.name, p.isHost])]);
  }
  if (st.phase === 'writing') {
    return JSON.stringify([st.phase, st.code, st.theme, st.palette,
      st.players.map(p => [p.id, p.hasWritten]), st.hasWritten, st.waitingFor, st.maxChars]);
  }
  return JSON.stringify([st.phase, st.code, st.theme, st.palette, st.entries]);
}

function render() {
  const st = app.state;
  if (!st) return;
  if (st.phase === 'lobby') return renderLobby(st);
  if (st.phase === 'writing') return renderWriting(st);
  if (st.phase === 'ended') return renderEnded(st);
  return renderDone(st);
}

let previewKey = '';

function renderLobby(st) {
  const isHost = st.isHost;
  const canStart = st.players.length === 2;
  $('#app').innerHTML = `
    <section class="card">
      <h1>诗联双壁</h1>
      <p>邀请码 <span class="code">${esc(st.code)}</span></p>
      <h2>席间</h2>
      <ul class="players">
        ${st.players.map(p => `<li><span>${esc(p.name)}</span>${p.isHost ? '<span class="tag">席主</span>' : ''}</li>`).join('')}
      </ul>
      <div class="row">
        ${isHost ? `<button class="primary" id="start" ${canStart ? '' : 'disabled'}>开始游戏</button>` : ''}
        <button class="quiet" id="copy">复制链接</button>
        ${isHost ? '<button class="quiet" id="end">结束游戏</button>' : '<button class="quiet" id="leave">离席</button>'}
      </div>
      <p class="status">${st.players.length < 2 ? '还需一位朋友入席。' : '两位已经到齐。'}</p>

      <h2>主题字</h2>
      <p class="status">本轮由 ${esc(st.chooserName || '')} 选主题字与配色。</p>
      <div class="theme-show" id="theme-show">${esc(st.theme)}</div>
      ${st.isChooser ? `
        <div class="row">
          <button id="reroll">换一个</button>
          <input id="theme-input" type="text" maxlength="1" placeholder="指定一个字" style="width:110px;height:42px;padding:0 10px;border:1px solid var(--line);border-radius:9px;font-size:16px">
          <button id="use-theme">指定</button>
        </div>
      ` : ''}

      <h2>配色</h2>
      ${st.isChooser ? `
        <select id="palette">
          ${app.cfg.palettes.map(p => `<option value="${esc(p.name)}" ${p.name === st.palette ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
        </select>
      ` : `<p>${esc(st.palette)}</p>`}

      <h2>效果预览</h2>
      <canvas class="preview" id="preview"></canvas>
      <p class="error" id="error">${esc(app.error)}</p>
      <p class="hint">每人正文最多 ${st.maxChars} 个字，不能手动换行。</p>
    </section>`;

  $('#start')?.addEventListener('click', () => act('start'));
  $('#copy')?.addEventListener('click', copyLink);
  $('#end')?.addEventListener('click', endGame);
  $('#leave')?.addEventListener('click', leaveLobby);
  $('#reroll')?.addEventListener('click', () => act('theme', { mode: 'random' }));
  $('#use-theme')?.addEventListener('click', () => {
    const ch = ($('#theme-input')?.value || '').trim();
    if (!ch) { app.error = '先填一个汉字。'; render(); return; }
    act('theme', { mode: 'set', char: ch });
  });
  $('#palette')?.addEventListener('change', event => act('palette', { palette: event.target.value }));

  const canvas = $('#preview');
  const key = `${st.palette}|${app.cfg.maxChars}`;
  if (canvas && (key !== previewKey || !canvas.dataset.painted)) {
    previewKey = key;
    const target = canvas;
    drawBoard(target, {
      theme: app.cfg.sample.theme,
      palette: paletteByName(st.palette),
      entries: app.cfg.sample.players,
      scale: 0.5,
    }).then(() => { target.dataset.painted = '1'; }).catch(() => {});
  }
}

function copyLink() {
  const link = `${location.origin}/char.html?room=${encodeURIComponent(app.code)}`;
  navigator.clipboard?.writeText(`来玩「诗联双壁」：邀请码 ${app.code}\n${link}`)
    .then(() => { app.error = '链接已复制。'; render(); })
    .catch(() => { app.error = `邀请码：${app.code}`; render(); });
}

async function leaveLobby() {
  try {
    await api(`/api/char/rooms/${encodeURIComponent(app.code)}/leave`, {
      method: 'POST',
      body: JSON.stringify({ token: app.token }),
    });
  } catch {}
  clearInterval(app.timer);
  app.code = '';
  app.state = null;
  app.me = null;
  history.replaceState({}, '', '/char.html');
  renderHome();
}

function renderWriting(st) {
  const has = st.hasWritten;
  $('#app').innerHTML = `
    <section class="card">
      <h1>诗联双壁</h1>
      <p>与好友共写一个字：</p>
      <div class="theme-show">${esc(st.theme)}</div>
      <p class="status">席间：${st.players.map(p => `${p.name}${p.hasWritten ? '（已写好）' : ''}`).join('、')}</p>
      ${has ? `<p class="status">你已写好${st.waitingFor.length ? `，等 ${esc(st.waitingFor.join('、'))}` : ''}。</p>` : `
        <label for="content">你写的内容</label>
        <textarea id="content" maxlength="${st.maxChars}" placeholder="正文最多 ${st.maxChars} 个字">${esc(app.draft)}</textarea>
        <div class="counter" id="counter"></div>
        <div class="row"><button class="primary" id="submit">写好</button></div>
      `}
      <p class="error" id="error">${esc(app.error)}</p>
      <div class="row">
        <button class="quiet" id="copy">复制链接</button>
      </div>
    </section>`;

  const input = $('#content');
  if (input) {
    const update = () => {
      const cleaned = input.value.replace(/[\r\n]+/g, '');
      if (cleaned !== input.value) input.value = cleaned;
      app.draft = cleaned;
      $('#counter').textContent = `${[...cleaned].length} / ${st.maxChars}`;
    };
    input.addEventListener('input', update);
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitContent();
      }
    });
    update();
    setTimeout(() => input.focus({ preventScroll: true }), 60);
  }
  $('#submit')?.addEventListener('click', submitContent);
  $('#copy')?.addEventListener('click', copyLink);
}

function submitContent() {
  const value = ($('#content')?.value || '').replace(/[\r\n]+/g, '').trim();
  if (!value) {
    app.error = '写点什么吧。';
    render();
    return;
  }
  act('write', { text: value });
  app.draft = '';
}

function renderDone(st) {
  $('#app').innerHTML = `
    <section class="card">
      <h1>写成了</h1>
      <p>与好友共写一个字：</p>
      <div class="theme-show">${esc(st.theme)}</div>
      <canvas class="preview" id="result"></canvas>
      <div class="row">
        <button class="primary" id="save">保存图片</button>
        ${st.isHost ? '<button id="next">下一局</button><button class="quiet" id="end">结束游戏</button>' : ''}
        <button class="quiet" id="copy">复制链接</button>
      </div>
      <p class="status">${st.isHost ? '可以开下一局，或结束游戏。' : '等席主开下一局或结束游戏。'}</p>
      <p class="error" id="error">${esc(app.error)}</p>
    </section>`;
  $('#save')?.addEventListener('click', saveImage);
  $('#next')?.addEventListener('click', () => act('next'));
  $('#end')?.addEventListener('click', endGame);
  $('#copy')?.addEventListener('click', copyLink);
  drawBoard($('#result'), {
    theme: st.theme,
    palette: paletteByName(st.palette),
    entries: st.entries,
  }).catch(err => { app.error = err.message || '图片生成失败'; render(); });
}

function endGame() {
  if (confirm('结束游戏吗？')) act('end');
}

function renderEnded(st) {
  const hasImage = Array.isArray(st.entries) && st.entries.length > 0;
  $('#app').innerHTML = `
    <section class="card">
      <h1>诗联双壁</h1>
      <p class="status">游戏已结束。</p>
      ${hasImage ? `
        <p>与好友共写一个字：</p>
        <div class="theme-show">${esc(st.theme)}</div>
        <canvas class="preview" id="result"></canvas>
      ` : ''}
      <div class="row">
        ${hasImage ? '<button class="primary" id="save">保存图片</button>' : ''}
        <button class="quiet" id="copy">复制链接</button>
      </div>
      <p class="error" id="error">${esc(app.error)}</p>
    </section>`;
  $('#save')?.addEventListener('click', saveImage);
  $('#copy')?.addEventListener('click', copyLink);
  if (hasImage) {
    drawBoard($('#result'), {
      theme: st.theme,
      palette: paletteByName(st.palette),
      entries: st.entries,
    }).catch(err => { app.error = err.message || '图片生成失败'; render(); });
  }
}

function saveImage() {
  const canvas = $('#result');
  if (!canvas) return;
  canvas.toBlob(blob => {
    if (!blob) { app.error = '图片生成失败。'; render(); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `诗联双壁-${app.state.theme}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
  }, 'image/png');
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && app.code) refresh();
});

document.addEventListener('click', event => {
  if (event.target?.id === 'leave') leaveLobby();
});

boot();
