const RULES = "<h3>怎么玩</h3><p>席主开席，朋友凭邀请码入席；席主开始后本轮玩家固定，顺序按入席先后。每人只看得见紧挨着自己的上一句。开局由第一位玩家选择七言、五言或自由字数。七言时有平仄提示，五言和自由字数不提示平仄。</p><p>每人写满 4 句后结束，展示合诗。</p>";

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
  app.name = load('sg.haoli.name') || load('sg.name') || '';
  renderHome();
}

function renderHome() {
  clearInterval(app.timer);
  $('#app').innerHTML = `
    <section class="card">
      <h1>诗之毫厘</h1>
            <label for="name">雅号</label>
      <input id="name" type="text" maxlength="12" value="${esc(app.name || '')}" placeholder="留一个雅号">
      <div class="row">
        <button class="primary" id="create">开一席</button>
      </div>
      <label for="code">邀请码</label>
      <input id="code" type="text" maxlength="6" placeholder="四位邀请码" value="${esc(new URLSearchParams(location.search).get('room') || '')}">
      <div class="row"><button id="join">入席</button><button class="quiet" id="how">怎么玩</button></div>
      <p class="error" id="error">${esc(app.error)}</p>
    </section>`;
  $('#create').addEventListener('click', createRoom);
  $('#how')?.addEventListener('click', openRules);
  $('#join').addEventListener('click', () => join($('#code').value));
  $('#code').addEventListener('keydown', e => { if (e.key === 'Enter') join($('#code').value); });
}

