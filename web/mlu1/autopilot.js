// The autopilot: a virtual player that plays the game through to the end. It presses and releases
// the same keys a player would, once before each tick, so the game's rules are untouched; it sees
// the whole game state, the map included, and follows docs/mlu1/strategy.md.
// See "Autopilot" in docs/mlu1/specifications.md, and "The autopilot's rules" in strategy.md.
//
// It keeps its own plans here, never in the game state, so snapshots and saves do not hold them.

import { K, MAP_W, MAGMA, EMPTY, GRANITE, MARBLE, LAVA, GAS, ICE9, RW, RH, mineralPrice, mineralName,
  mineralWeight, mineralRx, upgradePrice, upgradeAmount, RADIATOR_COST } from './data.js';
import { keyDown, keyUp } from './controls.js';
import { idiv, jround } from './jmath.js';
import { mineralProfit, repairsCost } from './shop.js';
import { ROCK_BOXES } from './mantle.js';

// ---- The game's rules, as the autopilot predicts them ----------------------------------------

const isOpen = (v) => v >= MAGMA;
// Whether magma would pour into tile (x, y) once it is opened: below row 1,190, from beside it or
// above it.
const besideMagma = (m, x, y) => y > 1190 && ((x > 0 && m[x - 1][y] === MAGMA)
  || (x < 47 && m[x + 1][y] === MAGMA) || m[x][y - 1] === MAGMA);
const isHard = (v) => v === GRANITE || v === MARBLE;
const BOMBS = { 51: 50, 52: 120, 53: 300 };      // tons of explosives in each Martian bomb
const MEGA = { 42: 'engine', 43: 'fueltank', 44: 'cargobay', 45: 'hullx', 46: 'radiator' };

/** Energy a dig uses per tick at a row. */
const digUse = (row) => 0.02 * (0.0077 * row + 0.5);
/** The temperature the game gives a pod at a row. */
const tempAt = (row) => jround(0.5 * row) - 10;
/** Ice9 drained per tick at a row (out of magma). */
const iceDrain = (row) => 1e-6 * row + 3e-4;
/** Energy flying uses per tick, without the jet booster. */
const flyUse = (s, cargo = s.cargo, fuel = s.fuel) => 5e-6 * (2000 + cargo + fuel) + 0.002;
/** Energy driving uses per tick, with or without Up held. */
const driveUse = (s, up) => (up ? 1e-6 * (2000 + s.cargo + s.fuel) + 5e-4
  : 2e-6 * (2000 + s.cargo + s.fuel) + 0.0015);
/** The engine load a tick's energy use gives; above the engine's power the engine fails. */
const load = (use) => jround(5500 * use);
/** The radiator's cost per tick for the next n ticks: nothing while Ice9 lasts. */
const radiator = (s, n, row) => (s.ice9 > iceDrain(row) * n + 0.01 ? 0 : s.radf);
/** Drill wear for collecting a tile at a row. */
function wear(v, row) {
  let w = 0.003 * row + 1;
  if (v === GRANITE) w += 0.3 * row + 100;
  else if (v === MARBLE) w += 0.75 * row + 250;
  return w;
}
/** The deepest row at which a dig keeps the engine load within the engine's power. */
function engineRow(s, radf = s.radf) {
  const r = (((s.engmax - 2) / 5500 - radf) / 0.02 - 0.5) / 0.0077;
  return Math.floor(r);
}
/** The deepest row at which falling and digging down cannot overheat, without Ice9. */
const heatRow = (s) => 2 * s.tempmax + 20;

// A Mega cargo bay holds 15,000 lb, but the first gems weigh only 5 lb
// each. Budget for a modest haul and always cover the actual load.
const returnCargo = (s) => Math.max(s.cargo, Math.min(0.5 * s.cargomax, 1500));

// Long, uninterrupted climbs in the shaft reach 5 pixels per tick (12 on the jet).
// Allow for starting and braking. The actual route home is checked separately.
function climbCost(s, engmax, radf, fuelmax, cargo = returnCargo(s)) {
  const use = flyUse(s, cargo, fuelmax);
  return s.jet && load(2 * use + radf) <= engmax - 5
    ? 6 * (2 * use + radf) : 12 * (use + radf);
}

// ---- A minimal binary heap for the route search ---------------------------------------------

class Heap {
  constructor(n) {
    this.key = new Float64Array(n);
    this.val = new Int32Array(n);
    this.n = 0;
  }

  push(k, v) {
    if (this.n === this.key.length) {
      const key = new Float64Array(2 * this.n);
      const val = new Int32Array(2 * this.n);
      key.set(this.key);
      val.set(this.val);
      this.key = key;
      this.val = val;
    }
    let i = this.n++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.key[p] <= k) break;
      this.key[i] = this.key[p];
      this.val[i] = this.val[p];
      i = p;
    }
    this.key[i] = k;
    this.val[i] = v;
  }

  pop() {
    const top = this.val[0];
    const k = this.key[--this.n];
    const v = this.val[this.n];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= this.n) break;
      if (c + 1 < this.n && this.key[c + 1] < this.key[c]) c++;
      if (this.key[c] >= k) break;
      this.key[i] = this.key[c];
      this.val[i] = this.val[c];
      i = c;
    }
    this.key[i] = k;
    this.val[i] = v;
    return top;
  }
}

// Ways of reaching a tile from its neighbour.
const UP = 1;       // fly up into an open tile
const FALL = 2;     // fall into an open tile
const DRIVE = 3;    // drive sideways on the ground into an open tile
const AIR = 4;      // move sideways in the air into an open tile
const DIG_DOWN = 5;
const DIG_SIDE = 6;
const HOW_NAME = ['', 'up', 'fall', 'drive', 'air', 'dig down', 'dig side'];

// ---- What the upgrades and gadgets are worth buying, in order ---------------------------------

// Tier fields of the eight upgrade categories, as the shop's grid columns.
const TIER = ['engine', 'fueltank', 'cargobay', 'radiator', 'hullx', 'biox', 'drillx', 'batx'];
const E = 0; const F = 1; const C = 2; const R = 3; const H = 4; const B = 5; const D = 6;
const BAT = 7;

// Gadget rows of the shop's gadgets tab.
const G = {
  tel1: 0, tel2: 1, dyn: 2, tnt: 3, hullfix: 4, drillfix: 5, sonb: 6, iceb: 7, coalb: 8,
  petrolr: 9, gasb: 10, nuc: 11, nucx: 12, jet: 13, tractor: 14, ship: 15,
};
// A campaign needs dozens of returns. Target at most one stranding in
// 10,000 chains of Teleporter 2 jumps on the estimated landing distribution.
const HOP_RISK = 0.0001;
/**
 * The Teleporter 2s to carry for the way home from each row. Above row 1,100 one brings the pod
 * home. Below it, a teleport lands the pod on a random open tile in the 400 rows above the view, as
 * often as (row / 4 + 250) in 1,000, and the pod teleports again from there. The count for a row
 * is the fewest hops that fail to bring it home no more often than HOP_RISK. open gives the open
 * tiles of each row, or null for open tiles spread evenly.
 */
function hopCounts(open) {
  const need = new Int32Array(3001);
  let fail = new Float64Array(3001).fill(1);
  const sumW = new Float64Array(3002);
  const sumF = new Float64Array(3002);
  for (let k = 1; k <= 40; k++) {
    for (let y = 0; y <= 3000; y++) {
      const w = open ? (y < open.length ? open[y] : 0) : 1;
      sumW[y + 1] = sumW[y] + w;
      sumF[y + 1] = sumF[y] + w * fail[y];
    }
    const cur = new Float64Array(3001);
    for (let y = 1101; y <= 3000; y++) {
      const top = Math.max(0, idiv(y, 3) * 3 - 6);
      const lo = Math.max(0, top - 400);
      const n = sumW[top + 1] - sumW[lo];
      // With no open tile in reach the teleport goes to the surface.
      if (n > 0) cur[y] = Math.min(0.999, (idiv(y, 4) + 250) / 1000) * (sumF[top + 1] - sumF[lo]) / n;
    }
    for (let y = 0; y <= 3000; y++) if (need[y] === 0 && cur[y] < HOP_RISK) need[y] = k;
    fail = cur;
  }
  // Below row 1,000, where earthquakes close the ways up, one to spare.
  for (let y = 0; y <= 3000; y++) need[y] = Math.max(need[y] || 40, y > 1000 ? 2 : 1);
  return need;
}
const TEL_NEED = hopCounts(null);
const telNeed = (y) => TEL_NEED[Math.max(0, Math.min(3000, Math.round(y)))];

// The Ice9 the pod keeps in hand to work below the Mega cooling system's limit.
const ICE9_STOCK = 150;
const ICE9_KEYS = 150;
const ICE9_KEYRING = 40;
// The Ice9 the pod keeps below the Mega cooling's limit before it digs for minerals there.
const ICE9_RESERVE = 100;

// What a unit of battery charge is worth, in dollars: the fuel it saves.
const CHARGE_WORTH = 3.75;

// The tractor beam's directions, as the pod's neighbour and the arrow that points at it.
const BEAM_DIRS = [[0, 1, 'down'], [-1, 0, 'left'], [1, 0, 'right'], [0, -1, 'up']];

// The ticks a blast through rock in the shaft takes, besides the stick's price: dynamite clears
// granite, TNT marble too.
const DYN_TICKS = 40;
const TNT_TICKS = 80;

// The ticks a whole drill's wear is worth, for pricing wear in the route search deep down.
const DRILL_TICKS = 20000;

// A deep tank buys about 20,000 ticks of work. Spending it on travel
// also brings forward the next long descent to the working layer.
const ENERGY_TICKS = 20000;
const DESCENT_TICKS = 14000;

// A search over more rows than this counts as one of the whole map.
const WIDE_ROWS = 400;

// How many of the best targets the look ahead tries.
const LOOK_AHEAD = 5;

// The column of the main shaft, the one way down from the surface: trips go down it and branch
// out sideways. It lies right beside the base, so a trip starts by falling into it and ends by
// flying out of it into the base; from where the teleporters land, the pod hovers across its mouth.
const SHAFT_X = 44;
// How far a side branch from the way down reaches: the tile beside it.
const BRANCH_TILES = 1;
// Footings: the pod cannot dig sideways in the air, so once the shaft is deeper than a row, a
// branch can leave it there only from a tile already dug beside it. As the shaft goes down, it
// digs the tile on each side at row 6, the first row a side dig may open, and every few rows
// below, down to this row, so no row near the surface is shut off for good.
const FOOT_EVERY = 12;
const FOOT_END = 120;

// The smallest fuel tank whose climb home may be stretched, once everything above is mined out.
const STRETCH_TANK = 50;

// The drill a teleporter needs to pay for itself (above).
const TEL_DRILL = 1000;
const DRILL_TIERS = [2, 3, 4, 5, 6, 7, 8];

const GADGET_PRICE = {
  dyn: 2000, tnt: 10000, tractor: 150000, tel1: 20000, tel2: 100000, hullfix: 20000, drillfix: 100000, iceb: 50000, sonb: 30000,
  gasb: 50000, nuc: 200000, nucx: 1000000, jet: 3000, coalb: 1000, petrolr: 5000,
};

// ---- The mantle --------------------------------------------------------------------------------

// Detonation depths, in order, and the mantle's figures for planning the dive.
const MANTLE_START = 29960;
const MANTLE_END = 162500;
const DIVE_SPEED = 20;
const DIVE_ENERGY = 9500;     // battery and fuel the dive at full speed needs, with a margin
const DIVE_ICE9 = 410;        // ~392 at full speed including the last detonation
const DIVE_NUX = 45000 + 600; // explosives: five detonations and a few TNT blasts
// Buying the ship spends $100M. Keep enough to replace the teleporters used collecting
// bombs and coolant. Without them the ship can be stranded above the remaining supplies.
const SHIP_BUDGET = 101500000;
const materialsReady = (s) => s.mith >= 150 && s.unob >= 75 && s.adam >= 100;

// ---- The autopilot -------------------------------------------------------------------------------

export function createAutopilot() {
  return new Autopilot();
}

class Autopilot {
  constructor() {
    this.on = false;
    this.held = new Set();
    this.status = 'Off';
    this.tickNo = 0;
    this.income = 0.5;     // dollars per tick, a running estimate used to price time
    this.reset();
  }

  /** Forgets every plan, as when switched on or when the game changes under it. */
  reset() {
    this.path = null;
    this.at = 0;
    this.goal = '';
    this.digWait = 0;
    this.lastTile = -1;
    this.stuck = 0;
    this.avoid = new Map();   // tile index -> tick until which the planner avoids it
    this.transWait = 0;
    this.baseWait = 0;
    this.visit = null;        // what has been done in this visit to the base
    this.trip = { money: 0, start: 0 };
    this.screen = '';
    this.field = null;
    this.ends = [];
    this.blocked = { cargo: 0, rad: 0 };
    this.tripEnd = '';
    // Whether the money is at the super-ship's price, so that much is kept back for it.
    this.shipSaving = false;
    this.saving = 0;
    this.megaRetry = 0;
    this.coldTrip = false;
    this.cashTrip = false;
    this.lastParts = 0;
    this.descending = false;
    this.diving = false;
    this.beamHeld = false;
    this.charging = false;
    this.hover = 0;
    this.homeBound = '';    // why the trip ended, after a teleport home, until the base
    this.homeSearch = false;
    this.megaCache = null;
    this.hopCache = null;
    this.keyCache = null;
    // Stuck with nothing in reach and nothing to buy: the surface may be broken beside the shaft.
    this.openSurface = false;
    // Counts for testing: routes dropped off course, stuck spells, side branches taken.
    this.stats = { offRoute: 0, stuck: 0, branches: 0 };
  }

  /** Switches the autopilot on or off. Its keys are released either way. */
  setOn(s, on) {
    if (on === this.on) return;
    this.releaseAll(s);
    this.on = on;
    this.reset();
    this.status = on ? 'On' : 'Off';
  }

  /** True while the autopilot is playing, when the player's keys are not passed to the game. */
  driving(s) {
    return this.on && !s.startpage;
  }

  // ---- keys ----

  hold(s, code, want) {
    if (want && !this.held.has(code)) {
      this.held.add(code);
      keyDown(s, code);
    } else if (!want && this.held.has(code)) {
      this.held.delete(code);
      keyUp(s, code);
    }
  }

  keys(s, { up = false, left = false, right = false, down = false, x = false, z = false } = {}) {
    // Releases come first, so that a direction change never holds both arrows.
    if (!left) this.hold(s, K.LEFT, false);
    if (!right) this.hold(s, K.RIGHT, false);
    if (!up) this.hold(s, K.UP, false);
    if (!down) this.hold(s, K.DOWN, false);
    if (!x) this.hold(s, K.X, false);
    if (!z) this.hold(s, K.Z, false);
    this.hold(s, K.LEFT, left);
    this.hold(s, K.RIGHT, right);
    this.hold(s, K.UP, up);
    this.hold(s, K.DOWN, down);
    this.hold(s, K.X, x);
    this.hold(s, K.Z, z);
  }

  /** A press and release before the tick, as a quick key stroke. */
  tap(s, code) {
    if (this.held.has(code)) this.hold(s, code, false);
    keyDown(s, code);
    keyUp(s, code);
  }

  releaseAll(s) {
    for (const code of [...this.held]) this.hold(s, code, false);
  }

  // ---- each tick ----

