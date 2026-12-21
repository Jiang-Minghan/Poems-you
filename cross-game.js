// 诗在必得：单人诗词填字。
// 从常用诗句里随机抽若干句，横竖交错放在不超过 20×20 的盘面上，
// 交叉格一律给出，其余格只给一部分字；玩家输入整句来填。

import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';

const LIB_POOL = JSON.parse(readFileSync(new URL('./data/library-pool.json', import.meta.url), 'utf8'));
let LIB_POEM_MAP = {};
try {
  LIB_POEM_MAP = JSON.parse(readFileSync(new URL('./data/library-poem-map.json', import.meta.url), 'utf8'));
} catch {}
const TIERS = {
  core: Array.isArray(LIB_POOL.textbook) ? LIB_POOL.textbook : [],
  medium: Array.isArray(LIB_POOL.extension) ? LIB_POOL.extension : [],
  advanced: [],
};
const POEM_MAP = LIB_POEM_MAP;
const POOL = [...TIERS.core, ...TIERS.medium, ...TIERS.advanced];
const tierOf = new Map();
const RECENT_POEM = new Set();
const RECENT_LINES = new Set();
const RECENT_HEAT = new Map();
for (const tier of ['core', 'medium', 'advanced']) {
  for (const line of TIERS[tier]) if (!tierOf.has(line)) tierOf.set(line, tier);
}
const sessions = new Map();
const SIZE = 24;
const TARGET_LINES = 56;
// 每局配额：教材/常见句 34（约 60%）、扩展唐宋句 19、文学史进阶句 3（不超过 4）
// 每局配额：教材库 : 拓展库 = 3 : 2（教材 34 句 + 拓展 22 句 = 56 句）
const QUOTAS = { core: 34, medium: 22, advanced: 0 };
const LAYOUT_ATTEMPTS = 1;
const LAYOUT_TRIES = 12;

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

const posIndex = new Map();
for (const text of POOL) {
  for (let j = 0; j < text.length; j += 1) {
    const ch = text[j];
    if (!posIndex.has(ch)) posIndex.set(ch, new Map());
    const byPos = posIndex.get(ch);
    if (!byPos.has(j)) byPos.set(j, []);
    byPos.get(j).push(text);
  }
}

function randomLine() {
  return POOL[crypto.randomInt(POOL.length)];
}

function randomLineFrom(tier) {
  const list = TIERS[tier] || [];
  if (!list.length) return null;
  return list[crypto.randomInt(list.length)];
}

// A board should reach the 7:4 quota; retry a few layouts when a tier falls short.
function fillShortfall(best) {
  let short = 0;
  for (const tier of ['core', 'medium']) {
    const want = QUOTAS[tier];
    const have = best.lines.filter(l => tierOf.get(l.text) === tier).length;
    if (have < want) short += want - have;
  }
  return short;
}

