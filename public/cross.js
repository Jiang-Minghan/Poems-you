const app = {
  token: '',
  name: '',
  state: null,
  message: '',
  error: '',
  busy: false,
  view: 'intro',
  pendingMode: null,
  pendingRoom: '',
  roomCode: '',
  selection: [],
  drag: null,
  draft: '',
  pollTimer: null,
  lastSig: '',
};

const RULES = `<h3>怎么玩</h3>
<p><b>单人闯关</b>：整张盘由 56 句诗词横竖交叉组成，交叉格会先给出，其余空格只给少量提示字。按看到的字猜出整句，输入整句即可填上；允许一个错字，系统会按原句更正。猜完或放弃后可以保存图片；放弃会把答案填满盘面。</p>
<p><b>多人闯关</b>：席主开席后把邀请码发给朋友，入席后一起看同一张盘。开局后仍可加入或离席。每个人都可以猜句、放弃、结束游戏或开下一局；填出率、猜测次数和错次数全席共算。保存图片会列出本局参与者。</p>
<p><b>多人自由</b>：同一张 24×24 空白盘，没有预设答案。按住拖动选一串横向或竖向的格子，输入同样字数的诗句即可落笔，不校验诗句是否正确。选中的格子可以穿过别人已填的字，只要对应位置的字相同就无冲突；不同则会被拒绝。</p>
<p>多人自由里每个人都可以填写、结束这一局、开下一局、保存图片和离席。保存图片顶部写着“纵横捭阖，共写江山”，下方列出真正在棋盘上填过字的玩家；中途离席但填过字的人也会保留。</p>
<p>邀请码就是同一席的钥匙：把链接发给朋友即可，刷新页面不会丢掉席位。</p>`;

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
function removeStored(key) { try { localStorage.removeItem(key); } catch {} }

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: options.body ? { 'content-type': 'application/json' } : {},
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.error?.message || '请求失败');
    err.code = data?.error?.code;
    err.status = res.status;
    throw err;
  }
  return data;
}

function boot() {
  app.token = load('sg.cross.token') || newToken();
  store('sg.cross.token', app.token);
  app.name = load('sg.cross.name') || load('sg.name') || '';
  $('#how')?.addEventListener('click', openRules);
  const params = new URLSearchParams(location.search);
  const roomParam = params.get('room');
  if (roomParam) app.pendingRoom = roomParam.toUpperCase();
  const savedRoom = load('sg.cross.roomCode');
  if (savedRoom) {
    app.roomCode = savedRoom;
    resumeRoom();
  } else {
    loadSoloOrIntro();
  }
}

async function loadSoloOrIntro() {
  if (app.pendingRoom) {
    app.view = 'roomEntry';
    app.pendingMode = null;
    render();
    return;
  }
  try {
    const data = await api(`/api/cross/state?token=${encodeURIComponent(app.token)}`);
    app.state = data.state;
    app.view = 'solo';
    render();
  } catch {
    app.view = 'intro';
    render();
  }
}

async function resumeRoom() {
  try {
    const data = await api(`/api/cross/rooms/${encodeURIComponent(app.roomCode)}?token=${encodeURIComponent(app.token)}`);
    applyRoomState(data.state);
    app.view = 'room';
    startPoll();
    render();
  } catch {
    clearRoom();
    app.view = 'intro';
    render();
  }
}

function applyRoomState(st) {
  app.state = st;
  app.roomCode = st.room?.code || app.roomCode;
  app.pendingMode = st.room?.mode || app.pendingMode;
  app.lastSig = stateSig(st);
  if (app.roomCode) store('sg.cross.roomCode', app.roomCode);
  if (st.room?.mode) store('sg.cross.roomMode', st.room.mode);
}

function clearRoom() {
  stopPoll();
  removeStored('sg.cross.roomCode');
  removeStored('sg.cross.roomMode');
  app.roomCode = '';
  app.pendingRoom = '';
  app.state = null;
  app.selection = [];
  app.drag = null;
  app.draft = '';
  app.lastSig = '';
}

