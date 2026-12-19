// 共写一字：两人共看一个字，各写一段，合成一张图。
// 只负责房间与文字；图片在浏览器里用模板 + 字体绘制。

import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';

const CONFIG = JSON.parse(readFileSync(new URL('./public/char-config.json', import.meta.url), 'utf8'));
const rooms = new Map();
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BODY_LIMIT = 16 * 1024;
const MAX_CHARS = CONFIG.maxChars;
const CHAR_POOL = [
  '梦', '月', '风', '花', '雪', '雨', '云', '山', '水', '春', '秋', '夜', '酒', '诗', '离', '归',
  '愁', '情', '心', '影', '灯', '舟', '柳', '梅', '兰', '竹', '松', '桥', '雁', '霜', '露', '烟',
  '霞', '江', '海', '河', '湖', '泉', '溪', '石', '亭', '台', '楼', '阁', '窗', '帘', '琴', '笛',
  '箫', '剑', '马', '书', '笔', '墨', '香', '茶', '泪', '笑', '醉', '醒', '红', '白', '青', '碧',
  '金', '玉', '天', '地', '人', '家', '国', '关', '城', '沙', '草', '叶', '鸟', '鱼', '龙', '凤',
  '星', '钟', '鼓', '渡', '晚', '晓', '朝', '暮', '晴', '阴', '寒', '暖', '孤', '远', '深', '浅',
];