function layoutOnce() {
  const used = new Set();
  const cells = new Map(); // "r,c" -> char
  const lines = [];
  const counts = { core: 0, medium: 0, advanced: 0 };
  const poemOf = line => POEM_MAP[line] || line;
  const poemCounts = new Map();
  const addPoem = line => {
    const key = poemOf(line);
    poemCounts.set(key, (poemCounts.get(key) || 0) + 1);
  };
  const first = randomLineFrom('core') || randomLine();
  used.add(first);
  counts[tierOf.get(first)] += 1;
  addPoem(first);
  const r0 = 10;
  const c0 = 8;
  for (let i = 0; i < first.length; i += 1) cells.set(`${r0},${c0 + i}`, first[i]);
  lines.push({ text: first, dir: 'h', r: r0, c: c0 });

  while (lines.length < TARGET_LINES) {
    let minR = Infinity;
    let maxR = -Infinity;
    let minC = Infinity;
    let maxC = -Infinity;
    for (const key of cells.keys()) {
      const [r, c] = key.split(',').map(Number);
      minR = Math.min(minR, r); maxR = Math.max(maxR, r);
      minC = Math.min(minC, c); maxC = Math.max(maxC, c);
    }
    let bestCand = null;
    let bestScore = -1;
    let ties = 0;
    const seen = new Set();
    for (const [key, ch] of cells) {
      const [r, c] = key.split(',').map(Number);
      const byPos = posIndex.get(ch);
      if (!byPos) continue;
      for (const [j, list] of byPos) {
        for (const text of list) {
          if (used.has(text)) continue;
          const tier = tierOf.get(text);
          if (!tier || counts[tier] >= QUOTAS[tier]) continue;
          if ((poemCounts.get(poemOf(text)) || 0) >= 2) continue;
          for (const dir of ['h', 'v']) {
            const nr = dir === 'v' ? r - j : r;
            const nc = dir === 'h' ? c - j : c;
            const sig = text + '|' + dir + '|' + nr + '|' + nc;
            if (seen.has(sig)) continue;
            seen.add(sig);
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
            if (!ok || fresh === 0) continue;
            let nMinR = minR, nMaxR = maxR, nMinC = minC, nMaxC = maxC;
            for (let i = 0; i < text.length; i += 1) {
              const rr = dir === 'v' ? nr + i : nr;
              const cc = dir === 'h' ? nc + i : nc;
              nMinR = Math.min(nMinR, rr); nMaxR = Math.max(nMaxR, rr);
              nMinC = Math.min(nMinC, cc); nMaxC = Math.max(nMaxC, cc);
            }
            if (nMaxR - nMinR + 1 > SIZE || nMaxC - nMinC + 1 > SIZE) continue;
            // 评分按字长归一：交叉多不因句子长而占便宜；随机项让候选有选择空间；
            // 最近出现 / 过热的长句降权，避免总是那几句霸屏。
            const heat = RECENT_HEAT.get(text) || 0;
            const len = text.length;
            // 长度倾向：大多数句子落在 5-7 字（长句不再因字多占便宜，短句也不过度集中）；
            // 评分按字长归一，随机项留出选择空间，最近出现过多的句子降权。
            const lenBias = len >= 5 && len <= 7 ? 0 : -0.08;
            const score = overlap / text.length + lenBias + Math.random() * 0.9 - heat * 0.02;
            if (score > bestScore) {
              bestScore = score;
              bestCand = { text, dir, r: nr, c: nc, overlap, fresh };
            }
          }
        }
      }
    }
    if (!bestCand) break;
    for (let i = 0; i < bestCand.text.length; i += 1) {
      const rr = bestCand.dir === 'v' ? bestCand.r + i : bestCand.r;
      const cc = bestCand.dir === 'h' ? bestCand.c + i : bestCand.c;
      cells.set(`${rr},${cc}`, bestCand.text[i]);
    }
    used.add(bestCand.text);
    counts[tierOf.get(bestCand.text)] += 1;
    addPoem(bestCand.text);
    lines.push(bestCand);
  }
  return { cells, lines };
}

