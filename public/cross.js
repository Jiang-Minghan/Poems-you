const app = {
  token: '',
  state: null,
  message: '',
  error: '',
  busy: false,
  view: 'intro',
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
  loadState();
}

async function loadState() {
  try {
    const data = await api(`/api/cross/state?token=${encodeURIComponent(app.token)}`);
    app.state = data.state;
    app.view = data.state.finished ? 'results' : 'play';
    render();
  } catch {
    app.view = 'intro';
    render();
  }
}

async function startRound(path) {
  if (app.busy) return;
  app.busy = true;
  try {
    const data = await api(`/api/cross/${path}`, {
      method: 'POST',
      body: JSON.stringify({ token: app.token }),
    });
    app.state = data.state;
    app.view = data.state.finished ? 'results' : 'play';
    app.message = '';
    app.error = '';
    render();
  } catch (err) {
    app.error = err.message;
  } finally {
    app.busy = false;
  }
}

function render() {
  if (app.view === 'intro') return renderIntro();
  if (app.view === 'results') return renderResults();
  return renderPlay();
}

function renderIntro() {
  $('#app').innerHTML = `
    <section class="card">
      <h1>诗在必得</h1>
      <p class="status">整句输入诗句，填满交叉格。</p>
      <div class="row"><button class="primary" id="start">开始</button></div>
      <p class="error" id="error">${esc(app.error)}</p>
    </section>`;
  $('#start').addEventListener('click', () => startRound('start'));
}

// 已放弃时：猜中的格子与放弃后揭示的答案用不同样式区分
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

// 已放弃时：猜中的字符（不含预先给出的字）占空格比例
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

function renderBoard(st) {
  const available = Math.min(window.innerWidth - 64, 760);
  const cell = Math.max(16, Math.floor((available - (st.cols - 1) * 3) / st.cols));
  const cells = st.cells.map(cell => {
    const cls = cellClass(cell, st);
    return `<div class="cell ${cls}" style="grid-row:${cell.r + 1};grid-column:${cell.c + 1}">${esc(cell.ch)}</div>`;
  }).join('');
  return `<div class="board-wrap"><div class="board" style="--cell:${cell}px;grid-template-columns:repeat(${st.cols}, var(--cell));grid-auto-rows:var(--cell)">${cells}</div></div>`;
}

function renderStats(st) {
  const rate = Math.round((st.fillRate || 0) * 100);
  return `<p class="stats">已填 ${st.solvedCount} / ${st.blankCount} · 填出率 ${rate}% · 猜测 ${st.guesses} 次</p>`;
}

function renderPlay() {
  const st = app.state;
  if (!st) return renderIntro();
  $('#app').innerHTML = `
    <section class="card">
      <h1>诗在必得</h1>
      ${renderBoard(st)}
      <p class="stats">已填 ${st.solvedCount} / ${st.blankCount} · 猜测 ${st.guesses} 次 · 错 ${st.wrong} 次</p>
      <label for="guess">输入整句诗或词</label>
      <input id="guess" type="text" maxlength="24" placeholder="整句输入" autocomplete="off">
      <div class="row">
        <button class="primary" id="submit">猜这一句</button>
        <button class="quiet" id="giveup">放弃</button>
        <button class="quiet" id="end">结束游戏</button>
      </div>
      <p class="ok">${esc(app.message)}</p>
      <p class="error" id="error">${esc(app.error)}</p>
    </section>`;
  $('#submit').addEventListener('click', submitGuess);
  $('#guess').addEventListener('keydown', e => { if (e.key === 'Enter') submitGuess(); });
  $('#giveup').addEventListener('click', giveUp);
  $('#end').addEventListener('click', endGame);
  setTimeout(() => $('#guess')?.focus({ preventScroll: true }), 40);
}

async function submitGuess() {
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
    if (app.state.finished) {
      app.view = 'results';
    } else if (data.correct) {
      app.message = data.message;
    }
    render();
  } catch (err) {
    app.error = err.message;
    render();
  } finally {
    app.busy = false;
  }
}

async function giveUp() {
  if (!confirm('放弃这一局吗？')) return;
  app.busy = true;
  try {
    const data = await api('/api/cross/giveup', {
      method: 'POST',
      body: JSON.stringify({ token: app.token }),
    });
    app.state = data.state;
    app.view = 'results';
    app.error = '';
    render();
  } catch (err) {
    app.error = err.message;
    render();
  } finally {
    app.busy = false;
  }
}

async function endGame() {
  if (!confirm('结束游戏吗？')) return;
  try {
    await api('/api/cross/end', { method: 'POST', body: JSON.stringify({ token: app.token }) });
  } catch {}
  app.state = null;
  app.view = 'intro';
  app.message = '';
  app.error = '';
  render();
}

function rateOf(st) {
  return guessedRate(st);
}

function renderResults() {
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
  $('#next').addEventListener('click', () => startRound('next'));
  $('#end').addEventListener('click', endGame);
  try { drawResult($('#result'), st); } catch {}
}

function drawResult(canvas, st) {
  const W = 900;
  const PAD = 56;
  const cell = Math.min(38, Math.floor((W - PAD * 2) / st.cols));
  const gap = 3;
  const gridW = st.cols * cell + (st.cols - 1) * gap;
  const gridH = st.rows * cell + (st.rows - 1) * gap;
  const H = 150 + gridH + 150;
  canvas.width = W;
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
  ctx.fillText('诗在必得', PAD, 54);

  const gx = Math.round((W - gridW) / 2);
  const gy = 150;
  for (const c of st.cells) {
    const x = gx + c.c * (cell + gap);
    const y = gy + c.r * (cell + gap);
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
  const rate = Math.round(rateOf(st) * 100);
  ctx.fillStyle = '#6a5d58';
  ctx.font = '24px system-ui, "PingFang SC", sans-serif';
  ctx.fillText(`填出率 ${rate}% · 猜测 ${st.guesses} 次 · 错 ${st.wrong} 次${st.gaveUp ? ' · 已放弃' : ''}`, PAD, H - 92);
  ctx.fillStyle = '#6a5d58';
  ctx.font = '16px system-ui, sans-serif';
  ctx.fillText('诗光与你 · 诗在必得', PAD, H - 48);
}

function saveImage() {
  const canvas = $('#result');
  if (!canvas) return;
  canvas.toBlob(blob => {
    if (!blob) { app.error = '图片生成失败。'; render(); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = '诗在必得.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
  }, 'image/png');
}

boot();