function stateSig(st) {
  if (!st) return '';
  const room = st.room || {};
  return [
    room.phase,
    (room.players || []).map(p => p.name).join(','),
    (room.participants || []).join(','),
    st.finished,
    st.gaveUp,
    st.guesses,
    st.wrong,
    (st.cells || []).map(c => c.ch).join(''),
  ].join('|');
}

function startPoll() {
  stopPoll();
  app.pollTimer = setInterval(pollRoom, 1500);
}

function stopPoll() {
  if (app.pollTimer) clearInterval(app.pollTimer);
  app.pollTimer = null;
}

async function pollRoom() {
  if (app.view !== 'room' || !app.roomCode || app.busy) return;
  try {
    const data = await api(`/api/cross/rooms/${encodeURIComponent(app.roomCode)}?token=${encodeURIComponent(app.token)}`);
    const sig = stateSig(data.state);
    if (sig !== app.lastSig) {
      app.state = data.state;
      app.lastSig = sig;
      render();
    }
  } catch (err) {
    if (err.status === 404) {
      clearRoom();
      app.view = 'intro';
      render();
    }
  }
}

function render() {
  if (app.view === 'intro') return renderIntro();
  if (app.view === 'roomEntry') return renderRoomEntry();
  if (app.view === 'room') return renderRoom();
  return renderSolo();
}

function renderIntro() {
  stopPoll();
  $('#app').innerHTML = `
    <section class="card">
      <h1>诗在必得</h1>
      <p class="status">选一种玩法。</p>
      <div class="row">
        <button class="primary" id="solo">单人闯关</button>
        <button id="race">多人闯关</button>
        <button id="free">多人自由</button>
      </div>
      <p class="error" id="error">${esc(app.error)}</p>
    </section>`;
  $('#solo').addEventListener('click', () => startSolo('start'));
  $('#race').addEventListener('click', () => openRoomEntry('race'));
  $('#free').addEventListener('click', () => openRoomEntry('free'));
}

function openRoomEntry(mode) {
  app.pendingMode = mode;
  app.view = 'roomEntry';
  app.error = '';
  app.message = '';
  render();
}

function renderRoomEntry() {
  const mode = app.pendingMode;
  const title = mode === 'race' ? '多人闯关' : mode === 'free' ? '多人自由' : '加入席间';
  const code = app.pendingRoom || '';
  $('#app').innerHTML = `
    <section class="card">
      <h1>${title}</h1>
      <label for="name">雅号</label>
      <input id="name" type="text" maxlength="12" value="${esc(app.name || '')}" placeholder="留一个雅号">
      ${mode ? '' : `<label for="code">邀请码</label>
      <input id="code" type="text" maxlength="6" placeholder="四位邀请码" value="${esc(code)}">`}
      <div class="row">
        ${mode ? '<button class="primary" id="create">开一席</button>' : ''}
        <button class="${mode ? '' : 'primary'}" id="join">入席</button>
        <button class="quiet" id="back">返回</button>
      </div>
      ${mode ? `<p class="status">开局前有邀请码；开局后仍然可以加入。</p>` : ''}
      <p class="ok">${esc(app.message)}</p>
      <p class="error" id="error">${esc(app.error)}</p>
    </section>`;
  if (mode) $('#create').addEventListener('click', createRoom);
  $('#join').addEventListener('click', () => joinRoom($('#code')?.value || app.pendingRoom));
  $('#back').addEventListener('click', () => {
    app.pendingRoom = '';
    app.pendingMode = null;
    app.view = 'intro';
    app.error = '';
    render();
  });
}

function readName() {
  const name = ($('#name')?.value || '').trim().replace(/\s+/g, ' ').slice(0, 12);
  if (!name) throw new Error('先留一个雅号。');
  app.name = name;
  store('sg.cross.name', name);
  store('sg.name', name);
  return name;
}

async function createRoom() {
  if (app.busy || !app.pendingMode) return;
  try {
    const name = readName();
    app.busy = true;
    const data = await api('/api/cross/rooms', {
      method: 'POST',
      body: JSON.stringify({ mode: app.pendingMode, name, token: app.token }),
    });
    applyRoomState(data.state);
    app.view = 'room';
    app.error = '';
    app.message = '';
    startPoll();
    render();
  } catch (err) {
    app.error = err.message;
    render();
  } finally {
    app.busy = false;
  }
}

