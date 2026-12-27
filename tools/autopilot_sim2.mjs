// Plays MLU 2 with the autopilot, headless and much faster than real time, to test the autopilot.
//
// Usage: node tools/autopilot_sim2.mjs [--seed n] [--games n] [--level 1|2|3] [--ticks n] [--log n]
//          [--money n] [--trips n] [--tree dir] [--dump prefix] [--load file] [--set k=v,...]
//
// Each game starts a new map under the name "autopilot", switches the autopilot on and runs
// until the game is won (the transmission at column 4980 opens), the autopilot stalls, or for at
// most --ticks ticks. Losses do not end a run: the autopilot loads its last save, as a player
// would. Saves are kept in memory. The random numbers are seeded, so a game can be replayed. It
// prints progress every --log ticks and a line per game: how it ended, the game time, the
// furthest column, the money, the upgrade tiers, the losses by cause, the reloads and the saves
// used and left.
//
// For testing a later stage without playing up to it: --dump prefix writes the game's save file
// to prefix-last.sav each time the autopilot saves, and to prefix-b2.sav at its first save in the
// second base; --load file starts from such a save instead of a new game; --set k=v,... then
// sets fields of the game state, numbers or true and false, as it leaves the base the first time.
// --level selects a new game's difficulty (1 Easy, 2 Normal, 3 Hard); --load keeps the save's level.