function readName() {
  const name = ($('#name')?.value || '').trim().replace(/\s+/g, ' ').slice(0, 12);
  if (!name) throw new Error('先留一个雅号。');
  app.name = name;
  store('sg.haoli.name', name);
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
    const name = $('#name') ? readName() : app.name;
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
  if (document.activeElement?.id === 'line') return;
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
            <p>邀请码 <span class="code">${esc(st.code)}</span></p>
      <h2>席间</h2>
      <ul class="players">
        ${st.players.map((p, idx) => `<li><span class="dot"></span>${esc(p.name)}${p.isHost ? ' <span class="tag">席主</span>' : ''}${isHost && !p.isHost ? ` <button class="kick-btn" type="button" data-kick="${p.id}">踢</button>` : ''}${st.orderMode !== 'random' && p.id === app.me && st.players.length > 1 ? ` <button class="order-btn" type="button" data-move="up" ${idx === 0 ? 'disabled' : ''}>向前</button><button class="order-btn" type="button" data-move="down" ${idx === st.players.length - 1 ? 'disabled' : ''}>向后</button>` : ''}</li>`).join('')}
      </ul>
      <p class="status">写诗顺序：${st.orderMode === 'random' ? '随机顺序' : '固定顺序'}</p>
      ${isHost ? `<div class="row"><button class="${st.orderMode === 'fixed' ? 'primary' : ''}" data-order="fixed" type="button">固定顺序模式</button><button class="${st.orderMode === 'random' ? 'primary' : ''}" data-order="random" type="button">随机顺序模式</button></div>` : ''}
      <p class="status">已入席 ${st.players.length} 人${isHost && st.players.length < 2 ? '，还需 ' + (2 - st.players.length) + ' 人' : ''}</p>
      <div class="row">
        ${isHost ? `<button class="primary" id="start" ${st.players.length < 2 ? 'disabled' : ''}>开始游戏</button>` : ''}
        <button class="quiet" id="copy">复制邀请</button><button class="quiet" id="leave">离席</button>
        
      </div>
      <p class="error" id="error">${esc(app.error)}</p>
    </section>`;
  $('#start')?.addEventListener('click', () => act('start'));
  $('#copy')?.addEventListener('click', copyInvite);
}

async function leaveGame() {
  if (!confirm('确定离席吗？')) return;
  try {
    await api('/api/haoli/rooms/' + encodeURIComponent(app.code) + '/leave', {
      method: 'POST',
      body: JSON.stringify({ token: app.token }),
    });
  } catch {}
  clearInterval(app.timer);
  app.code = '';
  app.state = null;
  app.me = null;
  history.replaceState({}, '', '/haoli.html');
  renderHome();
}

async function kickPlayer(playerId) {
  if (app.busy) return;
  app.busy = true;
  try {
    const data = await api('/api/haoli/rooms/' + encodeURIComponent(app.code) + '/kick', {
      method: 'POST',
      body: JSON.stringify({ token: app.token, playerId }),
    });
    app.state = data.state;
    app.error = '';
    render();
  } catch {
    // 踢人时不弹任何提示
  } finally {
    app.busy = false;
  }
}

async function moveOrder(direction) {
  if (app.busy) return;
  app.busy = true;
  try {
    const data = await api('/api/haoli/rooms/' + encodeURIComponent(app.code) + '/move', {
      method: 'POST',
      body: JSON.stringify({ token: app.token, direction }),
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

async function setOrderMode(mode) {
  if (app.busy) return;
  app.busy = true;
  try {
    const data = await api('/api/haoli/rooms/' + encodeURIComponent(app.code) + '/order', {
      method: 'POST',
      body: JSON.stringify({ token: app.token, mode }),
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
      <h1>第 ${st.sentenceNo || Math.floor(st.turn / st.players.length) + 1} 句</h1>
      <p class="status">席间：${st.players.map(p => `${esc(p.name)}${isHost && !p.isHost ? ` <button class="kick-btn" type="button" data-kick="${p.id}">踢</button>` : ''}`).join('、')}</p>
      ${st.isSpectator ? '<p class="status">观战中</p>' : ''}
      ${st.spectators?.length ? `<p class="status">观战：${st.spectators.map(p => `${esc(p.name)}${isHost ? ` <button class="kick-btn" type="button" data-kick="${p.id}">踢</button>` : ''}`).join('、')}</p>` : ''}
      ${st.rhyme ? `<p class="status">韵脚：${esc(st.rhyme)}</p>` : ''}
      ${st.needRhyme ? '<p class="status">此句需要押韵</p>' : ''}
      ${st.pingze ? `<p class="status">平仄：${esc(st.pingze)}</p>` : ''}
      ${st.previousText ? `<label>上一句</label><div class="prev">${esc(st.previousText)}</div>` : ''}
      ${st.modeChoice ? `
        <label>选择每句字数</label>
        <div class="row">
          <button data-mode="seven">七言</button>
          <button data-mode="five">五言</button>
          <button data-mode="free">自由字数</button>
        </div>
      ` : st.waitingForPattern ? '<p class="status">等第一位玩家选择起句平仄。</p>' : (!st.isSpectator && st.isMyTurn) ? `
        <label for="line">你的这一句（${st.lineMode === 'seven' ? '七个字' : st.lineMode === 'five' ? '五个字' : '自由字数'}）</label>
        <input id="line" type="text" maxlength="${st.lineMode === 'seven' ? 7 : st.lineMode === 'five' ? 5 : 12}" placeholder="${st.lineMode === 'seven' ? '七个字' : st.lineMode === 'five' ? '五个字' : '不超过十二个字'}" value="${esc(app.draft)}">
        <div class="row"><button class="primary" id="submit">落笔</button></div>
      ` : `<p class="status">轮到 <b>${esc(current?.name || '')}</b> 写第 ${st.turn + 1} 句。</p>`}
      ${st.patternChoice ? `
        <label>选择起句平仄</label>
        <div class="row">
          <button data-pattern="A">2仄4平6仄</button>
          <button data-pattern="B">2平4仄6平</button>
        </div>
      ` : ''}
      <p class="error" id="error">${esc(app.error)}</p>
      ${st.isSpectator && st.chain?.length ? `<h2>诗句</h2><ul class="poem">${st.chain.map(item => `<li><b>${esc(item.name)}</b>：${esc(item.text)}</li>`).join('')}</ul>` : ''}
      ${mine.length ? `<h2>你写过的句子</h2><ul class="poem">${mine.map(text => `<li>${esc(text)}</li>`).join('')}</ul>` : ''}
      <div class="row">
        <button class="quiet" id="copy">复制邀请</button><button class="quiet" id="leave">离席</button>
        ${isHost ? `<button class="quiet" id="end">结束游戏</button>` : ''}
      </div>
    </section>`;
  $('#app').querySelectorAll('[data-mode]').forEach(btn => {
    btn.addEventListener('click', () => act('mode', { mode: btn.dataset.mode }));
  });
  $('#app').querySelectorAll('[data-pattern]').forEach(btn => {
    btn.addEventListener('click', () => act('pattern', { pattern: btn.dataset.pattern }));
  });
  $('#submit')?.addEventListener('click', submitLine);
  $('#line')?.addEventListener('keydown', e => { if (e.key === 'Enter') submitLine(); });
  $('#line')?.addEventListener('input', e => { app.draft = e.target.value; });
  $('#copy')?.addEventListener('click', copyInvite);
  $('#end')?.addEventListener('click', () => {
    if (confirm('现在就结束本局吗？')) act('end');
  });
  if (st.isMyTurn && !st.isSpectator && !st.patternChoice) setTimeout(() => $('#line')?.focus({ preventScroll: true }), 60);
}