async function joinRoom(codeInput) {
  if (app.busy) return;
  const code = String(codeInput || '').trim().toUpperCase();
  if (!code) { app.error = '先填邀请码。'; render(); return; }
  try {
    const name = readName();
    app.busy = true;
    const data = await api(`/api/cross/rooms/${encodeURIComponent(code)}/join`, {
      method: 'POST',
      body: JSON.stringify({ name, token: app.token }),
    });
    applyRoomState(data.state);
    app.pendingRoom = '';
    app.view = 'room';
    app.error = '';
    app.message = '';
    startPoll();
    render();
  } catch (err) {
    app.error = err.message;
    render();
  } finally {
    app.busy = false;
  }
}

async function roomAction(action, payload = {}, opts = {}) {
  if (app.busy) return null;
  app.busy = true;
  try {
    const data = await api(`/api/cross/rooms/${encodeURIComponent(app.roomCode)}/${action}`, {
      method: 'POST',
      body: JSON.stringify({ token: app.token, ...payload }),
    });
    if (data.state) applyRoomState(data.state);
    app.error = '';
    if (data.message) app.message = data.message;
    if (opts.clearDraft) app.draft = '';
    return data;
  } catch (err) {
    app.error = err.message;
    return null;
  } finally {
    app.busy = false;
  }
}

async function startSolo(path) {
  if (app.busy) return;
  app.busy = true;
  try {
    const data = await api(`/api/cross/${path}`, {
      method: 'POST',
      body: JSON.stringify({ token: app.token }),
    });
    app.state = data.state;
    app.view = 'solo';
    app.message = '';
    app.error = '';
    app.draft = '';
    render();
  } catch (err) {
    app.error = err.message;
    render();
  } finally {
    app.busy = false;
  }
}

/* ----------------------------- 棋盘渲染 ----------------------------- */

function cellClass(cell, st) {
  if (cell.given) return 'given';
  if (!cell.filled) return 'blank';
  if (st.gaveUp) {
    const key = `${cell.r},${cell.c}`;
    const solved = st.puzzle?.solved?.includes(key);
    return solved ? 'filled' : 'revealed';
  }
  return 'filled';
}

function guessedRate(st) {
  if (!st) return 0;
  if (!st.gaveUp) return st.fillRate || 0;
  const solved = st.puzzle?.solved;
  const given = st.puzzle?.given;
  if (!Array.isArray(solved) || !Array.isArray(given)) return 0;
  const guessed = solved.filter(k => !given.includes(k)).length;
  const blanks = st.blankCount || 0;
  return blanks ? guessed / blanks : 0;
}

function rateOf(st) {
  return guessedRate(st);
}

function renderBoard(st, selectable = false) {
  const available = Math.min(window.innerWidth - 64, 760);
  const cell = Math.max(16, Math.floor((available - (st.cols - 1) * 3) / st.cols));
  const selected = new Set(app.selection.map(([r, c]) => `${r},${c}`));
  const cells = st.cells.map(cell => {
    const cls = cellClass(cell, st) + (selectable && selected.has(`${cell.r},${cell.c}`) ? ' selected' : '');
    return `<div class="cell ${cls}" data-r="${cell.r}" data-c="${cell.c}" style="grid-row:${cell.r + 1};grid-column:${cell.c + 1}">${esc(cell.ch)}</div>`;
  }).join('');
  return `<div class="board-wrap"><div class="board${selectable ? ' selectable' : ''}" id="${selectable ? 'freeBoard' : 'board'}" style="--cell:${cell}px;grid-template-columns:repeat(${st.cols}, var(--cell));grid-auto-rows:var(--cell)">${cells}</div></div>`;
}

function participantsLine(st) {
  const names = st.room?.participants || [];
  return names.length ? names.join('、') : '暂无';
}