function generateLayout() {
  let best = null;
  for (let i = 0; i < LAYOUT_TRIES; i += 1) {
    const candidate = layoutOnce();
    if (!candidate.lines.length) continue;
    const bestShort = best ? fillShortfall(best) : Infinity;
    const candShort = fillShortfall(candidate);
    if (!best || candShort < bestShort || (candShort === bestShort && candidate.cells.size > best.cells.size)) {
      best = candidate;
    }
    if (candShort === 0) break;
  }
  if (best) {
    for (const line of best.lines) {
      const key = POEM_MAP[line.text] || line.text;
      RECENT_POEM.add(key);
      RECENT_LINES.add(line.text);
      RECENT_HEAT.set(line.text, (RECENT_HEAT.get(line.text) || 0) + 1);
    }
    if (RECENT_POEM.size > 60) { const it = RECENT_POEM.values(); for (let i = 0; i < 20; i++) { const v = it.next().value; if (v === undefined) break; RECENT_POEM.delete(v); } }
    if (RECENT_LINES.size > 300) { const it = RECENT_LINES.values(); for (let i = 0; i < 100; i++) { const v = it.next().value; if (v === undefined) break; RECENT_LINES.delete(v); } }
  }
  return best;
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
      const pool = free.length ? free : keys;
      if (pool.length) given.delete(pool[crypto.randomInt(pool.length)]);
    }
  }

  // 唯一答案：对每一句，补足提示字，使它成为整个句库里唯一符合现有提示的句子
  const byLen = {};
  for (const line of POOL) {
    if (!byLen[line.length]) byLen[line.length] = [];
    byLen[line.length].push(line);
  }
  for (const line of placed) {
    const keys = line.coords.map(([r, c]) => `${r},${c}`);
    const len = line.text.length;
    for (;;) {
      const visible = keys.map((k, i) => (given.get(k) ? line.text[i] : null));
      const rival = byLen[len].find(cand => cand !== line.text
        && visible.every((ch, i) => ch === null || cand[i] === ch));
      if (!rival) break;
      const free = keys.map((k, i) => i).filter(i => !given.get(keys[i]));
      if (!free.length) break;
      given.set(keys[free[crypto.randomInt(free.length)]], true);
    }
  }

  // 每句至少留一个空格：若某句全是交叉格，改留一个字为空格，并把穿过该格的同格内容一并留空。
  for (const line of placed) {
    const keys = line.coords.map(([r, c]) => `${r},${c}`);
    if (keys.every(k => given.get(k))) {
      const pickKey = keys[crypto.randomInt(keys.length)];
      const [pr, pc] = pickKey.split(',').map(Number);
      for (const other of placed) {
        if (other.coords.some(([r, c]) => r === pr && c === pc)) {
          const idx = other.coords.findIndex(([r, c]) => r === pr && c === pc);
          given.delete(other.coords.map(([r, c]) => `${r},${c}`)[idx]);
        }
      }
    }
  }

  // 开空格后再次补足提示字，保证每句仍能被唯一确定（保持每句至少一个空格）
  for (const line of placed) {
    const keys = line.coords.map(([r, c]) => `${r},${c}`);
    const len = line.text.length;
    for (;;) {
      const visible = keys.map((k, i) => (given.get(k) ? line.text[i] : null));
      const rival = byLen[len].find(cand => cand !== line.text
        && visible.every((ch, i) => ch === null || cand[i] === ch));
      if (!rival) break;
      const free = keys.map((k, i) => i).filter(i => !given.get(keys[i]));
      if (free.length <= 1) break;
      given.set(keys[free[crypto.randomInt(free.length)]], true);
    }
  }

  // 在保证唯一的前提下，把提示字补到整盘约 35%（每句保留至少一个空位），避免过多或过少
  const totalCells = cellMap.size;
  const targetGiven = Math.round(totalCells * 0.35);
  const spare = [];
  for (const line of placed) {
    const keys = line.coords.map(([r, c]) => `${r},${c}`);
    const free = keys.filter(k => !given.get(k));
    if (free.length > 1) spare.push({ keys: free.slice() });
  }
  while (given.size < targetGiven && spare.length) {
    const idx = crypto.randomInt(spare.length);
    const entry = spare[idx];
    if (entry.keys.length <= 1) { spare.splice(idx, 1); continue; }
    const pick = crypto.randomInt(entry.keys.length);
    const key = entry.keys.splice(pick, 1)[0];
    if (!given.get(key)) given.set(key, true);
    if (entry.keys.length <= 1) spare.splice(idx, 1);
  }

  // 最终保证：每句至少留一个空格（不因补提示字或开空格后反而被填满）
  for (const line of placed) {
    const keys = line.coords.map(([r, c]) => `${r},${c}`);
    if (keys.every(k => given.get(k))) {
      const pickKey = keys[crypto.randomInt(keys.length)];
      const [pr, pc] = pickKey.split(',').map(Number);
      for (const other of placed) {
        const idx = other.coords.findIndex(([r, c]) => r === pr && c === pc);
        if (idx >= 0) given.delete(other.coords.map(([r, c]) => `${r},${c}`)[idx]);
      }
    }
  }

  // 保证唯一答案：若某句因为留空（或交叉格变化）重新出现歧义，则继续补提示字，
  // 直到没有 rival；补字若把某句填满则再放开一格并交给下一轮唯一性检查。
  for (let pass = 0; pass < 12; pass += 1) {
    let changed = false;
    for (const line of placed) {
      const keys = line.coords.map(([r, c]) => `${r},${c}`);
      const len = line.text.length;
      for (;;) {
        const visible = keys.map((k, i) => (given.get(k) ? line.text[i] : null));
        const rival = byLen[len].find(cand => cand !== line.text
          && visible.every((ch, i) => ch === null || cand[i] === ch));
        if (!rival) break;
        const free = keys.map((k, i) => i).filter(i => !given.get(keys[i]));
        if (!free.length) break;
        given.set(keys[free[crypto.randomInt(free.length)]], true);
        changed = true;
      }
    }
    // keep at least one blank per line
    for (const line of placed) {
      const keys = line.coords.map(([r, c]) => `${r},${c}`);
      if (keys.every(k => given.get(k))) {
        const pickKey = keys[crypto.randomInt(keys.length)];
        const [pr, pc] = pickKey.split(',').map(Number);
        for (const other of placed) {
          const idx = other.coords.findIndex(([r, c]) => r === pr && c === pc);
          if (idx >= 0) {
            const k = other.coords.map(([r, c]) => `${r},${c}`)[idx];
            if (given.get(k)) { given.delete(k); changed = true; }
          }
        }
      }
    }
    if (!changed) break;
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
    filled: new Set(), // keys of cells revealed on the board
    solved: new Set(), // keys of cells actually guessed by the player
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
    // 只记录玩家猜出的格子；放弃后揭示的答案不算进填出率
    puzzle: {
      given: [...puzzle.given.keys()].filter(k => puzzle.given.get(k)),
      solved: [...puzzle.solved],
    },
    finished: puzzle.finished,
    gaveUp: puzzle.gaveUp,
    answers: puzzle.finished ? puzzle.entries.map(e => ({ text: e.text, filled: e.filled })) : null,
    startedAt: puzzle.startedAt,
    finishedAt: puzzle.finishedAt,
    ...extra,
  };
}

