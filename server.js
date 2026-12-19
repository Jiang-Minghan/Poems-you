import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
let handlePartyGames = async () => false;
try {
  ({ handlePartyGames } = await import('./party-games.js'));
} catch (err) {
  console.error('party games unavailable:', err && err.message);
}
let handleCharGame = async () => false;
try {
  ({ handleCharGame } = await import('./char-game.js'));
} catch (err) {
  console.error('char game unavailable:', err && err.message);
}
let handleCrossGame = async () => false;
try {
  ({ handleCrossGame } = await import('./cross-game.js'));
} catch (err) {
  console.error('cross game unavailable:', err && err.message);
}
import zlib from 'node:zlib';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sanitizePoem, sanitizeCouplet, markCouplet, coupletKey } from './public/shared.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, 'public');
const DATA_DIR = path.join(HERE, 'data');

const NAME_MAX = 12;
const BODY_LIMIT = 16 * 1024;
const OFFLINE_GRACE_MS = 30000;
const SSE_HEARTBEAT_MS = 15000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BOT_ID = 'bot-poet';
const BOT_NAME = '诗灵';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

function now() {
  return Date.now();
}

function normalizeName(raw) {
  if (typeof raw !== 'string') return '';
  return Array.from(
    raw.normalize('NFC').replace(/[\p{C}]/gu, '').replace(/\s+/g, ' ').trim()
  ).slice(0, NAME_MAX).join('').trim();
}

function normalizeChat(raw) {
  if (typeof raw !== 'string') return '';
  return Array.from(
    raw.normalize('NFC').replace(/[\p{C}]/gu, ' ').replace(/\s+/g, ' ').trim()
  ).slice(0, 80).join('').trim();
}

function validToken(raw) {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{16,80}$/.test(raw);
}

function makePublicId() {
  return crypto.randomBytes(5).toString('hex');
}

function makeGuessId() {
  return crypto.randomBytes(4).toString('hex');
}

function makeCode(rooms) {
  for (let tries = 0; tries < 80; tries++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6);
}

function emptyRound(number = 0, length = 7) {
  return {
    number,
    status: 'setup',
    length,
    answer: null,
    guesses: [],
    outcomes: new Map(),
    solvers: [],
    winnerId: null,
    setterId: null,
    setterName: null,
    startedAt: null,
    endedAt: null,
  };
}

function hashPoetryLine(line, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < line.length; i += 1) {
    h ^= line.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function sortedHas(array, value) {
  let lo = 0;
  let hi = array.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const current = array[mid];
    if (current === value) return true;
    if (current < value) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

class PoetryCorpus {
  constructor(h1, h2) {
    this.h1 = h1;
    this.h2 = h2;
    this.extra = new Set();
    this.size = h1.length;
  }

  has(line) {
    if (!line) return false;
    if (this.extra.has(line)) return true;
    return sortedHas(this.h1, hashPoetryLine(line, 2166136261))
      && sortedHas(this.h2, hashPoetryLine(line, 374761393));
  }

  add(line) {
    if (!line || this.has(line)) return;
    this.extra.add(line);
    this.size += 1;
  }
}

function readHashArray(file) {
  const buffer = readFileSync(file);
  const copy = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  return new Uint32Array(copy);
}

function readHashParts(prefix) {
  const parts = readdirSync(DATA_DIR)
    .filter(file => new RegExp(`^${prefix}\\.part-\\d+\\.bin$`).test(file))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]))
    .map(file => readFileSync(path.join(DATA_DIR, file)));
  if (!parts.length) return null;
  const buffer = Buffer.concat(parts);
  const copy = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  return new Uint32Array(copy);
}

function loadCorpus() {
  const h1Path = path.join(DATA_DIR, 'corpus-h1.bin');
  const h2Path = path.join(DATA_DIR, 'corpus-h2.bin');
  const h1Parts = readHashParts('corpus-h1');
  const h2Parts = readHashParts('corpus-h2');
  if (h1Parts && h2Parts) return new PoetryCorpus(h1Parts, h2Parts);
  if (existsSync(h1Path) && existsSync(h2Path)) {
    return new PoetryCorpus(readHashArray(h1Path), readHashArray(h2Path));
  }

  const lines = new Set(
    readFileSync(path.join(DATA_DIR, 'corpus.txt'), 'utf8')
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean)
  );
  return {
    size: lines.size,
    has: line => lines.has(line),
    add: line => { if (line) lines.add(line); },
  };
}

function loadPairCorpus() {
  const h1Path = path.join(DATA_DIR, 'pair-h1.bin');
  const h2Path = path.join(DATA_DIR, 'pair-h2.bin');
  if (!existsSync(h1Path) || !existsSync(h2Path)) {
    return new PoetryCorpus(new Uint32Array(0), new Uint32Array(0));
  }
  return new PoetryCorpus(readHashArray(h1Path), readHashArray(h2Path));
}

function loadCoupletSearch() {
  const search = { files: [], fixed: {}, counts: {} };
  for (const length of [5, 7]) {
    const parts = readdirSync(DATA_DIR)
      .filter(file => new RegExp(`^finder-${length}\\.part-\\d+\\.bin$`).test(file))
      .sort((a, b) => Number(a.match(/part-(\d+)/)[1]) - Number(b.match(/part-(\d+)/)[1]))
      .map(file => path.join(DATA_DIR, file));
    if (!parts.length) continue;
    search.fixed[length] = parts;
    const bytes = parts.reduce((sum, file) => sum + statSync(file).size, 0);
    search.counts[length] = Math.floor(bytes / (length * 2 * 2));
  }
  if (search.fixed[5] || search.fixed[7]) return search;

  const parts = readdirSync(DATA_DIR)
    .filter(file => /^couplet-search\.part-\d+\.tsv\.gz$/.test(file))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]))
    .map(file => path.join(DATA_DIR, file));
  if (parts.length) return { files: parts, fixed: {} };
  const gzPath = path.join(DATA_DIR, 'couplet-search.tsv.gz');
  const tsvPath = path.join(DATA_DIR, 'couplet-search.tsv');
  if (existsSync(gzPath)) return { files: [gzPath], fixed: {} };
  if (existsSync(tsvPath)) return { files: [tsvPath], fixed: {} };
  return search;
}

function loadLineText() {
  const parts = readdirSync(DATA_DIR)
    .filter(file => /^lines\.part-\d+\.bin$/.test(file))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
  if (parts.length) {
    const buffer = Buffer.concat(parts.map(file => readFileSync(path.join(DATA_DIR, file))));
    if (buffer.byteLength % 2 !== 0) return null;
    return new Uint16Array(buffer.buffer, buffer.byteOffset, buffer.byteLength >> 1);
  }
  const file = path.join(DATA_DIR, 'lines.bin');
  if (!existsSync(file)) return null;
  const buffer = readFileSync(file);
  return new Uint16Array(buffer.buffer, buffer.byteOffset, buffer.byteLength >> 1);
}