function renderRoomHeader(st) {
  const room = st.room;
  const title = room.mode === 'free' ? '多人自由' : '多人闯关';
  return `<h1>${title}</h1>
    <p class="status">邀请码：<b>${esc(room.code)}</b>　参与：${esc(participantsLine(st))}</p>`;
}

/* ----------------------------- 单人 ----------------------------- */

function renderSolo() {
  const st = app.state;
  if (!st) return renderIntro();
  if (st.finished) return renderSoloResults();
  return renderSoloPlay();
}

function renderSoloPlay() {
  const st = app.state;
  $('#app').innerHTML = `
    <section class="card">
      <h1>诗在必得</h1>
      <p class="status">单人闯关</p>
      ${renderBoard(st)}
      <p class="stats">已填 ${st.solvedCount} / ${st.blankCount} · 猜测 ${st.guesses} 次 · 错 ${st.wrong} 次</p>
      <label for="guess">输入整句诗或词</label>
      <input id="guess" type="text" maxlength="24" placeholder="整句输入" autocomplete="off" value="${esc(app.draft)}">
      <div class="row">
        <button class="primary" id="submit">猜这一句</button>
        <button class="quiet" id="giveup">放弃</button>
        <button class="quiet" id="end">结束游戏</button>
      </div>
      <p class="ok">${esc(app.message)}</p>
      <p class="error" id="error">${esc(app.error)}</p>
    </section>`;
  $('#submit').addEventListener('click', submitSoloGuess);
  $('#guess').addEventListener('keydown', e => { if (e.key === 'Enter') submitSoloGuess(); });
  $('#guess').addEventListener('input', e => { app.draft = e.target.value; });
  $('#giveup').addEventListener('click', giveUpSolo);
  $('#end').addEventListener('click', endSolo);
  setTimeout(() => $('#guess')?.focus({ preventScroll: true }), 40);
}

async function submitSoloGuess() {
  if (app.busy) return;
  const text = ($('#guess')?.value || '').trim();
  if (!text) { app.error = '写一句诗。'; render(); return; }
  app.busy = true;
  try {
    const data = await api('/api/cross/guess', {
      method: 'POST',
      body: JSON.stringify({ token: app.token, text }),
    });
    app.state = data.state;
    app.message = data.message || '';
    app.error = data.correct ? '' : (data.message || '');
    if (data.correct) app.draft = '';
    render();
  } catch (err) {
    app.error = err.message;
    render();
  } finally {
    app.busy = false;
  }
}

async function giveUpSolo() {
  if (!confirm('放弃这一局吗？')) return;
  app.busy = true;
  try {
    const data = await api('/api/cross/giveup', {
      method: 'POST',
      body: JSON.stringify({ token: app.token }),
    });
    app.state = data.state;
    app.error = '';
    app.message = '';
    render();
  } catch (err) {
    app.error = err.message;
    render();
  } finally {
    app.busy = false;
  }
}

async function endSolo() {
  if (!confirm('结束游戏吗？')) return;
  try {
    await api('/api/cross/end', { method: 'POST', body: JSON.stringify({ token: app.token }) });
  } catch {}
  app.state = null;
  app.view = 'intro';
  app.message = '';
  app.error = '';
  app.draft = '';
  render();
}

function renderSoloResults() {
  const st = app.state;
  const rate = Math.round(rateOf(st) * 100);
  $('#app').innerHTML = `
    <section class="card">
      <h1>本局结果</h1>
      ${renderBoard(st)}
      <p class="stats">填出率 ${rate}% · 猜测 ${st.guesses} 次 · 错 ${st.wrong} 次${st.gaveUp ? ' · 已放弃' : ''}</p>
      <canvas class="preview" id="result"></canvas>
      <div class="row">
        <button class="primary" id="save">保存图片</button>
        <button id="next">下一局</button>
        <button class="quiet" id="end">结束游戏</button>
      </div>
      <p class="error" id="error">${esc(app.error)}</p>
    </section>`;
  $('#save').addEventListener('click', saveImage);
  $('#next').addEventListener('click', () => startSolo('next'));
  $('#end').addEventListener('click', endSolo);
  try { drawResult($('#result'), st); } catch {}
}

