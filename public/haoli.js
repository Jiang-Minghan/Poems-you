const app = {
  token: '',
  name: '',
  code: '',
  state: null,
  me: null,
  timer: null,
  error: '',
  busy: false,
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

function store(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

function load(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: options.body ? { 'content-type': 'application/json' } : {},
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message || '请求失败');
  return data;
}

function boot() {
  app.token = load('sg.haoli.token') || newToken();
  store('sg.haoli.token', app.token);
  app.name = load('sg.name') || '';
  const params = new URLSearchParams(location.search);
  const code = (params.get('room') || '').toUpperCase();
  if (code) join(code);
  else renderHome();
}

function renderHome() {
  clearInterval(app.timer);
  $('#app').innerHTML = `
    <section class="card">
      <h1>诗之毫厘</h1>
      <p class="lede">一人一句，只看得见紧挨着自己的那一句。每人写满三句，合成一首共同的诗。</p>
      <label for="name">雅号</label>
      <input id="name" type="text" maxlength="12" value="${esc(app.name || '')}" placeholder="留一个雅号">
      <div class="row">
        <button class="primary" id="create">开一席</button>
      </div>
      <label for="code">邀请码</label>
      <input id="code" type="text" maxlength="6" placeholder="四位邀请码">
      <div class="row">
        <button id="join">入席</button>
      </div>
      <p class="error" id="error">${esc(app.error)}</p>
      <p class="hint">规则：每人每句不超过 12 个字；逗号可以，句号、问号这类收句符号不行。</p>
    </section>`;
  $('#create').addEventListener('click', createRoom);
  $('#join').addEventListener('click', () => join($('#code').value));
  $('#code').addEventListener('keydown', e => { if (e.key === 'Enter') join($('#code').value); });
}

function readName() {
  const name = ($('#name')?.value || '').trim().replace(/\s+/g, ' ').slice(0, 12);
  if (!name) throw new Error('先留一个雅号。');
  app.name = name;
  store('sg.name', name);
  return name;
}

async function createRoom() {
  try {
    const name = readName();
    const data = await api('/api/haoli/rooms', {
      method: 'POST',
      body: JSON.stringify({ name, token: app.token }),
    });
    enter(data, data.state.code);
  } catch (err) {
    app.error = err.message;
    renderHome();
  }
}

async function join(code) {
  try {
    if (!code) throw new Error('先填邀请码。');
    if (!$('#name') && !app.name) {
      renderHome();
      throw new Error('先留一个雅号。');
    }
    const name = app.name || readName();
    const data = await api(`/api/haoli/rooms/${encodeURIComponent(code.toUpperCase())}/join`, {
      method: 'POST',
      body: JSON.stringify({ name, token: app.token }),
    });
    enter(data, data.state.code);
  } catch (err) {
    app.error = err.message;
    if (app.code) toastError(err.message);
    else renderHome();
  }
}

function toastError(message) {
  const el = $('#error');
  if (el) el.textContent = message;
}

function enter(data, code) {
  app.me = data.you.id;
  app.code = code;
  app.state = data.state;
  history.replaceState({}, '', `/?room=${encodeURIComponent(code)}`);
  render();
  clearInterval(app.timer);
  app.timer = setInterval(refresh, 2000);
}

async function refresh() {
  if (!app.code) return;
  try {
    const data = await api(`/api/haoli/rooms/${encodeURIComponent(app.code)}?token=${encodeURIComponent(app.token)}`);
    app.state = data.state;
    render();
  } catch (err) {
    if (/不在了|不在这一席/.test(err.message)) {
      clearInterval(app.timer);
      app.code = '';
      renderHome();
    }
  }
}

async function act(action, body = {}) {
  if (app.busy) return;
  app.busy = true;
  try {
    const data = await api(`/api/haoli/rooms/${encodeURIComponent(app.code)}/${action}`, {
      method: 'POST',
      body: JSON.stringify({ token: app.token, ...body }),
    });
    app.state = data.state;
    app.error = '';
    render();
  } catch (err) {
    app.error = err.message;
    render();
  } finally {
    app.busy = false;
  }
}

function render() {
  const st = app.state;
  if (!st) return;
  if (st.phase === 'lobby') return renderLobby(st);
  if (st.phase === 'writing') return renderWriting(st);
  return renderDone(st);
}

function renderLobby(st) {
  const isHost = st.hostId === app.me;
  $('#app').innerHTML = `
    <section class="card">
      <h1>诗之毫厘</h1>
      <p class="lede">把邀请码递给朋友。人齐后由席主开局。</p>
      <p>邀请码 <span class="code">${esc(st.code)}</span></p>
      <h2>席间</h2>
      <ul class="players">
        ${st.players.map(p => `<li><span class="dot"></span>${esc(p.name)}${p.isHost ? ' <span class="tag">席主</span>' : ''}</li>`).join('')}
      </ul>
      <div class="row">
        ${isHost ? `<button class="primary" id="start" ${st.players.length < 2 ? 'disabled' : ''}>开始游戏</button>` : ''}
        <button class="quiet" id="copy">复制邀请</button>
      </div>
      <p class="error" id="error">${esc(app.error)}</p>
      <p class="hint">至少两人。开局后本轮玩家不再变化，顺序按入席先后。</p>
    </section>`;
  $('#start')?.addEventListener('click', () => act('start'));
  $('#copy')?.addEventListener('click', copyInvite);
}

function copyInvite() {
  const link = `${location.origin}/haoli.html?room=${encodeURIComponent(app.code)}`;
  navigator.clipboard?.writeText(`来玩「诗之毫厘」：邀请码 ${app.code}\n${link}`)
    .then(() => { app.error = '邀请已复制。'; render(); })
    .catch(() => { app.error = `邀请码：${app.code}`; render(); });
}

function renderWriting(st) {
  const isHost = st.hostId === app.me;
  const me = st.players.find(p => p.id === app.me);
  const current = st.players.find(p => p.id === st.currentPlayerId);
  const mine = st.mySentences || [];
  $('#app').innerHTML = `
    <section class="card">
      <h1>第 ${Math.floor(st.turn / st.players.length) + 1} 句</h1>
      <p class="lede">${st.isFirst ? '主题由你起笔，只有你看得到。' : '只看得见紧挨着你的那一句。'}</p>
      ${st.theme ? `<div class="theme">${esc(st.theme)}</div>` : ''}
      ${st.previousText ? `<label>上一句</label><div class="prev">${esc(st.previousText)}</div>` : ''}
      ${st.isMyTurn ? `
        <label for="line">你的这一句</label>
        <input id="line" type="text" maxlength="24" placeholder="不超过 12 个字，可以有一个逗号">
        <div class="row"><button class="primary" id="submit">落笔</button></div>
        <p class="hint">句号、问号等收句符号会被拒绝；英文逗号和顿号会换成中文逗号。</p>
      ` : `<p class="status">轮到 <b>${esc(current?.name || '')}</b> 写第 ${st.turn + 1} 句。</p>`}
      <p class="error" id="error">${esc(app.error)}</p>
      ${mine.length ? `<h2>你写过的句子</h2><ul class="poem">${mine.map(text => `<li>${esc(text)}</li>`).join('')}</ul>` : ''}
      <div class="row">
        <button class="quiet" id="copy">复制邀请</button>
        ${isHost ? `<button class="quiet" id="end">结束游戏</button>` : ''}
      </div>
    </section>`;
  $('#submit')?.addEventListener('click', submitLine);
  $('#line')?.addEventListener('keydown', e => { if (e.key === 'Enter') submitLine(); });
  $('#copy')?.addEventListener('click', copyInvite);
  $('#end')?.addEventListener('click', () => {
    if (confirm('现在就结束本局吗？')) act('end');
  });
  if (st.isMyTurn) setTimeout(() => $('#line')?.focus({ preventScroll: true }), 60);
}

function submitLine() {
  const value = ($('#line')?.value || '').trim();
  if (!value) {
    app.error = '先写一句。';
    render();
    return;
  }
  act('write', { text: value });
}

function renderDone(st) {
  const isHost = st.hostId === app.me;
  $('#app').innerHTML = `
    <section class="card">
      <h1>合诗已成</h1>
      <p class="lede">主题：<b>${esc(st.theme || '')}</b></p>
      <ul class="poem">
        ${st.sentences.map(entry => entry.sentences.map(text => `<li><b>${esc(entry.name)}</b>：${esc(text)}</li>`).join('')).join('')}
      </ul>
      <div class="row">
        ${isHost ? `<button class="primary" id="again">再来一局</button>` : ''}
        <button id="save">保存图片</button>
        <button class="quiet" id="copy">复制邀请</button>
      </div>
      <p class="hint">席主已顺延给下一位：${esc(st.hostName)}。</p>
    </section>`;
  $('#again')?.addEventListener('click', () => act('start'));
  $('#save')?.addEventListener('click', saveImage);
  $('#copy')?.addEventListener('click', copyInvite);
}

function saveImage() {
  const st = app.state;
  const lines = [];
  for (const entry of st.sentences) {
    for (const text of entry.sentences) lines.push(`${entry.name}：${text}`);
  }
  const W = 900;
  const PAD = 56;
  const lineH = 40;
  const H = 230 + lines.length * lineH + 70;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f5ece7';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#8a5b50';
  ctx.fillRect(0, 0, W, 10);
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#3b2c27';
  ctx.font = '600 42px "Noto Serif SC", "Songti SC", serif';
  ctx.fillText('诗之毫厘 · 合诗', PAD, 56);
  ctx.fillStyle = '#6a5d58';
  ctx.font = '22px system-ui, "PingFang SC", sans-serif';
  ctx.fillText(`主题：${st.theme || ''} · ${st.players.length} 人 · 每人三句`, PAD, 118);
  let y = 176;
  ctx.font = '24px "Noto Serif SC", "Songti SC", serif';
  for (const line of lines) {
    const idx = line.indexOf('：');
    ctx.fillStyle = '#8a5b50';
    ctx.fillText(line.slice(0, idx + 1), PAD, y);
    const prefixWidth = ctx.measureText(line.slice(0, idx + 1)).width;
    ctx.fillStyle = '#3b2c27';
    ctx.fillText(line.slice(idx + 1), PAD + prefixWidth, y);
    y += lineH;
  }
  ctx.fillStyle = '#6a5d58';
  ctx.font = '16px system-ui, sans-serif';
  ctx.fillText('诗光与你 · 同席成诗', PAD, H - 44);
  canvas.toBlob(blob => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `诗之毫厘-${st.code}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
  }, 'image/png');
}

boot();