class GameError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function now() { return Date.now(); }
function makeId() { return crypto.randomBytes(5).toString('hex'); }
function makeCode() {
  for (let i = 0; i < 200; i += 1) {
    let code = '';
    for (let j = 0; j < 4; j += 1) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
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
      if (size > BODY_LIMIT) { reject(new GameError(413, 'too_large', '提交的内容太长了。')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      try { resolve(JSON.parse(text)); } catch { reject(new GameError(400, 'bad_json', '请求格式不对。')); }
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

function randomTheme(except) {
  let ch = CHAR_POOL[crypto.randomInt(CHAR_POOL.length)];
  for (let i = 0; i < 40 && ch === except; i += 1) ch = CHAR_POOL[crypto.randomInt(CHAR_POOL.length)];
  return ch;
}

function playerByToken(room, token) {
  if (!validToken(token)) return null;
  return room.players.find(p => p.token === token) || null;
}

function requireRoom(code) {
  const room = rooms.get(String(code || '').toUpperCase());
  if (!room) throw new GameError(404, 'room_not_found', '这一席不在了。');
  return room;
}

function requirePlayer(room, token) {
  const player = playerByToken(room, token);
  if (!player) throw new GameError(403, 'not_in_room', '你还不在这席间。');
  return player;
}

function requireHost(room, player) {
  if (room.hostId !== player.id) throw new GameError(403, 'not_host', '只有席主能做这件事。');
}

function activePlayers(room) {
  return room.players.filter(p => !p.left);
}

function publicPlayer(room, p) {
  return { id: p.id, name: p.name, isHost: p.id === room.hostId, joinedAt: p.joinedAt };
}

function state(room, viewer) {
  const alive = activePlayers(room);
  const showEntries = room.phase === 'done' || room.phase === 'ended';
  const entries = showEntries
    ? (room.lastResult ? room.lastResult.entries : [])
    : [];
  return {
    game: 'char',
    code: room.code,
    phase: room.phase,
    hostId: room.hostId,
    hostName: (room.players.find(p => p.id === room.hostId) || {}).name || '',
    isHost: room.hostId === viewer.id,
    chooserId: room.chooserId,
    chooserName: (room.players.find(p => p.id === room.chooserId) || {}).name || '',
    isChooser: room.chooserId === viewer.id,
    players: alive.map(p => {
      const item = publicPlayer(room, p);
      item.hasWritten = Boolean(room.contents[p.id]);
      return item;
    }),
    theme: room.phase === 'ended' && room.lastResult ? room.lastResult.theme : room.theme,
    palette: room.phase === 'ended' && room.lastResult ? room.lastResult.palette : room.palette,
    maxChars: MAX_CHARS,
    myContent: room.contents[viewer.id] || null,
    hasWritten: Boolean(room.contents[viewer.id]),
    waitingFor: alive.filter(p => !room.contents[p.id]).map(p => p.name),
    entries,
    serverNow: now(),
  };
}

export async function handleCharGame(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean);
  // api / char / ...
  if (parts[1] !== 'char') return false;
  const method = req.method;
  const rest = parts.slice(2);
  try {
    if (rest.length === 1 && rest[0] === 'rooms' && method === 'POST') {
      const body = await readJson(req);
      const name = normalizeName(body.name);
      if (!name) throw new GameError(400, 'bad_name', '先留一个雅号吧。');
      if (!validToken(body.token)) throw new GameError(400, 'bad_token', '入席凭证丢了，刷新页面再试。');
      const code = makeCode();
      const player = { id: makeId(), name, token: body.token, joinedAt: now(), left: false };
      const room = {
        code,
        hostId: player.id,
        chooserId: player.id,
        phase: 'lobby',
        players: [player],
        theme: randomTheme(),
        palette: CONFIG.defaultPalette,
        contents: {},
        order: [],
        createdAt: now(),
        updatedAt: now(),
      };
      rooms.set(code, room);
      return sendJson(res, 201, { state: state(room, player), you: { id: player.id, name: player.name } });
    }

    if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'join' && method === 'POST') {
      const room = requireRoom(rest[1]);
      const body = await readJson(req);
      const name = normalizeName(body.name);
      if (!name) throw new GameError(400, 'bad_name', '先留一个雅号吧。');
      if (!validToken(body.token)) throw new GameError(400, 'bad_token', '入席凭证丢了，刷新页面再试。');
      const existing = playerByToken(room, body.token);
      if (existing) {
        existing.left = false;
        return sendJson(res, 200, { state: state(room, existing), you: { id: existing.id, name: existing.name } });
      }
      if (room.phase !== 'lobby') throw new GameError(409, 'started', '这一局已经开始了。');
      if (activePlayers(room).length >= 2) throw new GameError(409, 'room_full', '这一席只能两个人共写。');
      if (activePlayers(room).some(p => p.name === name)) throw new GameError(409, 'name_taken', '这个雅号已经有人用了。');
      const player = { id: makeId(), name, token: body.token, joinedAt: now(), left: false };
      room.players.push(player);
      room.updatedAt = now();
      return sendJson(res, 200, { state: state(room, player), you: { id: player.id, name: player.name } });
    }

    if (rest.length === 2 && rest[0] === 'rooms' && method === 'GET') {
      const room = requireRoom(rest[1]);
      const player = requirePlayer(room, url.searchParams.get('token') || '');
      return sendJson(res, 200, { state: state(room, player) });
    }

    if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'theme' && method === 'POST') {
      const room = requireRoom(rest[1]);
      const body = await readJson(req);
      const player = requirePlayer(room, body.token);
      if (room.chooserId !== player.id) throw new GameError(403, 'not_chooser', '这一局由另一位来选主题字。');
      if (room.phase !== 'lobby') throw new GameError(409, 'started', '开局后不能再换主题字。');
      if (body.mode === 'random') {
        room.theme = randomTheme(room.theme);
      } else if (body.mode === 'set') {
        const ch = String(body.char || '').trim();
        if ([...ch].length !== 1 || !/^\p{Script=Han}$/u.test(ch)) {
          throw new GameError(400, 'bad_char', '主题字要正好一个汉字。');
        }
        room.theme = ch;
      } else {
        throw new GameError(400, 'bad_mode', '主题字来源不对。');
      }
      room.updatedAt = now();
      return sendJson(res, 200, { state: state(room, player) });
    }

    if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'palette' && method === 'POST') {
      const room = requireRoom(rest[1]);
      const body = await readJson(req);
      const player = requirePlayer(room, body.token);
      if (room.chooserId !== player.id) throw new GameError(403, 'not_chooser', '这一局由另一位来选配色。');
      if (room.phase !== 'lobby') throw new GameError(409, 'started', '开局后不能再换配色。');
      const palette = CONFIG.palettes.find(p => p.name === body.palette);
      if (!palette) throw new GameError(400, 'bad_palette', '没有这个配色。');
      room.palette = palette.name;
      room.updatedAt = now();
      return sendJson(res, 200, { state: state(room, player) });
    }

    if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'start' && method === 'POST') {
      const room = requireRoom(rest[1]);
      const body = await readJson(req);
      const player = requirePlayer(room, body.token);
      requireHost(room, player);
      if (room.phase !== 'lobby') throw new GameError(409, 'started', '这一局已经开始了。');
      const alive = activePlayers(room);
      if (alive.length !== 2) throw new GameError(400, 'need_two', '还需一位朋友入席。');
      room.order = alive.slice().sort((a, b) => a.joinedAt - b.joinedAt).map(p => p.id);
      room.contents = {};
      room.phase = 'writing';
      room.updatedAt = now();
      return sendJson(res, 200, { state: state(room, player) });
    }

    if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'write' && method === 'POST') {
      const room = requireRoom(rest[1]);
      const body = await readJson(req);
      const player = requirePlayer(room, body.token);
      if (room.phase !== 'writing') throw new GameError(409, 'not_writing', '现在不在写诗。');
      if (room.contents[player.id]) throw new GameError(409, 'already', '你已经写好了。');
      let text = String(body.text || '').replace(/\s+/g, '');
      if (!text) throw new GameError(400, 'empty_text', '写点什么吧。');
      if ([...text].length > MAX_CHARS) throw new GameError(400, 'too_long', `最多 ${MAX_CHARS} 个字。`);
      room.contents[player.id] = text;
      if (activePlayers(room).every(p => room.contents[p.id])) {
        room.phase = 'done';
        room.finishedAt = now();
        room.lastResult = {
          theme: room.theme,
          palette: room.palette,
          entries: room.order.map(id => {
            const p = room.players.find(x => x.id === id);
            return { id, name: p ? p.name : '', text: room.contents[id] || '' };
          }),
        };
      }
      room.updatedAt = now();
      return sendJson(res, 200, { state: state(room, player) });
    }

    if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'next' && method === 'POST') {
      const room = requireRoom(rest[1]);
      const body = await readJson(req);
      const player = requirePlayer(room, body.token);
      requireHost(room, player);
      if (room.phase !== 'done') throw new GameError(409, 'not_done', '这一局还没写完。');
      room.phase = 'lobby';
      room.theme = randomTheme(room.theme);
      room.contents = {};
      room.order = [];
      const alive = activePlayers(room).slice().sort((a, b) => a.joinedAt - b.joinedAt);
      const nextHost = alive.find(p => p.id !== room.hostId) || alive[0];
      if (nextHost) {
        room.hostId = nextHost.id;
        room.chooserId = nextHost.id;
      }
      room.updatedAt = now();
      return sendJson(res, 200, { state: state(room, player) });
    }

    if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'end' && method === 'POST') {
      const room = requireRoom(rest[1]);
      const body = await readJson(req);
      const player = requirePlayer(room, body.token);
      requireHost(room, player);
      if (room.phase === 'ended') throw new GameError(409, 'ended', '已经结束了。');
      room.phase = 'ended';
      room.updatedAt = now();
      return sendJson(res, 200, { state: state(room, player) });
    }

    if (rest.length === 3 && rest[0] === 'rooms' && rest[2] === 'leave' && method === 'POST') {
      const room = requireRoom(rest[1]);
      const body = await readJson(req);
      const player = requirePlayer(room, body.token);
      if (room.phase === 'writing' || room.phase === 'done') throw new GameError(409, 'started', '已经开始了，不能离席。');
      player.left = true;
      const alive = activePlayers(room);
      if (room.hostId === player.id) {
        room.hostId = alive.length ? alive[0].id : null;
      }
      if ((room.chooserId === player.id || room.hostId === player.id) && alive.length) {
        room.hostId = alive[0].id;
        room.chooserId = alive[0].id;
      }
      if (!alive.length) {
        rooms.delete(room.code);
        return sendJson(res, 200, { left: true });
      }
      room.updatedAt = now();
      return sendJson(res, 200, { left: true });
    }

    throw new GameError(404, 'not_found', '没有这个动作。');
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