/* ----------------------------- 房间 ----------------------------- */

function renderRoom() {
  const st = app.state;
  if (!st?.room) return renderIntro();
  if (st.room.phase === 'lobby') return renderRoomLobby();
  if (st.room.phase === 'done') return renderRoomResults();
  if (st.room.mode === 'race') return renderRacePlay();
  return renderFreePlay();
}

function renderRoomLobby() {
  const st = app.state;
  const room = st.room;
  const title = room.mode === 'free' ? '多人自由' : '多人闯关';
  $('#app').innerHTML = `
    <section class="card">
      <h1>${title}</h1>
      <p class="status">邀请码：<b>${esc(room.code)}</b></p>
      <div class="row">
        <button class="quiet" id="copy">复制邀请</button>
        <button class="quiet" id="leave">离席</button>
      </div>
      <h2>席间</h2>
      <ul class="answers">
        ${room.players.map(p => `<li>${esc(p.name)}${p.isHost ? ' · 席主' : ''}</li>`).join('')}
      </ul>
      ${room.isHost
        ? '<div class="row"><button class="primary" id="start">开始</button></div>'
        : '<p class="status">等席主开始。</p>'}
      <p class="ok">${esc(app.message)}</p>
      <p class="error" id="error">${esc(app.error)}</p>
    </section>`;
  $('#copy').addEventListener('click', copyInvite);
  $('#leave').addEventListener('click', leaveRoom);
  $('#start')?.addEventListener('click', startRoom);
}

async function copyInvite() {
  const code = app.roomCode;
  const link = `${location.origin}${location.pathname}?room=${code}`;
  const text = `来玩「诗在必得」：邀请码 ${code}\n${link}`;
  try {
    await navigator.clipboard?.writeText(text);
    app.message = '邀请已复制。';
  } catch {
    app.message = `邀请码 ${code}`;
  }
  render();
}

async function startRoom() {
  const data = await roomAction('start');
  if (data) render();
}

function renderRoomResults() {
  const st = app.state;
  const room = st.room;
  const free = room.mode === 'free';
  const rate = Math.round(rateOf(st) * 100);
  const stats = free
    ? `共写 ${st.cells.filter(c => c.ch).length} 字 · 参与 ${participantsLine(st)}`
    : `填出率 ${rate}% · 猜测 ${st.guesses} 次 · 错 ${st.wrong} 次${st.gaveUp ? ' · 已放弃' : ''} · 参与 ${participantsLine(st)}`;
  $('#app').innerHTML = `
    <section class="card">
      <h1>本局结果</h1>
      ${renderRoomHeader(st)}
      ${renderBoard(st)}
      <p class="stats">${esc(stats)}</p>
      <canvas class="preview" id="result"></canvas>
      <div class="row">
        <button class="primary" id="save">保存图片</button>
        <button id="next">下一局</button>
        <button class="quiet" id="leave">离席</button>
      </div>
      <p class="error" id="error">${esc(app.error)}</p>
    </section>`;
  $('#save').addEventListener('click', saveImage);
  $('#next').addEventListener('click', nextRound);
  $('#leave').addEventListener('click', leaveRoom);
  try { drawResult($('#result'), st); } catch {}
}

