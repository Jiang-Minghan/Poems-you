// 诗在必得：单人诗词填字。
// 从常用诗句里随机抽若干句，横竖交错放在不超过 20×20 的盘面上，
// 交叉格一律给出，其余格只给一部分字；玩家输入整句来填。

import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';

const POOL = JSON.parse(readFileSync(new URL('./data/cross-pool.json', import.meta.url), 'utf8'));
const sessions = new Map();
const SIZE = 28;
const TARGET_LINES = 18;

class CrossError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 8 * 1024) { reject(new CrossError(413, 'too_large', '内容太长了。')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      try { resolve(JSON.parse(text)); } catch { reject(new CrossError(400, 'bad_json', '请求格式不对。')); }
    });
    req.on('error', reject);
  });
}

function validToken(token) {
  return typeof token === 'string' && /^[a-z0-9]{8,64}$/i.test(token);
}

const byChar = new Map();
for (const text of POOL) {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (!byChar.has(ch)) byChar.set(ch, []);
    byChar.get(ch).push([text, i]);
  }
}

function randomLine() {
  return POOL[crypto.randomInt(POOL.length)];
}

function generateLayout() {
  const used = new Set();
  const cells = new Map(); // "r,c" -> char
  const lines = [];
  const first = randomLine();
  used.add(first);
  const r0 = 8;
  const c0 = 6;
  for (let i = 0; i < first.length; i += 1) cells.set(`${r0},${c0 + i}`, first[i]);
  lines.push({ text: first, dir: 'h', r: r0, c: c0 });

  while (lines.length < TARGET_LINES) {
    const candidates = [];
    const keys = [...cells.keys()].map(k => k.split(',').map(Number));
    let minR = Infinity;
    let maxR = -Infinity;
    let minC = Infinity;
    let maxC = -Infinity;
    for (const [r, c] of keys) {
      minR = Math.min(minR, r); maxR = Math.max(maxR, r);
      minC = Math.min(minC, c); maxC = Math.max(maxC, c);
    }
    for (const text of POOL) {
      if (used.has(text)) continue;
      for (let j = 0; j < text.length; j += 1) {
        for (const [r, c] of keys) {
          if (cells.get(`${r},${c}`) !== text[j]) continue;
          for (const dir of ['h', 'v']) {
            const nr = dir === 'v' ? r - j : r;
            const nc = dir === 'h' ? c - j : c;
            let ok = true;
            let overlap = 0;
            let fresh = 0;
            for (let i = 0; i < text.length; i += 1) {
              const rr = dir === 'v' ? nr + i : nr;
              const cc = dir === 'h' ? nc + i : nc;
              if (rr < 0 || rr >= SIZE || cc < 0 || cc >= SIZE) { ok = false; break; }
              const ex = cells.get(`${rr},${cc}`);
              if (ex && ex !== text[i]) { ok = false; break; }
              if (ex) overlap += 1; else fresh += 1;
            }
            if (ok && fresh > 0) {
              let nMinR = minR, nMaxR = maxR, nMinC = minC, nMaxC = maxC;
              for (let i = 0; i < text.length; i += 1) {
                const rr = dir === 'v' ? nr + i : nr;
                const cc = dir === 'h' ? nc + i : nc;
                nMinR = Math.min(nMinR, rr); nMaxR = Math.max(nMaxR, rr);
                nMinC = Math.min(nMinC, cc); nMaxC = Math.max(nMaxC, cc);
              }
              const expand = (nMaxR - nMinR + 1) * (nMaxC - nMinC + 1) - (maxR - minR + 1) * (maxC - minC + 1);
              candidates.push({ text, dir, r: nr, c: nc, overlap, fresh, expand });
            }
          }
        }
      }
    }
    if (!candidates.length) break;
    candidates.sort((a, b) => (b.overlap * 2 + b.expand / 8) - (a.overlap * 2 + a.expand / 8) || Math.random() - 0.5);
    const pick = candidates[Math.floor(Math.random() * Math.min(4, candidates.length))];
    for (let i = 0; i < pick.text.length; i += 1) {
      const rr = pick.dir === 'v' ? pick.r + i : pick.r;
      const cc = pick.dir === 'h' ? pick.c + i : pick.c;
      cells.set(`${rr},${cc}`, pick.text[i]);
    }
    used.add(pick.text);
    lines.push(pick);
  }
  return { cells, lines };
}