/** Scan the fixed-width tables: no gzip, no per-pair string allocation. */
function scanFinder(search, length, clues, offset, limit, early = false) {
  const matches = [];
  let total = 0;
  const width = length * 2;
  const clueCodes = clues.map(clue => ({ code: clue.char.charCodeAt(0), pos: clue.pos }));

  for (const file of search.fixed[length] || []) {
    const buffer = readFileSync(file);
    const units = new Uint16Array(buffer.buffer, buffer.byteOffset, buffer.byteLength >> 1);
    for (let base = 0; base + width <= units.length; base += width) {
      let ok = true;
      for (const clue of clueCodes) {
        if (clue.pos === 0) {
          let found = false;
          for (let i = 0; i < width; i += 1) {
            if (units[base + i] === clue.code) { found = true; break; }
          }
          if (!found) { ok = false; break; }
        } else if (units[base + clue.pos - 1] !== clue.code) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      total += 1;
      if (total > offset && matches.length < limit) {
        const flat = units.subarray(base, base + width);
        const text = String.fromCharCode.apply(null, flat);
        matches.push({ upper: text.slice(0, length), lower: text.slice(length) });
        if (early && matches.length >= limit) return { total, matches };
      }
    }
  }
  return { total, matches };
}

function* readCoupletSearch(search) {
  for (const file of search.files) {
    const text = file.endsWith('.gz')
      ? zlib.gunzipSync(readFileSync(file)).toString('utf8')
      : readFileSync(file, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      if (!line) continue;
      const [upper, lower] = line.split('\t');
      if (!upper || !lower) continue;
      if ((upper.length === 5 || upper.length === 7) && upper.length === lower.length) {
        yield upper + lower;
      }
    }
  }
}

async function loadData() {
  const corpus = loadCorpus();
  if (corpus.size < 100) {
    throw new Error('data/corpus.txt 太小了，先运行 node tools/build-poetry-corpus.mjs');
  }

  const rawPalettes = JSON.parse(await fs.readFile(path.join(PUBLIC_DIR, 'palettes.json'), 'utf8'));
  const palettes = Array.isArray(rawPalettes) ? rawPalettes : rawPalettes.palettes;
  if (!Array.isArray(palettes) || palettes.length < 1) {
    throw new Error('public/palettes.json 里没有色卡');
  }

  const rawFamous = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'famous.json'), 'utf8'));
  const seen = new Set();
  const famous = [];
  for (const item of rawFamous) {
    if (!item || typeof item.line !== 'string') continue;
    const line = item.line.trim();
    if ((line.length !== 5 && line.length !== 7) || !corpus.has(line) || seen.has(line)) continue;
    seen.add(line);
    famous.push({
      line,
      author: typeof item.author === 'string' ? item.author : '',
      title: typeof item.title === 'string' ? item.title : '',
    });
  }
  if (famous.length < 10) {
    throw new Error('data/famous.json 里可用的名句太少');
  }

  const rawCouplets = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'couplets.json'), 'utf8'));
  const couplets = [];
  const coupletKeys = new Set();
  for (const item of rawCouplets) {
    if (!item || typeof item.upper !== 'string' || typeof item.lower !== 'string') continue;
    const upper = item.upper.trim();
    const lower = item.lower.trim();
    if (upper.length !== lower.length || (upper.length !== 5 && upper.length !== 7)) continue;
    if (!/^\p{Script=Han}+$/u.test(upper) || !/^\p{Script=Han}+$/u.test(lower)) continue;
    const key = coupletKey(upper, lower);
    if (coupletKeys.has(key)) continue;
    coupletKeys.add(key);
    couplets.push({
      upper,
      lower,
      author: typeof item.author === 'string' ? item.author : '',
      title: typeof item.title === 'string' ? item.title : '',
    });
  }
  if (couplets.length < 10) {
    throw new Error('data/couplets.json 里可用的完整联句太少');
  }

  const meta = {};
  try {
    Object.assign(meta, JSON.parse(await fs.readFile(path.join(DATA_DIR, 'line-meta.json'), 'utf8')));
  } catch {}

  // A hand-checked supplement for famous lines the bulk Tang corpus missed
  // (for example 杜甫《绝句》). It widens both validation and the 诗灵 bank.
  try {
    const curated = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'curated.json'), 'utf8'));
    for (const item of curated) {
      if (!item || typeof item.line !== 'string') continue;
      const line = item.line.trim();
      if ((line.length !== 5 && line.length !== 7) || !/^\p{Script=Han}+$/u.test(line)) continue;
      corpus.add(line);
      if (!seen.has(line)) {
        seen.add(line);
        famous.push({
          line,
          author: typeof item.author === 'string' ? item.author : '',
          title: typeof item.title === 'string' ? item.title : '',
        });
      }
      if (item.author || item.title) meta[line] = { author: item.author || '', title: item.title || '' };
    }
  } catch {}

  for (const item of famous) {
    if (item.author || item.title) meta[item.line] = { author: item.author, title: item.title };
  }

  for (const item of couplets) {
    meta[coupletKey(item.upper, item.lower)] = { author: item.author, title: item.title };
  }

  let charVariants = {};
  try {
    charVariants = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'char-variants.json'), 'utf8'));
  } catch {}

  const pairCorpus = loadPairCorpus();
  const coupletSearch = loadCoupletSearch();
  coupletSearch.count = pairCorpus.size;
  return {
    corpus,
    palettes,
    famous,
    couplets,
    meta,
    pairCorpus,
    coupletSearch,
    charVariants,
    lineText: loadLineText(),
  };
}

function roundGuessers(room) {
  return [...room.players.values()].filter(p => !p.isBot && p.id !== room.hostId);
}

function viewerCanSeeAll(room, viewer) {
  if (!viewer) return false;
  if (room.round.status === 'revealed') return true;
  if (viewer.isBot) return false;
  if (viewer.id === room.hostId) return true;
  const outcome = room.round.outcomes.get(viewer.id);
  return outcome === 'solved' || outcome === 'gaveup';
}

function publicRound(room, meta, viewer) {
  const round = room.round;
  const canSeeAll = viewerCanSeeAll(room, viewer);
  const viewerOutcome = viewer ? (round.outcomes.get(viewer.id) || null) : null;
  const guessers = roundGuessers(room);
  const visibleGuesses = canSeeAll
    ? round.guesses
    : round.guesses.filter(g => {
        const guesser = room.players.get(g.playerId);
        return !!guesser
          && guesser.id !== room.hostId
          && !round.outcomes.has(guesser.id);
      });
  const answerMeta = canSeeAll && round.answer
    ? (meta[coupletKey(round.answer.upper, round.answer.lower)] || null)
    : null;
  return {
    number: round.number,
    status: round.status,
    length: round.length,
    totalLength: round.length * 2,
    setterId: round.setterId || null,
    setterName: round.setterName || null,
    guesses: visibleGuesses.map(g => ({
      id: g.id,
      playerId: g.playerId,
      playerName: g.playerName,
      upper: g.upper,
      lower: g.lower,
      marksUpper: g.marksUpper,
      marksLower: g.marksLower,
      correct: g.correct,
      at: g.at,
    })),
    winnerId: round.winnerId,
    winnerName: round.winnerId ? (room.players.get(round.winnerId)?.name || null) : null,
    answer: canSeeAll && round.answer
      ? { upper: round.answer.upper, lower: round.answer.lower }
      : null,
    answerMeta,
    viewer: viewer ? {
      id: viewer.id,
      isHost: viewer.id === room.hostId,
      outcome: viewerOutcome,
      canSeeAll,
    } : null,
    guesserCount: guessers.length,
    activeGuessers: guessers.filter(p => !round.outcomes.has(p.id)).length,
    finishedGuessers: guessers.filter(p => round.outcomes.has(p.id)).length,
    startedAt: round.startedAt,
    endedAt: round.endedAt,
  };
}