/* ------------------------------------------------------------------ *
 * 多人：诗在必得（闯关 / 自由）
 * ------------------------------------------------------------------ */

const rooms = new Map();
const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_ROOM_PLAYERS = 12;

function makeRoomCode() {
  for (let tries = 0; tries < 200; tries += 1) {
    let code = '';
    for (let i = 0; i < 4; i += 1) code += ROOM_CODE_CHARS[crypto.randomInt(ROOM_CODE_CHARS.length)];
    if (!rooms.has(code)) return code;
  }
  throw new CrossError(503, 'no_code', '开席失败，稍后再试。');
}

function makePlayerId() {
  return crypto.randomBytes(8).toString('hex');
}

function normalizeRoomName(raw) {
  return String(raw || '').trim().replace(/\s+/g, ' ').slice(0, 12);
}

function requireRoom(code) {
  const room = rooms.get(String(code || '').toUpperCase());
  if (!room) throw new CrossError(404, 'room_not_found', '这一席不在了。');
  return room;
}

function roomPlayerByToken(room, token) {
  return room.players.find(p => p.token === token);
}

function requireRoomPlayer(room, token) {
  const player = roomPlayerByToken(room, token);
  if (!player) throw new CrossError(403, 'not_in_room', '你还不在这席间。');
  return player;
}

function activeRoomPlayers(room) {
  return room.players.filter(p => !p.left);
}

function publicRoomPlayer(room, player) {
  return {
    id: player.id,
    name: player.name,
    isHost: player.id === room.hostId,
    left: Boolean(player.left),
  };
}

