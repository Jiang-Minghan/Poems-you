import crypto from 'node:crypto';

// Two small party games that share the same server:
//   诗之毫厘 — a chain of poems, each player sees only the line before them.
//   诗面埋伏 — a "who is the undercover" word game played with poem lines.
// Each game keeps its own in-memory rooms and its own small HTTP surface.

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BODY_LIMIT = 16 * 1024;
const MAX_PLAYERS = 16;

const haoliRooms = new Map();
const maifuRooms = new Map();

class GameError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function now() {
  return Date.now();
}

function makeId() {
  return crypto.randomBytes(5).toString('hex');
}

function makeCode(rooms) {
  for (let i = 0; i < 200; i += 1) {
    let code = '';
    for (let j = 0; j < 4; j += 1) {
      code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  throw new GameError(503, 'no_code', '开席失败，稍后再试。');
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
      if (size > BODY_LIMIT) {
        reject(new GameError(413, 'too_large', '提交的内容太长了。'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new GameError(400, 'bad_json', '请求格式不对。'));
      }
    });
    req.on('error', reject);
  });
}

function normalizeName(raw) {
  if (typeof raw !== 'string') return '';
  const name = raw.trim().replace(/\s+/g, ' ').slice(0, 12);
  if (name === '诗灵') return '';
  return name;
}

function validToken(token) {
  return typeof token === 'string' && /^[a-z0-9]{8,64}$/i.test(token);
}

/** Write-one-line rules shared by both games. */
function cleanLine(raw) {
  if (typeof raw !== 'string') throw new GameError(400, 'bad_text', '写一句诗吧。');
  let text = raw.normalize('NFC').replace(/[\r\n]+/g, '');
  if (/[。．.!！?？;；:：…]/.test(text)) {
    throw new GameError(400, 'end_punctuation', '不要用句号、问号这类收句符号。');
  }
  text = text.replace(/[,，、]/g, '，').replace(/[^\p{Script=Han}，]/gu, '');
  text = text.replace(/，{2,}/g, '，').replace(/^，+|，+$/g, '');
  if (!text) throw new GameError(400, 'empty_text', '写一句诗吧。');
  if ([...text].length > 12) throw new GameError(400, 'too_long', '一句不超过 12 个字。');
  return text;
}

function playerByToken(room, token) {
  if (!validToken(token)) return null;
  return room.players.find(p => p.token === token) || null;
}

function requireRoom(rooms, code) {
  const room = rooms.get(String(code || '').toUpperCase());
  if (!room) throw new GameError(404, 'room_not_found', '这一席不在了，检查一下邀请码。');
  return room;
}

function requirePlayer(room, token) {
  const player = playerByToken(room, token);
  if (!player) throw new GameError(403, 'not_in_room', '你还不在这席间，重新入席吧。');
  return player;
}

function nextHost(room) {
  const rest = room.players.filter(p => p.id !== room.hostId);
  const pool = room.order && room.order.length ? room.order : rest.map(p => p.id);
  for (const id of pool) {
    if (id !== room.hostId && room.players.some(p => p.id === id)) return id;
  }
  return rest.length ? rest[0].id : null;
}

function requireHost(room, player) {
  if (room.hostId !== player.id) throw new GameError(403, 'not_host', '只有席主能做这件事。');
}

function publicPlayer(room, player) {
  return {
    id: player.id,
    name: player.name,
    isHost: player.id === room.hostId,
    joinedAt: player.joinedAt,
  };
}

/* ------------------------------------------------------------------ *
 * 诗之毫厘
 * ------------------------------------------------------------------ */

const HAOLI_RHYMES = ['a', 'o', 'e', 'i/ü', 'u', 'ai', 'ei/ui', 'ao', 'ou/iu', 'ie/üe', 'an', 'en', 'in/un', 'ang', 'ing', 'eng/ong'];