function renderRacePlay() {
  const st = app.state;
  $('#app').innerHTML = `
    <section class="card">
      ${renderRoomHeader(st)}
      ${renderBoard(st)}
      <p class="stats">已填 ${st.solvedCount} / ${st.blankCount} · 猜测 ${st.guesses} 次 · 错 ${st.wrong} 次</p>
      <label for="guess">输入整句诗或词</label>
      <input id="guess" type="text" maxlength="24" placeholder="整句输入" autocomplete="off" value="${esc(app.draft)}">
      <div class="row">
        <button class="primary" id="submit">猜这一句</button>
        <button class="quiet" id="giveup">放弃</button>
        <button class="quiet" id="end">结束游戏</button>
        <button class="quiet" id="next">下一局</button>
        <button class="quiet" id="save">保存图片</button>
        <button class="quiet" id="leave">离席</button>
      </div>
      <p class="ok">${esc(app.message)}</p>
      <p class="error" id="error">${esc(app.error)}</p>
    </section>`;
  $('#submit').addEventListener('click', submitRaceGuess);
  $('#guess').addEventListener('keydown', e => { if (e.key === 'Enter') submitRaceGuess(); });
  $('#guess').addEventListener('input', e => { app.draft = e.target.value; });
  $('#giveup').addEventListener('click', giveUpRoom);
  $('#end').addEventListener('click', endRound);
  $('#next').addEventListener('click', nextRound);
  $('#save').addEventListener('click', saveImage);
  $('#leave').addEventListener('click', leaveRoom);
  setTimeout(() => $('#guess')?.focus({ preventScroll: true }), 40);
}

async function submitRaceGuess() {
  if (app.busy) return;
  const text = ($('#guess')?.value || '').trim();
  if (!text) { app.error = '写一句诗。'; render(); return; }
  app.busy = true;
  try {
    const data = await api(`/api/cross/rooms/${encodeURIComponent(app.roomCode)}/guess`, {
      method: 'POST',
      body: JSON.stringify({ token: app.token, text }),
    });
    applyRoomState(data.state);
    app.message = data.message || '';
    app.error = data.correct ? '' : (data.message || '');
    if (data.correct) app.draft = '';
    render();
  } catch (err) {
    app.error = err.message;
    render();
  } finally {
    app.busy = false;
  }
}

function renderFreePlay() {
  const st = app.state;
  const n = app.selection.length;
  const maxLen = n || 24;
  $('#app').innerHTML = `
    <section class="card">
      ${renderRoomHeader(st)}
      ${renderBoard(st, true)}
      <p class="stats">已选 ${n} 格 · 共写 ${st.cells.filter(c => c.ch).length} 字</p>
      <label for="freeLine">${n ? `写一句 ${n} 个字的诗` : '先拖动选一串格子'}</label>
      <input id="freeLine" type="text" maxlength="${maxLen}" placeholder="${n ? `${n} 个字` : '先选格子'}" autocomplete="off" value="${esc(app.draft)}" ${n ? '' : 'disabled'}>
      <div class="row">
        <button class="primary" id="submit" ${n ? '' : 'disabled'}>落笔</button>
        <button class="quiet" id="end">结束游戏</button>
        <button class="quiet" id="next">下一局</button>
        <button class="quiet" id="save">保存图片</button>
        <button class="quiet" id="leave">离席</button>
      </div>
      <p class="ok">${esc(app.message)}</p>
      <p class="error" id="error">${esc(app.error)}</p>
    </section>`;
  $('#submit').addEventListener('click', submitFree);
  $('#freeLine').addEventListener('input', e => { app.draft = e.target.value; });
  $('#freeLine').addEventListener('keydown', e => { if (e.key === 'Enter') submitFree(); });
  $('#end').addEventListener('click', endRound);
  $('#next').addEventListener('click', nextRound);
  $('#save').addEventListener('click', saveImage);
  $('#leave').addEventListener('click', leaveRoom);
  bindFreeBoard();
}

function lineBetween(a, b) {
  const [r1, c1] = a;
  const [r2, c2] = b;
  const coords = [];
  if (r1 === r2) {
    const lo = Math.min(c1, c2);
    const hi = Math.max(c1, c2);
    for (let c = lo; c <= hi; c += 1) coords.push([r1, c]);
    return coords;
  }
  if (c1 === c2) {
    const lo = Math.min(r1, r2);
    const hi = Math.max(r1, r2);
    for (let r = lo; r <= hi; r += 1) coords.push([r, c1]);
    return coords;
  }
  if (Math.abs(c2 - c1) >= Math.abs(r2 - r1)) {
    const lo = Math.min(c1, c2);
    const hi = Math.max(c1, c2);
    for (let c = lo; c <= hi; c += 1) coords.push([r1, c]);
  } else {
    const lo = Math.min(r1, r2);
    const hi = Math.max(r1, r2);
    for (let r = lo; r <= hi; r += 1) coords.push([r, c1]);
  }
  return coords;
}