function roomInfo(room, viewer) {
  const contributors = [...room.contributors.values()];
  const participants = room.mode === 'free'
    ? contributors
    : room.players.map(p => p.name);
  return {
    code: room.code,
    mode: room.mode,
    phase: room.phase,
    isHost: room.hostId === viewer.id,
    you: { id: viewer.id, name: viewer.name },
    players: activeRoomPlayers(room).map(p => publicRoomPlayer(room, p)),
    contributors,
    participants,
  };
}

function roomBaseState(room) {
  return {
    rows: SIZE,
    cols: SIZE,
    cells: [],
    blankCount: 0,
    solvedCount: 0,
    fillRate: 0,
    guesses: 0,
    wrong: 0,
    puzzle: { given: [], solved: [] },
    finished: false,
    gaveUp: false,
    answers: null,
    startedAt: room.startedAt || null,
    finishedAt: room.finishedAt || null,
  };
}

function roomState(room, viewer) {
  const info = roomInfo(room, viewer);
  if (room.mode === 'race') {
    const base = room.puzzle ? stateOf(room.puzzle) : roomBaseState(room);
    return {
      ...base,
      finished: room.phase === 'done' || Boolean(base.finished),
      gaveUp: Boolean(base.gaveUp),
      room: info,
    };
  }
  const cells = [];
  for (let r = 0; r < SIZE; r += 1) {
    for (let c = 0; c < SIZE; c += 1) {
      const ch = room.board.get(`${r},${c}`) || '';
      cells.push({ r, c, ch, given: false, filled: Boolean(ch) });
    }
  }
  return {
    ...roomBaseState(room),
    rows: SIZE,
    cols: SIZE,
    cells,
    filledCount: room.board.size,
    finished: room.phase === 'done',
    room: info,
  };
}

function roomNextHost(room) {
  const next = activeRoomPlayers(room)[0];
  room.hostId = next ? next.id : null;
}

function roomStart(room) {
  if (room.mode === 'race') room.puzzle = buildPuzzle();
  else room.board = new Map();
  room.phase = 'playing';
  room.contributors = new Map();
  room.startedAt = Date.now();
  room.finishedAt = null;
}

function roomGenerateNext(room) {
  if (room.mode === 'race') room.puzzle = buildPuzzle();
  else room.board = new Map();
  room.phase = 'playing';
  room.contributors = new Map();
  room.startedAt = Date.now();
  room.finishedAt = null;
}

function validFreeCells(room, cells) {
  if (!Array.isArray(cells) || cells.length < 1 || cells.length > SIZE) return null;
  const coords = [];
  const seen = new Set();
  for (const raw of cells) {
    if (!Array.isArray(raw) || raw.length !== 2) return null;
    const r = Number(raw[0]);
    const c = Number(raw[1]);
    if (!Number.isInteger(r) || !Number.isInteger(c)) return null;
    if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) return null;
    const key = `${r},${c}`;
    if (seen.has(key)) return null;
    seen.add(key);
    coords.push([r, c]);
  }
  const rows = coords.map(([r]) => r);
  const cols = coords.map(([, c]) => c);
  const sameRow = rows.every(r => r === rows[0]);
  const sameCol = cols.every(c => c === cols[0]);
  if (!sameRow && !sameCol) return null;
  if (sameRow) {
    const min = Math.min(...cols);
    const max = Math.max(...cols);
    if (max - min + 1 !== cols.length) return null;
  } else {
    const min = Math.min(...rows);
    const max = Math.max(...rows);
    if (max - min + 1 !== rows.length) return null;
  }
  return coords;
}