const HAOLI_THEMES = [
  '春夜', '秋江', '离别', '归乡', '山寺', '孤舟', '明月', '旧友',
  '长安', '江南', '边塞', '雨夜', '登高', '落花', '酒席', '灯下',
  '早春', '晚秋', '雪后', '海边', '故园', '远方', '少年', '白头',
];

function haoliRhyme() {
  return HAOLI_RHYMES[crypto.randomInt(HAOLI_RHYMES.length)];
}

function haoliInspirations() {
  const pool = HAOLI_THEMES.slice();
  const picked = [];
  while (picked.length < 3 && pool.length) {
    picked.push(pool.splice(crypto.randomInt(pool.length), 1)[0]);
  }
  return picked;
}

function haoliState(room, viewer) {
  const rosterIds = room.order.length
    ? room.order.slice()
    : room.players.filter(p => !p.left).slice().sort((a, b) => a.joinedAt - b.joinedAt).map(p => p.id);
  const viewerIndex = rosterIds.indexOf(viewer.id);
  const total = rosterIds.length * 3;
  const current = room.phase === 'writing' ? haoliCurrent(room) : null;
  const finished = room.phase === 'done';
  const currentId = finished ? null : (current ? current.id : null);
  const previous = room.turns.length ? room.turns[room.turns.length - 1] : null;
  const showInspirations = !finished && viewerIndex === 0 && room.turns.length === 0;
  const sentences = rosterIds.map(id => {
    const player = room.players.find(p => p.id === id);
    const own = room.turns.filter(t => t.playerId === id).map(t => t.text);
    return { id, name: player ? player.name : '', sentences: own };
  });
  return {
    game: 'haoli',
    code: room.code,
    hostId: room.hostId,
    hostName: (room.players.find(p => p.id === room.hostId) || {}).name || '',
    phase: room.phase,
    inspirations: showInspirations ? room.inspirations : null,
    isFirst: viewerIndex === 0,
    players: rosterIds
      .map(id => room.players.find(p => p.id === id))
      .filter(p => p && (!p.left || p.id === viewer.id))
      .map(p => publicPlayer(room, p)),
    order: room.order.slice(),
    turn: room.turn,
    total,
    currentPlayerId: currentId,
    isMyTurn: currentId === viewer.id,
    rhyme: room.rhyme || null,
    needRhyme: currentId === viewer.id && room.turns.length % 2 === 1,
    previousText: previous && currentId === viewer.id ? previous.text : null,
    mySentences: room.turns.filter(t => t.playerId === viewer.id).map(t => t.text),
    sentences: finished ? sentences : [],
    chain: finished ? room.turns.map(turn => ({ name: turn.name, text: turn.text })) : [],
    serverNow: now(),
  };
}

function haoliCurrent(room) {
  const n = room.order.length;
  if (!n) return null;
  for (let i = 0; i < n; i += 1) {
    const pos = (room.turnPos + i) % n;
    const id = room.order[pos];
    const owner = room.players.find(p => p.id === id);
    if (!owner || owner.left) continue;
    const count = room.turns.filter(turn => turn.playerId === id).length;
    if (count < 3) return { id, pos };
  }
  return null;
}

function haoliFinish(room) {
  if (room.phase === 'done') return;
  room.phase = 'done';
  room.finishedAt = now();
  const index = room.order.indexOf(room.hostId);
  if (index >= 0 && room.order.length > 1) {
    room.hostId = room.order[(index + 1) % room.order.length];
  }
}