function buildPuzzle() {
  const { cells, lines } = generateLayout();
  // normalize to origin
  let minR = Infinity;
  let minC = Infinity;
  let maxR = -Infinity;
  let maxC = -Infinity;
  for (const key of cells.keys()) {
    const [r, c] = key.split(',').map(Number);
    minR = Math.min(minR, r); minC = Math.min(minC, c);
    maxR = Math.max(maxR, r); maxC = Math.max(maxC, c);
  }
  const cellMap = new Map();
  for (const [key, ch] of cells) {
    const [r, c] = key.split(',').map(Number);
    cellMap.set(`${r - minR},${c - minC}`, ch);
  }
  const placed = lines.map(line => {
    const coords = [];
    for (let i = 0; i < line.text.length; i += 1) {
      const rr = line.dir === 'v' ? line.r + i : line.r;
      const cc = line.dir === 'h' ? line.c + i : line.c;
      coords.push([rr - minR, cc - minC]);
    }
    return { text: line.text, coords };
  });

  // cells belonging to more than one line are always given
  const belong = new Map();
  for (const line of placed) {
    for (const [r, c] of line.coords) {
      const key = `${r},${c}`;
      belong.set(key, (belong.get(key) || 0) + 1);
    }
  }
  const given = new Map();
  const intersections = new Set();
  for (const [key, n] of belong) {
    if (n > 1) {
      given.set(key, true);
      intersections.add(key);
    }
  }
  // each line with no crossing gets one anchor character; keep at least one blank per line
  for (const line of placed) {
    const keys = line.coords.map(([r, c]) => `${r},${c}`);
    const count = keys.filter(k => given.get(k)).length;
    if (count === 0) {
      given.set(keys[crypto.randomInt(keys.length)], true);
    }
    if (keys.every(k => given.get(k))) {
      const free = keys.filter(k => !intersections.has(k));
      if (free.length) given.delete(free[crypto.randomInt(free.length)]);
    }
  }

  const cellsOut = [];
  for (const [key, ch] of cellMap) {
    const [r, c] = key.split(',').map(Number);
    cellsOut.push({ r, c, ch, given: Boolean(given.get(key)) });
  }
  // fill state
  const puzzle = {
    rows: maxR - minR + 1,
    cols: maxC - minC + 1,
    entries: placed.map(line => ({
      text: line.text,
      coords: line.coords,
      filled: line.coords.every(([r, c]) => given.get(`${r},${c}`)),
    })),
    cellChars: cellMap,
    given,
    guesses: 0,
    wrong: 0,
    filled: new Set(), // keys of cells revealed by guesses
    finished: false,
    gaveUp: false,
    startedAt: Date.now(),
    finishedAt: null,
  };
  return puzzle;
}

function normalizeGuess(raw) {
  return String(raw || '').replace(/[^\u4e00-\u9fff]/g, '');
}

function stateOf(puzzle, extra = {}) {
  const blankKeys = [...puzzle.cellChars.keys()].filter(k => !puzzle.given.get(k));
  const solved = blankKeys.filter(k => puzzle.filled.has(k)).length;
  const cells = [];
  for (const [key, ch] of puzzle.cellChars) {
    const [r, c] = key.split(',').map(Number);
    const isGiven = Boolean(puzzle.given.get(key));
    const isFilled = puzzle.filled.has(key);
    cells.push({
      r, c,
      ch: isGiven || isFilled ? ch : '',
      given: isGiven,
      filled: isGiven || isFilled,
    });
  }
  return {
    rows: puzzle.rows,
    cols: puzzle.cols,
    cells,
    blankCount: blankKeys.length,
    solvedCount: solved,
    fillRate: blankKeys.length ? solved / blankKeys.length : 1,
    guesses: puzzle.guesses,
    wrong: puzzle.wrong,
    finished: puzzle.finished,
    gaveUp: puzzle.gaveUp,
    answers: puzzle.finished ? puzzle.entries.map(e => ({ text: e.text, filled: e.filled })) : null,
    startedAt: puzzle.startedAt,
    finishedAt: puzzle.finishedAt,
    ...extra,
  };
}

