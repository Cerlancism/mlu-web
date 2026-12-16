// Run with node tools/autopilot_level_regression2.mjs (Node 24).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createState } from '../web/mlu2/state.js';
import { keyDown } from '../web/mlu2/controls.js';
import { gameSave, loadMap } from '../web/mlu2/savefile.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const sim = join(root, 'tools/autopilot_sim2.mjs');
const build = join(root, 'build');
mkdirSync(build, { recursive: true });
const temp = mkdtempSync(join(build, 'autopilot-level-'));
const moduleURL = (name) => JSON.stringify(pathToFileURL(join(root, 'web/mlu2', name)).href);
const marker = 'INITIAL_STATE ';

// Observe the real CLI and game modules without adding test exports to the simulator.
function snapshot(s) {
  const hash = createHash('sha256');
  for (const column of s.map) hash.update(column);
  return { level: s.level, moneyFactor: s.money_factor, scoreFactor: s.score_factor,
    saves: s.saves, bonus: s.bonus, money: s.money, time: s.time,
    startpage: s.startpage, saveok: s.saveok, msg: s.msg, map: hash.digest('hex') };
}

function run(args = []) {
  const stdout = execFileSync(process.execPath, [sim, '--tree', temp, '--seed', '7', ...args],
    { encoding: 'utf8', timeout: 30000 });
  const line = stdout.split('\n').find((s) => s.startsWith(marker));
  assert.ok(line, 'the real simulator must initialize an autopilot');
  return JSON.parse(line.slice(marker.length));
}

try {
  for (const name of ['state.js', 'controls.js', 'game.js', 'stats.js']) {
    writeFileSync(join(temp, name), `export * from ${moduleURL(name)};\n`);
  }
  writeFileSync(join(temp, 'autopilot.js'), `
import { createHash } from 'node:crypto';
import { createAutopilot as create } from ${moduleURL('autopilot.js')};
${snapshot.toString()}
const games = [];
process.on('exit', () => console.log(${JSON.stringify(marker)} + JSON.stringify(
  games.map(({ initial, ap }) => ({ ...initial, game: ap.game && {
    name: ap.game.name, level: ap.game.level, saved: ap.game.saved } }))
)));
export function createAutopilot() {
  const ap = create();
  const setOn = ap.setOn;
  ap.setOn = function(s, on) {
    games.push({ initial: snapshot(s), ap });
    return setOn.call(this, s, on);
  };
  return ap;
}
`);

  // Both seeds must receive the chosen level before map generation, not just the first game.
  const settings = [[1, 15, 5, 50, 500], [2, 12, 7, 30, 700], [3, 10, 10, 20, 1000]];
  const fresh = [];
  for (const expected of settings) {
    const [level] = expected;
    const games = run(['--level', String(level), '--games', '2', '--ticks', '1']);
    assert.equal(games.length, 2);
    for (const game of games) {
      assert.deepEqual([game.level, game.moneyFactor, game.scoreFactor, game.saves, game.bonus],
        expected, `fresh level ${level} must initialize its economy and saves`);
      assert.equal(game.startpage, false);
      assert.deepEqual(game.game, { name: 'autopilot', level, saved: false });
    }
    assert.notEqual(games[0].map, games[1].map, 'successive games must use successive seeds');
    fresh.push(games);
  }
  assert.deepEqual(run(['--games', '2', '--ticks', '1']), fresh[0],
    'omitting --level must remain identical to explicit Easy');
  assert.equal(new Set(fresh.map((games) => games[0].map)).size, 3,
    'each difficulty must generate its own map for the same seed');

  for (const [level, moneyFactor, scoreFactor] of settings) {
    const s = createState({ settings: { music: false, sounds: false } });
    s.level = level;
    for (const c of 'autopilot') keyDown(s, c.toUpperCase().charCodeAt(0));
    keyDown(s, 10);
    s.saves = 7 + level;
    s.money = 12340 + level;
    s.time = 90000;
    const text = gameSave(s);
    const file = join(temp, `level-${level}.sav`);
    writeFileSync(file, text);
    const restored = createState({ settings: { music: false, sounds: false } });
    assert.equal(loadMap(restored, text), true, 'fixture must be a real, loadable save');
    assert.equal(restored.saveok, true, 'fixture checksum must match');
    const expected = { ...snapshot(restored),
      game: { name: 'autopilot', level, saved: true } };
    assert.deepEqual([expected.level, expected.moneyFactor, expected.scoreFactor, expected.saves],
      [level, moneyFactor, scoreFactor, 7 + level]);

    // Zero ticks catches loading that completes only after the autopilot remembers its level.
    for (const flags of [[], ['--level', String(level % 3 + 1)]]) {
      const [loaded] = run(['--load', file, '--ticks', '0', ...flags]);
      assert.deepEqual(loaded, expected,
        `saved level ${level}, its map and remaining saves must win over ${flags.join(' ') || 'default Easy'}`);
    }
  }
  console.log('Autopilot difficulty and loaded-save regression checks passed.');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