async function handleHaoli(req, res, url, parts) {
  // parts: api / haoli / ...
  const method = req.method;
  const rest = parts.slice(2);

  if (rest.length === 1 && rest[0] === 'rooms' && method === 'POST') {
    const body = await readJson(req);
    const name = normalizeName(body.name);
    if (!name) throw new GameError(400, 'bad_name', '先留一个雅号吧。');
    if (!validToken(body.token)) throw new GameError(400, 'bad_token', '入席凭证丢了，刷新页面再试。');
    const code = makeCode(haoliRooms);
    const room = {
      code,
      hostId: null,
      phase: 'lobby',
      players: [],
      order: [],
      theme: null,
      turns: [],
      turn: 0,
      createdAt: now(),
      updatedAt: now(),
    };
    haoliRooms.set(code, room);
    const player = { id: makeId(), name, token: body.token, joinedAt: now(), left: false };
    room.players.push(player);
    room.hostId = player.id;
    return sendJson(res, 201, { state: haoliState(room, player), you: { id: player.id, name: player.name } });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'join' && method === 'POST') {
    const room = requireRoom(haoliRooms, rest[1]);
    const body = await readJson(req);
    const name = normalizeName(body.name);
    if (!name) throw new GameError(400, 'bad_name', '先留一个雅号吧。');
    if (!validToken(body.token)) throw new GameError(400, 'bad_token', '入席凭证丢了，刷新页面再试。');
    const existing = playerByToken(room, body.token);
    if (existing) {
      existing.left = false;
      if (room.phase === 'writing' && !room.order.includes(existing.id)) room.order.push(existing.id);
      return sendJson(res, 200, { state: haoliState(room, existing), you: { id: existing.id, name: existing.name } });
    }
    if (room.phase !== 'lobby') throw new GameError(409, 'started', '这一局已经开始，等下一局吧。');
    if (room.players.filter(p => !p.left).length >= MAX_PLAYERS) throw new GameError(409, 'room_full', '这席坐满了。');
    if (room.players.some(p => !p.left && p.name === name)) throw new GameError(409, 'name_taken', '这个雅号已经有人用了。');
    const player = { id: makeId(), name, token: body.token, joinedAt: now(), left: false };
    room.players.push(player);
    room.updatedAt = now();
    return sendJson(res, 200, { state: haoliState(room, player), you: { id: player.id, name: player.name } });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'peek' && method === 'GET') {
    const room = requireRoom(haoliRooms, rest[1]);
    return sendJson(res, 200, {
      code: room.code,
      phase: room.phase,
      players: room.players.map(p => ({ name: p.name, isHost: p.id === room.hostId })),
    });
  }

  if (rest.length === 2 && rest[0] === 'rooms' && method === 'GET') {
    const room = requireRoom(haoliRooms, rest[1]);
    const player = requirePlayer(room, url.searchParams.get('token') || '');
    return sendJson(res, 200, { state: haoliState(room, player) });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'start' && method === 'POST') {
    const room = requireRoom(haoliRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    requireHost(room, player);
    if (room.phase === 'writing') throw new GameError(409, 'playing', '这一局还没结束。');
    const activePlayers = room.players.filter(p => !p.left);
    if (activePlayers.length < 2) throw new GameError(400, 'too_few', '至少两个人才能开席。');
    room.order = activePlayers.slice().sort((a, b) => a.joinedAt - b.joinedAt).map(p => p.id);
    room.phase = 'writing';
    room.inspirations = haoliInspirations();
    room.rhyme = haoliRhyme();
    room.turns = [];
    room.turn = 0;
    room.turnPos = 0;
    room.startedAt = now();
    room.updatedAt = now();
    return sendJson(res, 200, { state: haoliState(room, player) });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'write' && method === 'POST') {
    const room = requireRoom(haoliRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    if (room.phase !== 'writing') throw new GameError(409, 'not_playing', '现在不在写诗。');
    const current = haoliCurrent(room);
    if (!current || current.id !== player.id) throw new GameError(409, 'not_your_turn', '还没轮到你。');
    const text = cleanLine(body.text);
    room.turns.push({ playerId: player.id, name: player.name, text, at: now() });
    room.turn += 1;
    room.turnPos = (current.pos + 1) % Math.max(1, room.order.length);
    room.updatedAt = now();
    if (!haoliCurrent(room)) haoliFinish(room);
    return sendJson(res, 200, { state: haoliState(room, player) });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'leave' && method === 'POST') {
    const room = requireRoom(haoliRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    player.left = true;
    if (room.hostId === player.id) {
      room.hostId = nextHost(room);
    }
    if (room.players.every(p => p.left)) {
      haoliRooms.delete(room.code);
      return sendJson(res, 200, { left: true });
    }
    if (room.phase === 'writing') {
      if (!haoliCurrent(room)) haoliFinish(room);
    }
    room.updatedAt = now();
    return sendJson(res, 200, { left: true });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'end' && method === 'POST') {
    const room = requireRoom(haoliRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    requireHost(room, player);
    haoliFinish(room);
    room.updatedAt = now();
    return sendJson(res, 200, { state: haoliState(room, player) });
  }

  throw new GameError(404, 'not_found', '没有这个动作。');
}

/* ------------------------------------------------------------------ *
 * 诗面埋伏
 * ------------------------------------------------------------------ */

const MAIFU_GROUPS = {
  题材内容: ['送别', '写景', '咏物', '山水', '田园', '边塞征战', '羁旅', '登临', '纪游', '怀古咏史', '感遇', '叙事', '节令风俗', '农事劳动', '宫怨闺怨', '游仙', '讽喻', '民生疾苦', '读书', '隐逸闲适', '咏志励志'],
  节日: ['春节', '元宵', '寒食', '清明', '端午', '七夕', '中秋', '重阳'],
  风物: ['春天', '夏天', '秋天', '冬天', '写雨', '写雪', '写风', '写花', '梅花', '荷花', '菊花', '柳树', '月亮', '写山', '写水', '儿童', '写鸟', '写马'],
  情感意绪: ['思乡', '怀人', '离愁', '伤春悲秋', '爱国', '忧民', '哲理', '惜时', '怀才不遇', '兴亡故国', '孤寂愤懑', '眷恋', '贺庆', '闲适', '心花怒放'],
  对象关系: ['爱情', '友情', '亲情', '师恩'],
  身份: ['思妇', '征人'],
  风格: ['婉约', '豪放'],
  手法: ['托物言志', '借景抒情', '用典', '白描', '比兴', '夸张', '对比', '讽刺'],
};

const MAIFU_ROUNDS = 4;

/** 每次只从同一组里抽两种题材。 */
function pickPalette() {
  const groups = Object.values(MAIFU_GROUPS);
  const group = groups[crypto.randomInt(groups.length)];
  const first = crypto.randomInt(group.length);
  let second = crypto.randomInt(group.length - 1);
  if (second >= first) second += 1;
  return [group[first], group[second]];
}

function maifuAssign(room) {
  const [common, undercoverTheme] = pickPalette();
  const alive = room.players.filter(p => !p.left);
  const undercover = alive[crypto.randomInt(alive.length)];
  const themes = {};
  for (const player of alive) {
    themes[player.id] = player.id === undercover.id ? undercoverTheme : common;
  }
  room.game = {
    index: room.gameCount + 1,
    undercoverId: undercover.id,
    themes,
    round: 1,
    phase: 'writing',
    sentences: {},
    votes: {},
    result: null,
  };
  room.gameCount += 1;
  for (const player of alive) room.game.sentences[player.id] = [];
}

function scoreGame(room) {
  const game = room.game;
  const alive = room.players.filter(p => !p.left);
  const counts = {};
  for (const player of alive) counts[player.id] = 0;
  for (const target of Object.values(game.votes)) {
    if (counts[target] !== undefined) counts[target] += 1;
  }
  const maxVotes = Math.max(...Object.values(counts));
  const topIds = alive.filter(p => counts[p.id] === maxVotes).map(p => p.id);
  const undercoverVotes = counts[game.undercoverId];
  const deltas = {};
  if (topIds.length === 1 && topIds[0] === game.undercoverId) {
    for (const player of alive) deltas[player.id] = player.id === game.undercoverId ? 0 : 3;
  } else if (undercoverVotes === maxVotes) {
    for (const player of alive) {
      deltas[player.id] = topIds.includes(player.id) ? 0 : 2;
    }
  } else {
    for (const player of alive) {
      if (player.id === game.undercoverId) deltas[player.id] = 5;
      else if (counts[player.id] > undercoverVotes) deltas[player.id] = 0;
      else deltas[player.id] = 1;
    }
  }
  const entry = {
    index: game.index,
    undercoverId: game.undercoverId,
    undercoverName: (room.players.find(p => p.id === game.undercoverId) || {}).name || '',
    themes: { ...game.themes },
    sentences: Object.fromEntries(Object.entries(game.sentences).map(([id, list]) => [id, list.slice()])),
    votes: { ...game.votes },
    voteCounts: counts,
    deltas,
  };
  for (const player of alive) {
    room.scores[player.id] = (room.scores[player.id] || 0) + deltas[player.id];
  }
  room.history.push(entry);
  room.lastResult = entry;
}

function maifuState(room, viewer) {
  const game = room.game;
  if (!game) {
    const lobbyPlayers = room.players.map(p => ({
      ...publicPlayer(room, p),
      score: room.scores[p.id] || 0,
      theme: null,
      sentences: [],
      hasWritten: false,
    }));
    return {
      game: 'maifu',
      code: room.code,
      hostId: room.hostId,
      hostName: (room.players.find(p => p.id === room.hostId) || {}).name || '',
      phase: 'lobby',
      players: lobbyPlayers,
      myTheme: null,
      round: 0,
      rounds: MAIFU_ROUNDS,
      hasWritten: false,
      waitingFor: [],
      votesIn: 0,
      votesNeeded: room.players.length,
      myVote: null,
      lastResult: null,
      scores: room.scores,
      history: [],
      serverNow: now(),
    };
  }
  const done = room.phase === 'done';
  const revealThemes = done;
  const players = room.players.filter(p => !p.left).map(p => ({
    ...publicPlayer(room, p),
    score: room.scores[p.id] || 0,
    theme: revealThemes || p.id === viewer.id ? (game.themes[p.id] || null) : null,
    sentences: (game.sentences[p.id] || []).slice(),
    hasWritten: (game.sentences[p.id] || []).length >= game.round,
  }));
  const votesNeeded = room.players.length;
  const votesIn = Object.keys(game.votes).length;
  return {
    game: 'maifu',
    code: room.code,
    hostId: room.hostId,
    hostName: (room.players.find(p => p.id === room.hostId) || {}).name || '',
    phase: room.phase === 'done' ? 'done' : game.phase,
    players,
    myTheme: game.themes[viewer.id] || null,
    round: game.round,
    rounds: MAIFU_ROUNDS,
    hasWritten: (game.sentences[viewer.id] || []).length >= game.round,
    waitingFor: room.players.filter(p => (game.sentences[p.id] || []).length < game.round).map(p => p.name),
    votesIn,
    votesNeeded,
    myVote: game.votes[viewer.id] || null,
    canVote: room.phase === 'playing' && (
      game.phase === 'voting' || (game.phase === 'writing' && game.round >= 2)
    ),
    lastResult: room.lastResult || null,
    scores: room.scores,
    history: done ? room.history : [],
    serverNow: now(),
  };
}

async function handleMaifu(req, res, url, parts) {
  const method = req.method;
  const rest = parts.slice(2);

  if (rest.length === 1 && rest[0] === 'rooms' && method === 'POST') {
    const body = await readJson(req);
    const name = normalizeName(body.name);
    if (!name) throw new GameError(400, 'bad_name', '先留一个雅号吧。');
    if (!validToken(body.token)) throw new GameError(400, 'bad_token', '入席凭证丢了，刷新页面再试。');
    const code = makeCode(maifuRooms);
    const player = { id: makeId(), name, token: body.token, joinedAt: now(), left: false };
    const room = {
      code,
      hostId: player.id,
      phase: 'lobby',
      players: [player],
      scores: {},
      history: [],
      lastResult: null,
      gameCount: 0,
      game: null,
      createdAt: now(),
      updatedAt: now(),
    };
    maifuRooms.set(code, room);
    return sendJson(res, 201, { state: maifuState(room, player), you: { id: player.id, name: player.name } });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'join' && method === 'POST') {
    const room = requireRoom(maifuRooms, rest[1]);
    const body = await readJson(req);
    const name = normalizeName(body.name);
    if (!name) throw new GameError(400, 'bad_name', '先留一个雅号吧。');
    if (!validToken(body.token)) throw new GameError(400, 'bad_token', '入席凭证丢了，刷新页面再试。');
    const existing = playerByToken(room, body.token);
    if (existing) {
      existing.left = false;
      return sendJson(res, 200, { state: maifuState(room, existing), you: { id: existing.id, name: existing.name } });
    }
    if (room.phase !== 'lobby') throw new GameError(409, 'started', '这一局已经开始，等下一局吧。');
    if (room.players.filter(p => !p.left).length >= MAX_PLAYERS) throw new GameError(409, 'room_full', '这席坐满了。');
    if (room.players.some(p => p.name === name)) throw new GameError(409, 'name_taken', '这个雅号已经有人用了。');
    const player = { id: makeId(), name, token: body.token, joinedAt: now(), left: false };
    room.players.push(player);
    room.updatedAt = now();
    return sendJson(res, 200, { state: maifuState(room, player), you: { id: player.id, name: player.name } });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'peek' && method === 'GET') {
    const room = requireRoom(maifuRooms, rest[1]);
    return sendJson(res, 200, {
      code: room.code,
      phase: room.phase,
      players: room.players.map(p => ({ name: p.name, isHost: p.id === room.hostId })),
    });
  }

  if (rest.length === 2 && rest[0] === 'rooms' && method === 'GET') {
    const room = requireRoom(maifuRooms, rest[1]);
    const player = requirePlayer(room, url.searchParams.get('token') || '');
    return sendJson(res, 200, { state: maifuState(room, player) });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'start' && method === 'POST') {
    const room = requireRoom(maifuRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    requireHost(room, player);
    if (room.phase === 'playing') throw new GameError(409, 'playing', '这一局还没结束。');
    if (room.players.filter(p => !p.left).length < 3) throw new GameError(400, 'too_few', '至少三个人才能开局。');
    if (room.phase === 'done' || room.gameCount === 0) {
      room.scores = {};
      for (const p of room.players) room.scores[p.id] = 0;
      room.history = [];
      room.lastResult = null;
      room.gameCount = 0;
    }
    room.phase = 'playing';
    maifuAssign(room);
    room.lastResult = null;
    room.updatedAt = now();
    return sendJson(res, 200, { state: maifuState(room, player) });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'write' && method === 'POST') {
    const room = requireRoom(maifuRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    if (room.phase !== 'playing' || !room.game) {
      throw new GameError(409, 'not_writing', '现在不在写诗。');
    }
    if (room.game.votes[player.id]) {
      throw new GameError(409, 'voted', '你已经投过票了，不能再写。');
    }
    if (room.game.phase !== 'writing') {
      throw new GameError(409, 'not_writing', '现在不在写诗。');
    }
    const list = room.game.sentences[player.id] || [];
    if (list.length >= room.game.round) throw new GameError(409, 'already', '这一轮你已经写过了。');
    const text = cleanLine(body.text);
    list.push(text);
    room.game.sentences[player.id] = list;
    const alive = room.players.filter(p => !p.left);
    const allDone = alive.every(p => (room.game.sentences[p.id] || []).length >= room.game.round);
    if (allDone) {
      if (room.game.round === 1 || room.game.round >= MAIFU_ROUNDS) room.game.phase = 'voting';
      else room.game.round += 1;
    }
    room.updatedAt = now();
    return sendJson(res, 200, { state: maifuState(room, player) });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'vote' && method === 'POST') {
    const room = requireRoom(maifuRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    if (room.phase !== 'playing' || !room.game) {
      throw new GameError(409, 'not_voting', '现在不在投票。');
    }
    const canVoteNow = room.game.phase === 'voting'
      || (room.game.phase === 'writing' && room.game.round >= 2);
    if (!canVoteNow) {
      throw new GameError(409, 'not_voting', '现在不在投票。');
    }
    if (room.game.votes[player.id]) throw new GameError(409, 'voted', '你已经投过票了。');
    const targetId = String(body.targetId || '');
    const target = room.players.find(p => p.id === targetId);
    if (!target) throw new GameError(400, 'bad_target', '选一位在席的人。');
    if (target.id === player.id) throw new GameError(400, 'self_vote', '不能投自己。');
    room.game.votes[player.id] = target.id;
    const alive = room.players.filter(p => !p.left);
    if (Object.keys(room.game.votes).length >= alive.length) {
      const counts = {};
      for (const p of alive) counts[p.id] = 0;
      for (const target of Object.values(room.game.votes)) {
        if (counts[target] !== undefined) counts[target] += 1;
      }
      const underVotes = counts[room.game.undercoverId] || 0;
      const caught = underVotes > 0 && alive.every(p => p.id === room.game.undercoverId || counts[p.id] < underVotes);
      if (room.game.round === 1 && !caught) {
        room.game.votes = {};
        room.game.round = 2;
        room.game.phase = 'writing';
      } else {
        scoreGame(room);
        room.lastResult = room.history[room.history.length - 1];
        maifuAssign(room);
      }
    }
    room.updatedAt = now();
    return sendJson(res, 200, { state: maifuState(room, player) });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'leave' && method === 'POST') {
    const room = requireRoom(maifuRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    player.left = true;
    delete room.scores[player.id];
    if (room.hostId === player.id) {
      room.hostId = nextHost(room);
    }
    const alive = room.players.filter(p => !p.left);
    if (room.game) {
      delete room.game.votes[player.id];
      for (const [voter, target] of Object.entries(room.game.votes)) {
        if (target === player.id) delete room.game.votes[voter];
      }
      if (room.phase === 'playing' && alive.length) {
        if (room.game.phase === 'writing') {
          const allDone = alive.every(p => (room.game.sentences[p.id] || []).length >= room.game.round);
          if (allDone) {
            if (room.game.round >= MAIFU_ROUNDS) room.game.phase = 'voting';
            else room.game.round += 1;
          }
        } else if (room.game.phase === 'voting'
          && Object.keys(room.game.votes).length >= alive.length) {
          scoreGame(room);
          room.lastResult = room.history[room.history.length - 1];
          maifuAssign(room);
        }
      }
    }
    if (!alive.length) {
      maifuRooms.delete(room.code);
      return sendJson(res, 200, { left: true });
    }
    room.updatedAt = now();
    return sendJson(res, 200, { left: true });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'end' && method === 'POST') {
    const room = requireRoom(maifuRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    requireHost(room, player);
    room.phase = 'done';
    room.updatedAt = now();
    return sendJson(res, 200, { state: maifuState(room, player) });
  }

  throw new GameError(404, 'not_found', '没有这个动作。');
}

/* ------------------------------------------------------------------ */

export async function handlePartyGames(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean);
  const game = parts[1];
  if (game !== 'haoli' && game !== 'maifu') return false;
  try {
    if (game === 'haoli') await handleHaoli(req, res, url, parts);
    else await handleMaifu(req, res, url, parts);
  } catch (err) {
    if (err instanceof GameError) {
      sendJson(res, err.status, { error: { code: err.code, message: err.message } });
    } else {
      console.error(err);
      sendJson(res, 500, { error: { code: 'internal', message: '服务出了点问题，稍后再试。' } });
    }
  }
  return true;
}