function paintSelection() {
  const board = $('#freeBoard');
  if (!board) return;
  const selected = new Set(app.selection.map(([r, c]) => `${r},${c}`));
  board.querySelectorAll('.cell').forEach(el => {
    el.classList.toggle('selected', selected.has(`${el.dataset.r},${el.dataset.c}`));
  });
}

function bindFreeBoard() {
  const board = $('#freeBoard');
  if (!board) return;
  board.addEventListener('pointerdown', e => {
    if (e.button !== undefined && e.button !== 0) return;
    const cell = e.target.closest('.cell');
    if (!cell) return;
    e.preventDefault();
    app.drag = { start: [Number(cell.dataset.r), Number(cell.dataset.c)] };
    app.selection = [[...app.drag.start]];
    paintSelection();
    try { board.setPointerCapture(e.pointerId); } catch {}
  });
  board.addEventListener('pointermove', e => {
    if (!app.drag) return;
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.cell');
    if (!el || !board.contains(el)) return;
    app.selection = lineBetween(app.drag.start, [Number(el.dataset.r), Number(el.dataset.c)]);
    paintSelection();
  });
  const finish = () => {
    if (!app.drag) return;
    app.drag = null;
    app.error = '';
    render();
    setTimeout(() => $('#freeLine')?.focus({ preventScroll: true }), 30);
  };
  board.addEventListener('pointerup', finish);
  board.addEventListener('pointercancel', finish);
}

async function submitFree() {
  if (app.busy) return;
  if (!app.selection.length) { app.error = '先选一串格子。'; render(); return; }
  const text = ($('#freeLine')?.value || '').trim();
  if (!text) { app.error = '写一句诗。'; render(); return; }
  app.busy = true;
  try {
    const data = await api(`/api/cross/rooms/${encodeURIComponent(app.roomCode)}/fill`, {
      method: 'POST',
      body: JSON.stringify({ token: app.token, text, cells: app.selection }),
    });
    applyRoomState(data.state);
    app.selection = [];
    app.draft = '';
    app.message = data.message || '落笔了。';
    app.error = '';
    render();
  } catch (err) {
    app.error = err.message;
    render();
  } finally {
    app.busy = false;
  }
}

async function giveUpRoom() {
  if (!confirm('放弃这一局吗？')) return;
  const data = await roomAction('giveup');
  if (data) { app.message = ''; app.error = ''; render(); }
}

async function endRound() {
  if (!confirm('结束这一局吗？')) return;
  const data = await roomAction('end', {}, { clearDraft: true });
  if (data) {
    app.selection = [];
    app.message = '';
    app.error = '';
    render();
  }
}

async function nextRound() {
  if (!confirm('开下一局吗？')) return;
  const data = await roomAction('next', {}, { clearDraft: true });
  if (data) {
    app.selection = [];
    app.message = '';
    app.error = '';
    render();
  }
}

async function leaveRoom() {
  if (!confirm('离席吗？')) return;
  try {
    await api(`/api/cross/rooms/${encodeURIComponent(app.roomCode)}/leave`, {
      method: 'POST',
      body: JSON.stringify({ token: app.token }),
    });
  } catch {}
  clearRoom();
  app.view = 'intro';
  app.error = '';
  app.message = '';
  render();
}

/* ----------------------------- 保存图片 ----------------------------- */

