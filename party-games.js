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
  if (!player || player.left) throw new GameError(403, 'not_in_room', '你已不在这一席，重新入席吧。');
  return player;
}

function nextHost(room) {
  const rest = activePlayers(room).filter(p => p.id !== room.hostId);
  const pool = room.order && room.order.length ? room.order : rest.map(p => p.id);
  for (const id of pool) {
    if (id !== room.hostId && room.players.some(p => p.id === id)) return id;
  }
  return rest.length ? rest[0].id : null;
}

function activePlayers(room) {
  return room.players.filter(p => !p.left && !p.spectator);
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


function haoliRhyme() {
  return HAOLI_RHYMES[crypto.randomInt(HAOLI_RHYMES.length)];
}

function haoliState(room, viewer) {
  const rosterIds = (room.order.length
    ? room.order.slice()
    : activePlayers(room).slice().sort((a, b) => a.joinedAt - b.joinedAt).map(p => p.id))
    .filter(id => {
      const p = room.players.find(x => x.id === id);
      return Boolean(p) && !p.spectator;
    });
  const viewerIndex = rosterIds.indexOf(viewer.id);
  const total = rosterIds.length * 4;
  const current = room.phase === 'writing' ? haoliCurrent(room) : null;
  const finished = room.phase === 'done';
  const currentId = finished ? null : (current ? current.id : null);
  const previous = room.turns.length ? room.turns[room.turns.length - 1] : null;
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
    isHost: room.hostId === viewer.id,
    phase: room.phase,
    isFirst: viewer.id === (room.firstId || rosterIds[0]),
    players: rosterIds
      .map(id => room.players.find(p => p.id === id))
      .filter(p => p && !p.spectator && (!p.left || p.id === viewer.id))
      .map(p => publicPlayer(room, p)),
    order: room.order.slice(),
    orderMode: room.orderMode || 'fixed',
    turn: room.turn,
    total,
    currentPlayerId: currentId,
    isMyTurn: currentId === viewer.id,
    sentenceNo: currentId === viewer.id ? room.turns.length + 1 : null,
    lineMode: room.lineMode || null,
    modeChoice: viewer.id === (room.firstId || rosterIds[0]) && !room.lineMode && room.turns.length === 0 && room.phase === 'writing'
      ? ['seven', 'five', 'free']
      : null,
    patternChoice: room.lineMode === 'seven' && viewer.id === (room.firstId || rosterIds[0]) && !room.patternBase
      && room.turns.length <= 1 && room.phase === 'writing'
      ? ['A', 'B']
      : null,
    waitingForPattern: room.lineMode === 'seven' && !room.patternBase
      && room.turns.length > 0 && currentId === viewer.id,
    pingze: room.lineMode === 'seven' && currentId === viewer.id && haoliExpected(room, room.turns.length + 1)
      ? haoliExpected(room, room.turns.length + 1).text
      : null,
    pingzeRelation: room.lineMode === 'seven' && currentId === viewer.id && haoliExpected(room, room.turns.length + 1)
      ? haoliExpected(room, room.turns.length + 1).relation
      : null,
    rhyme: room.rhyme || null,
    needRhyme: currentId === viewer.id && room.turns.length % 2 === 1,
    previousText: previous && currentId === viewer.id ? previous.text : null,
    mySentences: room.turns.filter(t => t.playerId === viewer.id).map(t => t.text),
    sentences: finished || viewer.spectator ? sentences : [],
    chain: finished || viewer.spectator ? room.turns.map(turn => ({ name: turn.name, text: turn.text })) : [],
    isSpectator: Boolean(viewer.spectator),
    spectators: room.players.filter(p => p.spectator && !p.left).map(p => publicPlayer(room, p)),
    serverNow: now(),
  };
}

const HAOLI_PINGZE = { A: '2仄4平6仄', B: '2平4仄6平' };

function flipPattern(pattern) {
  return pattern === 'A' ? 'B' : 'A';
}

function haoliExpected(room, lineNo) {
  if (!room.patternBase) return null;
  let key = room.patternBase;
  let relation = null;
  for (let n = 2; n <= lineNo; n += 1) {
    relation = n % 2 === 0 ? '相对' : '相粘';
    if (relation === '相对') key = flipPattern(key);
  }
  return { key, relation, text: HAOLI_PINGZE[key] };
}