export async function createGameServer(options = {}) {
  const { corpus, palettes, famous, couplets, meta, pairCorpus, coupletSearch, charVariants, lineText } = await loadData();
  const rooms = new Map();
  const cleanupTimer = setInterval(cleanupRooms, 5 * 60 * 1000);
  cleanupTimer.unref();

  function canonicalChars(text) {
    let out = '';
    for (const ch of text) out += charVariants[ch] || ch;
    return out;
  }

  /**
   * Lines within one character of `text`, read from the compact UTF-16 line
   * table. Used only after exact lookups fail, so a single typo does not sink
   * an otherwise correct couplet. Returns at most `limit` lines.
   */
  function nearLines(text, limit = 24) {
    if (!lineText || text.length < 5) return [];
    const target = new Uint16Array(text.length);
    for (let i = 0; i < text.length; i += 1) target[i] = text.charCodeAt(i);
    const size = target.length;
    const found = [];
    let start = 0;
    for (let i = 0; i <= lineText.length; i += 1) {
      if (i < lineText.length && lineText[i] !== 10) continue;
      const len = i - start;
      if (len === size) {
        let diff = 0;
        let j = 0;
        for (; j < size; j += 1) {
          if (lineText[start + j] !== target[j]) {
            diff += 1;
            if (diff > 1) break;
          }
        }
        if (j === size && diff <= 1) {
          found.push(String.fromCharCode.apply(null, lineText.subarray(start, i)));
          if (found.length >= limit) return found;
        }
      }
      start = i + 1;
    }
    return found;
  }

  /**
   * Accept a couplet when both lines exist and are adjacent in one poem, even
   * if exactly one character across the whole couplet is mistyped. The typed
   * text is kept as-is: the player is usually the one who is right about the
   * wording, so we only use the index to prove the couplet exists.
   */
  function coupletExists(upper, lower) {
    const up = canonicalChars(upper);
    const low = canonicalChars(lower);
    if (corpus.has(up) && corpus.has(low) && pairCorpus.has(`${up}\n${low}`)) return true;

    // One mistyped character anywhere in the couplet is tolerated. This also
    // covers poems the dataset only stores with a different character, such as
    // 人面不知何处「在」 versus the common 人面不知何处「去」.
    const upperVariants = [up, ...nearLines(up).filter(value => value !== up)];
    const lowerVariants = [low, ...nearLines(low).filter(value => value !== low)];
    for (const candidateUpper of upperVariants) {
      for (const candidateLower of lowerVariants) {
        if ((candidateUpper === up ? 0 : 1) + (candidateLower === low ? 0 : 1) > 1) continue;
        if (pairCorpus.has(`${candidateUpper}\n${candidateLower}`)) return true;
      }
    }
    return false;
  }

  function coupletDiff(answer, guess) {
    if (answer.upper.length !== guess.upper.length || answer.lower.length !== guess.lower.length) {
      return Infinity;
    }
    let diff = 0;
    for (let i = 0; i < answer.upper.length; i += 1) {
      if (answer.upper[i] !== guess.upper[i]) diff += 1;
    }
    for (let i = 0; i < answer.lower.length; i += 1) {
      if (answer.lower[i] !== guess.lower[i]) diff += 1;
    }
    return diff;
  }

  function assertKnownCouplet(upper, lower) {
    const up = canonicalChars(upper);
    const low = canonicalChars(lower);
    if (!corpus.has(up) || !corpus.has(low)) {
      if (!coupletExists(up, low)) {
        throw new HttpError(400, 'not_poetry', '这两句不在诗库里；只收诗词原句，换一联吧。');
      }
      return;
    }
    if (!coupletExists(up, low)) {
      throw new HttpError(400, 'not_couplet', '这两句不是同一首诗里相邻的两句，别跨诗拼接。');
    }
  }

  function cleanupRooms() {
    for (const room of rooms.values()) {
      const hasHumans = [...room.players.values()].some(p => !p.isBot);
      if (!hasHumans) {
        // 所有人都主动离席，房间已空。
        deleteRoom(room);
      }
    }
  }

  function deleteRoom(room) {
    for (const stream of [...room.streams]) {
      try { stream.res.end(); } catch {}
    }
    room.streams.clear();
    for (const player of room.players.values()) {
      if (player.offlineTimer) clearTimeout(player.offlineTimer);
    }
    rooms.delete(room.code);
  }

  function addEvent(room, type, text) {
    room.events.push({ id: makeGuessId(), type, text, at: now() });
    if (room.events.length > 40) room.events.splice(0, room.events.length - 40);
    room.updatedAt = now();
  }

  function publicState(room, viewer) {
    const players = [...room.players.values()]
      .sort((a, b) => a.joinedAt - b.joinedAt)
      .map(p => ({
        id: p.id,
        name: p.name,
        online: p.isBot ? true : !!p.online,
        isHost: p.id === room.hostId,
        isBot: !!p.isBot,
        outcome: room.round.outcomes.get(p.id) || null,
        guessCount: room.round.guesses.filter(g => g.playerId === p.id).length,
        joinedAt: p.joinedAt,
      }));
    const host = room.players.get(room.hostId);
    return {
      code: room.code,
      hostId: host ? host.id : null,
      hostName: host ? host.name : null,
      practice: !!room.practice,
      botMode: room.botMode || null,
      players,
      round: publicRound(room, meta, viewer),
      events: room.events.slice(-8),
      chat: (room.chat || []).slice(-40),
      history: room.history || [],
      paletteIndex: room.paletteIndex,
      serverNow: now(),
    };
  }

  function broadcast(room) {
    if (!rooms.has(room.code) || room.streams.size === 0) return;
    for (const stream of [...room.streams]) {
      if (stream.res.writableEnded) {
        room.streams.delete(stream);
        continue;
      }
      const viewer = room.players.get(stream.playerId);
      if (!viewer) {
        try { stream.res.end(); } catch {}
        room.streams.delete(stream);
        continue;
      }
      try {
        const payload = `event: state\ndata: ${JSON.stringify(publicState(room, viewer))}\n\n`;
        stream.res.write(payload);
      } catch {
        room.streams.delete(stream);
      }
    }
  }

  function addHuman(room, name, token) {
    const player = {
      id: makePublicId(),
      token,
      name,
      joinedAt: now(),
      lastSeen: now(),
      isBot: false,
      online: false,
      conns: 0,
      offlineTimer: null,
    };
    room.players.set(player.id, player);
    return player;
  }

  function scheduleOffline(room, player) {
    if (player.offlineTimer) clearTimeout(player.offlineTimer);
    player.offlineTimer = setTimeout(() => {
      player.offlineTimer = null;
      if (!room.players.has(player.id) || player.conns > 0) return;
      player.online = false;
      ensureHostOnline(room);
      if (rooms.has(room.code)) {
        room.updatedAt = now();
        broadcast(room);
      }
    }, OFFLINE_GRACE_MS);
    player.offlineTimer.unref?.();
  }

  function touchPlayer(room, player) {
    if (!player || player.isBot) return;
    const wasOnline = player.online;
    player.lastSeen = now();
    player.online = true;
    if (player.offlineTimer) {
      clearTimeout(player.offlineTimer);
      player.offlineTimer = null;
    }
    if (player.conns === 0) scheduleOffline(room, player);
    room.updatedAt = now();
    if (!wasOnline) broadcast(room);
  }

  function ensureBot(room) {
    let bot = room.players.get(BOT_ID);
    if (!bot) {
      bot = {
        id: BOT_ID,
        token: null,
        name: BOT_NAME,
        joinedAt: now(),
        isBot: true,
        online: true,
        conns: 0,
        offlineTimer: null,
      };
      room.players.set(bot.id, bot);
    }
    return bot;
  }

  function createRoom(name, token, withBotHost = false) {
    const code = makeCode(rooms);
    const room = {
      code,
      createdAt: now(),
      updatedAt: now(),
      hostId: null,
      paletteIndex: 0,
      practice: !!withBotHost,
      botMode: null,
      players: new Map(),
      round: emptyRound(),
      events: [],
      chat: [],
      history: [],
      streams: new Set(),
      usedAnswers: new Set(),
    };
    rooms.set(code, room);

    const host = addHuman(room, name, token);
    room.hostId = host.id;
    addEvent(room, 'open', `${host.name} 开了一席`);

    if (withBotHost) {
      const bot = ensureBot(room);
      room.hostId = bot.id;
      addEvent(room, 'bot', `${BOT_NAME} 铺纸，替你出了一联`);
      const chosen = pickCouplet(room);
      startRound(room, chosen, { byBot: true });
    }
    return room;
  }

  function findPlayerByToken(room, token) {
    if (!validToken(token)) return null;
    for (const p of room.players.values()) {
      if (!p.isBot && p.token === token) return p;
    }
    return null;
  }

  function requireRoom(code) {
    const room = rooms.get(String(code || '').toUpperCase());
    if (!room) throw new HttpError(404, 'room_not_found', '这一席不在了，检查一下邀请码。');
    return room;
  }

  function requirePlayer(room, token) {
    const player = findPlayerByToken(room, token);
    if (!player) throw new HttpError(403, 'not_in_room', '你还不在这席间，重新入席吧。');
    return player;
  }

  function requireHost(room, player) {
    if (room.hostId !== player.id) {
      throw new HttpError(403, 'not_host', '这一席现在不由你出题。');
    }
  }

  function nameTaken(room, name, exceptId = null) {
    const low = name.toLocaleLowerCase('zh-Hans-CN');
    for (const p of room.players.values()) {
      if (p.id === exceptId || p.isBot) continue;
      if (p.name.toLocaleLowerCase('zh-Hans-CN') === low) return true;
    }
    return false;
  }

  function pickCouplet(room) {
    const available = couplets.filter(c => !room.usedAnswers.has(coupletKey(c.upper, c.lower)));
    const pool = available.length ? available : couplets.slice();
    const five = pool.filter(c => c.upper.length === 5);
    const seven = pool.filter(c => c.upper.length === 7);
    const candidates = Math.random() < 0.5 && five.length
      ? five
      : (seven.length ? seven : five);
    const chosen = candidates[crypto.randomInt(candidates.length)];
    room.usedAnswers.add(coupletKey(chosen.upper, chosen.lower));
    return chosen;
  }

  function revealedChars(room, guesses = room.round.guesses) {
    const set = new Set();
    for (const guess of guesses) {
      // 答对的那一联整句都对，不算“猜出的字”。
      if (guess.correct) continue;
      (guess.marksUpper || []).forEach((mark, i) => {
        if (mark !== 'absent' && guess.upper[i]) set.add(guess.upper[i]);
      });
      (guess.marksLower || []).forEach((mark, i) => {
        if (mark !== 'absent' && guess.lower[i]) set.add(guess.lower[i]);
      });
    }
    return [...set];
  }

  function botPickAnswer(room) {
    const n = room.round.length;
    const answer = room.round.answer;
    const answerText = `${answer.upper}${answer.lower}`;
    const answerChars = new Set(answerText);
    const revealed = revealedChars(room);
    const revealedSet = new Set(revealed);
    const used = room.usedAnswers;
    const already = new Set(room.round.guesses.map(g => coupletKey(g.upper, g.lower)));
    const fresh = pick => !used.has(coupletKey(pick.upper, pick.lower))
      && !already.has(coupletKey(pick.upper, pick.lower));

    const positions = new Map();
    [...answerText].forEach((ch, i) => {
      if (!positions.has(ch)) positions.set(ch, []);
      positions.get(ch).push(i + 1);
    });

    let mode;
    if (revealed.length <= 3) {
      const roll = Math.random();
      mode = roll < 0.5 ? 'allNoNewMisplaced' : roll < 0.8 ? 'oneNew' : 'allNoNewOneCorrect';
    } else {
      mode = Math.random() < 0.6 ? 'fourNoNewMisplaced' : 'threeOneCorrect';
    }

    const stats = pick => {
      const text = `${pick.upper}${pick.lower}`;
      const chars = new Set(text);
      let included = 0;
      for (const ch of revealedSet) if (chars.has(ch)) included += 1;
      const news = [...chars].filter(ch => answerChars.has(ch) && !revealedSet.has(ch)).length;
      let correct = 0;
      for (let i = 0; i < text.length && i < answerText.length; i += 1) {
        if (text[i] === answerText[i]) correct += 1;
      }
      return { included, news, correct, text };
    };

    const accept = (pick, relax = 0) => {
      if (!fresh(pick)) return false;
      const { included, news, correct } = stats(pick);
      const emptySeed = revealed.length === 0;
      if (emptySeed) {
        if (mode === 'oneNew') return news === 1;
        if (mode === 'allNoNewOneCorrect') return news === 1 && correct >= 1;
        return news === 1 && (relax >= 1 ? true : correct === 0);
      }
      switch (mode) {
        case 'allNoNewMisplaced':
          return included >= (relax >= 2 ? Math.min(2, revealed.length) : revealed.length)
            && news <= (relax >= 1 ? 1 : 0) && (relax >= 1 || correct === 0);
        case 'oneNew':
          return included >= (relax >= 2 ? Math.min(2, revealed.length) : revealed.length)
            && news <= (relax >= 1 ? 2 : 1) && news >= 1;
        case 'allNoNewOneCorrect':
          return included >= (relax >= 2 ? Math.min(2, revealed.length) : revealed.length)
            && news <= (relax >= 1 ? 1 : 0) && correct >= 1;
        case 'fourNoNewMisplaced':
          return included >= (relax >= 2 ? Math.min(3, revealed.length) : Math.min(4, revealed.length))
            && news <= (relax >= 1 ? 1 : 0) && (relax >= 1 || correct === 0);
        case 'threeOneCorrect':
          return included >= (relax >= 2 ? Math.min(2, revealed.length) : Math.min(3, revealed.length))
            && correct >= 1;
        default:
          return false;
      }
    };

    const search = coupletSearch;
    const canScan = search.fixed && search.fixed[n] && search.counts?.[n];

    // 用「所有已猜出的字」当线索一次扫出候选，避免随机窗口里几乎碰不到。
    const scanBy = (clueChars, limit = 300) => {
      const clueList = clueChars.map(ch => ({ char: ch, pos: 0 }));
      return scanFinder(search, n, clueList, 0, limit, true).matches;
    };

    if (canScan) {
      const seedChar = revealed.length ? null : [...answerChars][crypto.randomInt(answerChars.size)];
      const poolChars = revealed.length ? revealed : [seedChar];
      for (let relax = 0; relax <= 2; relax += 1) {
        const clueChars = revealClueChars(poolChars, mode, relax, positions);
        if (!clueChars.length) continue;
        const clueList = clueChars.map(ch => ({ char: ch, pos: 0 }));
        // 需要「某字位置正确」的档位，再加一条精确定位线索。
        const positional = positionalClue(mode, revealed, positions, relax, seedChar);
        if (positional && !clueList.some(c => c.char === positional.char && c.pos === positional.pos)) {
          clueList.push(positional);
        }
        const pool = scanFinder(search, n, clueList, 0, 400, true).matches;
        const hit = pool.find(pick => accept(pick, relax));
        if (hit) return hit;
      }
    }

    const fallback = couplets.filter(c => c.upper.length === n && fresh(c));
    const relaxed = fallback.find(pick => accept(pick, 2));
    if (relaxed) return relaxed;

    // 兜底也必须带上已猜出的字；一个字都没猜出时，至少沾一个谜底里的字。
    if (canScan) {
      const clueChars = revealed.length ? revealed : [[...answerChars][0]];
      const pool = scanBy(clueChars, 500);
      const hit = pool.find(pick => fresh(pick));
      if (hit) return hit;
    }
    return fallback.length ? fallback[crypto.randomInt(fallback.length)] : null;
  }

  function revealClueChars(poolChars, mode, relax, positions) {
    if (!poolChars.length) return [];
    if (mode === 'fourNoNewMisplaced') return poolChars.slice(0, 4);
    if (mode === 'threeOneCorrect') return poolChars.slice(0, 3);
    if (relax >= 2) return poolChars.slice(0, 2);
    return poolChars;
  }

  function positionalClue(mode, revealed, positions, relax, seedChar) {
    if (relax >= 1) return null;
    if (mode !== 'allNoNewOneCorrect' && mode !== 'threeOneCorrect') return null;
    const pool = revealed.length ? revealed : (seedChar ? [seedChar] : []);
    for (const ch of pool) {
      const list = positions.get(ch);
      if (list && list.length) return { char: ch, pos: list[0] };
    }
    return null;
  }
  function botGuess(room) {
    const bot = room.players.get(BOT_ID);
    if (!bot || room.round.status !== 'playing') return;
    if (room.round.outcomes.has(BOT_ID)) return;
    const picked = botPickAnswer(room);
    if (!picked) return;
    const upper = picked.upper;
    const lower = picked.lower;
    const marked = markCouplet(room.round.answer, { upper, lower });
    const won = marked.correct || coupletDiff(room.round.answer, { upper, lower }) <= 1;
    room.round.guesses.push({
      id: makeGuessId(),
      playerId: BOT_ID,
      playerName: BOT_NAME,
      upper,
      lower,
      marksUpper: marked.upper,
      marksLower: marked.lower,
      correct: won,
      at: now(),
    });
    if (won) {
      room.round.outcomes.set(BOT_ID, 'solved');
      room.round.solvers.push(BOT_ID);
      addEvent(room, 'bot', `${BOT_NAME} 也猜中了一联`);
    } else {
      addEvent(room, 'bot', `${BOT_NAME} 落了一笔`);
    }
  }

  function startRound(room, answer, { byBot = false, setterId = null, setterName = null } = {}) {
    const checked = sanitizeCouplet(answer.upper, answer.lower);
    if (checked.invalid || !checked.upper.text || !checked.lower.text) {
      throw new HttpError(400, 'invalid_chars', '谜底里只能有汉字。');
    }
    const len = checked.upper.count;
    if (checked.lower.count !== len || (len !== 5 && len !== 7)) {
      throw new HttpError(400, 'bad_length', '谜底要上下句字数相同，且各为五字或七字。');
    }
    assertKnownCouplet(checked.upper.text, checked.lower.text);
    const answerText = {
      upper: canonicalChars(checked.upper.text),
      lower: canonicalChars(checked.lower.text),
    };
    const setter = room.players.get(setterId || room.hostId);
    room.round = {
      ...emptyRound(room.round.number + 1, len),
      status: 'playing',
      answer: answerText,
      setterId: setterId || room.hostId,
      setterName: setterName || (setter ? setter.name : (byBot ? BOT_NAME : null)),
      startedAt: now(),
    };
    room.usedAnswers.add(coupletKey(answerText.upper, answerText.lower));
    addEvent(room, 'start', `第 ${room.round.number} 局 · ${len === 5 ? '五言' : '七言'} · 开题`);
    if (byBot) addEvent(room, 'bot', `${BOT_NAME} 把谜底压在了纸下`);
  }

  function enterSetup(room) {
    const completed = room.round.number;
    const length = room.round.length || 7;
    if (completed > 0) {
      room.paletteIndex = (room.paletteIndex + 1) % palettes.length;
    }
    room.round = emptyRound(completed, length);
  }

  function ensureHostOnline(room) {
    const host = room.players.get(room.hostId);
    if (!host || host.isBot) return;
    if (room.round.status === 'playing') return;
    if (host.online) return;
    const candidates = [...room.players.values()]
      .filter(p => !p.isBot && p.online)
      .sort((a, b) => a.joinedAt - b.joinedAt);
    if (!candidates.length) return;
    room.hostId = candidates[0].id;
    addEvent(room, 'host', `${candidates[0].name} 接过了出题权`);
  }

  function finishRound(room, { keepHost = false } = {}) {
    if (room.round.status !== 'playing') return false;
    room.round.status = 'revealed';
    room.round.endedAt = now();
    const winner = room.round.solvers
      .map(id => room.players.get(id))
      .find(p => p && !p.isBot) || null;
    if (winner) {
      room.round.winnerId = winner.id;
      if (room.practice) {
        addEvent(room, 'win', `${winner.name} 猜中了，诗灵继续铺纸`);
      } else {
        room.hostId = winner.id;
        addEvent(room, 'win', `${winner.name} 第一个猜中，成为新席主`);
      }
    } else {
      room.round.winnerId = null;
      addEvent(room, 'end', '本局结束，无人猜中');
      if (!keepHost) ensureHostOnline(room);
    }
    const winnerGuesses = winner
      ? room.round.guesses.filter(g => g.playerId === winner.id).length
      : 0;
    const allGuesses = room.round.guesses;
    let beforeCount = allGuesses.length;
    if (winner) {
      const idx = allGuesses.findIndex(g => g.playerId === winner.id && g.correct);
      if (idx >= 0) beforeCount = idx;
    }
    const guessedChars = revealedChars(room, allGuesses.slice(0, beforeCount));

    // 全局猜字统计：每个玩家猜出的正确字（位置不限），按首次出现的先后排序。
    // 统计全部「没猜中」的落笔（猜中之后别人再猜中的字也算），只排除答对的那一联。
    const statGuesses = allGuesses;
    const perPlayer = new Map();
    const globalOrder = [];
    const globalSeen = new Set();
    for (const guess of statGuesses) {
      // 答对的那一联整句都对；诗灵只是陪玩的机器人，它的落笔都不计入猜字榜。
      if (guess.correct || guess.playerId === BOT_ID) continue;
      let entry = perPlayer.get(guess.playerId);
      if (!entry) {
        entry = { id: guess.playerId, name: guess.playerName, chars: [], maxAt: null };
        perPlayer.set(guess.playerId, entry);
      }
      const claim = (ch, at) => {
        if (!ch || globalSeen.has(ch)) return;
        globalSeen.add(ch);
        globalOrder.push(ch);
        entry.chars.push(ch);
        entry.maxAt = at;
      };
      (guess.marksUpper || []).forEach((mark, i) => {
        if (mark !== 'absent') claim(guess.upper[i], guess.at);
      });
      (guess.marksLower || []).forEach((mark, i) => {
        if (mark !== 'absent') claim(guess.lower[i], guess.at);
      });
    }

    let topGuesser = null;
    for (const entry of perPlayer.values()) {
      if (!topGuesser) { topGuesser = entry; continue; }
      if (entry.chars.length > topGuesser.chars.length) { topGuesser = entry; continue; }
      if (entry.chars.length === topGuesser.chars.length
        && (entry.maxAt || 0) < (topGuesser.maxAt || 0)) topGuesser = entry;
    }
    const topChars = topGuesser ? topGuesser.chars : [];
    const topSet = new Set(topChars);
    const otherChars = globalOrder.filter(ch => !topSet.has(ch));

    room.history.push({
      number: room.round.number,
      length: room.round.length,
      answer: { ...room.round.answer },
      setterId: room.round.setterId,
      setterName: room.round.setterName,
      winnerId: winner ? winner.id : null,
      winnerName: winner ? winner.name : null,
      winnerGuessCount: winnerGuesses,
      totalGuesses: allGuesses.length,
      guessesBeforeWinner: beforeCount,
      guessedChars: guessedChars.join(''),
      revealedChars: globalOrder.join(''),
      topGuesserId: topGuesser ? topGuesser.id : null,
      topGuesserName: topGuesser ? topGuesser.name : null,
      topGuesserChars: topChars.join(''),
      otherGuessedChars: otherChars.join(''),
      startedAt: room.round.startedAt,
      endedAt: room.round.endedAt,
    });
    room.updatedAt = now();
    // 诗灵只是这一局的临时角色，本局结束后自动离席。
    if (!room.practice && room.botMode) {
      const bot = room.players.get(BOT_ID);
      room.botMode = null;
      if (bot) removePlayer(room, bot, { silent: true });
    }
    return true;
  }

  function maybeFinishRound(room) {
    if (room.round.status !== 'playing') return false;
    const guessers = roundGuessers(room);
    if (!guessers.length) return false;
    if (!guessers.every(p => room.round.outcomes.has(p.id))) return false;
    return finishRound(room);
  }

  function removePlayer(room, player, { silent = false } = {}) {
    if (!room.players.has(player.id)) return;
    if (player.offlineTimer) {
      clearTimeout(player.offlineTimer);
      player.offlineTimer = null;
    }
    room.players.delete(player.id);
    if (!silent) addEvent(room, 'leave', `${player.name} 离席`);
    for (const stream of [...room.streams]) {
      if (stream.playerId === player.id) {
        try { stream.res.end(); } catch {}
        room.streams.delete(stream);
      }
    }
    const humans = [...room.players.values()].filter(p => !p.isBot);
    if (!humans.length) {
      deleteRoom(room);
      return;
    }
    if (room.hostId === player.id) {
      const candidates = [...humans].sort((a, b) => {
        if (a.online !== b.online) return a.online ? -1 : 1;
        return a.joinedAt - b.joinedAt;
      });
      room.hostId = candidates[0].id;
      addEvent(room, 'host', `${candidates[0].name} 接过了出题权`);
    }
    room.updatedAt = now();
    if (room.round.status === 'playing') maybeFinishRound(room);
    broadcast(room);
  }

  function handleSse(req, res, room, player) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 2500\n\n');

    if (player.offlineTimer) {
      clearTimeout(player.offlineTimer);
      player.offlineTimer = null;
    }
    player.conns += 1;
    player.online = true;
    player.lastSeen = now();
    room.updatedAt = now();
    ensureHostOnline(room);

    const stream = { res, playerId: player.id };
    room.streams.add(stream);
    res.write(`event: state\ndata: ${JSON.stringify(publicState(room, player))}\n\n`);
    broadcast(room);

    const heartbeat = setInterval(() => {
      if (res.writableEnded) return;
      try { res.write(': keep-alive\n\n'); } catch {}
    }, SSE_HEARTBEAT_MS);
    heartbeat.unref?.();

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      room.streams.delete(stream);
      player.conns = Math.max(0, player.conns - 1);
      if (player.conns === 0) scheduleOffline(room, player);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  function handleLeave(room, player) {
    addEvent(room, 'leave', `${player.name} 离席`);
    removePlayer(room, player, { silent: true });
    return { ok: true };
  }

  async function handleApi(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean);
    // /api/...
    if (parts[1] === 'meta' && req.method === 'GET') {
      const port = req.socket.localPort;
      const lanUrls = [];
      for (const nets of Object.values(os.networkInterfaces())) {
        for (const net of nets || []) {
          if (net.family === 'IPv4' && !net.internal) lanUrls.push(`http://${net.address}:${port}`);
        }
      }
      return sendJson(res, 200, {
        corpusSize: corpus.size,
        pairCount: pairCorpus.size,
        searchCount: coupletSearch.count,
        famousCount: famous.length,
        coupletCount: couplets.length,
        paletteCount: palettes.length,
        botName: BOT_NAME,
        lanUrls,
      });
    }

    if (parts[1] === 'find' && req.method === 'GET') {
      const n = Number(url.searchParams.get('n'));
      if (n !== 5 && n !== 7) throw new HttpError(400, 'bad_length', 'n 只能是 5 或 7。');
      const raw = (url.searchParams.get('q') || '').trim();
      if (!raw) throw new HttpError(400, 'empty_query', '至少给一个字和位置，例如 寒,0,绿,14。');
      const tokens = raw.split(/[,，\s]+/).filter(Boolean);
      if (tokens.length % 2 !== 0) {
        throw new HttpError(400, 'bad_clues', '字和位置要成对出现，例如 寒,0,绿,14。');
      }
      const clues = [];
      for (let i = 0; i < tokens.length; i += 2) {
        const char = canonicalChars(tokens[i]);
        const pos = Number(tokens[i + 1]);
        if (Array.from(char).length !== 1 || !/^\p{Script=Han}$/u.test(char)) {
          throw new HttpError(400, 'bad_char', `「${char}」要是一个汉字。`);
        }
        if (!Number.isInteger(pos) || pos < 0 || pos > n * 2) {
          throw new HttpError(400, 'bad_position', `位置要在 0 到 ${n * 2} 之间；0 表示不限位置。`);
        }
        clues.push({ char, pos });
      }
      const matches = [];
      const limitValue = Math.trunc(Number(url.searchParams.get('limit') || 50));
      const offsetValue = Math.trunc(Number(url.searchParams.get('offset') || 0));
      const limit = Number.isFinite(limitValue) ? Math.min(200, Math.max(1, limitValue)) : 50;
      const offset = Number.isFinite(offsetValue) ? Math.max(0, offsetValue) : 0;
      let total = 0;
      if (coupletSearch.fixed[n]) {
        const scanned = scanFinder(coupletSearch, n, clues, offset, limit);
        return sendJson(res, 200, {
          n,
          total: scanned.total,
          matches: scanned.matches,
          shown: scanned.matches.length,
          offset,
          limit,
          hasMore: offset + scanned.matches.length < scanned.total,
          clues,
        });
      }
      for (const full of readCoupletSearch(coupletSearch)) {
        if (full.length !== n * 2) continue;
        let ok = true;
        for (const clue of clues) {
          if (clue.pos === 0 ? !full.includes(clue.char) : full[clue.pos - 1] !== clue.char) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        total += 1;
        if (total > offset && matches.length < limit) {
          matches.push({ upper: full.slice(0, n), lower: full.slice(n) });
        }
      }
      return sendJson(res, 200, {
        n,
        total,
        matches,
        shown: matches.length,
        offset,
        limit,
        hasMore: offset + matches.length < total,
        clues,
      });
    }

    if (parts[1] === 'inspiration' && req.method === 'GET') {
      const length = Number(url.searchParams.get('length') || 7);
      if (length !== 5 && length !== 7) {
        throw new HttpError(400, 'bad_length', '只要五言或七言。');
      }
      const pool = couplets.filter(c => c.upper.length === length);
      const chosen = pool[crypto.randomInt(pool.length)];
      return sendJson(res, 200, {
        upper: chosen.upper,
        lower: chosen.lower,
        author: chosen.author,
        title: chosen.title,
      });
    }

    if (parts[1] === 'rooms' && parts.length === 2 && req.method === 'POST') {
      const body = await readJson(req);
      const name = normalizeName(body.name);
      const token = body.token;
      if (!name) throw new HttpError(400, 'bad_name', '先留一个雅号吧。');
      if (name === BOT_NAME) throw new HttpError(400, 'reserved_name', '「诗灵」是席间的出题人，换一个雅号吧。');
      if (!validToken(token)) throw new HttpError(400, 'bad_token', '入席凭证丢了，刷新页面再试。');
      const room = createRoom(name, token);
      const player = findPlayerByToken(room, token);
      return sendJson(res, 201, {
        state: publicState(room, player),
        you: { id: player.id, name: player.name },
      });
    }

    if (parts[1] === 'practice' && req.method === 'POST') {
      const body = await readJson(req);
      const name = normalizeName(body.name);
      const token = body.token;
      if (!name) throw new HttpError(400, 'bad_name', '先留一个雅号吧。');
      if (name === BOT_NAME) throw new HttpError(400, 'reserved_name', '「诗灵」是席间的出题人，换一个雅号吧。');
      if (!validToken(token)) throw new HttpError(400, 'bad_token', '入席凭证丢了，刷新页面再试。');
      const room = createRoom(name, token, true);
      const player = findPlayerByToken(room, token);
      return sendJson(res, 201, {
        state: publicState(room, player),
        you: { id: player.id, name: player.name },
      });
    }

    if (parts[1] === 'rooms' && parts[2]) {
      const room = requireRoom(parts[2]);
      const action = parts[3] || 'state';

      if (action === 'state' && req.method === 'GET') {
        const player = requirePlayer(room, url.searchParams.get('token'));
        touchPlayer(room, player);
        return sendJson(res, 200, { state: publicState(room, player), you: { id: player.id, name: player.name } });
      }

      if (action === 'events' && req.method === 'GET') {
        const player = requirePlayer(room, url.searchParams.get('token'));
        return handleSse(req, res, room, player);
      }

      const body = await readJson(req);

      if (action === 'join' && req.method === 'POST') {
        const token = body.token;
        const name = normalizeName(body.name);
        if (!validToken(token)) throw new HttpError(400, 'bad_token', '入席凭证丢了，刷新页面再试。');
        if (!name) throw new HttpError(400, 'bad_name', '先留一个雅号吧。');
        if (name === BOT_NAME) throw new HttpError(400, 'reserved_name', '「诗灵」是席间的出题人，换一个雅号吧。');

        const existing = findPlayerByToken(room, token);
        if (existing) {
          if (nameTaken(room, name, existing.id)) {
            throw new HttpError(409, 'name_taken', '这个雅号已经有人用了，换一个吧。');
          }
          if (existing.name !== name) {
            const old = existing.name;
            existing.name = name;
            addEvent(room, 'rename', `${old} 改名为 ${name}`);
          }
          room.updatedAt = now();
          broadcast(room);
          return sendJson(res, 200, { state: publicState(room, existing), you: { id: existing.id, name: existing.name } });
        }

        if (nameTaken(room, name)) {
          throw new HttpError(409, 'name_taken', '这个雅号已经有人用了，换一个吧。');
        }
        const fresh = addHuman(room, name, token);
        addEvent(room, 'join', `${name} 入席`);
        room.updatedAt = now();
        broadcast(room);
        return sendJson(res, 200, { state: publicState(room, fresh), you: { id: fresh.id, name: fresh.name } });
      }

      const player = requirePlayer(room, body.token);
      touchPlayer(room, player);

      if (action === 'chat' && req.method === 'POST') {
        if (room.practice) throw new HttpError(403, 'no_chat', '单人练习没有席间闲话。');
        const text = normalizeChat(body.text);
        if (!text) throw new HttpError(400, 'empty_chat', '写一句话再送出。');
        room.chat.push({
          playerId: player.id,
          playerName: player.name,
          text,
          at: now(),
        });
        if (room.chat.length > 80) room.chat.splice(0, room.chat.length - 80);
        room.updatedAt = now();
        broadcast(room);
        return sendJson(res, 200, { state: publicState(room, player) });
      }

      if (action === 'guess' && req.method === 'POST') {
        if (room.round.status !== 'playing') {
          throw new HttpError(409, 'not_playing', '这一局不在猜题中。');
        }
        if (player.isBot) throw new HttpError(403, 'bot', '诗灵不猜题。');
        if (room.hostId === player.id) {
          throw new HttpError(403, 'host_cannot_guess', '你是这一局的出题人，坐在旁边看大家猜吧。');
        }
        if (room.round.outcomes.has(player.id)) {
          throw new HttpError(409, 'finished', '你已经结束本局了。');
        }
        const len = room.round.length;
        let upper;
        let lower;
        let removed;
        if (typeof body.text === 'string') {
          const whole = sanitizePoem(body.text);
          if (whole.invalid) {
            throw new HttpError(400, 'invalid_chars', '整联都只收汉字，把诗句再洗一洗。', {
              cleaned: whole.text,
            });
          }
          if (whole.count !== len * 2) {
            throw new HttpError(400, 'wrong_length', `整联要 ${len * 2} 个字，你给了 ${whole.count} 个。`, {
              cleaned: whole.text,
              expected: len * 2,
            });
          }
          const chars = Array.from(whole.text);
          upper = chars.slice(0, len).join('');
          lower = chars.slice(len).join('');
          removed = whole.removed;
        } else {
          const cleaned = sanitizeCouplet(body.upper, body.lower);
          if (cleaned.invalid) {
            throw new HttpError(400, 'invalid_chars', '上下句都只收汉字，把诗句再洗一洗。', {
              upper: cleaned.upper.text,
              lower: cleaned.lower.text,
            });
          }
          if (cleaned.upper.count !== len) {
            throw new HttpError(400, 'wrong_length', `上句要正好 ${len} 个字，你给了 ${cleaned.upper.count} 个。`, {
              line: 'upper',
              cleaned: cleaned.upper.text,
              expected: len,
            });
          }
          if (cleaned.lower.count !== len) {
            throw new HttpError(400, 'wrong_length', `下句要正好 ${len} 个字，你给了 ${cleaned.lower.count} 个。`, {
              line: 'lower',
              cleaned: cleaned.lower.text,
              expected: len,
            });
          }
          upper = cleaned.upper.text;
          lower = cleaned.lower.text;
          removed = cleaned.removed;
        }
        upper = canonicalChars(upper);
        lower = canonicalChars(lower);
        assertKnownCouplet(upper, lower);
        const key = coupletKey(upper, lower);
        if (room.round.guesses.some(g => g.playerId === player.id
          && coupletKey(g.upper, g.lower) === key)) {
          throw new HttpError(409, 'duplicate_guess', '这一联你已经猜过了，换一联吧。');
        }

        const marked = markCouplet(room.round.answer, { upper, lower });
        const guess = {
          id: makeGuessId(),
          playerId: player.id,
          playerName: player.name,
          upper,
          lower,
          marksUpper: marked.upper,
          marksLower: marked.lower,
          correct: marked.correct,
          at: now(),
        };
        room.round.guesses.push(guess);
        // One typo still counts as solved: the player's wording is treated as
        // the authority, so a single stray character should not block the win.
        const won = marked.correct || coupletDiff(room.round.answer, { upper, lower }) <= 1;
        if (won) {
          room.round.outcomes.set(player.id, 'solved');
          room.round.solvers.push(player.id);
          addEvent(room, 'solved', `${player.name} 猜中了，退出本局`);
          maybeFinishRound(room);
        }
        if (room.round.status === 'playing' && room.botMode === 'guesser') {
          const humanGuesses = room.round.guesses.filter(g => g.playerId !== BOT_ID).length;
          if (humanGuesses % 3 === 0) botGuess(room);
        }
        room.updatedAt = now();
        broadcast(room);
        return sendJson(res, 200, {
          state: publicState(room, player),
          result: {
            guessId: guess.id,
            marksUpper: marked.upper,
            marksLower: marked.lower,
            correct: won,
            roundEnded: room.round.status === 'revealed',
            cleanedRemoved: removed,
          },
        });
      }

      if (action === 'giveup' && req.method === 'POST') {
        if (room.round.status !== 'playing') {
          throw new HttpError(409, 'not_playing', '这一局不在猜题中。');
        }
        if (player.isBot) throw new HttpError(403, 'bot', '诗灵不猜题。');
        if (room.hostId === player.id) {
          throw new HttpError(403, 'host_cannot_giveup', '你是这一局的出题人。');
        }
        if (room.round.outcomes.has(player.id)) {
          throw new HttpError(409, 'finished', '你已经结束本局了。');
        }
        room.round.outcomes.set(player.id, 'gaveup');
        addEvent(room, 'gaveup', `${player.name} 放弃，答案已向 TA 揭晓`);
        maybeFinishRound(room);
        room.updatedAt = now();
        broadcast(room);
        return sendJson(res, 200, { state: publicState(room, player) });
      }

      if (action === 'puzzle' && req.method === 'POST') {
        requireHost(room, player);
        if (room.round.status !== 'setup') {
          throw new HttpError(409, 'not_setup', '这一局已经开始了。');
        }
        const length = Number(body.length);
        if (length !== 5 && length !== 7) throw new HttpError(400, 'bad_length', '先选五言或七言。');
        let upper;
        let lower;
        if (typeof body.text === 'string') {
          const whole = sanitizePoem(body.text);
          if (whole.invalid) {
            throw new HttpError(400, 'invalid_chars', '谜底只能有汉字。', { cleaned: whole.text });
          }
          if (whole.count !== length * 2) {
            throw new HttpError(400, 'wrong_length', `整联要 ${length * 2} 个字，现在是 ${whole.count} 个。`, {
              cleaned: whole.text,
              expected: length * 2,
            });
          }
          const chars = Array.from(whole.text);
          upper = chars.slice(0, length).join('');
          lower = chars.slice(length).join('');
        } else {
          const cleaned = sanitizeCouplet(body.upper, body.lower);
          if (cleaned.invalid) {
            throw new HttpError(400, 'invalid_chars', '上下句都只能有汉字。', {
              upper: cleaned.upper.text,
              lower: cleaned.lower.text,
            });
          }
          if (cleaned.upper.count !== length) {
            throw new HttpError(400, 'wrong_length', `上句要正好 ${length} 个字，现在是 ${cleaned.upper.count} 个。`, {
              line: 'upper',
              cleaned: cleaned.upper.text,
              expected: length,
            });
          }
          if (cleaned.lower.count !== length) {
            throw new HttpError(400, 'wrong_length', `下句要正好 ${length} 个字，现在是 ${cleaned.lower.count} 个。`, {
              line: 'lower',
              cleaned: cleaned.lower.text,
              expected: length,
            });
          }
          upper = cleaned.upper.text;
          lower = cleaned.lower.text;
        }
        upper = canonicalChars(upper);
        lower = canonicalChars(lower);
        const key = coupletKey(upper, lower);
        if (room.usedAnswers.has(key)) {
          throw new HttpError(409, 'reused_answer', '这一联之前已经出过了，换一联吧。');
        }
        startRound(room, { upper, lower });
        room.updatedAt = now();
        broadcast(room);
        return sendJson(res, 200, { state: publicState(room, player) });
      }

      if (action === 'host' && req.method === 'POST') {
        requireHost(room, player);
        if (room.round.status === 'playing') {
          throw new HttpError(409, 'playing', '开局后不能传位；猜中的人自然会成为席主。');
        }
        const target = room.players.get(String(body.targetId || ''));
        if (!target || target.isBot || target.id === player.id) {
          throw new HttpError(400, 'bad_target', '只能把出题权交给席间的另一位朋友。');
        }
        room.hostId = target.id;
        addEvent(room, 'host', `${player.name} 把出题权交给了 ${target.name}`);
        room.updatedAt = now();
        broadcast(room);
        return sendJson(res, 200, { state: publicState(room, player) });
      }

      if (action === 'reveal' && req.method === 'POST') {
        requireHost(room, player);
        if (room.round.status !== 'playing') {
          throw new HttpError(409, 'not_playing', '这一局不在猜题中。');
        }
        finishRound(room, { keepHost: true });
        room.updatedAt = now();
        broadcast(room);
        return sendJson(res, 200, { state: publicState(room, player) });
      }

      if (action === 'next' && req.method === 'POST') {
        requireHost(room, player);
        if (room.round.status !== 'revealed') {
          throw new HttpError(409, 'not_revealed', '这一局还没结束。');
        }
        enterSetup(room);
        addEvent(room, 'open', `${player.name} 铺开了新一局`);
        room.updatedAt = now();
        broadcast(room);
        return sendJson(res, 200, { state: publicState(room, player) });
      }

      if (action === 'poet' && req.method === 'POST') {
        if (room.round.status === 'playing') {
          throw new HttpError(409, 'playing', '这一局还没结束。');
        }
        if (room.practice) {
          if (room.round.status === 'revealed') enterSetup(room);
          const bot = ensureBot(room);
          room.hostId = bot.id;
          const chosen = pickCouplet(room);
          addEvent(room, 'bot', `${BOT_NAME} 又铺了一联`);
          startRound(room, chosen, { byBot: true, setterId: BOT_ID, setterName: BOT_NAME });
          room.updatedAt = now();
          broadcast(room);
          return sendJson(res, 200, { state: publicState(room, player) });
        }
        requireHost(room, player);
        if (room.round.status === 'revealed') enterSetup(room);
        ensureBot(room);
        room.botMode = 'setter';
        const chosen = pickCouplet(room);
        addEvent(room, 'bot', `${player.name} 请诗灵出题，出题权仍留在自己手上`);
        startRound(room, chosen, { byBot: true, setterId: BOT_ID, setterName: BOT_NAME });
        room.updatedAt = now();
        broadcast(room);
        return sendJson(res, 200, { state: publicState(room, player) });
      }

      if (action === 'invite-bot' && req.method === 'POST') {
        requireHost(room, player);
        if (room.practice) {
          throw new HttpError(400, 'practice', '练习局里诗灵已经在出题。');
        }
        ensureBot(room);
        room.botMode = 'guesser';
        addEvent(room, 'bot', `${player.name} 请诗灵入席猜题`);
        room.updatedAt = now();
        broadcast(room);
        return sendJson(res, 200, { state: publicState(room, player) });
      }

      if (action === 'kick' && req.method === 'POST') {
        requireHost(room, player);
        const target = room.players.get(String(body.targetId || ''));
        if (!target || target.isBot || target.id === player.id) {
          throw new HttpError(400, 'bad_target', '只能请席间的其他客人离席。');
        }
        room.round.outcomes.delete(target.id);
        room.round.solvers = room.round.solvers.filter(id => id !== target.id);
        addEvent(room, 'leave', `${player.name} 请 ${target.name} 离席`);
        removePlayer(room, target, { silent: true });
        room.updatedAt = now();
        maybeFinishRound(room);
        broadcast(room);
        return sendJson(res, 200, { state: publicState(room, player) });
      }

      if (action === 'leave' && req.method === 'POST') {
        const result = handleLeave(room, player);
        return sendJson(res, 200, result);
      }

      throw new HttpError(404, 'not_found', '没有这个动作。');
    }

    throw new HttpError(404, 'not_found', '没有这个接口。');
  }

  async function handler(req, res) {
    setSecurityHeaders(res);
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      return sendText(res, 400, '请求不合法');
    }

    try {
      if (url.pathname.startsWith('/api/')) {
        if (await handlePartyGames(req, res, url)) return;
        if (await handleCharGame(req, res, url)) return;
        if (await handleCrossGame(req, res, url)) return;
        await handleApi(req, res, url);
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendText(res, 405, 'Method Not Allowed');
      }
      await serveStatic(url.pathname, req, res);
    } catch (err) {
      if (res.headersSent) {
        try { res.end(); } catch {}
        return;
      }
      if (err instanceof HttpError) {
        return sendJson(res, err.status, { error: { code: err.code, message: err.message, ...err.extra } });
      }
      console.error('[shiguang]', err);
      return sendJson(res, 500, { error: { code: 'internal', message: '席间出了点小岔子，再试一次。' } });
    }
  }

  const server = http.createServer(handler);
  server.keepAliveTimeout = 65000;

  async function listen(port = options.port ?? 8787, host = options.host ?? '0.0.0.0') {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    return server.address();
  }

  async function close() {
    clearInterval(cleanupTimer);
    for (const room of [...rooms.values()]) deleteRoom(room);
    if (!server.listening) return;
    await new Promise(resolve => server.close(resolve));
  }

  return { server, listen, close, rooms, corpus, famous, palettes };
}

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
}

