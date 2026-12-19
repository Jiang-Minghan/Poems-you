const RULES = "<h3>怎么玩</h3><p>至少三人。席主开始后本轮玩家固定；系统从同一组题材里抽两种，一人拿到与大家不同的那一种。</p><p>每轮每人写一句，共 4 轮；每轮写完大家互相可见。每句不超过 12 个字，可以用逗号。</p><p>每写完一句全员投票：投出卧底则卧底 0、其余 +2；投出平民则卧底 +5、其余 0；平票则继续下一句，第四句仍平票则卧底 +5、其余 0。卧底票数唯一最高：卧底 0 分，其余 +3；卧底并列最高：卧底与并列者 0 分，其余 +2；卧底不是最高：卧底 +5，票数高于卧底者 0 分，其余 +1。</p><p>一局结束自动开下一局，分数累计；席主随时可结束并查看复盘。</p>";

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
  app.token = load('sg.maifu.token') || newToken();
  store('sg.maifu.token', app.token);
  app.name = load('sg.maifu.name') || load('sg.name') || '';
  renderHome();
}

function renderHome() {
  clearInterval(app.timer);
  $('#app').innerHTML = `
    <section class="card">
      <h1>诗面埋伏</h1>
            <label for="name">雅号</label>
      <input id="name" type="text" maxlength="12" value="${esc(app.name || '')}" placeholder="留一个雅号">
      <div class="row"><button class="primary" id="create">开一席</button></div>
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
  store('sg.maifu.name', name);
  store('sg.name', name);
  return name;
}

async function createRoom() {
  try {
    const name = readName();
    const data = await api('/api/maifu/rooms', {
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
    const data = await api(`/api/maifu/rooms/${encodeURIComponent(code.toUpperCase())}/join`, {
      method: 'POST',
      body: JSON.stringify({ name, token: app.token }),
    });
    enter(data, data.state.code);
  } catch (err) {
    app.error = err.message;
    if (app.code) render();
    else renderHome();
  }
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
    const data = await api(`/api/maifu/rooms/${encodeURIComponent(app.code)}?token=${encodeURIComponent(app.token)}`);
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
    const data = await api(`/api/maifu/rooms/${encodeURIComponent(app.code)}/${action}`, {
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
  if (st.phase === 'voting') return renderVoting(st);
  if (st.phase === 'done') return renderDone(st);
  return renderWriting(st);
}

function playerSentences(st) {
  return st.players.map(p => `
    <li>
      <b>${esc(p.name)}</b>${p.theme ? ` · ${esc(p.theme)}` : ''}
      <ol class="lines">${p.sentences.map(text => `<li>${esc(text)}</li>`).join('')}</ol>
    </li>`).join('');
}

function renderLobby(st) {
  const isHost = st.hostId === app.me;
  $('#app').innerHTML = `
    <section class="card">
      <h1>诗面埋伏</h1>
            <p>邀请码 <span class="code">${esc(st.code)}</span></p>
      <h2>席间</h2>
      <ul class="players">
        ${st.players.map(p => `<li><span>${esc(p.name)}</span>${p.isHost ? '<span class="tag">席主</span>' : ''}<span class="score">${p.score || 0} 分</span></li>`).join('')}
      </ul>
      <p class="status">已入席 ${st.players.length} 人${isHost && st.players.length < 3 ? '，还需 ' + (3 - st.players.length) + ' 人' : ''}</p>
      <div class="row">
        ${isHost ? `<button class="primary" id="start" ${st.players.length < 3 ? 'disabled' : ''}>开始游戏</button>` : ''}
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
    await api('/api/maifu/rooms/' + encodeURIComponent(app.code) + '/leave', {
      method: 'POST',
      body: JSON.stringify({ token: app.token }),
    });
  } catch {}
  clearInterval(app.timer);
  app.code = '';
  app.state = null;
  app.me = null;
  history.replaceState({}, '', '/maifu.html');
  renderHome();
}

function copyInvite() {
  const link = `${location.origin}/maifu.html?room=${encodeURIComponent(app.code)}`;
  navigator.clipboard?.writeText(`来玩「诗面埋伏」：邀请码 ${app.code}\n${link}`)
    .then(() => { app.error = '邀请已复制。'; render(); })
    .catch(() => { app.error = `邀请码：${app.code}`; render(); });
}

function resultBanner(st) {
  const r = st.lastResult;
  if (!r) return '';
  return `<div class="result">
    <b>上一局</b>：卧底是 <b>${esc(r.undercoverName)}</b>。
    ${st.players.map(p => `${esc(p.name)}（${esc(r.themes[p.id] || '')}）${r.deltas[p.id] > 0 ? '+' : ''}${r.deltas[p.id] ?? 0}`).join(' · ')}
  </div>`;
}