  step(s) {
    if (!this.on) return;
    this.tickNo++;
    const screen = s.startpage ? 'start' : s.menu ? 'base' : s.iposy >= 3000 ? 'mantle' : 'play';
    if (screen !== this.screen) {
      this.releaseAll(s);
      this.path = null;
      // Back on the start page: the next game, new or loaded, starts with a clean slate.
      if (screen === 'start' && this.screen) {
        this.reset();
        this.deepest = 0;
        this.stretch = false;
        this.income = 0.5;
      }
      if (screen === 'base') this.visit = { sold: false, saved: false, updated: false, n: 0 };
      // What the base buys can bring new tiles into reach, so the next trip searches afresh.
      if (screen === 'base') this.emptyUntil = 0;
      if (screen === 'base') this.homeBound = '';
      if (screen === 'base' && this.screen === 'play') this.endTrip(s);
      if (this.screen === 'base' && screen === 'play') {
        this.trip = { money: s.money, start: s.time };
        this.shaftJob = undefined;
        this.shaftSkip = 0;
        this.megaRetry = 0;
        this.deepest = Math.max(this.deepest ?? 0, this.tripDeep ?? 0);
        this.tripDeep = 0;
      }
      this.screen = screen;
    }
    if (screen === 'start') {
      this.status = 'Waiting for a game';
    } else if (s.status && screen === 'play') {
      // The inventory, opened by the player with M, is the pause: the autopilot presses nothing,
      // since any key would close it, until the player closes it.
      this.releaseAll(s);
      this.status = 'Paused while the inventory is open';
      this.paused = true;
    } else if (s.msg) {
      this.releaseAll(s);
      this.status = `Lost: ${s.msgstr}`;
    } else if (screen === 'base') {
      this.base(s);
    } else if (screen === 'mantle') {
      this.mantle(s);
    } else {
      if (this.paused) this.status = this.goal || 'On';
      this.play(s);
    }
    if (!s.status) this.paused = false;
  }

  // ---- play ------------------------------------------------------------------------------------

  play(s) {
    const m = s.map;
    // Transmissions: read for a moment, then closed. The victory one is left for the player,
    // because closing it ends the game.
    if (s.trans) {
      if (s.transy === 20000) {
        this.releaseAll(s);
        this.status = 'Won: close the transmission to end the game';
        return;
      }
      if (++this.transWait > 120) {
        this.transWait = 0;
        this.tap(s, K.ENTER);
      }
    }

    const x = Math.min(47, Math.max(0, jround(s.posx)));
    const y = jround(s.posy);
    const fy = Math.floor(s.posy + 0.01);

    // A fall builds up speed, and a landing too fast hurts: just before the floor, Up is pressed,
    // which brings the fall speed back down.
    // The fall also ends where the route turns off it sideways, into a branch.
    if (!this.held.has(K.UP) && s.fallspd > 7.5 && isOpen(m[x][fy + 1])
        && (!isOpen(m[x][fy + 2] ?? 0) || !isOpen(m[x][fy + 3] ?? 0)
          || this.fallEnd() - fy <= 3)) this.tap(s, K.UP);

    // Caught in magma, which burns the hull fast: out at once, by teleporter, or by freezing it.
    if (!s.explorer && (m[x][y] === MAGMA || m[x][fy] === MAGMA)) {
      this.path = null;
      if (this.tickNo >= (this.escapeUntil ?? 0)) {
        const key = s.tel2 > 0 ? K.W : s.tel1 > 0 && (y - 4) * 10 <= 8000 ? K.Q
          : s.iceb > 0 && !s.ibomb ? K.D2 : 0;
        if (key) {
          this.escapeUntil = this.tickNo + 30;
          this.tripEnd = 'magma';
          this.tap(s, key);
          this.status = 'Escaping the magma';
          return;
        }
      }
      this.keys(s, { up: true });
      this.status = 'Escaping the magma';
      return;
    }

    // In the air above a drop into magma (after a teleport, say): hold Up and plan again, never
    // letting the fall happen, since magma can be the end of the pod. The super-ship is safe in
    // magma, but not from a fall into rows too hot for it without Ice9.
    if (isOpen(m[x][fy + 1] ?? 0)
        && (s.explorer ? this.hotBelow(s, x, fy) : this.magmaBelow(m, x, fy))) {
      const next = this.path?.[this.at];
      const freezing = next?.how === DIG_DOWN && m[next.x][next.y] === MAGMA && (s.iceb > 0 || s.ibomb);
      // A planned fall that stops above the magma is let through.
      const short = next?.how === FALL && this.fallEnd() < this.magmaRow(m, x, fy);
      if (!next || (next.how === FALL && !short) || (next.how === DIG_DOWN && !freezing)) {
        this.path = null;
        this.keys(s, { up: true });
        this.status = 'Keeping clear of the magma below';
        if (++this.hover % 30 === 0) this.decide(s, x, y);
        return;
      }
    }
    this.hover = 0;

    // A dig, or the super-ship's laser, runs on by itself.
    if (s.digtimr > 0 || s.mode === 2 || s.mode === 4 || s.timr2 > 0) {
      this.keys(s);
      return;
    }

    this.repairs(s, x, y);
    if (s.battery >= s.batmax - 20 && s.batmax > 0) this.batFull = true;
    this.tripDeep = Math.max(this.tripDeep ?? 0, y);
    // The processor turns coal, petroleum and, with the reactor, thorium, uranium and plutonium
    // into battery charge as they are dug. The battery keeps it from trip to trip, for the deep
    // trips, and the metals lie only above row 1,300, so it runs from the moment it has any use.
    const process = s.nuc || s.coalb || s.petrolr;
    if (!s.explorer && s.processor !== !!process && this.tickNo >= (this.procUntil ?? 0)) {
      this.procUntil = this.tickNo + 30;
      this.tap(s, K.C);
    }

    const tile = y * MAP_W + x;
    if (tile !== this.lastTile) {
      this.lastTile = tile;
      this.stuck = 0;
    } else if (++this.stuck > 240) {
      // No progress for four seconds: the plan is wrong. Avoid the next tile for a while.
      this.stuck = 0;
      this.stats.stuck++;
      // The step it was trying, even if the route has been dropped since.
      const next = this.path?.[this.at] ?? this.lastNext;
      if (next) this.avoid.set(next.y * MAP_W + next.x, this.tickNo + 3000);
      this.path = null;
    }

    if (this.beam(s, x, y, fy)) return;
    if (!this.path || this.at >= this.path.length) this.decide(s, x, y);
    if (this.path) this.follow(s, x, y, fy);
  }

  /**
   * The tractor beam: standing, deep down, it pulls in a valuable neighbouring tile instead of
   * digging it. The beam wears no drill, starts no earthquake and opens no tile, so magma cannot
   * pour in, and pulling in the tile below needs no Ice9 below the cooling's limit. Returns
   * whether it used this tick.
   */
  beam(s, x, y, fy) {
    if (this.beamHeld) {
      // The beam has fired: let go of Ctrl and the arrow, then plan again.
      this.hold(s, K.CTRL, false);
      this.keys(s);
      this.beamHeld = false;
      if (!this.descending) this.path = null;
      return true;
    }
    // Charging: it stays put while the beam shows, to pull the same lava again.
    if (this.charging && s.tr) {
      this.keys(s);
      this.stuck = 0;
      return true;
    }
    this.charging = false;
    if (!s.tractor || s.tr || s.mode !== 1 || s.digtimr > 0) return false;
    const m = s.map;
    const energy = s.fuel + s.battery;
    if (isOpen(m[x][fy + 1]) || energy < 30 || (!s.explorer && energy < 30 + this.homeEnergy(s, x, y))) return false;
    let lava;
    for (const [dx, dy, k] of BEAM_DIRS) {
      const tx = x + dx;
      const ty = y + dy;
      if (tx < 0 || tx >= MAP_W || ty < 5) continue;
      const v = m[tx][ty];
      if (s.explorer) {
        if (k === 'up') continue;  // Up lifts the ship off the ground.
        if (v === LAVA && energy < DIVE_ENERGY + 2300 && s.battery < s.batmax - 100) lava ??= k;
        if (this.diving || energy <= 300 || mineralWeight(v) + s.cargo > s.cargomax) continue;
        if (v === ICE9 ? s.ice9 >= DIVE_ICE9 + 140 : !(v in BOMBS) || s.nux >= DIVE_NUX) continue;
      } else {
        // Reactor fuel in reach along a deep route is worth a pull even after we
        // have stopped making detours to mine low-value ore.
        const charge = v >= 20 && v <= 22 && s.nuc && s.processor && s.battery + 500 <= s.batmax
          && mineralWeight(v) + s.cargo <= s.cargomax;
        if (!charge && !this.beamWorth(s, m, tx, ty)) continue;
        // A pull leaves dirt in place. Don't pay twice for a tile we have to drill through.
        const next = this.path?.[this.at];
        if (next && next.x === tx && next.y === ty && (next.how === DIG_DOWN || next.how === DIG_SIDE)
            && !besideMagma(m, tx, ty)) continue;
      }
      this.status = this.describe(s, m, { i: tx, beam: true }, { top: ty });
      return this.fireBeam(s, k);
    }
    if (!lava) return false;
    // A pull gains 100 charge for 30 and leaves the lava in place for the next one.
    this.charging = true;
    this.stuck = 0;
    this.status = 'Charging the battery from lava';
    return this.fireBeam(s, lava);
  }

  fireBeam(s, dir) {
    this.keys(s);
    this.hold(s, K.CTRL, true);
    this.keys(s, { [dir]: true });
    this.beamHeld = true;
    return true;
  }

  /** Whether the tile at (tx, ty) is worth pulling in with the beam rather than digging. */
  beamWorth(s, m, tx, ty) {
    const v = m[tx][ty];
    if (v >= 42 && v <= 46) return false;  // a Mega part installs only when dug
    if (mineralWeight(v) <= 0 || this.value(s, v, ty) <= 0) return false;
    return ty > 1000 || besideMagma(m, tx, ty) || ty > heatRow(s);
  }

  /** Repair kits and teleports that need no plan. */
  repairs(s, x, y) {
    if (s.explorer) return;
    if (s.hullfix > 0 && s.hull > 0 && (s.hullmax - s.hull < Math.min(250, this.hullReserve(s, y)) + 10
        || (y > 1000 && s.hull > 0.5 * s.hullmax && s.hull >= 250))) {
      this.tap(s, K.A);
    }
    if (s.drillfix > 0 && s.drill < wear(MARBLE, y) + 5 && s.drill < s.drillmax) {
      this.tap(s, K.S);
    }
  }

  /** Damage the pod should be able to take at a row before it turns back. */
  hullReserve(s, y) {
    let r = 4;
    if (y > 1000) r += 250;  // earthquake rocks hit for 80, often several times
    return r;
  }

  // ---- deciding ----

  /** The rows of the Mega parts still in the map, looked up again every few seconds. */
  megaRows(s) {
    if (this.megaCache && this.tickNo - this.megaCache.tick < 300) return this.megaCache.rows;
    const rows = [];
    for (let x = 0; x < MAP_W; x++) {
      for (let y = 800; y <= 1200 && y < s.map[x].length; y++) if (s.map[x][y] in MEGA) rows.push(y);
    }
    this.megaCache = { rows, tick: this.tickNo };
    return rows;
  }

  /**
   * The Teleporter 2s to carry for the way home from row y. A failed hop lands on an open tile of
   * the 400 rows above the view, so where the pod has mined out the rows just above it, hops climb
   * less than with open tiles spread evenly: the larger of the two counts, the map's looked up
   * again every few seconds.
   */
  telAt(s, y) {
    const r = Math.max(0, Math.min(3000, Math.round(y)));
    if (r <= 1100) return telNeed(r);
    if (!this.hopCache || this.tickNo - this.hopCache.tick >= 300) {
      const rows = Math.min(3001, s.map[0].length);
      const open = new Float64Array(rows);
      for (let x = 0; x < MAP_W; x++) {
        const col = s.map[x];
        for (let yy = 0; yy < rows; yy++) if (col[yy] === EMPTY) open[yy]++;
      }
      this.hopCache = { need: hopCounts(open), tick: this.tickNo };
    }
    return Math.max(telNeed(r), this.hopCache.need[r]);
  }

  /** The deepest row the pod can work at with what it has now. */
  floorRow(s) {
    if (s.explorer) {
      if (this.diveReady(s)) return 3000;
      if (s.tractor && s.fuel + s.battery >= 3000) return 2999;
      // No deeper than the Teleporter 2s in hand can bring it home from, as for the pod.
      let floor = 2999;
      while (floor > 1000 && this.telAt(s, floor) > s.tel2) floor -= 10;
      return floor;
    }
    return this.limits(s).floor;
  }

  /**
   * The engine must carry a dig, the radiator must keep the pod from overheating, and the
   * tank must cover the climb home unless a teleporter can. Below 10,000 ft earthquakes can
   * close the way up, so the pod goes there only with two teleporters and a sturdy hull.
   */
  limits(s, o = {}) {
    const engmax = o.engmax ?? s.engmax;
    const radf = o.radf ?? s.radf;
    const tempmax = o.tempmax ?? s.tempmax;
    const fuelmax = o.fuelmax ?? s.fuelmax;
    const engine = Math.min(2998, engineRow({ engmax, radf }));
    // In the magma rows, a margin for the 100 degrees magma adds.
    const radRow = 2 * tempmax + 20;
    // With the Mega cooling system, the whole map: below its limit only digging down and falling
    // can overheat, and each of those is checked against the Ice9 in hand as it is planned.
    const mega = (o.tempmax ?? s.tempmax) >= 1200 && !s.explorer;
    // Magma's heat overheats the pod at once there, so the margin is narrowed to 20 rows only to
    // fetch a Mega part that lies in it, with an ice bomb in hand to keep magma off.
    const near = radRow > 1190 && s.iceb > 0 && this.megaRows(s).some((r) => r > radRow - 200 && r <= radRow - 20);
    const heat = s.ice9 > 30 || mega ? 2998
      : radRow > 1190 ? Math.max(1190, radRow - (near ? 20 : 200)) : radRow;
    // Teleporter 1 brings the pod home from down to 8,000 ft, Teleporter 2 from anywhere.
    const tel1 = o.tel1 ?? s.tel1;
    const tel2 = o.tel2 ?? s.tel2;
    // A teleporter lifts the tank's limit only with a drill that lasts a trip down there: with a
    // weak one each trip is too short to pay for the teleporter it uses.
    const drillmax = o.drillmax ?? s.drillmax;
    let tank = 2998;
    if (tel2 === 0 || drillmax < TEL_DRILL) {
      const share = this.stretch && fuelmax >= STRETCH_TANK ? 0.6 : fuelmax >= 100 ? 0.48 : 0.33;
      tank = 4 + Math.floor(share * fuelmax / (1.35 * climbCost(s, engmax, radf, fuelmax)));
      if (tel1 > 0 && drillmax >= TEL_DRILL) tank = Math.max(tank, 804);
    }
    const open = Math.max(6, Math.min(engine, heat, tank));
    let floor = open;
    if (floor > 1000 && (tel2 < 2 || s.hullmax < 300)) floor = 1000;
    // Below row 1,100 Teleporter 2 often lands the pod higher up instead of home: no deeper than
    // the Teleporter 2s in hand can bring it home from.
    while (floor > 1000 && this.telAt(s, floor) > tel2) floor -= 10;
    // open: how deep the engine, radiator and tank alone would let it work.
    return { engine, heat, tank, open, floor: Math.max(floor, 6) };
  }

  /**
   * Whether the super-ship has what the dive needs. The way down drains Ice9 in the magma, so it
   * sets off with a margin, and once on its way keeps going while most of the margin is left.
   */
  diveReady(s) {
    // Allow 30 laser ticks at up to 0.0063 Ice9 per remaining row.
    const margin = Math.min(100, Math.ceil((3000 - s.iposy) / 5));
    const ice = this.diving ? DIVE_ICE9 : DIVE_ICE9 + margin;
    const ready = s.explorer && s.nux >= DIVE_NUX && s.ice9 >= ice
      && s.fuel + s.battery >= DIVE_ENERGY;
    if (!ready) this.diving = false;
    return ready;
  }