import { pathToFileURL, fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';

const args = Object.fromEntries(process.argv.slice(2).reduce((out, a, i, all) => {
  if (a.startsWith('--')) out.push([a.slice(2), all[i + 1]]);
  return out;
}, []));
const seed0 = Number(args.seed ?? 1);
const games = Number(args.games ?? 1);
const level = Number(args.level ?? 1);
const maxTicks = Number(args.ticks ?? 3e6);
const logEvery = Number(args.log ?? 2e5);
const tree = args.tree ? resolve(args.tree) : resolve(dirname(fileURLToPath(import.meta.url)), '../web/mlu2');

let rngState = 0;
Math.random = () => {
  rngState = (rngState + 0x6d2b79f5) | 0;
  let t = rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const mod = (name) => import(pathToFileURL(resolve(tree, name)).href);
const { createState } = await mod('state.js');
const { keyDown } = await mod('controls.js');
const { step } = await mod('game.js');
const { createAutopilot } = await mod('autopilot.js');
const { getName } = await mod('stats.js');

const usd = (n) => `$${Math.round(n).toLocaleString('en')}`;
const tiers = (s) => ['engine', 'fueltank', 'cargobay', 'radiator', 'hullx', 'biox', 'drillx', 'batx']
  .map((k) => s[k]).join('');
const clock = (s) => `day ${s.days} ${s.hours}:${String(s.minutes).padStart(2, '0')}`;

async function play(seed) {
  rngState = seed;
  const saves = new Map();
  let scores = [];
  const store = {
    read: async (n) => saves.get(n) ?? null,
    write: async (n, t) => {
      saves.set(n, t);
      if (args.dump) {
        writeFileSync(`${args.dump}-last.sav`, t);
        if (s.baseidx === 1 && !dumpedB2) {
          dumpedB2 = true;
          writeFileSync(`${args.dump}-b2.sav`, t);
        }
      }
      return true;
    },
    readScores: async () => scores.slice(),
    writeScores: async (list) => { scores = list.slice(); return true; },
  };
  let dumpedB2 = false;
  const s = createState({ store, settings: { music: false, sounds: false } });
  s.level = level;
  if (args.load) {
    // The start page's second row loads the game named.
    saves.set('autopilot', readFileSync(args.load, 'utf8'));
    keyDown(s, 40);
  }
  for (const c of 'autopilot') keyDown(s, c.toUpperCase().charCodeAt(0));
  keyDown(s, 10);
  // Loading the in-memory save resolves on the next microtask, without setting storeBusy.
  if (args.load) await null;
  while (s.storeBusy) await null;
  // A head start for testing the later stages: money to buy the upgrades with.
  if (args.money) s.money = Number(args.money);
  const ap = createAutopilot();
  ap.setOn(s, true);
  if (args.load) ap.game = { name: 'autopilot', level: s.level, saved: true, shun: new Set() };
  let toSet = args.set ? args.set.split(',').map((kv) => kv.split('=')) : null;
  const started = performance.now();
  let end = 'time limit';
  let ticks = 0;
  let stalled = 0;
  const events = [];
  const losses = [];
  const seen = new Set();
  // Missions: offered, and how each ended (finished, or not, on entering a base).
  const missions = { offered: 0, done: 0, failed: 0, log: [] };
  let asked = null;
  let wasLeft = '';
  let wasMission = false;
  let wasDone = false;
  const note = (key, text) => {
    if (seen.has(key)) return;
    seen.add(key);
    events.push(`${clock(s)} t=${ticks} ${text}`);
  };
  while (ticks < maxTicks) {
    // Saves and loads finish between ticks, as promises.
    if (s.storeBusy || s.startpage || s.menu) await null;
    const wasMsg = s.msg;
    if (toSet && !s.startpage && !s.menu) {
      for (const [k, v] of toSet) s[k] = v === 'true' ? true : v === 'false' ? false : Number(v);
      toSet = null;
    }
    step(s, ap);
    ticks++;
    if (s.is_mission && !wasMission) {
      missions.offered++;
      const m = s.mission;
      asked = { at: clock(s), xmax: s.xmax, bonus: m.bonus,
        want: m.minarray.slice(0, m.number).map((v, i) => `${m.quantity[i]} ${getName(v)}`) };
    }
    if (!s.is_mission && wasMission) {
      missions[wasDone ? 'done' : 'failed']++;
      if (asked) {
        asked.left = wasLeft;
        asked.done = wasDone;
        missions.log.push(asked);
      }
    }
    wasLeft = s.is_mission ? s.mission.quantity.slice(0, s.mission.number).join(' ') : '';
    wasMission = s.is_mission;
    wasDone = s.is_mission && s.mission.quantity.slice(0, s.mission.number).every((q) => q <= 0);
    if (s.msg && !wasMsg) {
      if (losses.length >= 12) losses.shift();
      losses.push(`${clock(s)} t=${ticks} ${s.msgstr} at ${s.iposx},${s.iposy} mode ${s.mode} `
        + `temp ${s.temp} load ${s.rpm}/${s.engmax} hull ${s.hull}/${s.hullmax} rx ${s.rx}/${s.biomax} `
        + `fuel ${s.fuel.toFixed(1)} frost ${s.frostlevel} | ${ap.status}`);
    }
    if (s.trans && s.trans_cur === 16) { end = 'won'; break; }
    stalled = ap.status.startsWith('Stalled') || ap.status.startsWith('Stuck') ? stalled + 1 : 0;
    // 60,000 ticks (200 game minutes): a pod with no way home through the molten surface may
    // have to wait out the whole midday heat before one opens.
    if (stalled > 60000) { end = `stalled: ${ap.status}`; break; }
    if (ap.stats.reloads + ap.stats.newGames > 200) { end = 'too many losses'; break; }
    for (const k of ['engine', 'fueltank', 'cargobay', 'radiator', 'hullx', 'drillx']) {
      note(`${k}${s[k]}`, `${k} tier ${s[k]}`);
    }
    if (s.menu && !s.startpage && s.baseidx === 1) note('base2', 'entered the second base');
    for (const c of [100, 300, 500, 1000, 1500, 2000, 2603, 3000, 3500, 4000, 4500]) {
      if (s.xmax >= c) note(`x${c}`, `column ${c}`);
    }
    for (const m of [1e3, 1e4, 1e5, 1e6, 1e7]) if (s.money >= m) note(`m${m}`, usd(m));
    if (ticks % logEvery === 0 && ticks < maxTicks) {
      const rate = Math.round(ticks / ((performance.now() - started) / 1000));
      console.log(`  t=${ticks} (${rate}/s) ${clock(s)} col ${s.iposx} row ${s.iposy} xmax ${s.xmax} `
        + `${usd(s.money)} tiers ${tiers(s)} fuel ${s.fuel.toFixed(0)}/${s.fuelmax} `
        + `cargo ${s.cargo}/${s.cargomax} hull ${s.hull}/${s.hullmax} saves ${s.saves} | ${ap.status}`);
      const { deaths, tripLog, ...counts } = ap.stats;
      console.log(`    ${JSON.stringify(counts)} losses ${JSON.stringify(deaths)}`);
    }
  }
  return { seed, end, ticks, s, ap, events, losses, missions };
}

for (let g = 0; g < games; g++) {
  const r = await play(seed0 + g);
  const { s, ap } = r;
  const deaths = Object.entries(ap.stats.deaths).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
  console.log(`seed ${r.seed}: ${r.end}; ${r.ticks} ticks, ${clock(s)}, furthest column ${s.xmax}, `
    + `${usd(s.money)}, tiers ${tiers(s)}, losses: ${deaths}; reloads ${ap.stats.reloads}, `
    + `restarts ${ap.stats.newGames}, saves used ${ap.stats.saves}, left ${s.saves}, `
    + `trips ${ap.stats.trips}, earned ${usd(s.money + (ap.stats.bought ?? 0))}, `
    + `missions ${r.missions.offered} offered, ${r.missions.done} done, ${r.missions.failed} not`);
  if (games === 1) for (const e of r.events) console.log(`    ${e}`);
  for (const e of r.losses) console.log(`    lost ${e}`);
  if (ap.lastDiag) console.log(`    last empty trip: ${JSON.stringify(ap.lastDiag)}`);
  // The last missions: when asked, the furthest column then, the bonus, what was wanted and
  // what was still wanted when it ended.
  for (const m of r.missions.log.slice(-10)) {
    console.log(`    mission ${m.at} xmax ${m.xmax} $${m.bonus}: ${m.want.join(', ')}; `
      + `${m.done ? 'done' : `left ${m.left}`}`);
  }
  if (args.trips) {
    const log = ap.stats.tripLog ?? [];
    const by = {};
    for (const tr of log) {
      const k = tr.why || '?';
      by[k] = by[k] ?? { n: 0, ticks: 0, earned: 0, late: 0 };
      by[k].n++;
      by[k].ticks += tr.ticks;
      by[k].earned += tr.earned;
      if (tr.late) by[k].late++;
    }
    for (const [k, v] of Object.entries(by)) {
      console.log(`    trips ending "${k}": ${v.n}, mean ${Math.round(v.ticks / v.n)} ticks, `
        + `$${Math.round(v.earned / v.n)} each, ${v.late} waited`);
    }
    for (const tr of log.slice(-Number(args.trips))) console.log(`    trip ${JSON.stringify(tr)}`);
  }
}