function submitLine() {
  const value = ($('#line')?.value || '').trim();
  if (!value) {
    app.error = '先写一句。';
    render();
    return;
  }
  act('write', { text: value });
  app.draft = '';
}

function renderDone(st) {
  const isHost = st.hostId === app.me;
  $('#app').innerHTML = `
    <section class="card">
      <h1>合诗已成</h1>
      <p class="status">席间：${st.players.map(p => `${esc(p.name)}${isHost && !p.isHost ? ` <button class="kick-btn" type="button" data-kick="${p.id}">踢</button>` : ''}`).join('、')}</p>
            <ul class="poem">
        ${st.chain.map(item => `<li><b>${esc(item.name)}</b>：${esc(item.text)}</li>`).join('')}
      </ul>
      <div class="row">
        ${isHost ? `<button class="primary" id="again">再来一局</button>` : ''}
        <button id="save">保存图片</button>
        <button class="quiet" id="copy">复制邀请</button><button class="quiet" id="leave">离席</button>
      </div>
    </section>`;
  $('#again')?.addEventListener('click', () => act('start'));
  $('#save')?.addEventListener('click', saveImage);
  $('#copy')?.addEventListener('click', copyInvite);
}

function saveImage() {
  const st = app.state;
  const lines = st.chain.map(item => `${item.name}：${item.text}`);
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
  ctx.fillText('诗之毫厘', PAD, 56);
  let y = 132;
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

function openRules() {
  const mask = document.createElement('div');
  mask.className = 'rules-mask';
  mask.innerHTML = '<div class="rules-box" role="dialog" aria-modal="true">' + RULES +
    '<div class="rules-close"><button class="primary" type="button">知道了</button></div></div>';
  mask.addEventListener('click', event => {
    if (event.target === mask || event.target.closest('.rules-close')) mask.remove();
  });
  document.body.appendChild(mask);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && app.code) refresh();
});

document.addEventListener('click', event => {
  if (event.target?.id === 'leave') leaveGame();
  const kickBtn = event.target?.closest?.('[data-kick]');
  if (kickBtn) kickPlayer(kickBtn.dataset.kick);
  const moveBtn = event.target?.closest?.('[data-move]');
  if (moveBtn) moveOrder(moveBtn.dataset.move);
  const orderBtn = event.target?.closest?.('[data-order]');
  if (orderBtn) setOrderMode(orderBtn.dataset.order);
});

boot();