async function handleCrossRooms(req, res, method, rest, token, body) {
  if (rest.length === 1 && method === 'POST') {
    const name = normalizeRoomName(body.name);
    if (!name) throw new CrossError(400, 'bad_name', '先留一个雅号吧。');
    if (body.mode !== 'race' && body.mode !== 'free') throw new CrossError(400, 'bad_mode', '模式不对。');
    const code = makeRoomCode();
    const player = {
      id: makePlayerId(), name, token, joinedAt: Date.now(), left: false,
    };
    const room = {
      code,
      mode: body.mode,
      hostId: player.id,
      phase: 'lobby',
      players: [player],
      contributors: new Map(),
      puzzle: null,
      board: new Map(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedAt: null,
      finishedAt: null,
    };
    rooms.set(code, room);
    return sendJson(res, 201, { state: roomState(room, player) });
  }

  const code = rest[1];
  const room = requireRoom(code);

  if (rest.length === 2 && method === 'GET') {
    const player = requireRoomPlayer(room, token);
    return sendJson(res, 200, { state: roomState(room, player) });
  }

  if (rest.length === 3 && method === 'POST') {
    const action = rest[2];
    if (action === 'join') {
      const name = normalizeRoomName(body.name);
      if (!name) throw new CrossError(400, 'bad_name', '先留一个雅号吧。');
      const existing = roomPlayerByToken(room, token);
      if (existing) {
        existing.left = false;
        if (!existing.name) existing.name = name;
        room.updatedAt = Date.now();
        return sendJson(res, 200, { state: roomState(room, existing) });
      }
      if (activeRoomPlayers(room).some(p => p.name === name)) {
        throw new CrossError(409, 'name_taken', '这个雅号已经有人用了。');
      }
      if (activeRoomPlayers(room).length >= MAX_ROOM_PLAYERS) {
        throw new CrossError(409, 'room_full', '这一席坐满了。');
      }
      const player = {
        id: makePlayerId(), name, token, joinedAt: Date.now(), left: false,
      };
      room.players.push(player);
      room.updatedAt = Date.now();
      return sendJson(res, 200, { state: roomState(room, player) });
    }

    const player = requireRoomPlayer(room, token);

    if (action === 'leave') {
      player.left = true;
      if (room.hostId === player.id) roomNextHost(room);
      if (activeRoomPlayers(room).length === 0) {
        rooms.delete(room.code);
        return sendJson(res, 200, { left: true });
      }
      room.updatedAt = Date.now();
      return sendJson(res, 200, { left: true });
    }

    if (action === 'start') {
      if (room.hostId !== player.id) throw new CrossError(403, 'not_host', '只有席主能开这一局。');
      if (room.phase !== 'lobby') throw new CrossError(409, 'started', '这一局已经开始了。');
      roomStart(room);
      room.updatedAt = Date.now();
      return sendJson(res, 200, { state: roomState(room, player) });
    }

    if (action === 'next') {
      roomGenerateNext(room);
      room.updatedAt = Date.now();
      return sendJson(res, 200, { state: roomState(room, player) });
    }

    if (action === 'end') {
      if (room.phase === 'lobby') throw new CrossError(409, 'not_playing', '还没开始。');
      room.phase = 'done';
      room.finishedAt = Date.now();
      room.updatedAt = Date.now();
      return sendJson(res, 200, { state: roomState(room, player) });
    }

    if (room.mode === 'race') {
      if (action === 'guess') {
        if (room.phase !== 'playing' || !room.puzzle) throw new CrossError(409, 'not_playing', '现在不能猜。');
        const puzzle = room.puzzle;
        if (puzzle.finished) throw new CrossError(409, 'finished', '这一局已经结束了。');
        const text = normalizeGuess(body.text);
        if (!text) throw new CrossError(400, 'empty_guess', '写一句诗。');
        room.contributors.set(player.id, player.name);
        puzzle.guesses += 1;
        let entry = puzzle.entries.find(e => e.text === text);
        if (!entry) {
          const chars = [...text];
          entry = puzzle.entries.find(e => !e.filled && e.text.length === text.length
            && [...e.text].filter((ch, i) => ch !== chars[i]).length === 1);
        }
        let message;
        let correct = false;
        if (!entry) {
          puzzle.wrong += 1;
          message = '题里没有这一句。';
        } else if (entry.filled) {
          message = '这一句已经填过了。';
        } else {
          for (const [r, c] of entry.coords) {
            puzzle.filled.add(`${r},${c}`);
            puzzle.solved.add(`${r},${c}`);
          }
          entry.filled = true;
          correct = true;
          message = '填上了：' + entry.text + (entry.text !== text ? '（已按原句更正）' : '');
          const blanks = [...puzzle.cellChars.keys()].filter(k => !puzzle.given.get(k));
          if (blanks.every(k => puzzle.filled.has(k))) {
            puzzle.finished = true;
            puzzle.finishedAt = Date.now();
            room.phase = 'done';
            room.finishedAt = Date.now();
            message = '全部填完。';
          }
        }
        room.updatedAt = Date.now();
        return sendJson(res, 200, { state: roomState(room, player), correct, message });
      }

      if (action === 'giveup') {
        if (room.phase !== 'playing' || !room.puzzle) throw new CrossError(409, 'not_playing', '现在不能放弃。');
        const puzzle = room.puzzle;
        if (puzzle.finished) throw new CrossError(409, 'finished', '这一局已经结束了。');
        room.contributors.set(player.id, player.name);
        puzzle.finished = true;
        puzzle.gaveUp = true;
        for (const e of puzzle.entries) {
          e.filled = true;
          for (const [r, c] of e.coords) puzzle.filled.add(`${r},${c}`);
        }
        puzzle.finishedAt = Date.now();
        room.phase = 'done';
        room.finishedAt = Date.now();
        room.updatedAt = Date.now();
        return sendJson(res, 200, { state: roomState(room, player) });
      }
    }

    if (room.mode === 'free' && action === 'fill') {
      if (room.phase !== 'playing') throw new CrossError(409, 'not_playing', '现在不能落笔。');
      const coords = validFreeCells(room, body.cells);
      if (!coords) throw new CrossError(400, 'bad_cells', '只能横着或竖着选连续的一串格子。');
      const text = normalizeGuess(body.text);
      if (!text) throw new CrossError(400, 'empty_text', '写一句诗。');
      if ([...text].length !== coords.length) {
        throw new CrossError(400, 'length_mismatch', '字数和格子数不一样。');
      }
      const chars = [...text];
      for (let i = 0; i < coords.length; i += 1) {
        const [r, c] = coords[i];
        const existing = room.board.get(`${r},${c}`);
        if (existing && existing !== chars[i]) {
          throw new CrossError(409, 'conflict', '和已填的字冲突了。');
        }
      }
      for (let i = 0; i < coords.length; i += 1) {
        const [r, c] = coords[i];
        room.board.set(`${r},${c}`, chars[i]);
      }
      room.contributors.set(player.id, player.name);
      room.updatedAt = Date.now();
      return sendJson(res, 200, { state: roomState(room, player), message: '落笔了。' });
    }
  }

  throw new CrossError(404, 'not_found', '没有这个动作。');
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

    if (rest[0] === 'rooms') {
      await handleCrossRooms(req, res, method, rest, token, body);
      return true;
    }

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
      let entry = puzzle.entries.find(e => e.text === text);
      if (!entry) {
        // 允许一个错字：长度相同且只差一个字的未填句也算命中
        const chars = [...text];
        entry = puzzle.entries.find(e => !e.filled && e.text.length === text.length
          && [...e.text].filter((ch, i) => ch !== chars[i]).length === 1);
      }
      let message;
      let correct = false;
      if (!entry) {
        puzzle.wrong += 1;
        message = '题里没有这一句。';
      } else if (entry.filled) {
        message = '这一句已经填过了。';
      } else {
        for (const [r, c] of entry.coords) { puzzle.filled.add(`${r},${c}`); puzzle.solved.add(`${r},${c}`); }
        entry.filled = true;
        correct = true;
        message = '填上了：' + entry.text + (entry.text !== text ? '（已按原句更正）' : '');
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
      // 放弃后：把答案直接填进格子（计入已填），不再单列答案
      for (const e of puzzle.entries) {
        e.filled = true;
        for (const [r, c] of e.coords) puzzle.filled.add(`${r},${c}`);
      }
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

export { buildPuzzle, POOL };