function haoliPickRandom(room) {
  const slots = [];
  for (const id of room.order) {
    const owner = room.players.find(p => p.id === id);
    if (!owner || owner.left || owner.spectator) continue;
    const count = room.turns.filter(turn => turn.playerId === id).length;
    for (let i = count; i < 4; i += 1) slots.push(id);
  }
  if (!slots.length) return null;
  return slots[crypto.randomInt(slots.length)];
}

function haoliCurrent(room) {
  if (room.orderMode === 'random') {
    let owner = room.players.find(p => p.id === room.currentId);
    let count = room.currentId
      ? room.turns.filter(turn => turn.playerId === room.currentId).length
      : 4;
    if (!owner || owner.left || owner.spectator || count >= 4) {
      room.currentId = haoliPickRandom(room);
      owner = room.players.find(p => p.id === room.currentId);
      count = room.currentId
        ? room.turns.filter(turn => turn.playerId === room.currentId).length
        : 4;
    }
    if (!room.currentId || !owner || count >= 4) return null;
    return { id: room.currentId, pos: Math.max(0, room.order.indexOf(room.currentId)) };
  }
  const n = room.order.length;
  if (!n) return null;
  for (let i = 0; i < n; i += 1) {
    const pos = (room.turnPos + i) % n;
    const id = room.order[pos];
    const owner = room.players.find(p => p.id === id);
    if (!owner || owner.left || owner.spectator) continue;
    const count = room.turns.filter(turn => turn.playerId === id).length;
    if (count < 4) return { id, pos };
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
      orderMode: 'fixed',
      currentId: null,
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
    room.order = [player.id];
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
      if (room.players.some(p => p.id !== existing.id && p.name === name)) {
        throw new GameError(409, 'name_taken', '这个雅号已经有人用了。');
      }
      if (existing.name !== name) {
        existing.name = name;
        for (const turn of room.turns) {
          if (turn.playerId === existing.id) turn.name = name;
        }
      }
      existing.left = false;
      if (room.phase === 'lobby') {
        existing.spectator = false;
        if (!room.order.includes(existing.id)) room.order.push(existing.id);
      } else {
        // 开局后能写的只有开局瞬间在席间的人；其余重进者一律观战。
        existing.spectator = !room.order.includes(existing.id);
      }
      room.updatedAt = now();
      return sendJson(res, 200, { state: haoliState(room, existing), you: { id: existing.id, name: existing.name } });
    }
    if (room.players.some(p => p.name === name)) throw new GameError(409, 'name_taken', '这个雅号已经有人用了。');
    const joiningAsSpectator = room.phase !== 'lobby';
    if (joiningAsSpectator) {
      if (room.players.filter(p => p.spectator && !p.left).length >= 8) {
        throw new GameError(409, 'room_full', '观战席满了。');
      }
    } else if (activePlayers(room).length >= MAX_PLAYERS) {
      throw new GameError(409, 'room_full', '这席坐满了。');
    }
    const player = { id: makeId(), name, token: body.token, joinedAt: now(), left: false, spectator: joiningAsSpectator };
    room.players.push(player);
    if (room.phase === 'lobby' && !room.order.includes(player.id)) room.order.push(player.id);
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

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'move' && method === 'POST') {
    const room = requireRoom(haoliRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    if (room.phase !== 'lobby') throw new GameError(409, 'started', '开局后不能再调整顺序。');
    const idx = room.order.indexOf(player.id);
    if (idx < 0) throw new GameError(409, 'not_in_order', '你不在写作顺序里。');
    const delta = body.direction === 'up' ? -1 : body.direction === 'down' ? 1 : 0;
    if (!delta) throw new GameError(400, 'bad_direction', '方向不对。');
    const target = idx + delta;
    if (target >= 0 && target < room.order.length) {
      [room.order[idx], room.order[target]] = [room.order[target], room.order[idx]];
    }
    room.updatedAt = now();
    return sendJson(res, 200, { state: haoliState(room, player) });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'order' && method === 'POST') {
    const room = requireRoom(haoliRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    requireHost(room, player);
    if (room.phase !== 'lobby') throw new GameError(409, 'started', '开局后不能再改顺序模式。');
    if (body.mode !== 'fixed' && body.mode !== 'random') {
      throw new GameError(400, 'bad_mode', '顺序模式不对。');
    }
    room.orderMode = body.mode;
    room.updatedAt = now();
    return sendJson(res, 200, { state: haoliState(room, player) });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'start' && method === 'POST') {
    const room = requireRoom(haoliRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    requireHost(room, player);
    if (room.phase === 'writing') throw new GameError(409, 'playing', '这一局还没结束。');
    const seatPlayers = activePlayers(room);
    if (seatPlayers.length < 2) throw new GameError(400, 'too_few', '至少两个人才能开席。');
    const activeIds = new Set(seatPlayers.map(p => p.id));
    const ordered = room.order.filter(id => activeIds.has(id));
    for (const p of seatPlayers.slice().sort((a, b) => a.joinedAt - b.joinedAt)) {
      if (!ordered.includes(p.id)) ordered.push(p.id);
    }
    room.order = ordered;
    room.phase = 'writing';
    room.patternBase = null;
    room.lineMode = null;
    room.rhyme = haoliRhyme();
    room.turns = [];
    room.turn = 0;
    room.turnPos = 0;
    room.currentId = room.orderMode === 'random' ? haoliPickRandom(room) : null;
    room.firstId = room.orderMode === 'random' ? room.currentId : (room.order[0] || null);
    room.startedAt = now();
    room.updatedAt = now();
    return sendJson(res, 200, { state: haoliState(room, player) });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'mode' && method === 'POST') {
    const room = requireRoom(haoliRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    if (room.phase !== 'writing') throw new GameError(409, 'not_playing', '现在不在写诗。');
    if (room.lineMode) throw new GameError(409, 'mode_set', '字数已经定了。');
    if (room.turns.length !== 0 || (room.firstId || room.order[0]) !== player.id) {
      throw new GameError(409, 'not_your_turn', '现在不能选字数。');
    }
    if (!['seven', 'five', 'free'].includes(body.mode)) throw new GameError(400, 'bad_mode', '字数选错了。');
    room.lineMode = body.mode;
    room.updatedAt = now();
    return sendJson(res, 200, { state: haoliState(room, player) });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'pattern' && method === 'POST') {
    const room = requireRoom(haoliRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    if (room.phase !== 'writing') throw new GameError(409, 'not_playing', '现在不在写诗。');
    if (room.lineMode !== 'seven') throw new GameError(409, 'no_pingze', '这一局不提示平仄。');
    if (room.patternBase) throw new GameError(409, 'pattern_set', '起句平仄已经定了。');
    if (room.turns.length > 1 || (room.firstId || room.order[0]) !== player.id) {
      throw new GameError(409, 'not_your_turn', '现在不能选平仄。');
    }
    if (body.pattern !== 'A' && body.pattern !== 'B') throw new GameError(400, 'bad_pattern', '平仄选错了。');
    room.patternBase = body.pattern;
    room.updatedAt = now();
    return sendJson(res, 200, { state: haoliState(room, player) });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'write' && method === 'POST') {
    const room = requireRoom(haoliRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    if (player.spectator) throw new GameError(403, 'spectator', '观战不能操作。');
    if (room.phase !== 'writing') throw new GameError(409, 'not_playing', '现在不在写诗。');
    const current = haoliCurrent(room);
    if (!current || current.id !== player.id) throw new GameError(409, 'not_your_turn', '还没轮到你。');
    if (!room.lineMode) {
      throw new GameError(400, 'need_mode', '先选择每句的字数。');
    }
    if (room.lineMode === 'seven' && !room.patternBase && room.turns.length > 0) {
      throw new GameError(400, 'need_pattern', '先选一个起句平仄。');
    }
    const text = cleanLine(body.text);
    const length = [...text].length;
    if (room.lineMode === 'seven' && length !== 7) {
      throw new GameError(400, 'seven_chars', '这一句要正好七个字。');
    }
    if (room.lineMode === 'five' && length !== 5) {
      throw new GameError(400, 'five_chars', '这一句要正好五个字。');
    }
    room.turns.push({ playerId: player.id, name: player.name, text, at: now() });
    room.turn += 1;
    if (room.orderMode === 'random') {
      room.currentId = haoliPickRandom(room);
    } else {
      room.turnPos = (current.pos + 1) % Math.max(1, room.order.length);
    }
    room.updatedAt = now();
    if (!haoliCurrent(room)) haoliFinish(room);
    return sendJson(res, 200, { state: haoliState(room, player) });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'kick' && method === 'POST') {
    const room = requireRoom(haoliRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    requireHost(room, player);
    const target = room.players.find(p => p.id === String(body.playerId || ''));
    if (!target || target.id === player.id || target.left) {
      throw new GameError(400, 'bad_target', '不能踢这个人。');
    }
    target.left = true;
    target.kicked = true;
    if (room.phase === 'lobby') room.order = room.order.filter(id => id !== target.id);
    room.updatedAt = now();
    if (room.phase === 'writing' && !haoliCurrent(room)) haoliFinish(room);
    return sendJson(res, 200, { state: haoliState(room, player) });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'leave' && method === 'POST') {
    const room = requireRoom(haoliRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    player.left = true;
    if (room.phase === 'lobby') room.order = room.order.filter(id => id !== player.id);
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

const MAIFU_PAIRS = [
  ['风', '月'], ['山', '水'], ['云', '烟'], ['星', '月'], ['霜', '露'], ['雪', '冰'],
  ['雨', '雾'], ['泉', '溪'], ['江', '海'], ['桥', '渡'], ['亭', '窗'], ['灯', '烛'],
  ['香', '茶'], ['琴', '笛'], ['鼓', '旗'], ['剑', '弓'], ['兵', '马'], ['簪', '镜'],
  ['书', '笔'], ['笔', '墨'], ['棋', '觞'], ['桃李', '杏梅'], ['兰芷', '蒲苇'],
  ['藤萝', '桑梓'], ['榆柳', '杨花'], ['松竹', '菊蕊'], ['花', '叶'], ['莺', '燕'],
  ['鹊鸦', '鸥鹭'], ['鸿雁', '蝉蛩'], ['蜂', '蝶'], ['鱼', '鹤'], ['朝', '暮'],
  ['晨', '昏'], ['春', '秋'], ['夏', '冬'], ['年岁', '时节'], ['昼', '晴'], ['晓', '夕'],
  ['阴', '夜'], ['寒', '暖'], ['风声', '雨声'], ['山色', '水光'], ['云', '月'],
  ['霜华', '露白'], ['雪意', '冰心'], ['烟波', '雾霭'], ['泉声', '溪响'], ['江流', '海浪'],
  ['归舟', '去棹'], ['孤帆', '远影'], ['野渡', '荒桥'], ['孤城', '荒戍'], ['高楼', '深院'],
  ['长亭', '短亭'], ['朱门', '白屋'], ['画堂绣户', '珠帘罗幕'], ['银灯', '红烛'],
  ['清茶', '浊酒'], ['瑶琴', '锦瑟'], ['玉笛', '洞箫'], ['钟声', '鼓角'], ['长剑', '鞍马'],
  ['雕弓', '都护'], ['纶巾羽扇', '罗衣素裳'], ['玉簪金钗', '莼羹藜羹'], ['老柏', '苍松'],
  ['新笋', '修竹'], ['落花', '坠叶'], ['流莺', '归雁'], ['喜鹊', '寒鸦'], ['子规', '鹧鸪'],
  ['鸣蝉', '寒螀'], ['暗蛩', '流萤'], ['游蜂', '戏蝶'], ['垂钓', '锦鲤'], ['清晓', '薄暮'],
  ['良辰', '佳节'], ['芳春', '清秋'], ['盛夏', '严冬'], ['流年', '惜时'], ['浮生', '世事'],
  ['归期', '别日'], ['客心', '乡梦'], ['离愁', '别恨'], ['相恋', '相忆'], ['孤寂', '清愁'],
  ['沉吟', '悔恨'], ['回首', '登临'], ['送别', '重逢'], ['飘零', '沦落'], ['羁旅', '归隐'],
  ['闲适', '幽怀'], ['旧事', '故园'], ['乡关', '京华'], ['洛阳', '江南'], ['长安', '塞北'],
  ['故人', '佳人'], ['玉人', '才子'], ['游子', '征人'], ['思妇', '离人'], ['渔翁', '樵夫'],
  ['隐士', '高人'], ['英雄', '将相'], ['比兴', '白描'], ['写景', '抒情'], ['咏物', '怀古'],
  ['边塞', '闺怨'], ['山水', '田园'], ['送别', '羁旅'], ['豪放', '婉约'], ['现实', '浪漫'],
  ['炼字', '讽刺'], ['牛郎', '嫦娥'], ['玉兔', '精卫'], ['女娲', '祝融'], ['鲲鹏', '大椿'],
  ['庄周', '蝴蝶'], ['伯牙子期', '曹刘'], ['霸王虞姬', '周郎小乔'], ['兰亭', '金谷'],
  ['桃源', '蓬莱'], ['方丈', '瀛洲'], ['昆仑', '桃源'], ['青鸟', '锦书'], ['驿使', '诗人'],
  ['金乌', '玉兔'], ['碧海沧溟', '翠微青山'], ['赤壁', '青山'], ['绿水', '青山'],
  ['清风', '明月'], ['残雪', '早梅'], ['新晴', '晚照'], ['寒食', '清明'], ['端午', '重五'],
  ['中元', '中秋'], ['重阳', '重九'], ['腊日', '除夕'], ['中秋', '元日'], ['寒食', '七夕'],
  ['茱萸', '菊酒'], ['南浦', '灞陵'], ['关山', '边关'], ['巫峡', '洞庭'], ['西湖', '兰亭'],
  // 以下为补充部分中保留的成对题材
  ['蓬莱', '岱宗'], ['霓裳羽衣', '折柳曲'], ['江湖', '田园'], ['江湖', '边塞'],
  ['江湖', '庙堂'], ['蓬蒿', '桃李'], ['烟霞', '风月'], ['风月', '江山'], ['江山', '社稷'],
  ['英雄', '儿女'], ['红颜', '白发'], ['青丝', '白发'], ['丹心', '白首'], ['幽情', '雅兴'],
  ['归思', '旅愁'], ['乡愁', '归梦'], ['客愁', '旅恨'], ['离情', '别绪'], ['春愁', '秋恨'],
  ['新愁', '旧恨'], ['闲愁', '幽恨'], ['心事', '初心'], ['鸾凤', '鸳鸯'], ['梅', '兰'],
  ['梅', '竹'], ['梅', '菊'], ['兰', '竹'], ['兰', '菊'], ['竹', '菊'], ['风', '花'],
  ['风', '雪'], ['花', '雪'], ['花', '月'], ['雪', '月'], ['风', '月'], ['雨', '雪'], ['风', '雨'],
  ['琴棋', '书画'], ['诗酒', '琴书'], ['烟霞', '泉石'], ['泉石', '云山'], ['云山', '烟水'],
  ['世途', '宦海'],
  ['醉', '醒'], ['梦', '醒'], ['歌', '舞'], ['喜', '悲'], ['日', '月'],
  ['早春', '暮春'], ['初秋', '深秋'],
  ['笙歌', '孤灯'],
  ['花好', '月缺'],
  ['盛宴', '独酌'],
  ['团圆', '孤影'],
  ['新婚', '远别'],
  ['少年', '白头'],
  ['繁华', '荒凉'],
  ['鸟鸣', '山幽'],
  ['钟声', '夜静'],
  ['棋声', '竹院'],
  ['棹歌', '空江'],
  ['琴声', '月色'],
  ['灯影', '雨声'],
  ['花气', '水声'],
  ['松风', '涧月'],
  ['竹露', '荷风'],
  ['梅影', '雪光'],
  ['酒香', '墨香'],
  ['茶烟', '炉香'],
  ['今宵', '旧年'],
  ['来生', '此世'],
  ['前世', '今生'],
  ['梦回', '酒醒'],
  ['醉里', '梦中'],
  ['朝露', '夕照'],
  ['晓月', '残星'],
  ['天涯', '故园'],
  ['山中', '尘世'],
  ['人间', '天上'],
  ['马上', '舟中'],
  ['江南', '塞北'],
  ['月下', '灯前'],
  ['青山', '白发'],
  ['红豆', '青丝'],
  ['新荷', '残荷'],
  ['早梅', '晚菊'],
  ['初雪', '残雪'],
  ['早莺', '归雁'],
  ['春草', '秋蓬'],
  ['花朝', '月夕'],
  ['上元', '中秋'],
  ['人日', '上元'],
];

const MAIFU_ROUNDS = 4;

/** 每次抽一对题材。 */
function pickPalette() {
  return MAIFU_PAIRS[crypto.randomInt(MAIFU_PAIRS.length)].slice();
}

function maifuAssign(room) {
  const [common, undercoverTheme] = pickPalette();
  const alive = activePlayers(room);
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

function scoreGame(room, forcedDeltas = null) {
  const game = room.game;
  const alive = activePlayers(room);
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
  if (forcedDeltas) {
    for (const player of alive) deltas[player.id] = forcedDeltas[player.id] ?? 0;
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
  const revealThemes = done || Boolean(viewer.spectator);
  const players = activePlayers(room).map(p => ({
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
    isSpectator: Boolean(viewer.spectator),
    spectators: room.players.filter(p => p.spectator && !p.left).map(p => publicPlayer(room, p)),
    round: game.round,
    rounds: MAIFU_ROUNDS,
    hasWritten: (game.sentences[viewer.id] || []).length >= game.round,
    waitingFor: activePlayers(room).filter(p => (game.sentences[p.id] || []).length < game.round).map(p => p.name),
    votesIn,
    votesNeeded,
    myVote: game.votes[viewer.id] || null,
    canVote: room.phase === 'playing' && game.phase === 'voting',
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
    if (room.players.some(p => p.name === name)) throw new GameError(409, 'name_taken', '这个雅号已经有人用了。');
    const joiningAsSpectator = room.phase !== 'lobby';
    if (joiningAsSpectator) {
      if (room.players.filter(p => p.spectator && !p.left).length >= 8) {
        throw new GameError(409, 'room_full', '观战席满了。');
      }
    } else if (activePlayers(room).length >= MAX_PLAYERS) {
      throw new GameError(409, 'room_full', '这席坐满了。');
    }
    const player = { id: makeId(), name, token: body.token, joinedAt: now(), left: false, spectator: joiningAsSpectator };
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
    if (activePlayers(room).length < 3) throw new GameError(400, 'too_few', '至少三个人才能开局。');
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
    if (player.spectator) throw new GameError(403, 'spectator', '观战不能操作。');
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
    const alive = activePlayers(room);
    const allDone = alive.every(p => (room.game.sentences[p.id] || []).length >= room.game.round);
    if (allDone) {
      room.game.phase = 'voting';
    }
    room.updatedAt = now();
    return sendJson(res, 200, { state: maifuState(room, player) });
  }

  if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'vote' && method === 'POST') {
    const room = requireRoom(maifuRooms, rest[1]);
    const body = await readJson(req);
    const player = requirePlayer(room, body.token);
    if (player.spectator) throw new GameError(403, 'spectator', '观战不能操作。');
    if (room.phase !== 'playing' || !room.game) {
      throw new GameError(409, 'not_voting', '现在不在投票。');
    }
    if (room.game.phase !== 'voting') {
      throw new GameError(409, 'not_voting', '现在不在投票。');
    }
    if (room.game.votes[player.id]) throw new GameError(409, 'voted', '你已经投过票了。');
    const targetId = String(body.targetId || '');
    const target = room.players.find(p => p.id === targetId);
    if (!target) throw new GameError(400, 'bad_target', '选一位在席的人。');
    if (target.id === player.id) throw new GameError(400, 'self_vote', '不能投自己。');
    room.game.votes[player.id] = target.id;
    const alive = activePlayers(room);
    if (Object.keys(room.game.votes).length >= alive.length) {
      const counts = {};
      for (const p of alive) counts[p.id] = 0;
      for (const target of Object.values(room.game.votes)) {
        if (counts[target] !== undefined) counts[target] += 1;
      }
      const maxVotes = Math.max(...Object.values(counts));
      const top = alive.filter(p => counts[p.id] === maxVotes);
      const finish = forced => {
        if (forced) scoreGame(room, forced);
        else scoreGame(room);
        room.lastResult = room.history[room.history.length - 1];
        maifuAssign(room);
      };
      if (top.length > 1) {
        if (room.game.round >= MAIFU_ROUNDS) {
          // 最后一句仍平票：卧底没被投出，卧底 +5，其余 0
          const forced = {};
          for (const p of alive) forced[p.id] = p.id === room.game.undercoverId ? 5 : 0;
          finish(forced);
        } else {
          room.game.votes = {};
          room.game.round += 1;
          room.game.phase = 'writing';
        }
      } else if (top[0].id === room.game.undercoverId) {
        const forced = {};
        for (const p of alive) forced[p.id] = p.id === room.game.undercoverId ? 0 : 2;
        finish(forced);
      } else {
        const forced = {};
        for (const p of alive) forced[p.id] = p.id === room.game.undercoverId ? 5 : 0;
        finish(forced);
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
    const alive = activePlayers(room);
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

export { MAIFU_PAIRS };