function renderWriting(st) {
  const isHost = st.hostId === app.me;
  const me = st.players.find(p => p.id === app.me);
  $('#app').innerHTML = `
    <section class="card">
      <h1>第 ${st.round} / ${st.rounds} 句</h1>
            <label>你的主题</label>
      <div class="theme">${esc(st.myTheme || '')}</div>
      ${st.isSpectator
        ? '<p class="status">观战中</p>'
        : st.myVote
          ? '<p class="status">已投票，不能再写。</p>'
          : st.hasWritten
            ? `<p class="status">这一轮你已写好${st.waitingFor.length ? `，等 ${esc(st.waitingFor.join('、'))}` : ''}。</p>`
            : `<label for="line">写一句</label>
           <input id="line" type="text" maxlength="24" placeholder="写一句" value="${esc(app.draft)}">
           <div class="row"><button class="primary" id="submit">落笔</button></div>`}
      ${st.canVote && !st.myVote ? `<h2>投票</h2><div class="row">${st.players.filter(p => p.id !== app.me).map(p => `<button data-vote="${esc(p.id)}">${esc(p.name)}</button>`).join('')}</div>` : ''}
      ${me?.sentences?.length ? `<h2>你写过的句子</h2><ol class="lines">${me.sentences.map(t => `<li>${esc(t)}</li>`).join('')}</ol>` : ''}
      <h2>大家的句子</h2>
      <ul class="players">${playerSentences(st)}</ul>
      ${resultBanner(st)}
      ${st.spectators?.length ? `<p class="status">观战：${st.spectators.map(p => esc(p.name)).join('、')}</p>` : ''}
      <p class="error" id="error">${esc(app.error)}</p>
      <div class="row">
        <button class="quiet" id="copy">复制邀请</button><button class="quiet" id="leave">离席</button>
        ${isHost ? `<button class="quiet" id="end">结束游戏</button>` : ''}
      </div>
    </section>`;
  $('#submit')?.addEventListener('click', submitLine);
  $('#line')?.addEventListener('keydown', e => { if (e.key === 'Enter') submitLine(); });
  $('#line')?.addEventListener('input', e => { app.draft = e.target.value; });
  $('#app').querySelectorAll('[data-vote]').forEach(btn => {
    btn.addEventListener('click', () => act('vote', { targetId: btn.dataset.vote }));
  });
  $('#copy')?.addEventListener('click', copyInvite);
  $('#end')?.addEventListener('click', () => {
    if (confirm('结束游戏并生成复盘吗？')) act('end');
  });
  if (!st.hasWritten) setTimeout(() => $('#line')?.focus({ preventScroll: true }), 60);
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

function renderVoting(st) {
  const isHost = st.hostId === app.me;
  const others = st.players.filter(p => p.id !== app.me);
  $('#app').innerHTML = `
    <section class="card">
      <h1>投票</h1>
      <p class="status">已投 ${st.votesIn} / ${st.votesNeeded}</p>
      <h2>四句合看</h2>
      <ul class="players">${playerSentences(st)}</ul>
      ${st.isSpectator
        ? '<p class="status">观战中</p>'
        : st.myVote
          ? `<p class="status">你已投票，等其他人。</p>`
          : `<h2>你投谁</h2>
           <div class="row">${others.map(p => `<button data-vote="${esc(p.id)}">${esc(p.name)}</button>`).join('')}</div>`}
      ${resultBanner(st)}
      <p class="error" id="error">${esc(app.error)}</p>
      <div class="row">
        <button class="quiet" id="copy">复制邀请</button><button class="quiet" id="leave">离席</button>
        ${isHost ? `<button class="quiet" id="end">结束游戏</button>` : ''}
      </div>
    </section>`;
  $('#app').querySelectorAll('[data-vote]').forEach(btn => {
    btn.addEventListener('click', () => act('vote', { targetId: btn.dataset.vote }));
  });
  $('#copy')?.addEventListener('click', copyInvite);
  $('#end')?.addEventListener('click', () => {
    if (confirm('结束游戏并生成复盘吗？')) act('end');
  });
}

function renderDone(st) {
  const isHost = st.hostId === app.me;
  const ranking = [...st.players].sort((a, b) => (b.score || 0) - (a.score || 0));
  $('#app').innerHTML = `
    <section class="card">
      <h1>复盘</h1>
            <h2>总分</h2>
      <ul class="rank">
        ${ranking.map((p, i) => `<li><span class="no">${i + 1}</span><span>${esc(p.name)}</span><span class="score">${p.score || 0} 分</span></li>`).join('')}
      </ul>
      <h2>每局明细</h2>
      ${st.history.map(game => `
        <div class="result">
          <b>第 ${game.index} 局</b> · 卧底：<b>${esc(game.undercoverName)}</b>
          ${st.players.map(p => {
            const theme = game.themes[p.id] || '';
            const delta = game.deltas[p.id] ?? 0;
            return `<div>${esc(p.name)}：${esc(theme)} · ${delta > 0 ? '+' : ''}${delta} 分</div>`;
          }).join('')}
        </div>`).join('')}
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
  const ranking = [...st.players].sort((a, b) => (b.score || 0) - (a.score || 0));
  const rows = st.history.flatMap(game => [
    `第 ${game.index} 局 · 卧底：${game.undercoverName}`,
    ...st.players.map(p => `${p.name}：${game.themes[p.id] || ''} · ${game.deltas[p.id] ?? 0} 分`),
  ]);
  const W = 980;
  const PAD = 56;
  const lineH = 34;
  const H = 300 + (ranking.length + rows.length) * lineH + 80;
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
  ctx.fillText('诗面埋伏 · 复盘', PAD, 56);
  ctx.fillStyle = '#6a5d58';
  ctx.font = '22px system-ui, "PingFang SC", sans-serif';
  ctx.fillText(`房间 ${st.code} · ${st.history.length} 局`, PAD, 116);
  let y = 168;
  ctx.font = '600 26px "Noto Serif SC", "Songti SC", serif';
  ranking.forEach((p, i) => {
    ctx.fillStyle = '#8a5b50';
    ctx.fillText(`${i + 1}. ${p.name}`, PAD, y);
    ctx.fillStyle = '#3b2c27';
    ctx.fillText(`${p.score || 0} 分`, PAD + 360, y);
    y += lineH;
  });
  y += 20;
  ctx.font = '22px system-ui, "PingFang SC", sans-serif';
  for (const row of rows) {
    ctx.fillStyle = row.startsWith('第') ? '#8a5b50' : '#3b2c27';
    ctx.fillText(row, PAD, y);
    y += lineH;
  }
  canvas.toBlob(blob => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `诗面埋伏-复盘-${st.code}.png`;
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
});

boot();