export async function handleCrossGame(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts[1] !== 'cross') return false;
  const method = req.method;
  const rest = parts.slice(2);
  try {
    // all actions use a token that keys the single-player session
    let token;
    let body = {};
    if (method === 'GET') {
      token = url.searchParams.get('token') || '';
    } else {
      body = await readJson(req);
      token = body.token || '';
    }
    if (!validToken(token)) throw new CrossError(400, 'bad_token', '凭证丢了，刷新页面再试。');

    if (rest[0] === 'start' && method === 'POST') {
      const puzzle = buildPuzzle();
      sessions.set(token, puzzle);
      return sendJson(res, 200, { state: stateOf(puzzle) });
    }

    if (rest[0] === 'state' && method === 'GET') {
      const puzzle = sessions.get(token);
      if (!puzzle) throw new CrossError(404, 'no_session', '还没有开始。');
      return sendJson(res, 200, { state: stateOf(puzzle) });
    }

    if (rest[0] === 'guess' && method === 'POST') {
      const puzzle = sessions.get(token);
      if (!puzzle) throw new CrossError(404, 'no_session', '还没有开始。');
      if (puzzle.finished) throw new CrossError(409, 'finished', '这一局已经结束了。');
      const text = normalizeGuess(body.text);
      if (!text) throw new CrossError(400, 'empty_guess', '写一句诗。');
      puzzle.guesses += 1;
      const entry = puzzle.entries.find(e => e.text === text);
      let message;
      let correct = false;
      if (!entry) {
        puzzle.wrong += 1;
        message = '题里没有这一句。';
      } else if (entry.filled) {
        message = '这一句已经填过了。';
      } else {
        for (const [r, c] of entry.coords) puzzle.filled.add(`${r},${c}`);
        entry.filled = true;
        correct = true;
        message = '填上了：' + entry.text;
        const blanks = [...puzzle.cellChars.keys()].filter(k => !puzzle.given.get(k));
        if (blanks.every(k => puzzle.filled.has(k))) {
          puzzle.finished = true;
          puzzle.finishedAt = Date.now();
          message = '全部填完。';
        }
      }
      return sendJson(res, 200, { state: stateOf(puzzle), correct, message });
    }

    if (rest[0] === 'giveup' && method === 'POST') {
      const puzzle = sessions.get(token);
      if (!puzzle) throw new CrossError(404, 'no_session', '还没有开始。');
      if (puzzle.finished) throw new CrossError(409, 'finished', '这一局已经结束了。');
      puzzle.finished = true;
      puzzle.gaveUp = true;
      puzzle.finishedAt = Date.now();
      return sendJson(res, 200, { state: stateOf(puzzle) });
    }

    if (rest[0] === 'next' && method === 'POST') {
      const puzzle = buildPuzzle();
      sessions.set(token, puzzle);
      return sendJson(res, 200, { state: stateOf(puzzle) });
    }

    if (rest[0] === 'end' && method === 'POST') {
      sessions.delete(token);
      return sendJson(res, 200, { ended: true });
    }

    throw new CrossError(404, 'not_found', '没有这个动作。');
  } catch (err) {
    if (err instanceof CrossError) {
      sendJson(res, err.status, { error: { code: err.code, message: err.message } });
    } else {
      console.error(err);
      sendJson(res, 500, { error: { code: 'internal', message: '服务出了点问题，稍后再试。' } });
    }
  }
  return true;
}