function wrapText(ctx, text, maxWidth) {
  const lines = [];
  let cur = '';
  for (const ch of String(text)) {
    if (cur && ctx.measureText(cur + ch).width > maxWidth) {
      lines.push(cur);
      cur = ch;
    } else {
      cur += ch;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function drawResult(canvas, st) {
  const room = st.room;
  const free = room?.mode === 'free';
  const title = free ? '纵横捭阖，共写江山' : '诗在必得';
  const W = 900;
  const PAD = 56;
  const cell = Math.min(38, Math.floor((W - PAD * 2) / st.cols));
  const gap = 3;
  const gridW = st.cols * cell + (st.cols - 1) * gap;
  const gridH = st.rows * cell + (st.rows - 1) * gap;

  canvas.width = W;
  canvas.height = 10;
  let measure = canvas.getContext('2d');
  measure.font = '20px system-ui, "PingFang SC", sans-serif';
  const participants = room?.participants || [];
  const lines = room ? wrapText(measure, `参与：${participants.length ? participants.join('、') : '暂无'}`, W - PAD * 2) : [];
  const titleBottom = room ? 104 : 150;
  const gridY = room ? titleBottom + 14 + lines.length * 26 : 150;
  const H = gridY + gridH + 150;
  canvas.height = H;

  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f5ece7';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#8a5b50';
  ctx.fillRect(0, 0, W, 10);

  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#3b2c27';
  ctx.font = '600 42px "Songti SC", "Noto Serif SC", serif';
  ctx.fillText(title, PAD, 54);

  if (room) {
    ctx.fillStyle = '#6a5d58';
    ctx.font = '20px system-ui, "PingFang SC", sans-serif';
    lines.forEach((line, idx) => {
      ctx.fillText(line, PAD, titleBottom + idx * 26);
    });
  }

  const gx = Math.round((W - gridW) / 2);
  for (const c of st.cells) {
    const x = gx + c.c * (cell + gap);
    const y = gridY + c.r * (cell + gap);
    const state = cellClass(c, st);
    if (state === 'given') {
      ctx.fillStyle = '#e6d8d1';
    } else if (state === 'filled') {
      ctx.fillStyle = '#fbf6f2';
    } else if (state === 'revealed') {
      ctx.fillStyle = '#8a5b50';
    } else {
      ctx.fillStyle = '#f5ece7';
    }
    ctx.fillRect(x, y, cell, cell);
    if (state === 'given' || state === 'filled' || state === 'revealed') {
      ctx.strokeStyle = state === 'revealed' ? '#8a5b50' : '#cbb9b1';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
      ctx.fillStyle = state === 'revealed' ? '#fff' : (state === 'given' ? '#3b2c27' : '#8a5b50');
      ctx.font = `600 ${Math.round(cell * 0.62)}px "Songti SC", "Noto Serif SC", serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(c.ch, x + cell / 2, y + cell / 2 + 1);
    } else {
      ctx.strokeStyle = '#c7b6ae';
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
      ctx.setLineDash([]);
    }
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#6a5d58';
  ctx.font = '24px system-ui, "PingFang SC", sans-serif';
  if (free) {
    const filled = st.cells.filter(c => c.ch).length;
    ctx.fillText(`共写 ${filled} 字`, PAD, H - 92);
  } else {
    const rate = Math.round(rateOf(st) * 100);
    ctx.fillText(`填出率 ${rate}% · 猜测 ${st.guesses} 次 · 错 ${st.wrong} 次${st.gaveUp ? ' · 已放弃' : ''}`, PAD, H - 92);
  }
  ctx.fillStyle = '#6a5d58';
  ctx.font = '16px system-ui, sans-serif';
  ctx.fillText('诗光与你 · 诗在必得', PAD, H - 48);
}

function saveImage() {
  if (!app.state) return;
  let canvas = $('#result');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.id = 'result';
  }
  try { drawResult(canvas, app.state); } catch {}
  canvas.toBlob(blob => {
    if (!blob) { app.error = '图片生成失败。'; render(); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const room = app.state?.room;
    a.download = room?.mode === 'free' ? '诗在必得·多人自由.png' : room ? '诗在必得·多人闯关.png' : '诗在必得.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
  }, 'image/png');
}

function openRules() {
  const mask = document.createElement('div');
  mask.className = 'rules-mask';
  mask.innerHTML = `<div class="rules-box" role="dialog" aria-modal="true">${RULES}<div class="rules-close"><button class="primary" type="button">知道了</button></div></div>`;
  mask.addEventListener('click', event => {
    if (event.target === mask || event.target.closest('.rules-close')) mask.remove();
  });
  document.body.appendChild(mask);
}

boot();
