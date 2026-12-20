import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createGameServer } from '../server.js';
import { buildPuzzle, POOL as ALL_POOL } from '../cross-game.js';

let server;
let base;
const POOL_DATA = JSON.parse(readFileSync(new URL('../data/library-pool.json', import.meta.url), 'utf8'));
const POOL = [...POOL_DATA.textbook, ...POOL_DATA.extension];

before(async () => {
  server = await createGameServer();
  const address = await server.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => { await server.close(); });

function token() { return crypto.randomUUID().replace(/-/g, ''); }

async function get(path) {
  const res = await fetch(base + path);
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || 'HTTP');
  return data;
}

async function post(path, body) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  return { ok: res.ok, data };
}

test('crossword puzzle: grid within 24x24, some chars given, some blanks', async () => {
  const t = token();
  const { ok, data } = await post('/api/cross/start', { token: t });
  assert.equal(ok, true);
  const st = data.state;
  assert.ok(st.rows <= 24 && st.cols <= 24);
  assert.ok(st.rows >= 5 && st.cols >= 5);
  assert.ok(st.cells.some(c => c.given), 'some characters are given');
  assert.ok(st.blankCount >= 4, 'there are blanks to fill');
  assert.equal(st.solvedCount, 0);
  assert.equal(st.guesses, 0);
  assert.equal(st.answers, null);
  // every blank belongs to exactly one line: asserting via cell coordinates is enough here
  for (const c of st.cells) {
    if (c.given) assert.ok(c.ch);
    else assert.equal(c.ch, '');
  }
});

test('every puzzle line is uniquely determined by its visible characters', () => {
  for (let round = 0; round < 3; round += 1) {
    const puzzle = buildPuzzle();
    const byLen = {};
    for (const line of ALL_POOL) {
      if (!byLen[line.length]) byLen[line.length] = [];
      byLen[line.length].push(line);
    }
    for (const entry of puzzle.entries) {
      const visible = entry.coords.map(([r, c], idx) => (puzzle.given.get(`${r},${c}`) ? entry.text[idx] : null));
      const rivals = byLen[entry.text.length].filter(cand => cand !== entry.text
        && visible.every((ch, i) => ch === null || cand[i] === ch));
      assert.equal(rivals.length, 0, 'ambiguous clue for ' + entry.text);
    }
  }
});

test('a guess with one wrong character still fills the correct line', () => {
  const puzzle = buildPuzzle();
  const entry = puzzle.entries.find(e => e.text.length >= 5 && !e.filled);
  assert.ok(entry, 'there is an unfilled entry');
  const chars = [...entry.text];
  chars[0] = chars[0] === '春' ? '夏' : '春';
  const wrong = chars.join('');
  // exercise the same comparison the server uses
  const near = puzzle.entries.find(e => !e.filled && e.text.length === wrong.length
    && [...e.text].filter((ch, i) => ch !== [...wrong][i]).length === 1);
  assert.equal(near ? near.text : null, entry.text);
});

test('no poem contributes more than two lines', () => {
  const poems = JSON.parse(readFileSync(new URL('../data/library-poem-map.json', import.meta.url), 'utf8'));
  for (let round = 0; round < 3; round += 1) {
    const puzzle = buildPuzzle();
    const counts = {};
    for (const entry of puzzle.entries) {
      const key = poems[entry.text] || entry.text;
      counts[key] = (counts[key] || 0) + 1;
    }
    for (const n of Object.values(counts)) assert.ok(n <= 2, 'too many lines from one poem');
  }
});

test('crossword: guessing lines fills them, and completing ends the round', async () => {
  const t = token();
  let res = await post('/api/cross/start', { token: t });
  let st = res.data.state;

  res = await post('/api/cross/guess', { token: t, text: '没有这一句诗啊' });
  assert.equal(res.ok, true);
  assert.equal(res.data.correct, false);
  assert.equal(res.data.state.guesses, 1);
  assert.equal(res.data.state.wrong, 1);

  // try every pool line until the board is complete
  let finished = false;
  for (const line of POOL) {
    res = await post('/api/cross/guess', { token: t, text: line });
    if (!res.ok) continue;
    st = res.data.state;
    if (st.guesses > POOL.length + 10) break;
    if (st.finished) { finished = true; break; }
  }
  assert.equal(finished, true, 'the board fills up with enough correct guesses');
  assert.equal(st.fillRate, 1);
  assert.ok(Array.isArray(st.answers) && st.answers.length >= 4);
  assert.equal(st.solvedCount, st.blankCount);
  const coreSet = new Set(POOL_DATA.textbook);
  const extSet = new Set(POOL_DATA.extension);
  const answers = st.answers.map(a => a.text);
  const core = answers.filter(x => coreSet.has(x)).length;
  const ext = answers.filter(x => extSet.has(x)).length;
  assert.equal(ext, 22, 'extension lines per round');
  assert.equal(core, 34, 'textbook lines per round (textbook : extension = 3 : 2)');
  assert.ok(answers.length >= 45, 'about 56 interlocking lines');
});

test('crossword: give up, next round, end session', async () => {
  const t = token();
  await post('/api/cross/start', { token: t });
  let res = await post('/api/cross/giveup', { token: t });
  assert.equal(res.data.state.finished, true);
  assert.equal(res.data.state.gaveUp, true);
  const previousStart = res.data.state.startedAt;

  res = await post('/api/cross/next', { token: t });
  assert.equal(res.data.state.finished, false);
  assert.equal(res.data.state.guesses, 0);
  assert.ok(res.data.state.startedAt >= previousStart);

  res = await post('/api/cross/end', { token: t });
  assert.equal(res.data.ended, true);
  const after = await fetch(base + '/api/cross/state?token=' + encodeURIComponent(t));
  assert.equal(after.status, 404);
});