function sendJson(res, status, data) {
  if (res.writableEnded) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendText(res, status, text) {
  if (res.writableEnded) return;
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

async function readJson(req) {
  const type = String(req.headers['content-type'] || '');
  if (!type.includes('application/json')) {
    throw new HttpError(415, 'bad_content_type', '请用 JSON 提交。');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new HttpError(413, 'too_large', '提交的内容太长了。');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed;
  } catch {
    throw new HttpError(400, 'bad_json', '提交的格式不对。');
  }
}

async function serveStatic(pathname, req, res) {
  let rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.replace(/^\/+/, ''));
  if (!rel || rel.includes('\0')) {
    return sendText(res, 404, 'Not Found');
  }
  const file = path.resolve(PUBLIC_DIR, rel);
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) {
    return sendText(res, 403, 'Forbidden');
  }
  let stat;
  try {
    stat = await fs.stat(file);
  } catch {
    return sendText(res, 404, 'Not Found');
  }
  if (!stat.isFile()) return sendText(res, 404, 'Not Found');
  const ext = path.extname(file).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  const data = await fs.readFile(file);
  res.writeHead(200, {
    'content-type': mime,
    'content-length': data.length,
    'cache-control': 'no-store',
  });
  if (req.method === 'HEAD') return res.end();
  res.end(data);
}

async function main() {
  const port = Number(process.env.PORT || 8787);
  const game = await createGameServer();
  const address = await game.listen(port, process.env.HOST || '0.0.0.0');
  const realPort = address.port;
  const lines = [];
  lines.push('');
  lines.push('  诗光与你 · 已开席');
  lines.push(`  本机   http://127.0.0.1:${realPort}`);
  for (const nets of Object.values(os.networkInterfaces())) {
    for (const net of nets || []) {
      if (net.family === 'IPv4' && !net.internal) {
        lines.push(`  同网   http://${net.address}:${realPort}`);
      }
    }
  }
  lines.push(`  诗库   ${game.corpus.size} 句 · 名句 ${game.famous.length} 句`);
  lines.push('');
  console.log(lines.join('\n'));

  const shutdown = async () => {
    console.log('\n  收席。');
    await game.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