  /** Energy needed to get home from (x, y), with a margin. */
  homeEnergy(s, x, y) {
    if (this.teleportPays(s, y)) return this.teleportEnergy(s);
    return this.returnReserve(s, this.homeWay(s, x, y).energy);
  }

  returnReserve(s, energy) {
    if (s.jet && s.fuelmax >= 100) return 1.2 * energy + 0.05 * s.fuelmax + 2;
    return 1.35 * energy + 0.08 * s.fuelmax + 2;
  }

  /** Ticks home from (x, y). */
  homeTicks(s, x, y) {
    return this.homeWay(s, x, y).ticks;
  }

  /**
   * Ticks and energy home from (x, y) along open tiles, from a map of every open tile's way
   * home, made again every few seconds.
   */
  homeWay(s, x, y) {
    const f = this.field;
    if (!f || this.tickNo - f.tick > 300 || y > f.bottom - 2) this.field = this.homeField(s, y + 120);
    const { dist, energy, bottom } = this.field;
    let i = y <= bottom ? y * MAP_W + x : -1;
    if (i < 0 || dist[i] === Infinity) {
      // A tile opened since the map was made: from its open neighbours.
      i = -1;
      for (const [dx, dy] of [[0, -1], [-1, 0], [1, 0], [0, 1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || nx >= MAP_W || ny < 0 || ny > bottom) continue;
        const j = ny * MAP_W + nx;
        if (dist[j] < Infinity && (i < 0 || dist[j] < dist[i])) i = j;
      }
      if (i >= 0) return { ticks: dist[i] + 20, energy: energy[i] + 20 * (flyUse(s) + s.radf) };
      // Two digs in a row leave even the previous tile outside the cached field. Rebuild it
      // before treating a new tunnel as disconnected. Otherwise a cheap straight ascent can
      // suddenly look unaffordable halfway through a fully funded trip.
      if (this.field.tick !== this.tickNo && y <= 1000 && isOpen(s.map[x][y])) {
        this.field = null;
        return this.homeWay(s, x, y);
      }
      const ticks = (y - 4) * this.flyTicks(s) * 1.5 + Math.abs(x - 44) * 12;
      return { ticks, energy: ticks * (flyUse(s) + s.radf) };
    }
    return { ticks: dist[i], energy: energy[i] };
  }

  /**
   * Ticks from every open tile of rows 0..bottom to the base, flying, falling and driving
   * through open tiles only: a search from the base backwards.
   */
  homeField(s, bottom) {
    const m = s.map;
    bottom = Math.min(2999, bottom);
    const n = (bottom + 1) * MAP_W;
    const dist = new Float64Array(n).fill(Infinity);
    const energy = new Float64Array(n);
    const heap = new Heap(n + 16);
    const fly = this.flyTicks(s);
    const ex = s.explorer;
    const ok = (v) => isOpen(v) && (ex || v !== MAGMA);
    for (let tx = 45; tx < MAP_W; tx++) {
      dist[4 * MAP_W + tx] = 0;
      heap.push(0, 4 * MAP_W + tx);
    }
    // Price the climb with room for more cargo. Long climbs reach cruise speed.
    const cargo = returnCargo(s);
    const up = (flyUse(s, cargo) + s.radf) * fly;
    const cruise = climbCost(s, s.engmax, s.radf, s.fuel, cargo);
    const climb = new Uint16Array(n);
    const side = (2e-6 * (2000 + cargo + s.fuel) + 0.0015 + s.radf) * 11;
    const air = (0.8 * flyUse(s, cargo) + 1e-6 * (2000 + cargo + s.fuel) + 5e-4 + s.radf) * 18;
    let from = 0;
    const relax = (i, d, e, rise = 0) => {
      if (d < dist[i]) {
        climb[i] = rise;
        dist[i] = d;
        energy[i] = energy[from] + e;
        heap.push(d, i);
      }
    };
    while (heap.n > 0) {
      const b = heap.pop();
      const bx = b % MAP_W;
      const by = (b - bx) / MAP_W;
      const db = dist[b];
      from = b;
      // Tiles from which the pod moves into b: below it (flying up), above it (falling), beside
      // it (driving or in the air).
      if (by + 1 <= bottom && ok(m[bx][by + 1]) && by >= 3) {
        relax(b + MAP_W, db + fly, climb[b] >= 8 ? cruise : up, climb[b] + 1);
      }
      if (by - 1 >= 0 && ok(m[bx][by - 1])) relax(b - MAP_W, db + 4, 4 * s.radf);
      for (const dx of [-1, 1]) {
        const ax = bx + dx;
        if (ax < 0 || ax >= MAP_W || !ok(m[ax][by])) continue;
        const inAir = isOpen(m[ax][by + 1] ?? 0);
        relax(b + dx, db + (inAir ? 18 : 11), inAir ? air : side);
      }
    }
    return { dist, energy, bottom, tick: this.tickNo };
  }

  /** Energy to drive from the teleporters' landing place on the surface to the base, and more. */
  teleportEnergy(s) {
    return 1.5 * 260 * (driveUse(s, false) + s.radf) + 0.03 * s.fuelmax + 3;
  }

  canTeleport(s, y) {
    return (s.tel1 > 0 && (y - 4) * 10 <= 8000) || s.tel2 > 0;
  }

  /**
   * The teleporter the pod plans to go home by from row y, or null to fly. Below the rows the
   * fuel tank can fly home from, the teleporter is what lets the pod work there, so it is the
   * way home, though when the pod is leaving with fuel enough to fly after all, Teleporter 1
   * is kept unless the cargo is worth half of it. Above them it costs money a climb would not,
   * so it is used only when the cargo pays for it many times over or the money makes it cheap,
   * and otherwise kept for when the fuel cannot fly the pod home. Below 10,000 ft, where
   * earthquakes can close the way up, Teleporter 2 is always the way home.
   */
  teleportPays(s, y, leaving = false) {
    if (y > 1000) return s.tel2 > 0 ? 'tel2' : null;
    if (!this.canTeleport(s, y)) return null;
    const deep = y > this.limits(s, { tel1: 0, tel2: 0 }).tank;
    const cargo = mineralProfit(s);
    if (s.tel1 > 0 && (y - 4) * 10 <= 8000 && y > 6
        && ((deep && (!leaving || cargo > 0.5 * GADGET_PRICE.tel1)) || cargo > 2 * GADGET_PRICE.tel1
          || s.money > 5e6)) {
      return 'tel1';
    }
    if (s.tel2 > 0 && y > 30
        && (deep || cargo > 5 * GADGET_PRICE.tel2 || s.money > 2e7
          || (y > 804 && (cargo > 1.5 * GADGET_PRICE.tel2 || s.money > 4e5)))) return 'tel2';
    return null;
  }

  /**
   * Ticks to fly up one row, on average over climbs of a few rows: each climb starts slowly, as
   * the lift builds up while Up is held. The jet booster is not counted on.
   */
  flyTicks(s) {
    const use = flyUse(s, returnCargo(s)) + s.radf;
    const lift = Math.max(1, Math.min(5, jround(-0.04 * idiv(100 * load(use), s.engmax) + 7)));
    return 50 / lift + 7;
  }

  /** Why the pod should head home now, or '' if it need not. */
  homeReason(s, x, y) {
    if (s.explorer) {
      if (s.fuel + s.battery < 300 || (s.nux >= DIVE_NUX && s.fuel + s.batmax < DIVE_ENERGY)) return 'refuel';
      // Below row 1,000, where earthquakes close the ways up, only with the Teleporter 2s home.
      if (y > 1000 && (!s.tractor || s.fuel + s.battery < 3000) && !this.diveReady(s) && s.tel2 < this.telAt(s, y)) return 'teleporters';
      return '';
    }
    if (materialsReady(s) && s.money + mineralProfit(s) >= SHIP_BUDGET) return 'super-ship';
    if (s.fuel + s.battery < this.homeEnergy(s, x, y) + 50 * digUse(y + 1) * 1.2) return 'fuel';
    if (s.hullmax - s.hull < this.hullReserve(s, y) && s.hullfix === 0) return 'hull';
    if (y > 1000 && s.tel2 < this.telAt(s, y)) return 'teleporters';
    // The drill for the deepest row of the trip, and below row 1,000 the drill kept in hand.
    const dr = Math.max(y + 1, this.tripDeep ?? 0);
    if (s.drill < wear(0, dr) * 2 + this.drillKept(s, dr) && s.drillfix === 0) return 'drill';
    if (s.tempmax < 1200 && y > heatRow(s) && s.ice9 < iceDrain(y) * (y - heatRow(s)) * this.flyTicks(s) * 2 + 1) {
      return 'ice9';
    }
    if (y > this.floorRow(s) + 2 && y > heatRow(s)) return 'too deep';
    return '';
  }

  decide(s, x, y) {
    this.path = null;
    this.at = 0;
    this.descending = false;
    // After a teleport home, which can land the pod away from the base, it goes on to the base.
    const why = this.homeReason(s, x, y) || (s.explorer && this.diveReady(s) ? '' : this.homeBound);
    if (why) {
      this.goHome(s, x, y, why);
      return;
    }
    // The whole map from a little above the pod to the deepest row it can work at.
    const floor = this.floorRow(s);
    // The super-ship, with all it needs for the mantle: straight down into it.
    if (this.diveReady(s)) {
      const plan = this.search(s, x, y, Math.max(3, y - 40), 3000, (i, tx, ty) => ty >= 3000);
      if (plan.found >= 0) {
        this.path = this.route(plan, plan.found);
        this.at = 1;
        this.goal = 'Diving into the mantle';
        this.diving = true;
        this.status = this.goal;
        return;
      }
    }
    // Below the earthquake line, use whatever tunnel survived instead of rebuilding every
    // missing piece of the original shaft. Keep going until the rich layer is in sight.
    if (this.descend(s, x, y, floor)) return;
    if (this.fetchMega(s, x, y, floor)) return;
    // The main shaft first, where it is closed: one tile at a time, from the top down.
    for (let tries = 0; tries < 3; tries++) {
      const job = this.shaftTarget(s, x, y);
      if (!job) break;
      const plan = this.search(s, x, y, 3, Math.max(y, job.y) + 1,
        (i, tx, ty) => tx === SHAFT_X && ty === job.y);
      // Only with the energy for the way there and home again, as for any other target.
      if (plan.found >= 0 && plan.energy[plan.found] + this.homeEnergy(s, SHAFT_X, job.y)
          + 50 * digUse(job.y + 1) * 1.2 <= s.fuel + s.battery) {
        this.path = this.route(plan, plan.found);
        this.at = 1;
        this.goalScore = this.lastScore ?? Infinity;
        this.goal = `Clearing the main shaft at ${((job.y - 4) * 10).toLocaleString('en')} ft`;
        this.status = this.goal;
        return;
      }
      // Out of reach (rock the drill cannot take, say): the next closed tile below it.
      this.shaftSkip = job.y;
      this.shaftJob = true;
    }
    // Near the pod first; the whole of the rows it can work at if nothing near pays.
    let top = Math.max(3, y - 60);
    let bottom = Math.max(y, Math.min(floor, y + 120, 2999));
    // From the top of a long open shaft compare the richest new rows to the old branches.
    if (y < 12 && !s.explorer && s.fuelmax >= 500) {
      bottom = Math.min(floor, Math.max(bottom, (this.deepest || 0) + 120));
    }
    let plan = this.search(s, x, y, top, bottom);
    let best = this.bestTarget(s, plan, x, y);
    if (!best && (top > 3 || bottom < floor) && this.tickNo >= (this.emptyUntil ?? 0)) {
      top = 3;
      bottom = Math.max(y, floor);
      plan = this.search(s, x, y, top, bottom);
      best = this.bestTarget(s, plan, x, y);
      // Nothing anywhere: no need to look again for a while.
      if (!best) this.emptyUntil = this.tickNo + 1200;
    }
    this.last = { x, y, floor, top, bottom, best };
    if (best) {
      this.path = this.route(plan, best.i);
      this.at = 1;
      this.goalScore = best.score;
      this.goal = best.goal;
      this.status = best.goal;
      return;
    }
    // Nothing worth digging in reach: home.
    this.goHome(s, x, y, this.blocked.cargo > 0 && s.cargo > 0 ? 'cargo bay full'
      : 'nothing left in reach');
  }

  /** Detour for a reachable free upgrade while passing its layer. Clearing
   * the shaft all the way to its old depth first can put a skipped part
   * hundreds of rows behind us, especially the 6,000 L tank. */
  fetchMega(s, x, y, floor) {
    if (s.explorer || this.mega(s) || y < 680 || y > 1250 || s.fuelmax < 1000
        || this.tickNo < this.megaRetry || s.drillmax < TEL_DRILL) return false;
    const bottom = Math.min(1200, y + 245, floor);
    if (!this.megaRows(s).some(r => r >= y - 100 && r <= bottom)) return false;
    const plan = this.search(s, x, y, y - 100, Math.max(y, bottom),
      (i, tx, ty) => ty <= bottom && s.map[tx][ty] in MEGA);
    this.megaRetry = this.tickNo + 600;
    const i = plan.found;
    if (i < 0) return false;
    const row = plan.top + Math.floor(i / MAP_W);
    if (plan.energy[i] + this.homeEnergy(s, i % MAP_W, row) + 50 > s.fuel + s.battery) return false;
    this.path = this.route(plan, i);
    this.at = 1;
    this.goalScore = Infinity;
    this.goal = this.describe(s, s.map, { i }, plan);
    this.status = this.goal;
    return true;
  }

  // A quake can move an ore sideways, but can't change its row. Head for the
  // shallowest group of missing parts, leaving isolated ones for the local search.
  materialRow(s) {
    if (s.mith < 25) return 2110;
    if (s.ice9 < 55 && this.coldTrip) {
      // Start at the first remaining cluster above the heat limit. A fixed stop
      // near the top of the layer eventually runs out of coolant.
      for (let y = 2000; y <= heatRow(s); y++) {
        if (s.map.some(col => col[y] === ICE9)) return y;
      }
      return heatRow(s);
    }
    if (s.mith < 70 || s.ice9 < 55) return 2300;
    const rows = [];
    for (let y = 2101; y < 3000; y++) {
      for (let x = 0; x < MAP_W; x++) {
        const v = s.map[x][y];
        if ((v === 47 && s.mith < 150) || (v === 48 && s.unob < 75) || (v === 49 && s.adam < 100)) {
          rows.push(y);
          if (rows.length >= 6 && y - rows.at(-6) < 45) return Math.max(2300, rows.at(-6) - 10);
        }
      }
    }
    return Math.max(2300, (rows[0] ?? 2310) - 10);
  }

  /** Head for the deep crystals, then the materials. A modest cash reserve pays for opening
   * the next stretch. The pod still pulls in valuable neighbours while passing them. */
  descend(s, x, y, floor) {
    if (s.explorer || s.money < 1e6 || !this.mega(s) || !s.iceb || !s.drillfix || floor < 1400) return false;
    const funds = s.money + mineralProfit(s);
    // The material layer also pays for the ship. Once work there starts,
    // allow the balance to dip without giving up another trip for cash.
    const reserve = s.mith > 0 ? 1.5e7 : 2.5e7;
    const layer = this.cashTrip ? 1450 : funds < 5e6 ? 1550 : funds < 1e7 ? 1800
      : materialsReady(s) || funds < reserve ? 1910 : (this.trip.materialRow ??= this.materialRow(s));
    const target = Math.min(floor, layer);
    this.shaftJob = false;
    if (y >= target || (this.tripDeep ?? 0) >= target || s.fuel + s.battery < 500) return false;
    const row = Math.min(y + 250, target);
    const plan = this.search(s, x, y, Math.max(3, y - 15), row, (i, tx, ty) => ty === row);
    if (plan.found < 0) return false;
    this.path = this.route(plan, plan.found);
    this.at = 1;
    this.goalScore = Infinity;
    this.descending = true;
    // A small detour can pay for many digs (or the teleporters back). Keep
    // the destination layer for the next leg so a pickup doesn't end the descent.
    const pickup = this.onTheWay(s, plan, layer);
    if (pickup !== null) {
      this.path = this.route(plan, pickup);
      this.goal = this.describe(s, s.map, { i: pickup }, plan);
    } else {
      this.goal = layer < 2000 ? 'Descending to the deep crystals' : 'Descending to the super-ship materials';
    }
    this.status = this.goal;
    return true;
  }

  /** Compare a short detour to the planned arrival time on the same row.
   * Allow for rejoining the shaft. The reactor doubles its yield when upgraded. */
  onTheWay(s, plan, layer) {
    for (const p of this.path) {
      if (p.how === UP || p.y <= s.iposy || p.y < 600 || (p.y >= 1300 && p.y < 1800)) continue;
      const row = (p.y - plan.top) * MAP_W;
      const radius = p.y < 1300 ? 4 : 3;
      for (let x = Math.max(0, p.x - radius); x <= Math.min(MAP_W - 1, p.x + radius); x++) {
        if (x === p.x) continue;
        const i = row + x;
        if (plan.how[i] < DIG_DOWN || plan.dist[i] === Infinity) continue;
        const v = s.map[x][p.y];
        let budget;
        if (v >= 20 && v <= 22 && s.processor && s.nuc && s.battery < Math.min(2000, s.batmax - 500)) {
          budget = (v === 20 ? 100 : v === 21 ? 150 : 250) * (s.nucx ? 2 : 1);
        } else if (v === 41 && layer > 2000 && s.money < SHIP_BUDGET && s.minerals[41] < 10) {
          budget = 390;
        } else if (v >= 47 && v <= 49 && this.value(s, v, p.y)) {
          budget = 250;
        } else continue;
        const extra = plan.dist[i] - plan.dist[row + p.x] + 50 * Math.abs(x - p.x);
        if (extra <= budget) return i;
      }
    }
    return null;
  }

  /**
   * The next closed tile of the main shaft to open, or null. The shaft is kept up routinely, from
   * the first trip: at the start of every trip the pod opens any of its tiles that are closed
   * (not yet dug, or closed since by earthquakes and ice bombs) down to the deepest row it has
   * ever reached, so the shaft goes as deep as the digging. A tile it cannot get to is skipped
   * for the trip. It stops at magma, and short of the Mega cooling system's limit.
   */
  shaftTarget(s, x, y) {
    if (s.explorer || this.shaftJob === false) return null;
    const m = s.map;
    if (this.shaftJob === undefined) {
      this.shaftJob = false;
      if (y > 10) return null;
      const hr = heatRow(s);
      // Once long-range teleporters are affordable, save the drill for new ground.
      this.shaftEnd = Math.min(this.floorRow(s), this.deepest ?? 0, hr > 1190 ? hr - 200 : hr,
        s.tel2 > 0 && s.drillmax >= TEL_DRILL ? 805 : 1000);
      this.shaftJob = true;
    }
    for (let yy = Math.max(5, (this.shaftSkip ?? 0) + 1); yy <= this.shaftEnd; yy++) {
      const v = m[SHAFT_X][yy];
      if (v === MAGMA) break;
      // Leave a ledge in place if clearing it would use over a quarter
      // of a drill. The route search can go round it or use a safe blast.
      if (isHard(v) && wear(v, yy) > s.drillmax / 4
          && !this.shaftBlast(s, SHAFT_X, yy - 1, v, 0)) continue;
      if (!isOpen(v)) return { y: yy };
    }
    this.shaftJob = false;
    return null;
  }

  goHome(s, x, y, why) {
    // The trip is over: the shaft waits for the next one.
    this.shaftJob = false;
    this.descending = false;
    if (s.explorer && this.diveReady(s)) why = '';
    if (s.explorer && !why) return;
    this.tripEnd = why;
    // A teleporter is quicker than any route: it is used when it pays, or when the fuel cannot
    // fly the pod home. Trips are planned with a margin on the fuel home, so the pod turns for
    // home with that margin still in the tank; only a fuel short of the bare climb needs it.
    const fly = 1.1 * this.homeWay(s, x, y).energy + 2;
    // Teleporter 1 counts on as the way home from below the tank's depth, but when the fuel
    // can fly the pod home after all, it flies unless the cargo is worth half the teleporter.
    const pays = this.teleportPays(s, y, true);
    const t1 = s.tel1 > 0 && (y - 4) * 10 <= 8000 && y > 6;
    const t2 = s.tel2 > 0 && y > 30;
    const need = fly > s.fuel + s.battery;
    if (t1 && (need || pays === 'tel1')) {
      this.homeBound = why;
      this.tap(s, K.Q);
      this.status = `Teleporting home (${why})`;
      return;
    }
    if (t2 && (need || pays === 'tel2')) {
      // Teleporter 2 may land the pod in magma within 400 rows above it. Within 200 rows of the
      // Mega cooling's limit that overheats a pod without Ice9 at once, so without Ice9 it first
      // climbs out of those rows, if it can.
      const band = heatRow(s) - 200;
      if (s.tempmax >= 1200 && s.ice9 <= 1 && y > band + 5) {
        const plan = this.search(s, x, y, band - 30, y + 2, (i, tx, ty) => ty <= band);
        const left = s.fuel + s.battery - this.teleportEnergy(s) - 20;
        if (plan.found >= 0 && 1.2 * plan.energy[plan.found] <= left) {
          this.path = this.route(plan, plan.found);
          this.at = 1;
          this.goal = `Going home (${why}): climbing clear of the magma's heat first`;
          this.status = this.goal;
          return;
        }
      }
      this.tap(s, K.W);
      // A short jump can put the ship in a fresh pocket above a worked-out layer.
      // Try mining there before spending another teleporter on a trip to the base.
      const retry = s.explorer && s.iposy > 1000 && why === 'nothing left in reach';
      if (retry) this.emptyUntil = 0;
      this.homeBound = retry ? '' : why;
      this.status = `Teleporting home (${why})`;
      return;
    }
    const home = (i, tx, ty) => ty === 4 && tx >= 45;
    // The way home may use the drill kept in hand for it.
    this.homeSearch = true;
    let plan = this.search(s, x, y, 3, Math.min(2999, y + 3), home);
    if (plan.found < 0 && this.avoid.size > 0) {
      // The tiles set aside after getting stuck may hold the only way up: try them again.
      this.avoid.clear();
      plan = this.search(s, x, y, 3, Math.min(2999, y + 3), home);
    }
    if (plan.found < 0) {
      // The way up may lead back down first, as deep as the trip came.
      plan = this.search(s, x, y, 3, Math.min(2999, Math.max(y + 3, this.tripDeep ?? 0) + 20), home);
    }
    this.homeSearch = false;
    if (plan.found < 0 && this.canTeleport(s, y)) {
      // No way home at all: any teleporter will do.
      this.homeBound = why;
      this.tap(s, s.tel1 > 0 && (y - 4) * 10 <= 8000 ? K.Q : K.W);
      this.status = `Teleporting home (${why})`;
      return;
    }
    if (plan.found >= 0) {
      this.path = this.route(plan, plan.found);
      this.at = 1;
      this.goal = `Going home (${why})`;
      this.status = this.goal;
      return;
    }
    this.status = `No way home (${why})`;
  }

  /**
   * How many rows above the Mega cooling's limit hold the Ice9 kept as keys: 150, or more as the
   * keys there are used up, until the band holds at least six (at most 600 rows).
   */
  keyBand(s, line) {
    if (this.keyCache && this.keyCache.tick > this.tickNo - 3000) return this.keyCache.rows;
    let rows = ICE9_KEYS;
    const count = (top) => {
      let n = 0;
      for (let y = top; y <= line; y++) for (let x = 0; x < MAP_W; x++) if (s.map[x][y] === ICE9) n++;
      return n;
    };
    while (rows < 600 && count(line - rows) < 6) rows += 50;
    this.keyCache = { rows, tick: this.tickNo };
    return rows;
  }

  /** The cargo a tile takes up, in pounds: none for what the processor turns into charge. */
  weight(s, v) {
    if ((v === 1 && s.coalb || v === 2 && s.petrolr) && s.processor) return 0;
    return v === ICE9 ? 0 : mineralWeight(v);
  }

  /** What battery charge is worth, in dollars: the fuel it saves. */
  chargeWorth(s, charge) {
    return charge * CHARGE_WORTH;
  }

  /** Thorium, uranium and plutonium tiles left on the map, counted once a visit to the base. */
  radioactiveLeft(s) {
    if (this.visit.radio === undefined) {
      let n = 0;
      for (let x = 0; x < MAP_W; x++) for (let y = 5; y < 1300; y++) if (s.map[x][y] >= 20 && s.map[x][y] <= 22) n++;
      this.visit.radio = n;
    }
    return this.visit.radio;
  }

  /** Whether the five Mega parts are in. */
  mega(s) {
    return ['engine', 'fueltank', 'cargobay', 'hullx', 'radiator'].every((k) => s[k] === 8);
  }

  /** What a tile is worth to collect now, in dollars. */
  value(s, v, ty = s.iposy) {
    const w = mineralWeight(v);
    if (w > 0) {
      if (w + s.cargo > s.cargomax) return 0;
      if (s.rx + mineralRx(v) > s.biomax) return 0;
    }
    // Once supplies for the remaining dives are funded, drilling for money only delays the ship.
    if (v <= 41 && v !== LAVA && (s.explorer ? s.money >= 5e5 || s.tel2 >= 12 : s.money >= 1.08e8)) return 0;
    // Coal and petroleum: with a burner and room in the battery, charge worth the fuel it saves,
    // and no cargo; without one, cheap cargo, taken only when nothing better is near.
    if (v === 1 || v === 2) {
      const burner = v === 1 ? s.coalb : s.petrolr;
      const charge = v === 1 ? 10 : 20;
      if (burner && s.processor && s.battery + charge <= s.batmax) return this.chargeWorth(s, charge);
      return 0.3 * idiv(mineralPrice(v) * s.money_factor, 10);
    }
    if (v >= 1 && v <= 41 && (v < 28 || v > 31)) {
      const sale = idiv(mineralPrice(v) * s.money_factor, 10);
      if (s.money >= 3e6 && s.fuelmax >= 6000 && sale < 100000) return 0;
      if (v === 41 && !materialsReady(s) && s.money < SHIP_BUDGET && s.mith > 0 && ty >= 2000) {
        return s.money < 6e7 ? 2.5e6 : 1.6e6;
      }
      if (s.money >= 6e7 && !materialsReady(s)) return sale * (s.mith >= 90 ? 0.1 : 0.35);
      return sale;
    }
    if (v in MEGA) return s[MEGA[v]] < 8 ? 5e7 : 1;
    if (v === ICE9) {
      // The super-ship: Ice9 for the dive once the explosives are in, and before that enough to
      // dig down for the Martian bombs below the cooling's limit.
      if (s.explorer) {
        if (s.ice9 < ICE9_KEYRING) return 3e6;
        if (s.ice9 >= DIVE_ICE9 + 140) return 0;
        if (s.nux >= DIVE_NUX) return 3e6;
        // Bring the coolant along during the bomb hunt. Otherwise the ship
        // can run out of bombs at the bottom and need a second trip down.
        return ty > 2250 ? 350000 : 0;
      }
      // With the Mega cooling system, Ice9 is what opens the rows below its limit, and while
      // any is left the pod cannot overheat.
      if (s.radiator === 8) {
        // Below the Mega cooling system's limit, Ice9 is what lets the pod dig down.
        const line = heatRow(s);
        if (this.coldTrip && ty >= 2000 && s.ice9 < 70) return 4e6;
        // Below it, the pod keeps a reserve ahead of the minerals: with none left, it could no
        // longer go down at all, and the next trip down drains some on the way.
        if (ty > line) return s.ice9 < ICE9_RESERVE ? 4e6 : s.ice9 < ICE9_STOCK ? 5e5 : 0;
        // Just above it, Ice9 is kept as keys for the way down: taken only once the pod's own
        // Ice9 is used up, since it drains from the moment it is dug. Higher up it would only
        // drain away unused.
        const keys = this.keyBand(s, line);
        if (ty >= line - keys) {
          return s.ice9 >= ICE9_KEYRING ? 0 : s.iposy >= line - keys ? 5e5 : 2e5;
        }
        return 0;
      }
      return 2e4;
    }
    if (v === 47 || v === 48 || v === 49) {
      const need = v === 47 ? 150 - s.mith : v === 48 ? 75 - s.unob : 100 - s.adam;
      if (s.explorer || need <= 0) return 0;
      // Late on, don't spend the rest of the tank on a nearby gem when
      // one more cluster could finish a material.
      return need <= 20 && s.ice9 > 60 ? 1e7 : 3e6;
    }
    // Martian bombs are for the super-ship, which digs them out far more cheaply: before it, the
    // Ice9 and the trips go on its materials.
    if (v in BOMBS) return s.explorer && s.nux < DIVE_NUX ? BOMBS[v] * 4000 : 0;
    // Lava charges the super-ship's battery (by the beam, from beside it): for the dive, or
    // instead of a trip home to refuel.
    if (v === LAVA && s.explorer) {
      const want = s.fuel + s.battery < (s.nux >= DIVE_NUX ? DIVE_ENERGY + 300 : 2000);
      return s.battery < s.batmax - 110 && want ? 1e6 : 0;
    }
    return 0;
  }

  /**
   * The best tile to dig for, from the search: the map is known, so every collectable tile in
   * reach is weighed by its value per tick, counting the way back. A tile counts only if the fuel
   * takes the pod there and home again.
   */
  bestTarget(s, plan, x, y) {
    const m = s.map;
    const { dist, energy, top, rows } = plan;
    const fly = this.flyTicks(s);
    const have = s.fuel + s.battery;
    // The ship can recharge from lava in a sealed pocket and go straight
    // to the mantle. It doesn't need an open shaft after its last jump.
    const recharge = s.explorer && s.tractor && have >= 3000;
    // All candidates in a deep window use the same jump home. No need
    // to map every open tunnel back to the surface for each pickup.
    const jump = recharge || (top > 1000 && s.tel2 > 0);
    const home0 = jump ? 0 : this.homeWay(s, x, y).energy;
    // A search of the whole map, made only when nothing near pays, is kept cheap: no look ahead,
    // and beam targets only if no tile can be dug.
    const wide = rows > WIDE_ROWS;
    const look = s.explorer || wide ? null : [];
    const perTick = flyUse(s, returnCargo(s)) + s.radf;
    this.blocked = { cargo: 0, rad: 0 };
    let best = null;
    for (let r = 0; r < rows; r++) {
      const ty = top + r;
      for (let tx = 0; tx < MAP_W; tx++) {
        const i = r * MAP_W + tx;
        const d = dist[i];
        // Minerals the shielding cannot take, wherever they are: a reason to buy more of it.
        const rv = m[tx][ty];
        if (rv >= 6 && rv <= 27 && mineralRx(rv) > s.biomax - s.rx) {
          this.blocked.rad += idiv(mineralPrice(rv) * s.money_factor, 10);
        }
        if (d === Infinity || plan.how[i] < DIG_DOWN) continue;
        const v = m[tx][ty];
        const worth = this.value(s, v, ty);
        if (worth <= 0) {
          if (mineralWeight(v) + s.cargo > s.cargomax && v <= 41) this.blocked.cargo++;
          continue;
        }
        const back = Math.max(0, ty - y) * fly;
        // The same energy home that sends the pod back, there, with a dig to spare.
        const home = (jump || this.teleportPays(s, ty) ? this.teleportEnergy(s)
          : this.returnReserve(s, home0 + perTick * (back + Math.abs(tx - x) * 12)))
          + 50 * digUse(ty + 1) * 1.2;
        if (energy[i] + home > have) continue;
        // The climb back up is made once a trip, however full the bay: each mineral bears its
        // share of the bay's room for it.
        const share = Math.min(1, Math.max(0.1, this.weight(s, v) / Math.max(1, s.cargomax - s.cargo)));
        const cost = d + 40 + back * (s.explorer && y >= 2200 ? 0.85 : share);
        const score = worth / cost;
        if (!best || score > best.score) best = { i, score };
        if (look) look.push({ i, tx, ty, worth, cost, score });
      }
    }
    // Tiles the beam can pull in from a tile the pod can reach and stand in: the beam reaches
    // what digging cannot, beside magma or below the cooling's limit.
    if (s.tractor && (!s.explorer || have > 300) && (!wide || !best)) {
      // A pull uses 30 energy, even when no dig is required. The ship
      // can replace that charge immediately from a nearby lava tile.
      const pull = s.explorer ? 25 : 40 + 30 * ENERGY_TICKS / (s.fuelmax + s.battery);
      for (let r = 0; r < rows; r++) {
        const ty = top + r;
        if (ty <= 1000) continue;
        for (let tx = 0; tx < MAP_W; tx++) {
          const i = r * MAP_W + tx;
          const d = dist[i];
          if (d === Infinity || isOpen(m[tx][ty + 1] ?? 0)) continue;
          for (const [dx, dy] of BEAM_DIRS) {
            if (s.explorer && dy < 0) continue;
            const bx = tx + dx;
            const by = ty + dy;
            if (bx < 0 || bx >= MAP_W || by < 5 || !this.beamWorth(s, m, bx, by)) continue;
            if (s.explorer && m[bx][by] !== ICE9 && !(m[bx][by] in BOMBS)) continue;
            const worth = this.value(s, m[bx][by], by);
            const back = Math.max(0, by - y) * fly;
            const share = Math.min(1, Math.max(0.1, this.weight(s, m[bx][by])
              / Math.max(1, s.cargomax - s.cargo)));
            const home = (jump || this.teleportPays(s, ty) ? this.teleportEnergy(s)
              : this.returnReserve(s, home0 + perTick * (back + Math.abs(tx - x) * 12)))
              + 30;
            if (energy[i] + home > have) continue;
            const cost = d + pull + back * (s.explorer && y >= 2200 ? 0.85 : share);
            const score = worth / cost;
            if (!best || score > best.score) best = { i, score, beam: [bx, by] };
            if (look) look.push({ i, tx, ty, worth, cost, score, beam: [bx, by] });
          }
        }
      }
    }
    // A look ahead: of the best few, the one that leads on to the best next mineral, so the trip
    // chains minerals together rather than taking the best one alone.
    if (look && look.length > 1) {
      look.sort((a, b) => b.score - a.score);
      let chain = -1;
      for (const c of look.slice(0, LOOK_AHEAD)) {
        const skip = c.beam ? (c.beam[1] - plan.top) * MAP_W + c.beam[0] : c.i;
        const next = this.followUp(s, c.tx, c.ty, skip, plan);
        const score = (c.worth + next.worth) / (c.cost + next.cost);
        if (score > chain) { chain = score; best = { i: c.i, score: c.score, beam: c.beam }; }
      }
    }
    if (best) {
      this.lastScore = best.score;
      best.goal = best.beam
        ? this.describe(s, m, { i: best.beam[0], beam: true }, { top: best.beam[1] })
        : this.describe(s, m, best, plan);
    }
    return best;
  }

  /**
   * The best mineral to dig next after the one at (tx, ty), from a small search round it: its
   * worth and its cost in ticks. The first is taken as dug.
   */
  followUp(s, tx, ty, skip, plan) {
    const floor = this.floorRow(s);
    const sub = this.search(s, tx, ty, Math.max(3, ty - 12), Math.max(ty, Math.min(floor, ty + 12)));
    let best = { worth: 0, cost: 0 };
    let bestScore = 0;
    for (let i = 0; i < sub.rows * MAP_W; i++) {
      const d = sub.dist[i];
      if (d === Infinity || d === 0 || sub.how[i] < DIG_DOWN) continue;
      const x = i % MAP_W;
      const y = sub.top + Math.floor(i / MAP_W);
      if ((y - plan.top) * MAP_W + x === skip) continue;
      const worth = this.value(s, s.map[x][y], y);
      if (worth <= 0) continue;
      const score = worth / (d + 40);
      if (score > bestScore) { bestScore = score; best = { worth, cost: d + 40 }; }
    }
    return best;
  }

  describe(s, m, best, plan) {
    const tx = best.i % MAP_W;
    const ty = plan.top + Math.floor(best.i / MAP_W);
    const v = m[tx][ty];
    const names = { 42: 'the Mega engine', 43: 'the Mega fuel tank', 44: 'the Mega cargo bay',
      45: 'the Mega hull', 46: 'the Mega cooling system', 47: 'mithril', 48: 'unobtainium',
      49: 'adamantium', 50: 'Ice9', 51: 'a small bomb', 52: 'a medium bomb', 53: 'a large bomb',
      31: 'lava' };
    const what = names[v] ?? (mineralName(v).toLowerCase() || 'minerals');
    const verb = best.beam ? 'Pulling in' : 'Digging for';
    return `${verb} ${what} at ${((ty - 4) * 10).toLocaleString('en')} ft`;
  }

  // ---- the route search ----

  /**
   * Cheapest routes in ticks from (x0, y0) to every tile of rows top..bottom, digging where the
   * pod can dig safely. Returns the distances and the way each tile is reached; with a goal test,
   * it stops at the first tile that passes it.
   */
  search(s, x0, y0, top, bottom, goal = null) {
    const m = s.map;
    top = Math.max(0, Math.min(top, y0));
    bottom = Math.max(bottom, y0);
    const rows = bottom - top + 1;
    const n = rows * MAP_W;
    // Two states for each tile: the pod in it as the map shows it (state i), and the pod in it
    // having come up out of a tile the route dug (state n + i), with nothing under it: the pod
    // digs sideways only standing on ground, so the two lead on differently.
    const dist = new Float64Array(2 * n).fill(Infinity);
    const prev = new Int32Array(2 * n).fill(-1);
    const how = new Int8Array(2 * n);
    const energy = new Float64Array(2 * n);
    const heap = new Heap(2 * n + 16);
    const start = (y0 - top) * MAP_W + x0;
    dist[start] = 0;
    heap.push(0, start);
    const fly = this.flyTicks(s);
    const tpd = this.ticksPerDollar(s);
    const ex = s.explorer;
    let found = -1;
    const fallOk = new Int8Array(n); // 0 unknown, 1 safe, 2 unsafe
    const safeFall = (tx, ty) => {
      // Landing after a tile with nothing under it: the fall must not end in magma or overheat.
      const i = (ty - top) * MAP_W + tx;
      if (fallOk[i]) return fallOk[i] === 1;
      let ok = true;
      for (let yy = ty + 1; yy < m[tx].length; yy++) {
        const v = m[tx][yy];
        if (!isOpen(v)) break;
        // Into the mantle only for the dive.
        if (yy >= 3000) { ok = ex && this.diveReady(s); break; }
        if ((v === MAGMA && !ex) || !this.heatOk(s, yy, 0, 200)) { ok = false; break; }
      }
      fallOk[i] = ok ? 1 : 2;
      return ok;
    };
    // The surface above the base enters it: only a way home may go there.
    const baseRow = (4 - top) * MAP_W;
    // Energy for each way of moving, per tile: flying, falling, driving, in the air, digging.
    // Ice9 switches off the radiator. Allow for a long descent and
    // recheck at the next landing before counting the saving again.
    const rad = radiator(s, 7000, bottom);
    const fe = (flyUse(s) + rad) * fly;
    const de = (driveUse(s, false) + rad) * 11;
    const ae = (driveUse(s, true) + flyUse(s) + rad) * 18;
    // Fuel refills at the base, battery charge only through collection.
    const eprice = ex ? 0 : (ENERGY_TICKS + DESCENT_TICKS) / Math.max(30, s.fuelmax + s.battery);
    const visit = (i, d, h, from, up = false) => {
      if (!goal && i >= baseRow + 45 && i < baseRow + MAP_W) return;
      const si = up ? n + i : i;
      const ry = top + Math.floor(i / MAP_W);
      const e = h === UP ? fe : h === FALL ? 4 * rad : h === DRIVE ? de
        : h === AIR ? ae : ex ? 30 + 26 * rad : 50 * (digUse(ry) + rad);
      if (ry > 1100) d += e * eprice;
      if (d < dist[si]) {
        dist[si] = d;
        prev[si] = from;
        how[si] = h;
        energy[si] = energy[from] + e;
        heap.push(d, si);
      }
    };
    while (heap.n > 0) {
      const key = heap.key[0];
      const su = heap.pop();
      if (key > dist[su]) continue;
      const u = su < n ? su : su - n;
      const ux = u % MAP_W;
      const uy = top + ((u - ux) / MAP_W);
      const du = dist[su];
      if (goal && goal(u, ux, uy)) { found = su; break; }
      const below = uy + 1 < m[ux].length ? m[ux][uy + 1] : 0;
      // The route changes the map as it goes: a tile entered from below, out of a tile the route
      // dug, has nothing under it, nor has a tile whose floor the route dug on its way there. The
      // pod would fall back through it.
      const support = !isOpen(below) && su < n && !this.dugOnWay(prev, dist, su, u + MAP_W, uy < bottom, n);
      // The pod's own tile, dug by the route: flying up out of it leaves it open below.
      const dug = !isOpen(m[ux][uy]);
      // up
      if (uy - 1 >= top && uy - 1 >= 3) {
        const v = m[ux][uy - 1];
        if (isOpen(v) && (ex || v !== MAGMA) && !this.avoided(ux, uy - 1)) {
          visit(u - MAP_W, du + fly, UP, su, dug);
        }
      }
      // down
      // Both moves arrive in the ordinary state. With positive edge
      // costs a tile already reached for less cannot improve.
      if (uy + 1 <= bottom && du < dist[u + MAP_W]) {
        const v = below;
        if (v === MAGMA && !ex) {
          // Magma below: the pod hovers above it and freezes it into earth with an ice bomb,
          // which needs no footing, then lands and digs on.
          if (s.iceb > 0 && !this.avoided(ux, uy + 1)) {
            const c = this.digCost(s, ux, uy + 1, 0, true, tpd, true);
            if (c < Infinity) visit(u + MAP_W, du + c, DIG_DOWN, su);
          }
        } else if (isOpen(v)) {
          // A fall can be stopped at any row by flying, so each tile fallen into must be safe,
          // not the whole drop: the pod may fall part of the way down a drop that ends in magma,
          // and turn off it, or hover over the magma and freeze it.
          if ((ex || v !== MAGMA) && (uy + 1 < 3000 || ex) && this.heatOk(s, uy + 1, 0, 100)
              && (ex ? safeFall(ux, uy) : m[ux][uy + 1] !== MAGMA)) {
            visit(u + MAP_W, du + 4, FALL, su);
          }
        } else if (!this.avoided(ux, uy + 1) && (uy > 4 || ux === SHAFT_X || this.openSurface)) {
          // The surface is broken only by the main shaft, unless the pod is stuck without it.
          // A fall into magma after the dig is safe only once an ice bomb has frozen it.
          const fallBad = isOpen(m[ux][uy + 2] ?? 0) && !safeFall(ux, uy + 1);
          const freeze = fallBad && !ex && s.iceb > 0 && m[ux][uy + 2] === MAGMA;
          let c = fallBad && !freeze ? Infinity
            : this.digCost(s, ux, uy + 1, v, true, tpd, freeze);
          // The shaft beside the base: every trip uses it, so digging it costs half, and rock
          // in it is drilled through or blasted away, whichever costs less.
          const blast = !fallBad && ux === SHAFT_X && !ex ? this.shaftBlast(s, ux, uy, v, tpd) : null;
          let cc = ux === SHAFT_X && !ex ? 0.5 * c : c;
          if (blast) cc = Math.min(cc, blast.cost);
          if (cc < Infinity) visit(u + MAP_W, du + cc, DIG_DOWN, su);
        }
      }
      // sideways
      for (const dx of [-1, 1]) {
        const nx = ux + dx;
        if (nx < 0 || nx >= MAP_W || du >= dist[u + dx] || this.avoided(nx, uy)) continue;
        const v = m[nx][uy];
        const nOpenBelow = isOpen(m[nx][uy + 1] ?? 0);
        if (v === MAGMA && !ex && s.iceb > 0 && support && uy >= 5) {
          if (nOpenBelow && !safeFall(nx, uy)) continue;
          const c = this.digCost(s, nx, uy, 0, false, tpd, true);
          if (c < Infinity) visit(u + dx, du + c, DIG_SIDE, su);
        } else if (isOpen(v)) {
          if (!ex && v === MAGMA) continue;
          if (nOpenBelow && !safeFall(nx, uy)) {
            // At the surface, a deep drop such as the main shaft's mouth is crossed in the air.
            if (uy <= 4) visit(u + dx, du + 18, AIR, su);
            continue;
          }
          // In the air the pod sinks a little between presses of Up: that is a fall too.
          if (!support && !this.heatOk(s, uy + 1, 0, 100)) continue;
          visit(u + dx, du + (support ? 11 : 18), support ? DRIVE : AIR, su);
        } else if (support && uy >= 6) {
          const fallBad = nOpenBelow && !safeFall(nx, uy);
          const freeze = fallBad && !ex && s.iceb > 0 && m[nx][uy + 1] === MAGMA;
          if (fallBad && !freeze) continue;
          const c = this.digCost(s, nx, uy, v, false, tpd, freeze);
          if (c < Infinity) visit(u + dx, du + c, DIG_SIDE, su);
        }
      }
    }
    return { dist, prev, how, energy, top, rows, found };
  }

  /**
   * Whether the route searched to state su dug tile f on its way: f was reached first, and lies on
   * su's route. Routes are short where it matters, a pocket above a tunnel, so the walk back stops
   * after 64 tiles. States n and up are the tiles' second states.
   */
  dugOnWay(prev, dist, su, f, inside, n) {
    if (!inside || !(Math.min(dist[f], dist[n + f]) <= dist[su])) return false;
    for (let j = prev[su], k = 0; j >= 0 && k < 64; j = prev[j], k++) if ((j < n ? j : j - n) === f) return true;
    return false;
  }

  /**
   * The drill kept in hand below row 1,000, without repair kits: a Teleporter 2 hop can land
   * the pod in a closed pocket, and the drill digs it out to an open tunnel.
   */
  drillKept(s, y) {
    return y > 1000 && s.drillfix === 0 && !s.explorer ? 30 * wear(0, y) : 0;
  }

  avoided(x, y) {
    const t = this.avoid.get(y * MAP_W + x);
    return t !== undefined && t > this.tickNo;
  }

  heatOk(s, row, extra, ticks) {
    // A plan is followed some time after it is made: Ice9 for 2,000 ticks more. The super-ship
    // may be in magma all that time, which drains Ice9 faster.
    const drain = iceDrain(row) + (s.explorer ? 0.003 : 0);
    if (s.ice9 > drain * (ticks + 2000) + 0.5) return true;
    return tempAt(row + 0.2) + extra <= s.tempmax;
  }

  /**
   * Ticks a dig into tile v at (x, y) costs, time and money together, or Infinity if it is not
   * safe now. Downward digs are checked for heat; every dig for the engine, the drill, damage,
   * radiation and magma flooding in.
   */
  digCost(s, x, y, v, down, tpd, frozen = false) {
    const m = s.map;
    if (y >= 3000) return s.explorer && this.diveReady(s) ? 25 : Infinity;
    if (s.explorer) {
      if (s.fuel + s.battery < 40) return Infinity;
      // The super-ship overheats too, digging down without Ice9 below the cooling's limit.
      if (down && !this.heatOk(s, y, 0, 60)) return Infinity;
      const w = mineralWeight(v);
      if (w > 0 && w + s.cargo <= s.cargomax && s.rx + mineralRx(v) > s.biomax) return Infinity;
      return 26;
    }
    if (s.drill <= 0 || (isHard(v) && s.drill < 200)) return Infinity;
    const dw = wear(v, y);
    if (s.drill - dw < 1 + (this.homeSearch ? 0 : this.drillKept(s, y))) return Infinity;
    // The engine: digging, and also flying with the extra weight.
    let radf = radiator(s, 50, y);
    if (v === 46 && radf > 0) radf = 0.06;
    if (load(digUse(y) + radf) > s.engmax - 2) return Infinity;
    const w = mineralWeight(v);
    const takes = w > 0 && w + s.cargo <= s.cargomax && v !== ICE9;
    const cargo = s.cargo + (takes ? w : 0);
    if (load(flyUse(s, cargo) + driveUse(s, true) + Math.max(radf, s.radf)) > s.engmax - 2) {
      return Infinity;
    }
    // Heat: a downward dig is checked as it finishes.
    let extra = 0;
    if (v === LAVA) extra = 100;
    if (down && !this.heatOk(s, y, extra, 60)) return Infinity;
    // Damage.
    let dmg = 0;
    if (v === GAS && s.gasb === 0) dmg = 20;
    if (v === LAVA) dmg = 100;
    if (s.hull + dmg > s.hullmax - this.hullReserve(s, y)) return Infinity;
    // Radiation.
    if (takes && s.rx + mineralRx(v) > s.biomax) return Infinity;
    // Magma pours into a tile opened beside it or below it, unless an ice bomb freezes it first.
    let freeze = 0;
    if (frozen || besideMagma(m, x, y)) {
      if (s.iceb === 0) return Infinity;
      freeze = GADGET_PRICE.iceb;
    }
    // The Mega cooling system has a high running cost: without the Mega engine, only if the pod can
    // still work as deep with it, teleporters aside, and never with an engine that cannot carry it.
    // With two Teleporter 2s and the drill for them, the climb home no longer sets the depth.
    if (v === 46 && s.engmax < 3000) {
      const tels = s.tel2 >= 2 && s.drillmax >= TEL_DRILL ? {} : { tel1: 0, tel2: 0 };
      if (s.engmax < 1500 || this.limits(s, { radf: 0.06, tempmax: 1200, ...tels }).floor
          < this.limits(s, tels).floor) return Infinity;
    }
    const dollars = dw * 3 + 50 * digUse(y) * 2.5 + dmg * 40 + (v === LAVA ? 3000 : 0) + freeze;
    // Deep down the drill, like the energy, is what a trip runs out of: its wear costs time too,
    // each point as many ticks as a whole drill buys, spread over a trip. Each repair kit in hand
    // is another whole drill.
    const drillTicks = y > 1100 || isHard(v)
      ? dw * DRILL_TICKS / Math.max(50, s.drillmax * (1 + s.drillfix)) : 0;
    // A hull repair restores up to 250 hits, even on a 2,000-hit hull.
    const hullTicks = y > 1100 ? dmg * DRILL_TICKS / Math.max(50, s.hullmax + 250 * s.hullfix) : 0;
    return 52 + dollars * tpd * 0.5 + drillTicks + hullTicks;
  }

  /**
   * The cheaper blast for rock below the pod at (x, y) in the shaft, or null: dynamite for
   * granite, TNT for marble too, each at its time and price.
   */
  shaftBlast(s, x, y, v, tpd) {
    if (!isHard(v)) return null;
    const dyn = v === GRANITE && s.dyn > 0 && this.blastOk(s, x, y, 1)
      ? { key: K.Z, name: 'dynamite', cost: DYN_TICKS + GADGET_PRICE.dyn * tpd * 0.5 } : null;
    const tnt = s.tnt > 0 && this.blastOk(s, x, y, 2)
      ? { key: K.X, name: 'TNT', cost: TNT_TICKS + GADGET_PRICE.tnt * tpd * 0.5 } : null;
    return dyn && (!tnt || dyn.cost <= tnt.cost) ? dyn : tnt;
  }

  /**
   * Whether TNT set off with the pod at (x, y) costs less than digging the route's next tiles
   * that its 5 by 5 would clear. Only with sticks in hand (without, TNT uses the explosives kept
   * for the mantle), where the blast loses nothing, and where the pod's drop of up to two rows
   * into the hole cannot overheat it.
   */
  routeBlast(s, x, y, tpd) {
    if (s.tnt <= 0) return false;
    // Magma flows into the holes, and a Teleporter 2 hop lands on open tiles: in the 200 rows
    // above the Mega cooling's limit, where magma overheats a pod without Ice9, only with Ice9.
    if (s.tempmax >= 1200 && y + 2 > heatRow(s) - 200 && s.ice9 < 30) return false;
    let save = 0;
    let digs = 0;
    for (let i = this.at; i < this.path.length; i++) {
      const p = this.path[i];
      if (Math.abs(p.x - x) > 2 || Math.abs(p.y - y) > 2) break;
      if (p.how !== DIG_DOWN && p.how !== DIG_SIDE) continue;
      const c = this.digCost(s, p.x, p.y, s.map[p.x][p.y], p.how === DIG_DOWN, tpd);
      if (c === Infinity) return false;
      save += c;
      digs++;
    }
    const cost = TNT_TICKS + GADGET_PRICE.tnt * tpd;
    return digs >= 2 && save > cost && this.blastOk(s, x, y, 2);
  }

  /**
   * Whether a blast set off with the pod at (x, y), reaching r tiles (2 for TNT's 5 by 5, 1 for
   * dynamite's 3 by 3), is safe and wastes nothing: no Martian bomb or Ice9 in it, nothing
   * valuable to lose, and no source of magma left to flood the tiles it opens.
   */
  blastOk(s, x, y, r = 2) {
    const m = s.map;
    // Never into the row under the surface, which would open a hole beside the shaft.
    if (y - r < 6 || y > 2996 || !this.heatOk(s, y + r, 0, 200)
        || this.hotBelow(s, x, y + r) || this.magmaBelow(m, x, y + r)) return false;
    for (let xx = Math.max(0, x - r - 1); xx <= Math.min(MAP_W - 1, x + r + 1); xx++) {
      for (let yy = y - r - 1; yy <= y + r + 1; yy++) {
        const v = m[xx][yy];
        // The blast clears magma within its reach, but a vein on the rim could refill it.
        if (Math.abs(xx - x) > r || Math.abs(yy - y) > r) {
          if (v === MAGMA) return false;
          continue;
        }
        if (v >= ICE9 && v <= 53) return false;
        if ((v === 47 && s.mith < 150) || (v === 48 && s.unob < 75) || (v === 49 && s.adam < 100)) return false;
        if (v >= 1 && v <= 49 && v !== GRANITE && v !== MARBLE && v !== GAS && v !== LAVA
            && this.value(s, v) > 2000) return false;
      }
    }
    return true;
  }

  /** Whether a fall from (x, y) would reach rows too hot for the pod, or the mantle too soon. */
  hotBelow(s, x, y) {
    const m = s.map;
    for (let yy = y + 1; yy < m[x].length && isOpen(m[x][yy]); yy++) {
      if (yy >= 3000) return !this.diveReady(s);
      if (!this.heatOk(s, yy, 0, 0)) return true;
    }
    return false;
  }

  /** The row of the magma a fall from (x, y) would end in, or Infinity. */
  magmaRow(m, x, y) {
    for (let yy = y + 1; yy < Math.min(y + 400, 3000); yy++) {
      const v = m[x][yy];
      if (v === MAGMA) return yy;
      if (!isOpen(v)) return Infinity;
    }
    return Infinity;
  }

  /** Whether a fall from (x, y) would end in magma. */
  magmaBelow(m, x, y) {
    for (let yy = y + 1; yy < Math.min(y + 40, 3000); yy++) {
      const v = m[x][yy];
      if (v === MAGMA) return true;
      if (!isOpen(v)) return false;
    }
    return false;
  }

  /** The tiles of the route to tile i, from the pod's own. */
  route(plan, i) {
    const out = [];
    const n = plan.rows * MAP_W;
    for (let j = i; j >= 0; j = plan.prev[j]) {
      const t = j < n ? j : j - n;
      const x = t % MAP_W;
      out.push({ x, y: plan.top + (t - x) / MAP_W, how: plan.how[j] });
      if (plan.prev[j] < 0) break;
    }
    return out.reverse();
  }

  // ---- following a route ----

  follow(s, x, y, fy) {
    const m = s.map;
    const P = this.path;
    // Catch up with the route: the pod may already be further along it.
    let j = -1;
    for (let k = this.at; k < Math.min(P.length, this.at + 6); k++) {
      // A side branch comes back to where it left: its tiles are followed one by one.
      if (P[k].branch && k > this.at) break;
      if (P[k].x === x && P[k].y === y && this.arrived(s, P, k)) j = k;
    }
    if (j >= 0) this.at = j + 1;
    if (this.at >= P.length) {
      this.keys(s);
      this.path = null;
      return;
    }
    const prev = P[this.at - 1];
    if (prev.x !== x || prev.y !== y) {
      // Off the route: the move into the next tile may still be under way.
      const next = P[this.at];
      const near = Math.abs(next.x - x) + Math.abs(next.y - y) <= 1
        && Math.abs(prev.x - x) + Math.abs(prev.y - y) <= 1;
      if (!near) {
        this.stats.offRoute++;
        this.path = null;
        this.keys(s);
        return;
      }
    }
    const next = P[this.at];
    this.lastNext = next;
    const tv = m[next.x][next.y];
    // Below the radiator's limit a fall overheats without Ice9: checked again before each one,
    // since the Ice9 may have run down since the route was planned.
    const drop = next.how === FALL || ((next.how === DRIVE || next.how === AIR)
      && isOpen(m[next.x][next.y + 1] ?? 0));
    // The row checked is the one the planner checked: the tile fallen into, or the one below.
    const dropRow = next.how === FALL ? next.y : next.y + 1;
    if (drop && dropRow > heatRow(s) && !this.heatOk(s, dropRow, 0, 100)) {
      this.path = null;
      this.keys(s, { up: true });
      return;
    }
    // A tile on the way that has closed since the plan, as earthquakes shuffle them deep down:
    // plan again at once rather than push against it until the pod counts as stuck.
    if ((next.how === UP || next.how === FALL || next.how === DRIVE || next.how === AIR) && !isOpen(tv)) {
      this.path = null;
      this.keys(s);
      return;
    }
    switch (next.how) {
      case UP: this.flyUp(s, P); break;
      case FALL: this.keys(s); break;
      case DRIVE:
      case AIR: this.sideways(s, next, fy); break;
      case DIG_DOWN:
      case DIG_SIDE:
        if (next.how === DIG_DOWN && prev.x === x && prev.y === y && this.sideBranch(s, x, y)) break;
        if (isOpen(tv) && !(tv === MAGMA && !s.explorer && next.how === DIG_DOWN)) {
          // Already open (the laser, or magma flowing): move into it instead. Magma below is
          // frozen first, by the dig.
          next.how = next.how === DIG_DOWN ? FALL : isOpen(m[x][fy + 1]) ? AIR : DRIVE;
          this.keys(s);
          break;
        }
        this.dig(s, next, x, y, fy);
        break;
      default: this.path = null;
    }
  }

  /**
   * A side branch before the next dig down: a mineral just to the left or right on the pod's own
   * row, worth more for the time than the target it is digging for. The pod cannot dig
   * upwards, so a mineral passed on the way down is dear to come back for. The branch, dug out
   * and driven back along, is put into the route, and the way down goes on from where it left.
   */
  sideBranch(s, x, y) {
    if (s.explorer || y < 6) return false;
    if (this.footings(s, x, y)) return true;
    if (!(this.goalScore < Infinity)) return false;
    const here = y * MAP_W + x;
    if (this.branchFrom === here && this.tickNo < this.branchUntil) return false;
    this.branchFrom = here;
    this.branchUntil = this.tickNo + 600;
    const m = s.map;
    const tpd = this.ticksPerDollar(s);
    let best = null;
    for (const dir of [-1, 1]) {
      let cost = 0;
      const out = [];
      for (let d = 1; d <= BRANCH_TILES; d++) {
        const nx = x + dir * d;
        // A flat branch only: each tile with ground under it, for the drive back.
        if (nx < 0 || nx >= MAP_W || isOpen(m[nx][y + 1] ?? 0)) break;
        const v = m[nx][y];
        if (isOpen(v)) {
          if (v === MAGMA) break;
          cost += 11;
          out.push({ x: nx, y, how: DRIVE, branch: true });
          continue;
        }
        const c = this.digCost(s, nx, y, v, false, tpd);
        if (c === Infinity) break;
        cost += c;
        out.push({ x: nx, y, how: DIG_SIDE, branch: true });
        const worth = this.value(s, v, y);
        if (worth <= 0) continue;
        const score = worth / (cost + 11 * d + 40);
        if (score > (best ? best.score : this.goalScore)) best = { score, out: [...out], d, dir };
      }
    }
    if (!best) return false;
    const back = [];
    for (let k = best.d - 1; k >= 0; k--) back.push({ x: x + best.dir * k, y, how: DRIVE, branch: true });
    this.path.splice(this.at, 0, ...best.out, ...back);
    this.stats.branches++;
    return true;
  }

  /**
   * Footings beside the shaft, before its next dig down: at row 6 and every FOOT_EVERY rows below,
   * the tile on each side, dug out and driven back from, if it has ground under it and is safe
   * and not rock. The route goes on down from where it left.
   */
  footings(s, x, y) {
    if (x !== SHAFT_X || y > FOOT_END || (y - 6) % FOOT_EVERY !== 0) return false;
    const m = s.map;
    // Standing on the shaft's bottom: a side dig needs the ground.
    if (isOpen(m[x][y + 1])) return false;
    const tpd = this.ticksPerDollar(s);
    const steps = [];
    for (const nx of [x - 1, x + 1]) {
      const v = m[nx][y];
      if (isOpen(v) || isHard(v) || isOpen(m[nx][y + 1] ?? 0) || this.avoided(nx, y)) continue;
      if (this.digCost(s, nx, y, v, false, tpd) === Infinity) continue;
      steps.push({ x: nx, y, how: DIG_SIDE, branch: true }, { x, y, how: DRIVE, branch: true });
    }
    if (steps.length === 0) return false;
    this.path.splice(this.at, 0, ...steps);
    this.stats.footings = (this.stats.footings ?? 0) + 1;
    return true;
  }

  /** The row where the route's fall ends, the pod turning off it or digging on, or Infinity. */
  fallEnd() {
    const P = this.path;
    if (!P || this.at >= P.length) return Infinity;
    let k = this.at;
    while (k < P.length && P[k].how === FALL) k++;
    return k > this.at ? P[k - 1].y : P[this.at].y;
  }

  /** Whether the pod has reached route tile k well enough to go on from it. */
  arrived(s, P, k) {
    const t = P[k];
    if (t.how === DRIVE || t.how === AIR || t.how === DIG_SIDE) {
      const n = P[k + 1];
      const same = n && (n.how === DRIVE || n.how === AIR) && n.y === t.y
        && Math.sign(n.x - t.x) === Math.sign(t.x - P[k - 1].x);
      return same || Math.abs(s.posx - t.x) <= 0.12;
    }
    return true;
  }

  flyUp(s, P) {
    // The jet booster for long climbs, off for the last rows and whenever the engine would fail.
    let run = 0;
    for (let k = this.at; k < P.length && P[k].how === UP; k++) run++;
    const base = flyUse(s) + radiator(s, 60, s.posy);
    const jetOk = s.jet === 1 && load(2 * flyUse(s) + radiator(s, 60, s.posy)) <= s.engmax - 2;
    const want = jetOk && run >= 3;
    if (s.flame !== want) this.tap(s, K.SHIFT);
    if (load(base) > s.engmax - 2) {
      // The engine cannot lift this load: wait for a teleport instead.
      this.keys(s);
      this.path = null;
      this.status = 'Too heavy to fly';
      return;
    }
    // Stay in the column's middle.
    const t = P[this.at];
    const dx = t.x - s.posx;
    this.keys(s, { up: true, left: dx < -0.3, right: dx > 0.3 });
  }

  sideways(s, t, fy) {
    const m = s.map;
    if (s.flame) this.tap(s, K.SHIFT);
    const x = Math.min(47, Math.max(0, jround(s.posx)));
    const air = isOpen(m[x][fy + 1]);
    // In the air the height is held by pressing Up in bursts: it rises slowly and falls fast.
    // Over rows too hot to fall into, Up is held throughout.
    const up = air && (s.posy > t.y + 0.1 || !this.heatOk(s, fy + 1, 0, 0));
    const dx = t.x - s.posx;
    const dir = Math.abs(dx) > 0.06 ? Math.sign(dx) : 0;
    const use = (up ? flyUse(s) : 0) + (dir ? driveUse(s, up) : 0) + radiator(s, 20, s.posy);
    const ok = load(use) <= s.engmax - 2;
    this.keys(s, { up, left: ok && dir < 0, right: ok && dir > 0 });
  }

  dig(s, t, x, y, fy) {
    const m = s.map;
    if (s.flame) this.tap(s, K.SHIFT);
    // Magma below the pod, on the way down: frozen by an ice bomb while hovering above it.
    if (!s.explorer && t.how === DIG_DOWN && m[t.x][t.y] === MAGMA) {
      if (s.ibomb || (s.iceb > 0 && s.battery + s.fuel >= 100)) {
        if (!s.ibomb) this.tap(s, K.D2);
        this.keys(s, { up: true });
        this.status = 'Freezing the magma with an ice bomb';
      } else {
        this.path = null;
        this.keys(s, { up: true });
      }
      return;
    }
    const standing = s.mode === 1 && !isOpen(m[x][fy + 1]) && !this.held.has(K.UP);
    if (!standing) {
      // Wait to land, holding nothing.
      this.keys(s);
      return;
    }
    // Check again with the state as it is now.
    const down = t.how === DIG_DOWN;
    const v = m[t.x][t.y];
    // Rock in the shaft: blasted away with dynamite or TNT when that costs less than drilling
    // through it, then the way down is planned again.
    const tpd = this.ticksPerDollar(s);
    this.homeSearch = this.goal.startsWith('Going home');
    const c = this.digCost(s, t.x, t.y, v, down, tpd);
    this.homeSearch = false;
    const blast = down && t.x === SHAFT_X && !s.expls ? this.shaftBlast(s, x, y, v, tpd) : null;
    if (blast && blast.cost < 0.5 * c) {
      this.tap(s, blast.key);
      this.status = `Blasting rock out of the shaft with ${blast.name}`;
      this.path = null;
      return;
    }
    if (!s.explorer && !s.expls && this.routeBlast(s, x, y, tpd)) {
      this.tap(s, K.X);
      this.status = 'Blasting the way with TNT';
      this.path = null;
      return;
    }
    if (down && !s.explorer && !s.expls && s.dyn > 0 && s.money > 2e6 && y > 1000
        && v !== MARBLE && v !== MAGMA && c < Infinity && this.blastOk(s, x, y, 1)
        && (y < heatRow(s) - 200 || s.ice9 >= 30)) {
      this.tap(s, K.Z);
      this.status = 'Opening the way down with dynamite';
      this.path = null;
      return;
    }
    if (c === Infinity || (!this.goal.startsWith('Going home') && this.homeReason(s, x, y))) {
      this.path = null;
      this.keys(s);
      return;
    }
    this.keys(s);
    // Magma beside the tile: an ice bomb freezes it first, then the dig is planned again.
    if (!s.explorer && (m[t.x][t.y] === MAGMA || besideMagma(m, t.x, t.y)
        || (t.y > 1190 && m[t.x][t.y + 1] === MAGMA))) {
      if (!s.ibomb && s.iceb > 0 && s.battery + s.fuel >= 100) this.tap(s, K.D2);
      this.status = 'Freezing the magma with an ice bomb';
      if (!s.ibomb && s.iceb === 0) this.path = null;
      return;
    }
    if (this.digWait > 0) {
      // The last press did not start a dig: something blocks it.
      if (--this.digWait === 0) {
        this.avoid.set(t.y * MAP_W + t.x, this.tickNo + 2000);
        this.path = null;
      }
      return;
    }
    if (down) {
      this.tap(s, K.DOWN);
    } else {
      const right = t.x > x;
      if (s.right_side !== right) this.tap(s, right ? K.RIGHT : K.LEFT);
      this.tap(s, K.SPACE);
    }
    // If the dig starts, the next tick waits for it; if not, give up on this tile after a few.
    this.digWait = 0;
    if (s.mode !== 2 && s.mode !== 4 && !s.explorer) this.digWait = 4;
    if (s.explorer && s.timr2 === 0) this.digWait = 4;
  }

  // ---- the base ----------------------------------------------------------------------------------

  base(s) {
    if (this.baseWait > 0) {
      this.baseWait--;
      return;
    }
    this.baseWait = 3;
    if (s.pop_up) {
      this.tap(s, K.ENTER);
      return;
    }
    const v = this.visit;
    if (++v.n > 400) {
      // Something went wrong in the shop: leave.
      this.tap(s, K.ESC);
      return;
    }
    const act = this.shopping(s);
    this.status = act.label;
    if (act.kind === 'wait') { v.n = 0; return; }
    if (act.kind === 'leave') {
      this.tap(s, K.ESC);
      this.recordTrip(s);
      return;
    }
    // Go to the tab, then the row and column, then buy.
    if (s.tab !== act.tab) {
      this.tap(s, K.ENTER);
      return;
    }
    if (act.tab === 2 && s.selx !== act.col) {
      const right = (act.col - s.selx + 8) % 8;
      this.tap(s, right <= 4 ? K.RIGHT : K.LEFT);
      return;
    }
    if (s.sely !== act.row) {
      const n = s.selymax + 1;
      const downs = (act.row - s.sely + n) % n;
      this.tap(s, downs <= n / 2 ? K.DOWN : K.UP);
      return;
    }
    this.tap(s, K.SPACE);
    if (act.done) act.done();
  }

  /** Notes, on reaching the base, why the trip ended and how long it took. */
  endTrip(s) {
    this.ends.push({ why: this.tripEnd ?? '', rad: this.blocked?.rad ?? 0, full: this.batFull });
    // A trip that found something to dig is no longer stuck: no new holes in the surface.
    if (this.tripEnd !== 'nothing left in reach') this.openSurface = false;
    this.batFull = false;
    if (this.ends.length > 4) this.ends.shift();
    this.tripTicks = s.time - this.trip.start;
  }

  /**
   * Ticks a dollar is worth, for pricing gadgets, wear and damage in time: what recent trips
   * earned per tick, or, once the money is plentiful, the spare money spread over a million
   * ticks. Late in the game the pod sells little, and its money would otherwise seem dear.
   */
  ticksPerDollar(s) {
    // From $20,000,000, the super-ship's $100,000,000 is not spare: it is what the money is for.
    const spare = s.money - (!s.explorer && (this.shipSaving || s.money > 2e7) ? 1e8 : 0);
    // A run for parts may bring in little cash. Keep valuing consumables at
    // the rate a dedicated money trip could replace them.
    return 1 / Math.max(s.money > 2e7 ? 100 : 0.05, this.income, spare / 1e6);
  }

  /** Notes, on leaving the base, what the last trip earned per tick. */
  recordTrip(s) {
    const t = this.trip;
    const parts = Math.min(s.mith, 150) + Math.min(s.unob, 75) + Math.min(s.adam, 100);
    this.coldTrip = parts > 0 && parts === this.lastParts && s.ice9 < 55 && !s.explorer;
    this.cashTrip = parts > 0 && !s.explorer && materialsReady(s) && s.money <= t.money;
    this.lastParts = parts;
    const ticks = Math.max(1, s.time - t.start);
    if (t.start > 0 || t.money > 0) {
      const rate = Math.max(0, s.money - t.money) / ticks;
      this.income = 0.7 * this.income + 0.3 * Math.max(0.05, rate);
    }
  }

  /** The next thing to do in the base. */
  shopping(s) {
    const v = this.visit;
    const repair = (row, label, done) => ({ kind: 'buy', tab: 1, row, label, done });
    if (!v.sold && (s.cargo > 0 || mineralProfit(s) > 0)) {
      return repair(2, 'Selling the cargo', () => { v.sold = true; });
    }
    v.sold = true;
    // The super-ship, once its materials are in.
    if (!s.explorer && materialsReady(s) && s.money >= SHIP_BUDGET) {
      return { kind: 'buy', tab: 3, row: G.ship, label: 'Buying the super-ship' };
    }
    // Once the money reaches the super-ship's price, that much is kept for it.
    this.shipSaving = s.money >= 1e8 + 2e6 && !s.explorer;
    // Money for two refills is always kept back. Once the last trip found nothing to dig, an
    // upgrade that takes the pod deeper may spend all but this visit's refill and repairs: then
    // it is the only way on. Once the super-ship's price is in, it is kept for the super-ship.
    const stuck = this.tripTicks < 200 && this.ends.at(-1)?.why === 'nothing left in reach';
    const reserve = repairsCost(s) + 5 * s.fuelmax + 50 + (s.money > 2e6 ? 2e5 : 0)
      + (this.shipSaving && !s.explorer ? 1e8 : 0);
    const spare = s.money - reserve;
    // What an upgrade that takes the pod deeper may spend.
    const deepSpare = stuck ? spare + 5 * s.fuelmax + 30 : spare;
    const lim = this.limits(s);
    const up = this.nextUpgrade(s, spare, deepSpare);
    if (lim.floor === lim.tank && !s.explorer) {
      const gadget = this.nextGadget(s, spare);
      if (gadget === 'tel1' || gadget === 'tel2') {
        return { kind: 'buy', tab: 3, row: G[gadget], label: `Buying ${gadget}` };
      }
    }
    if (up) {
      this.stretch = false;
      this.openSurface = false;
      return { kind: 'buy', tab: 2, col: up[0], row: up[1] - 1,
        label: `Buying an upgrade (${['engine', 'fuel tank', 'cargo bay', 'radiator', 'hull',
          'Bio-X shielding', 'drill', 'battery'][up[0]]})` };
    }
    const gadget = this.nextGadget(s, spare);
    if (gadget) return { kind: 'buy', tab: 3, row: G[gadget], label: `Buying ${gadget}` };
    if (!v.updated && repairsCost(s) > 0 && s.money > 0) {
      // The shop normally repairs the hull before the drill. A poor
      // return with a large damaged hull can otherwise strand the pod
      // with a full tank and no drill to earn the next refill.
      if (!s.explorer && s.money < repairsCost(s) && s.hullmax - s.hull > 300
          && s.drill < 0.5 * s.drillmax && s.fuel + s.battery > 50) {
        return repair(4, 'Restoring the drill before hull repairs');
      }
      return repair(0, 'Refuelling and repairing', () => { v.updated = true; });
    }
    v.updated = true;
    if (!v.saved) return repair(1, 'Saving the game', () => { v.saved = true; });
    // The last trip found nothing to dig at all, and there is nothing to buy: first it may break
    // the surface away from the shaft, to reach the rows the shaft and its branches shut off,
    // then stretch the rig deeper. If neither finds anything, going out again would only burn
    // fuel, so it waits.
    if (this.tripTicks < 200 && this.ends.at(-1)?.why === 'nothing left in reach') {
      if (!this.openSurface) {
        this.openSurface = true;
        return { kind: 'leave', label: 'Leaving the base to dig down from the surface' };
      }
      if (!this.stretch && s.fuelmax >= STRETCH_TANK) {
        // First, stretch the rig further down.
        this.stretch = true;
        return { kind: 'leave', label: 'Leaving the base to work deeper' };
      }
      return { kind: 'wait', label: 'Waiting in the base: nothing to dig in reach, nothing to buy' };
    }
    return { kind: 'leave', label: 'Leaving the base' };
  }

  /**
   * The next upgrade to buy now, as [category, tier], or null to save up. First the hull the
   * working depth needs; then whatever lets the pod work deepest per dollar, since deeper rows
   * pay more; then what made the last trips end early: a full cargo bay, a worn drill,
   * radioactive minerals left behind for want of shielding.
   */
  nextUpgrade(s, spare, deepSpare = spare) {
    const next = (c) => (s[TIER[c]] >= 7 ? 0 : s[TIER[c]] + 1);
    const price = (c, t) => upgradePrice(7 * c + t - 1);
    const amount = (c, t) => upgradeAmount(7 * c + t - 1);
    const fits = (c, t, engmax = s.engmax) => {
      // A bigger cargo bay or fuel tank must not overload the engine when full: the engine in
      // hand, or the one bought with it.
      const cargo = c === C ? amount(c, t) : s.cargomax;
      const fuel = c === F ? amount(c, t) : s.fuelmax;
      return load(flyUse(s, cargo, fuel) + driveUse(s, true) + s.radf) <= engmax - 5;
    };
    const capacities = (buy) => {
      const o = {};
      for (const [c, t] of buy) {
        if (c === E) o.engmax = amount(c, t);
        if (c === R) { o.tempmax = amount(c, t); o.radf = RADIATOR_COST[t]; }
        if (c === F) o.fuelmax = amount(c, t);
      }
      return o;
    };
    // A 6,000 MW battery and a 6,000 L tank cover the whole dive.
    // An older save may have bought the ship with a smaller battery.
    if (s.explorer) {
      if (s.batx < 6) return upgradePrice(7 * BAT + 5) <= spare ? [BAT, 6] : null;
      return null;
    }
    const now = this.limits(s);
    this.noDeeper = false;
    // The last drill pays off over the many marble digs for materials.
    // Keep $30 million after buying it to fund the remaining trips.
    if (this.mega(s) && s.drillx < 7 && spare >= 3e7 + price(D, 7) && !materialsReady(s)) return [D, 7];
    // Tungsten lasts five times as long as carbide and makes teleporters useful.
    if (s.fuelmax >= 500 && s.drillmax < TEL_DRILL && price(D, 4) <= spare) return [D, 4];
    // Even when a teleporter pays for the return, the tank still pays for every dig.
    // The Mega cooling system alone can use 300 litres on the way down.
    if (s.fuelmax < 2000 && s.engine >= 5 && price(F, 7) <= spare && fits(F, 7)) return [F, 7];
    if (s.fuelmax < 1000 && s.engine >= 4 && price(F, 6) <= spare && fits(F, 6)) return [F, 6];
    if (s.fuelmax < 500 && s.engine >= 3 && price(F, 5) <= spare && fits(F, 5)) return [F, 5];
    // Deeper: the set of engine, radiator and fuel tank upgrades that gains most rows per dollar.
    const sets = [[E], [R], [F], [E, R], [E, F], [R, F], [E, R, F]];
    const options = [];
    for (const set of sets) {
      const buy = set.map((c) => [c, next(c)]);
      const eng = set.includes(E) && next(E) ? amount(E, next(E)) : s.engmax;
      if (buy.some(([c, t]) => !t || (c === F && !fits(c, t, eng)))) continue;
      const cost = buy.reduce((a, [c, t]) => a + price(c, t), 0);
      const gain = this.limits(s, capacities(buy)).floor - now.floor;
      if (gain > 0) options.push({ buy, cost, gain, ratio: gain / cost });
    }
    // No engine, radiator or fuel tank takes the pod deeper: only a teleporter can.
    this.noDeeper = options.length === 0;
    const worthwhile = options.filter((o) => o.gain >= Math.max(8, 0.08 * now.floor));
    const deeper = worthwhile.sort((a, b) => b.ratio - a.ratio)[0] ?? null;
    this.saving = deeper ? deeper.cost : 0;
    let later = null;
    if (!deeper) {
      // Nothing goes deeper for now, since the tank, or a teleporter in hand, sets the depth:
      // money is still kept for the engine or radiator the next depth will need. Otherwise
      // other buys spend it, and once the tank's limit is lifted the pod is held at the engine's
      // or radiator's row with the rows above it mined out.
      const eh = Math.min(now.engine, now.heat);
      later = [[E], [R], [E, R]].map((set) => set.map((c) => [c, next(c)]))
        .filter((buy) => buy.every(([, t]) => t))
        .map((buy) => {
          const l = this.limits(s, capacities(buy));
          const cost = buy.reduce((a, [c, t]) => a + price(c, t), 0);
          return { buy, cost, gain: Math.min(l.engine, l.heat) - eh };
        })
        .filter((o) => o.gain >= Math.max(8, 0.08 * eh))
        .sort((a, b) => b.gain / b.cost - a.gain / a.cost)[0] ?? null;
      if (later) this.saving = later.cost;
    }
    // Below row 1,000, where the Teleporter 2s in hand set the floor above what the rig allows:
    // money is kept for the ones the next rows need, before extras.
    const tels = this.telStock(s, now) - s.tel2;
    if (now.floor < this.telOpen(s) && tels > 0) this.saving = Math.max(this.saving, tels * GADGET_PRICE.tel2);
    // When the climb home is the limit and no upgrade goes deeper, or none can be paid for any
    // more by what is left to mine, a pair of teleporters, with the drill they need first.
    // While upgrades still go deeper and can be paid for, the money goes on those.
    this.telBetter = false;
    const unpayable = this.stretch && deeper && !this.leaves(s, spare);
    if (now.floor === now.tank && (options.length === 0 || unpayable)) {
      const drillTier = DRILL_TIERS.find((t) => amount(D, t) >= TEL_DRILL);
      const drill = s.drillmax < TEL_DRILL ? price(D, drillTier) : 0;
      for (const g of ['tel1', 'tel2']) {
        const gain = this.limits(s, { [g]: 2, drillmax: TEL_DRILL }).floor - now.floor;
        const cost = 2 * GADGET_PRICE[g] + drill;
        if (gain >= Math.max(8, 0.08 * now.floor)) {
          this.saving = Math.min(this.saving || Infinity, cost);
          if (drill) return drill <= spare ? [D, drillTier] : null;
          this.telBetter = true;
          break;
        }
      }
    }
    // The hull the working depth needs, if it leaves the savings on course: without it the pod
    // only keeps clear of the digs that would damage it too much.
    const hullNeed = now.open > 1000 ? 600 : now.open > 600 ? 200 : now.open > 150 ? 30 : 10;
    // A hull that holds the floor at row 1,000 is itself the way deeper.
    const hullCaps = s.hullmax < 300 && now.open > 1000 && now.floor <= 1000;
    if (s.hullmax < hullNeed && next(H) && price(H, next(H)) <= spare
        && (hullCaps || this.leaves(s, spare - price(H, next(H))))) {
      return [H, next(H)];
    }
    if (deeper && deeper.cost <= deepSpare) return deeper.buy[0];
    // The engine or radiator the next depth will need, once the money is in: it is bought
    // in the end anyway.
    if (later && later.cost <= deepSpare) return later.buy[0];
    // Upgrades for the way trips have been ending, while saving for the deeper set, if they
    // leave the savings on course.
    const ends = this.ends.map((e) => e.why);
    const count = (w) => ends.filter((e) => e === w).length;
    const extra = [];
    // The first cargo upgrade leaves room for the next tank. Later gems are
    // light, and the free Mega bay will be in reach before the deep crystals.
    const roomy = (t) => fits(C, t) && (!next(F) || load(flyUse(s, amount(C, t), amount(F, next(F)))
      + driveUse(s, true) + s.radf) <= s.engmax - 5);
    if ((count('cargo bay full') >= 1 || now.floor > 140) && s.cargobay < 2 && roomy(next(C))) extra.push([C, next(C)]);
    if (count('drill') >= 1 && next(D)) extra.push([D, next(D)]);
    if (this.ends.some((e) => e.rad > 0) && next(B) && s.biox < 6) extra.push([B, next(B)]);
    if (s.drillmax < 200 && now.floor > 120 && next(D)) extra.push([D, next(D)]);
    // With the reactor at work, a battery big enough to store its charge for the deep trips.
    if (s.nuc && next(BAT) && next(BAT) <= 6
        && price(BAT, next(BAT)) <= spare && this.leaves(s, spare - price(BAT, next(BAT)))) {
      return [BAT, next(BAT)];
    }
    // A battery that the burners keep filling: a bigger one carries more charge, with no weight.
    if (this.ends.some((e) => e.full) && s.batx < 6 && (s.coalb || s.petrolr)) {
      extra.push([BAT, next(BAT)]);
    }
    for (const [c, t] of extra) {
      const p = price(c, t);
      if (p <= spare && this.leaves(s, spare - p)) return [c, t];
    }
    // Nothing left to mine above the floor: whatever goes deeper that the money buys now.
    if (count('nothing left in reach') >= 1) {
      const cheap = options.filter((o) => o.cost <= deepSpare).sort((a, b) => b.ratio - a.ratio)[0];
      if (cheap) return cheap.buy[0];
    }
    return null;
  }

  /**
   * Whether spending down to spare dollars still leaves the deeper upgrades within reach: what
   * is left to mine above the floor that a trip can reach, with what remains, must pay for them.
   */
  leaves(s, spare) {
    if (!this.saving || spare >= this.saving) return true;
    if (this.visit.left === undefined) {
      // Only what a trip can reach counts: a route to it, and the energy of a full tank and the
      // battery for the way there and back.
      const m = s.map;
      const plan = this.search(s, Math.min(47, Math.max(0, jround(s.posx))), jround(s.posy), 3,
        this.floorRow(s));
      const have = s.fuelmax + Math.max(0, s.battery) - 0.08 * s.fuelmax - 2;
      let sum = 0;
      for (let r = 0; r < plan.rows; r++) {
        const y = plan.top + r;
        if (y < 5) continue;
        for (let x = 0; x < MAP_W; x++) {
          const v = m[x][y];
          const i = r * MAP_W + x;
          if (v >= 1 && v <= 41 && (v < 28 || v > 31) && mineralRx(v) <= s.biomax
              && plan.dist[i] < Infinity && 2.4 * plan.energy[i] <= have) {
            sum += idiv(mineralPrice(v) * s.money_factor, 10);
          }
        }
      }
      this.visit.left = sum;
    }
    return spare + 0.6 * this.visit.left >= this.saving;
  }

  /**
   * The Teleporter 2s to keep for the rows the rest of the rig allows: with $5,000,000, for the
   * deepest of them, and otherwise for 200 rows below the floor, and at least row 1,400.
   */
  telStock(s, now) {
    const open = this.telOpen(s);
    if (open <= 1000) return 0;
    const row = s.money > 5e6 ? 2999 : Math.max(1400, now.floor + 200);
    return this.telAt(s, Math.min(open, row));
  }

  /**
   * How deep the rig lets the pod work. Once it has worked below row 1,000, and for the
   * super-ship, that is with Teleporter 2s in hand: with none left, the climb home sets the
   * depth, which must not stop it from buying more.
   */
  telOpen(s) {
    const deep = s.explorer || (this.deepest ?? 0) > 1000;
    return this.limits(s, deep ? { tel2: Math.max(2, s.tel2) } : {}).open;
  }

  /** The next gadget to buy now, or null. */
  nextGadget(s, spare) {
    if (s.explorer) {
      if (!s.tractor && spare >= GADGET_PRICE.tractor) return 'tractor';
      if (s.tel2 < 8 && spare >= GADGET_PRICE.tel2) return 'tel2';
      return null;
    }
    const want = [];
    // Teleporters when the climb home is what keeps the pod from going deeper, while a trip earns
    // more than the teleporter that ends it: otherwise trips below the tank's depth lose money.
    const now = this.limits(s);
    const tripEarns = this.income * Math.max(this.tripTicks ?? 0, 20000);
    // With nothing left in reach, the teleporters are the one way on, whatever trips earned.
    const stuck = this.tripTicks < 200 && this.ends.at(-1)?.why === 'nothing left in reach';
    if (now.floor === now.tank && (tripEarns > GADGET_PRICE.tel1 || stuck)) {
      const t1 = this.limits(s, { tel1: 2 }).floor;
      const t2 = this.limits(s, { tel2: 2 }).floor;
      if (t1 > now.floor && t1 >= t2 - 20) want.push(['tel1', 2, true]);
      else if (t2 > now.floor) want.push(['tel2', 2, true]);
      // Teleporter 2s out of reach for now: Teleporter 1s, if they go deeper at all.
      if (t1 > now.floor && t1 < t2 - 20 && 2 * GADGET_PRICE.tel2 > spare) want.push(['tel1', 2, true]);
    }
    // The coal burner and refinery pay for themselves within a trip or two.
    if (s.engine >= 2) want.push(['coalb', 1, true]);
    if (s.fuelmax >= 500) want.push(['petrolr', 1, true]);
    if (s.jet === 0 && s.engine >= 3) want.push(['jet', 1]);
    if (s.money > 6e4 && now.floor <= 804 && s.drillmax >= TEL_DRILL) want.push(['tel1', 1]);
    // The gas burner once the pod works where gas pockets lie, from row 600: they then charge
    // the battery instead of exploding.
    if ((now.floor >= 600 && s.money > 3e5) || s.engine >= 6) want.push(['gasb', 1]);
    // The nuclear reactor, for the energy of deep trips, once the Mega parts are in.
    if ((this.mega(s) && s.money > 5e5) || (s.money > 2e7 && now.open > 1500)) {
      want.push(['nuc', 1]);
    }
    // The improved reactor doubles the charge, worth it while radioactive metals are left to dig.
    if (s.nuc && this.radioactiveLeft(s) >= 20) want.push(['nucx', 1]);
    // Teleporter 2s enough for the way home from the deepest rows the rest of the rig allows.
    const telOpen = this.telOpen(s);
    if (telOpen > 1000 && s.hullmax >= 300) {
      const stock = this.telStock(s, now);
      want.push(['tel2', s.money > 2e7 ? Math.max(15, stock) : Math.max(2, stock), now.floor < telOpen]);
    }
    if (s.hullmax >= 600 && s.money > 1e6) want.push(['hullfix', s.money > 2e7 ? 10 : 3]);
    // The tractor beam, for deep work.
    if (s.money > 6e5 && now.open > 1000) want.push(['tractor', 1]);
    // Dynamite and TNT for rock in the shaft, once the money makes them cheap.
    if (s.money > 2e4 && now.open > 100) want.push(['dyn', s.money > 2e6 ? 50 : s.money > 1e6 ? 10 : 3]);
    if (s.money > 5e6 && now.open > 600) want.push(['tnt', s.money > 2e7 ? 30 : 10]);
    if (s.drillmax >= 2000 && s.money > 6e5) want.push(['drillfix', s.money > 2e7 ? 10 : s.money > 2e6 ? 3 : 1]);
    if (now.floor >= 1190 && s.money > 2e5) want.push(['iceb', s.money > 2e7 ? 20 : s.money > 2e6 ? 8 : 2]);
    for (const [g, n, deeper] of want) {
      // Teleporter 2s and ice bombs, which the deep work for the super-ship's materials needs,
      // may take $5,000,000 of the money kept for the super-ship.
      const may = spare + (this.shipSaving && !s.explorer && (g === 'tel2' || g === 'iceb') ? 5e6 : 0);
      if (s[g] >= n || GADGET_PRICE[g] > may) continue;
      // A teleporter that is the only way deeper is itself the way to earn more, and a burner
      // pays for itself.
      const pays = g === 'coalb' || g === 'petrolr' || this.noDeeper || this.telBetter
        || (g === 'tel2' && now.floor < telOpen);
      if ((deeper && pays) || this.leaves(s, spare - GADGET_PRICE[g])) {
        return g;
      }
    }
    return null;
  }

  // ---- the mantle --------------------------------------------------------------------------------

  mantle(s) {
    const keys = {};
    // Dive at full speed.
    if (s.vspeed < DIVE_SPEED - 0.05) keys.x = true;
    // Detonate within 150 ft of each target depth.
    if (!s.nucb && s.nux >= 9000 && s.detd !== 0 && Math.abs(s.depth - s.detd) < 150) {
      this.tap(s, K.ENTER);
    }
    // Dodge the rocks: the best of nine steady moves over the next ticks.
    const move = this.dodge(s);
    keys.left = move.dx < 0;
    keys.right = move.dx > 0;
    keys.up = move.dy < 0;
    keys.down = move.dy > 0;
    if (move.hit < 6 && s.nux >= 9000 * this.detonationsLeft(s) + 100 && !s.expls) {
      this.tap(s, K.SPACE);
    }
    this.keys(s, keys);
    const left = this.detonationsLeft(s);
    this.status = left > 1 ? `Diving: ${left} detonations to go`
      : left ? 'Diving: 1 detonation to go' : 'Diving: the core restarts';
  }

  detonationsLeft(s) {
    const order = [85200, 102300, 105000, 147300, 162500];
    const i = order.indexOf(s.detd);
    return i < 0 ? 0 : 5 - i;
  }

  /** The steady move that keeps the ship clear of the rocks longest, nearest its station. */
  dodge(s) {
    const H = 45;
    let best = null;
    for (const dx of [-1, 0, 1]) {
      for (const dy of [-1, 0, 1]) {
        let px = s.digx;
        let py = s.digy;
        const ry = s.gry.slice();
        let hit = H + 1;
        for (let t = 1; t <= H && hit > H; t++) {
          if (dx > 0 && px < RW) px += 5;
          else if (dx < 0 && px > 0) px -= 5;
          if (dy < 0 && py > 0) py -= 5;
          else if (dy > 0 && py < RH) py += 5;
          for (let i = 0; i < ry.length; i++) {
            if (!s.grexists[i]) continue;
            ry[i] = Math.trunc(ry[i] + (s.gryspd[i] - s.vspeed));
            const boxes = ROCK_BOXES[s.grtype[i]];
            if (!boxes) continue;
            const k = s.grscale[i];
            for (const [l, r, tp, b] of boxes) {
              if (px > s.grx[i] + idiv(l * k, 100) && px < s.grx[i] + idiv(r * k, 100)
                  && py > ry[i] + idiv(tp * k, 100) && py < ry[i] + idiv(b * k, 100)) {
                hit = t;
                break;
              }
            }
            if (hit <= H) break;
          }
        }
        // Prefer no hit, then the station near the top middle of the screen, then stillness.
        const cost = (hit > H ? 0 : 1e6 * (H + 1 - hit)) + Math.abs(px - 400) * 0.5
          + Math.abs(py - 60) + (dx || dy ? 5 : 0);
        if (!best || cost < best.cost) best = { dx, dy, cost, hit };
      }
    }
    return best;
  }
}

export { HOW_NAME };
