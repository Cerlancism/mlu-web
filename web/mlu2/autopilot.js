// The autopilot: a virtual player that plays MLU 2 on its own. It presses and releases the same
// keys a player would, once before each tick, so the game's rules are untouched; it sees the
// whole game state, the map included, and follows docs/mlu2/strategy.md.
// See "Autopilot" in docs/mlu2/specifications.md, and "The autopilot's rules" in strategy.md.
//
// It keeps its own plans here, never in the game state, so snapshots and saves do not hold them.

import { MAGMA, SPACE, BASEX, GADGETPRICE } from './data.js';
import { getMineralProfit } from './shop.js';
import { keyDown, keyUp } from './controls.js';
import { getPrice, getWeight, getRx, getName, getUpgradePrice } from './stats.js';
import { toInt } from './jmath.js';

// ---- Keys ------------------------------------------------------------------------------------

const K = {
  BACK: 8, ENTER: 10, SHIFT: 16, CTRL: 17, ESC: 27, SPACE: 32, LEFT: 37, UP: 38, RIGHT: 39,
  DOWN: 40, D1: 49, D2: 50, D3: 51, A: 65, C: 67, D: 68, Q: 81, S: 83, T: 84, V: 86, W: 87, X: 88, Z: 90,
};

/** The name the autopilot gives a game it starts itself. */
const GAME_NAME = 'autopilot';

// ---- The game's rules, as the autopilot predicts them ----------------------------------------

const isOpen = (v) => v >= 75;
const TICKS_PER_MIN = 300;
const DAY_MIN = 480;

/** Minute of the day and the clock's hour (with the game's fraction) dt ticks from now. */
function clockAt(s, dt) {
  const into = (s.time % TICKS_PER_MIN) + dt;
  const min = s.hours * 60 + s.minutes + Math.floor(into / TICKS_PER_MIN);
  const m = ((min % DAY_MIN) + DAY_MIN) % DAY_MIN;
  const frac = (((s.time + dt) % TICKS_PER_MIN) + TICKS_PER_MIN) % TICKS_PER_MIN;
  return { m, hrs: Math.floor(m / 60) + (m % 60) / 60 + frac / 19000 };
}

/** The temperature the game gives the pod at column x, row y, at hour hrs. */
function tempAt(hrs, x, y) {
  return toInt((800 * Math.sin(0.83 * (hrs - x / 5000) + 4.5) + 400) * (1 - 0.007 * y) - 2 * y);
}

/**
 * Whether row 5 of column x, under open sky, is molten at minute m of the day: each band of 500
 * columns melts at 3:00 plus 6 minutes a band and refreezes two hours later.
 */
function molten(x, m) {
  const k = Math.floor(x / 500);
  return m >= 180 + 6 * k && m < 300 + 6 * k;
}

/** Energy a tick of digging uses at row y and temperature t, idle use included. */
const digUse = (t, y) => (Math.max(0.01, 0.01 - 1.5e-4 * t) + 0.0015) * (1 + 0.03 * y);
/** Energy a tick of flying up uses. */
const flyUse = (s) => 0.0015 + 5e-6 * (1300 + s.weight + s.cargo + s.fuel) + 0.002;
/** Energy a tick of driving uses, with Up held or not. */
const driveUse = (s, up) => (up ? 1e-6 * (1300 + s.weight + s.cargo + s.fuel) + 5e-4
  : 2e-6 * (2000 + s.cargo + s.fuel) + 0.0015);
/** Energy a tick of gliding uses. */
const glideUse = (s) => 0.0015 + 1.5e-5 * (1300 + s.weight + s.cargo + s.fuel) + 0.01;
/** Heating Units kept at the second base. */
const BASE2_HEATERS = 4;
/** Energy a tick of standing still uses, at the worst, with the radiator and heaters running. */
const idleUse = (s) => 0.0015 + s.radf + s.heatf;
/** The engine load of a tick's energy use. */
const load = (use) => Math.round(5500 * use);
/** The radiator's and heaters' running cost per tick at a temperature, without Ice9. */
const extras = (s, t) => (s.ice9 <= 0 && t > 50 ? s.radf : 0) + (t < -10 ? s.heatf : 0);
/** Drill wear for collecting tile v at row y and temperature t. */
function wear(v, y, t) {
  let w = 0;
  if (v === 29) w += Math.max(100, -1.8 * t + 100);
  else if (v === 30) w += Math.max(250, -4.5 * t + 250);
  return w + Math.max(1, (-0.014 * t + 1) * (0.015 * y + 1));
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
const UP = 1;
const FALL = 2;
const DRIVE = 3;
const AIR = 4;
const DIG_DOWN = 5;
const DIG_SIDE = 6;
const BLAST = 7;     // blast open the tile above with dynamite, then fly up into it
const BLAST_TNT = 8; // blast open marble above with TNT, then fly up into it
const HOW_NAME = ['', 'up', 'fall', 'drive', 'air', 'dig down', 'dig side', 'blast', 'tnt'];
const TICKS = [0, 16, 7, 11, 18, 52, 52, 60, 80];

/** What the autopilot counts a save as worth, for a mission's chance of one. */
const SAVE_WORTH = 20000;
/** What a unit of energy is worth to a trip, in dollars: fuel is $2.50 a litre, but a trip's
 * fuel is what limits it. */
const ENERGY_WORTH = 8;
/** Ticks more in hand that a target needs than the trip needs to go on. */
const PICK_SLACK = 400;
// The search must also allow for this bonus when bounding the value of unseen ore.
const MAX_CLUSTER_BONUS = 1.5;
/**
 * The radiator a trip needs to wait deep through the hot middle of the day for the next safe
 * spell: with 400 F the rows below about 80 stay safe from the morning spell to the evening one,
 * with 600 F those below about 60. Each wait checks its own row.
 */
const LATE_RADIATOR = 400;
/**
 * The hottest ground the plans go through, whatever the radiator: above 500 degrees closed-in
 * open tiles fill with magma, which then flows down the tunnels the pod has dug.
 */
const HOT_GROUND = 488;
/**
 * The fuel tank the pod needs before it takes the Mega cooling system, which fits itself when
 * dug: it burns 0.06 of fuel a tick above 50 degrees, six times the 500 F radiator's, and so
 * empties a smaller tank on a long crossing through warm ground.
 */
// With the full tank, climbing diagonally under Mega cooling can require over
// 700 HP. Fit the 1,000 HP engine before collecting it, even with the beam.
const coolingReady = (s) => s.fuelmax >= 6000 && s.engmax >= 1000;

/** The way home is planned to take this much longer than its estimate, and this many ticks more. */
const RET_K = 1.35;
const RET_ADD = 600;

// ---- The expedition to the second base ------------------------------------------------------
//
// Teleporter 1 from column 190 lands at 690 to 740, past the surface lava strip; from column 910
// it lands over the magma lake at 1,410 to 1,460, and from there a second jump at once lands at
// 1,910 to 2,010, never on the hill, whose slopes begin at 2,021. The pod then digs down at
// column 2,017, the nearest to the hill it may, and tunnels east under the hill along row 5 to
// column 2,601, beside the second base. Between safe spells it goes home by Teleporter 2, and
// comes back by Teleporter 2, which drops it at the furthest column it has reached.
const EXP = { hop1: 190, hop2: 910, dig: 2017, hill: 2020, out: 2601, base2: 2603, row: 5 };
/** The upgrade tiers the expedition needs: engine, fuel tank, radiator, hull and drill. */
const EXP_TIERS = { engine: 4, fueltank: 4, radiator: 4, hullx: 5, drillx: 4 };

// ---- The endgame expedition from the second base to the victory (column 4,980) ---------------
//
// From Base 2, collect the Converter, Cannon and Nanobots under the volcanoes. Jump
// the volcanoes, cut along row 5 under Hill 3 and restock just short of 3,990, where
// Base 2 closes. The last Teleporter 2 lands just before that boundary. Save again
// at Base 3 (4,000). The Cannon can cut straight through the Mountain at row 5,
// sealing magma behind the pod. Without it, take the old detour below the obsidian.
const EXP2 = {
  hop1: 2606, hop2: 3084, dig3: 3637, hill3: 3640, stage: 3988, out3: 3997, base3: 4000,
  dig4: 4017, dive: 4090, winX: 4985, row: 5, deepRow: 42,
};
/**
 * The nearest Teleporter 2 landing to the end of the tunnel under Hill 3 that counts as staged.
 * The game records the furthest column only when the view scrolls, and after Teleporter 2 drops
 * the pod at column x the next scroll east comes 7 to 9 columns on: a tunnel finished after such
 * a drop can leave the furthest column at 3,981 for good, since one more scroll would cross
 * column 3,990.
 */
const STAGE_LAND = EXP2.stage - 9;
/** Upgrade tiers needed at Base 2 before starting the endgame expedition (Battery 6 = 6,000 MW). */
const EXP2_TIERS = { engine: 7, radiator: 5, drillx: 5, batx: 6 };
/** Minimum fuel tank capacity (Fuel Tank 7 = 3,000 L or Mega Fuel Tank = 6,000 L). */
const EXP2_FUEL = 3000;
/** Minimum hull capacity (Hull 7 = 1,200 hits or Mega Hull = 2,000 hits). */
const EXP2_HULL = 1200;

/** Ticks the Jet Glider takes for a column of the surface, on a long run. */
const GLIDE_TICKS = 5;
/** The shortest run along the surface the glider is used for, in columns. */
const GLIDE_RUN = 18;

/** Columns either side of the pod that a route search covers. */
const REACH = 560;
const ROWS = 100;

/** The Radiation Bomb's changes: tile kind to [what it becomes, chance], one roll a bomb. */
const RAD_CHAIN = new Map([[0, [3, 0.5]], [1, [18, 0.05]], [4, [15, 0.15]], [5, [14, 0.25]],
  [6, [10, 0.5]], [10, [20, 0.2]], [11, [21, 0.15]], [14, [18, 0.5]], [15, [26, 0.12]],
  [17, [25, 0.15]], [18, [24, 0.3]], [22, [27, 0.22]], [29, [5, 0.4]], [30, [14, 0.3]],
  [31, [29, 0.5]]]);
/** Radiation Bombs bought for one site, and the fewest worth setting off at one. */
const RAD_BOMBS = 8;
const RAD_MIN = 4;
/**
 * The tiles a Radiation Bomb reaches, as offsets from the pod's tile: those whose top-left corner
 * lies within 360 pixels of the pod's screen point, 30 pixels right of and 40 below that corner,
 * on a screen with the pod 7 columns from its left and 4 rows from its top.
 */
const RAD_DISC = [];
for (let di = -7; di <= 8; di++) {
  for (let dj = -4; dj <= 7; dj++) {
    if (Math.round(Math.hypot(50 * di - 30, 50 * dj - 40)) <= 360) RAD_DISC.push([di, dj]);
  }
}

// ---- What to buy ------------------------------------------------------------------------------

// Upgrade columns of the shop's grid.
const TIER = ['engine', 'fueltank', 'cargobay', 'radiator', 'hullx', 'biox', 'drillx', 'batx'];
const E = 0; const F = 1; const C = 2; const R = 3; const H = 4; const B = 5; const D = 6; const X = 7;

/** Dollars a tick below which the trips from the second base count as no longer paying. */
const POOR_INCOME = 0.6;

/** Upgrades in the order they are bought, as [column, tier 1 to 7]. */
const UPGRADE_PLAN = [
  [E, 2], [F, 2], [X, 2], [H, 2], [B, 2], [C, 2], [D, 2], [R, 2], [E, 3], [F, 3], [X, 3], [H, 3],
  [C, 3], [R, 3], [B, 3], [H, 4], [D, 3], [E, 4], [F, 4], [H, 5], [C, 4], [R, 4], [X, 4], [B, 4],
  [D, 4], [E, 5], [C, 5],
  [F, 5], [H, 6], [B, 5], [R, 5], [F, 6], [E, 6], [X, 5], [H, 7], [D, 5], [B, 6], [C, 6],
  [D, 6], [X, 6], [E, 7], [F, 7], [C, 7], [B, 7], [R, 6], [R, 7],
];

// Reach warm, deep ground before spending on cargo space or a bigger battery. A full load
// of cesium weighs just 400 lb at 500 Rx, well within the first cargo upgrade.
const FIRST_UPGRADES = [
  [E, 2], [F, 2], [B, 2], [C, 2], [R, 2], [E, 3], [F, 3], [D, 2],
  [R, 3], [B, 3], [E, 4], [F, 4], [H, 5], [B, 4], [D, 3],
  [H, 6], [R, 5], [F, 5], [D, 4],
];

const SECOND_UPGRADES = [
  [E, 4], [F, 5], [R, 5], [H, 6], [D, 4], [X, 4], [B, 5], [F, 6],
  [B, 6], [E, 6], [D, 5], [H, 7], [X, 6], [E, 7], [F, 7], [D, 6],
];

// ---- The autopilot -----------------------------------------------------------------------------

export function createAutopilot() {
  return new Autopilot();
}

class Autopilot {
  constructor() {
    this.on = false;
    this.held = new Set();
    this.status = 'Off';
    this.tickNo = 0;
    // The game it plays: its name and level, whether it has saved it, for reloading after a loss.
    this.game = null;
    // The expedition to the second base, once it is under way; kept across visits.
    this.exp = null;
    // The endgame expedition from the second base to column 4,980; kept across visits.
    this.exp2 = null;
    this.savedBase3 = false;
    // Whether the trips from the second base reach east past column 2,999; kept across visits.
    this.b2East = false;
    this.hadConverter = false;
    this.hadBat6Conv = false;
    // Departure minutes whose trip found nothing to dig, until the next purchase.
    this.badDepart = new Map();
    this.moveOut = { how: 0, ticks: 0, real: 0, e: 0 };
    this.bufs = {};
    this.stats = { deaths: {}, reloads: 0, saves: 0, newGames: 0, trips: 0, plans: 0, offRoute: 0,
      digFail: 0, engine: 0, stuck: 0, done: 0 };
    this.reset();
  }

  /** Forgets every plan, as when switched on or when the game changes under it. */
  reset() {
    this.path = null;
    this.at = 0;
    this.goal = '';
    this.glideEnd = undefined;
    this.radSites = null;
    this.digWait = 0;
    this.avoid = new Map();
    this.wait = 0;
    this.visit = null;
    this.screen = '';
    this.tripEnd = Infinity;
    this.trip = null;
    this.startStep = 0;
    this.lastPos = -1;
    this.quaking = false;
    this.still = 0;
    this.beamHeld = false;
    this.beamKey = 0;
    this.charging = false;
  }

  setOn(s, on) {
    if (on === this.on) return;
    this.releaseAll(s);
    this.on = on;
    this.reset();
    this.status = on ? 'On' : 'Off';
  }

  /** True while the autopilot is playing, when the player's keys are not passed to the game. */
  driving(s) {
    return this.on && (!s.startpage || this.game !== null);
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

  keys(s, { up = false, left = false, right = false } = {}) {
    if (!left) this.hold(s, K.LEFT, false);
    if (!right) this.hold(s, K.RIGHT, false);
    if (!up) this.hold(s, K.UP, false);
    this.hold(s, K.LEFT, left);
    this.hold(s, K.RIGHT, right);
    this.hold(s, K.UP, up);
    // Volcanic ash lets go of the arrows now and then: held keys are pressed again.
    if (up && !s.up_key) keyDown(s, K.UP);
    if (left && !s.left_key) keyDown(s, K.LEFT);
    if (right && !s.right_key) keyDown(s, K.RIGHT);
  }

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
    const screen = s.startpage ? 'start' : s.menu ? 'base' : 'play';
    if (screen !== this.screen) {
      // The player may switch Autopilot on in a shop. Record the game
      // before the first purchase or save as well as on a field start.
      if (screen !== 'start' && !this.game) {
        this.game = { name: s.inputstr, level: s.level, saved: false, shun: new Set() };
      }
      this.releaseAll(s);
      this.path = null;
      if (screen === 'base') {
        this.visit = { step: 'update', n: 0 };
        if (this.exp) this.exp.prospectUntil = 0;
      }
      if (screen === 'base' && s.baseidx === 1 && this.exp && !this.exp.done) {
        // The second base: the expedition is over, and the arrival is saved.
        this.exp = { active: false, done: true, wantSave: true };
      }
      if (screen === 'base' && s.baseidx === 2) {
        // The abandoned base: save if possible, then continue into the mountain.
        if (!this.exp2) this.exp2 = { active: true, go: true, finalPush: true, fails: 0 };
        this.exp2.active = true;
        this.exp2.go = true;
        this.exp2.finalPush = true;
      }
      if (screen === 'play') {
        this.tripEnd = Infinity;
        this.late = null;
      }
      if (screen === 'play' && this.screen === 'base') this.startTrip(s);
      if (screen === 'start' && this.screen === 'play') this.lost(s);
      this.screen = screen;
      this.wait = 0;
    }
    if (this.wait > 0) {
      this.wait--;
      return;
    }
    if (screen === 'start') this.startPage(s);
    else if (s.status) {
      this.releaseAll(s);
      this.status = 'Paused while the inventory is open';
    } else if (screen === 'base') this.base(s);
    else this.play(s);
  }

  /** The game ended in a loss: noted, so the start page loads the last save. */
  lost(s) {
    const why = this.lastMsg || 'unknown';
    // For the test counts: money and upgrades given up since the last save.
    this.stats.lostWorth = (this.stats.lostWorth ?? 0)
      + Math.max(0, (this.lastWorth ?? 0) - (this.game?.savedWorth ?? 0));
    this.stats.deaths[why] = (this.stats.deaths[why] ?? 0) + 1;
    this.lastMsg = '';
    // Loaded again, the game would go the same way: the tile it was going for is left alone
    // from then on, in this game.
    if (this.game && this.lastNext && !this.exp?.active) {
      this.game.shun.add(this.lastNext.y * 5000 + this.lastNext.x);
    }
    // The departure that led to the loss is not used for the next five visits: a loaded game
    // would go the same way.
    if (this.depart !== undefined && !this.exp?.active) {
      for (let k = -10; k <= 10; k++) this.badDepart.set((this.depart + k + DAY_MIN) % DAY_MIN, 5);
    }
    // The save predates this tunnel haul. Forget its destination and deadline.
    if (this.exp) this.exp.prospectUntil = 0;
    // Three losses on the expedition: back to mining for a while.
    if (this.exp?.active && ++this.exp.fails >= 3) this.expAbort(s, 'lost three times');
    if (this.exp2) {
      this.exp2.lastAirlockX = undefined;
      this.exp2.drillSeal = null;
      this.exp2.backupToX = undefined;
      this.exp2.dropUntilX = undefined;
      this.exp2.recharging = false;
    }
    // The game is reset before the start page shows: the base and the furthest column are the
    // ones noted while the loss was showing. A loss on the way out from the second base sends
    // the loaded game back to mining until the next visit to the base chooses a departure again:
    // a loaded game starts at the departure time saved, which may not suit the endgame.
    const base = this.lossBase ?? s.baseidx;
    const xmax = this.lossXmax ?? s.xmax;
    this.lossBase = undefined;
    this.lossXmax = undefined;
    // Keep the number of attempts across reloads, but discard the old
    // route and its forecast. See sealGap and crossingBudget.
    if (this.exp2?.active && base === 2) {
      if (this.game) this.game.mtnLosses = (this.game.mtnLosses ?? 0) + 1;
      this.exp2.forecastKey = undefined;
      this.exp2.nanoHeal = false;
      this.exp2.droppingToY = 0;
      this.exp2.dropAtX = undefined;
      this.exp2.laserHits = 0;
      this.exp2.gapBlasts = 0;
    }
    if (this.exp2?.active && base === 1) {
      this.exp2.go = false;
      if (xmax < 3500 && ++this.exp2.fails >= 4) this.exp2 = { active: false, restUntil: this.tickNo + 100000 };
    }
  }

  // ---- the start page ----------------------------------------------------------------------------

  /**
   * After a loss the autopilot loads the game's last save, or, with none yet, starts the game
   * again; otherwise it waits for the player to start one. Each key is one tick.
   */
  startPage(s) {
    if (s.storeBusy) return;
    if (this.game === null) {
      this.status = 'Waiting for a game';
      return;
    }
    if (s.pop_up) {
      // "File not found": the save is gone, so the game starts again.
      this.tap(s, K.ENTER);
      this.game.saved = false;
      return;
    }
    const row = this.game.saved ? 1 : 0;
    if (s.sely !== row) {
      this.tap(s, s.sely < row ? K.DOWN : K.UP);
      return;
    }
    if (!this.game.saved && s.level !== this.game.level) {
      // The level row is 3: moved to, stepped, and back.
      this.levelFix = true;
    }
    if (this.levelFix) {
      if (s.level === this.game.level) {
        this.levelFix = false;
      } else if (s.sely !== 3) {
        this.tap(s, K.DOWN);
        return;
      } else {
        this.tap(s, K.RIGHT);
        return;
      }
    }
    if (s.inputstr !== this.game.name) {
      if (!this.game.name.startsWith(s.inputstr)) this.tap(s, K.BACK);
      else this.tap(s, this.game.name.toUpperCase().charCodeAt(s.inputstr.length));
      return;
    }
    if (row === 1) this.stats.reloads++;
    else this.stats.newGames++;
    this.status = row === 1 ? 'Loading the last save' : 'Starting the game again';
    this.tap(s, K.ENTER);
    this.wait = 2;
  }

  // ---- play ------------------------------------------------------------------------------------

  play(s) {
    if (!s.msg) this.lastWorth = this.worthNow(s);
    if (s.msg) {
      this.releaseAll(s);
      this.lastMsg = s.msgstr;
      this.lossBase = s.baseidx;
      this.lossXmax = s.xmax;
      this.status = `Lost: ${s.msgstr}`;
      return;
    }
    if (s.trans) {
      this.releaseAll(s);
      if (s.trans_cur === 16) {
        this.status = 'Won! Close the transmission and enter the last base';
        return;
      }
      this.status = 'Reading a transmission';
      if (++this.transWait > 40) {
        this.transWait = 0;
        this.tap(s, K.ESC);
      }
      return;
    }
    this.transWait = 0;
    if (this.trip && s.iposy > this.trip.deepest) this.trip.deepest = s.iposy;
    if (this.exp?.active && this.exp.go && s.baseidx === 0 && s.entrytimr === 0) {
      this.expedition(s);
      return;
    }
    if ((s.baseidx === 2 || (this.exp2?.active && this.exp2.go && s.baseidx === 1)) && s.entrytimr === 0) {
      this.endgame(s);
      return;
    }
    if (s.entrytimr > 0 || s.teltimr > 0) {
      this.releaseAll(s);
      return;
    }
    // A shield can be raised even mid-dig, when the pod cannot dodge or repair.
    // Hold it for a rock about to hit a hull that cannot take another one.
    if (!s.shieldx && s.shield > 0 && s.hullmax - s.hull <= 160 && s.fuel + s.battery > 12) {
      if (s.iposy <= 4 && s.lightningtimr && Math.abs(s.digx - s.lightningx) <= 62
          && !(s.echarger && (s.mode === 3 || s.mode === 5 || s.flame))) this.tap(s, K.V);
      else this.shieldRocks(s);
    }
    // A long fall is braked with a tap of Up before it gets fast enough to hurt.
    if (s.mode === 5 && s.fallspd > 7.9 && !this.held.has(K.UP)) this.tap(s, K.UP);
    if (s.mode === 2 || s.mode === 4) {
      // Digging: wait for the dig to end.
      this.digWait = 0;
      return;
    }
    if (s.rain && s.baseidx === 0 && this.trip && this.rideOutRain(s)) return;
    // At the second base, a hull repair kit when the hull has no more than one earthquake rock
    // left, or two while an earthquake drops rocks, and a Shield on the open surface where
    // meteors fall (east of column 3,000 once it has been crossed, and east of 1,500 once 3,500
    // has) when a meteor's 300 damage would leave the hull fewer than 50 hits: a hit costs about
    // $6,000 to mend and a Shield $10,000.
    if (s.baseidx === 1 && s.hullfix > 0 && s.hull >= 250
        && s.hullmax - s.hull < (s.earthq && s.rockfall && s.eqtimr < 150 ? 170 : 90)) this.tap(s, K.A);
    if (s.baseidx === 1 && ((s.xmax > 3000 && s.iposx > 3000) || (s.xmax > 3500 && s.iposx > 1500))
        && s.iposy <= 4 && Math.abs(s.iposx - BASEX[1]) > 4 && s.hullmax - s.hull < 350
        && !s.shieldx && s.shield > 0) this.tap(s, K.V);
    if (this.danger(s)) return;
    if (s.baseidx === 1 && !s.shieldx && s.shield > 0
        && s.mapmode[s.iposx][s.iposy] === MAGMA) this.tap(s, K.V);
    if (this.glideEnd !== undefined && this.path && s.flame) {
      this.glideStep(s);
      return;
    }
    if (this.dodge(s)) return;
    this.dodging = false;
    if (this.radFire(s)) return;
    this.transmit(s);
    if (this.beam(s)) return;
    // A quake can close the return shaft even if the next dig is still
    // clear. Recheck the route before spending the remaining drill.
    if (s.baseidx === 0 && s.earthq && !this.quaking) this.path = null;
    this.quaking = s.earthq;
    // Rain starting or stopping changes the best way, along the surface above all: planned again.
    if (s.rain !== this.lastRain) {
      this.lastRain = s.rain;
      this.path = null;
    }
    // Stuck: the pod has not moved off its tile for a long time.
    const here = s.iposy * 5000 + s.iposx;
    if (here === this.lastPos) this.still++;
    else {
      this.still = 0;
      this.lastPos = here;
    }
    if (this.still > 400) {
      this.stats.stuck++;
      this.still = 0;
      this.path = null;
      if (this.lastNext) this.avoid.set(this.lastNext.y * 5000 + this.lastNext.x, this.tickNo + 3000);
    }
    if (!this.path || this.at >= this.path.length) this.plan(s);
    if (this.path) this.follow(s);
    else this.keys(s);
  }

  /**
   * Teleporter 2 home from underground, on a trip from the second base, if it has one and the
   * base still stands; returns true if it was used.
   */
  bail(s, why) {
    if (s.baseidx !== 1 || s.tel2 <= 0 || s.iposy <= 4 || !s.baseok[1] || s.teltimr > 0 || s.digtimr !== 0) {
      return false;
    }
    this.releaseAll(s);
    this.tap(s, K.W);
    if (s.teltimr === 0) return false;
    this.path = null;
    this.status = `Teleporter 2 home: ${why}`;
    this.stats.bails = (this.stats.bails ?? 0) + 1;
    if (this.trip) this.trip.why = `teleported: ${why}`;
    return true;
  }

  /**
   * About to be lost underground: the frost nearly at its limit, the heat nearly at the
   * radiator's, the fuel nearly gone, the radiation countdown running, or magma flowed onto its
   * tile, which burns 10 of the hull a tick. It leaves by Teleporter 2 if it has one; returns
   * true if it did.
   */
  danger(s) {
    if (s.baseidx !== 1 || s.tel2 <= 0 || s.iposy <= 4) return false;
    if (s.greentimr > 0) return this.bail(s, 'radiation');
    if (s.mapmode[s.iposx][s.iposy] === MAGMA && !s.shieldx) return this.bail(s, 'magma');
    if (s.frostlevel >= 225 && s.temp < s.tempmin) return this.bail(s, 'freezing');
    if (s.temp >= s.tempmax - 4) return this.bail(s, 'overheating');
    if (s.fuel + s.battery < 15) return this.bail(s, 'out of fuel');
    return false;
  }

  // Teleporter 2 targets the first empty tile below the furthest column.
  // Jump past the lava pool only when it would actually reach the far side.
  shortcutRow(s) {
    if (s.xmax < BASEX[1] + 80 || s.xmax >= 3000) return -1;
    for (let y = 5; y < ROWS; y++) if (s.map[s.xmax][y] === SPACE) return y;
    return -1;
  }

  tryShortcut(s) {
    if (s.baseidx !== 1 || s.tel2 < 2 || !this.trip || this.trip.dug || this.trip.jumped
        || s.iposy !== 4) return false;
    const x = s.xmax;
    const y = this.shortcutRow(s);
    if (y < 0 || this.isLava(x, y) || !this.safeAt(s, x, y, 100) || !this.safeAt(s, x, y, 1000)) return false;
    this.releaseAll(s);
    this.tap(s, K.W);
    this.trip.jumped = true;
    this.status = 'Teleporting to the far shaft';
    return true;
  }

  // At Base 1, a single cesium contract can ask for 24 pieces (600 radiation).
  // At Base 2, free up 1,000 points for the next crystal while still in the pocket.
  // The transmitter takes 500 lb at a time, cheapest minerals first, at list price.
  transmit(s) {
    if (!s.mtrans || !s.baseok[s.baseidx] || this.goal?.startsWith('Going home')) return;
    if (this.exp?.prospectUntil) {
      if (s.rx + 200 < s.biomax || s.fuel + s.battery <= 90) return;
    } else if (s.baseidx === 0) {
      if (!this.onMission(s) || s.mission.bonus < 30000 || s.fuel + s.battery < 100
          || (s.rx + 50 < s.biomax && s.cargo + 60 < s.cargomax)) return;
    } else if (s.baseidx !== 1 || s.rx + 1000 <= s.biomax || s.biomax < 2000 || s.fuel + s.battery <= 250) return;
    const cash = s.money;
    this.tap(s, K.T);
    if (this.trip && s.money > cash) this.trip.transmitted = true;
    this.path = null;
  }

  /** After the obsidian, allow six energy per column for the laser and
   * travel, plus 2,500 for Ice Bombs and delays. Stop pulling lava rock
   * once we have that much, especially with a Shield ticking down. */
  canSkipCharge(s) {
    return s.iposx >= 4300 && s.fuel + s.battery > 2500 + 6 * (EXP2.winX - s.iposx);
  }

  /**
   * The tractor beam: standing, it pulls in a valuable neighbouring tile (or a Mega part) without
   * drill wear, earthquakes, rockfall or opening the tile (safe beside magma), and with the Lava
   * Energy Converter charges the battery from an adjacent lava rock. Returns true if it acted.
   */
  beam(s) {
    if (this.beamHeld) {
      this.hold(s, K.CTRL, false);
      if (this.beamKey) this.hold(s, this.beamKey, false);
      this.beamHeld = false;
      this.beamKey = 0;
      if (this.charging) return true;
      // Replan if our path's next tile was the one we just pulled, or cargo is now full.
      const next = this.path?.[this.at];
      if (!next || (next.x === this.beamTarget?.x && next.y === this.beamTarget?.y)
          || s.cargo >= s.cargomax - 5) {
        this.path = null;
      }
      return true;
    }
    if (this.charging && s.tr) {
      this.keys(s);
      this.still = 0;
      return true;
    }
    const wasCharging = this.charging;
    this.charging = false;
    if (s.tractor !== 1 || s.tr || s.mode !== 1 || s.digtimr !== 0 || s.flame) return false;
    const x = s.iposx;
    const y = s.iposy;
    const m = s.map;
    if (y < 5 || isOpen(m[x][y + 1])) return false;
    let homeE = 0;
    if (this.home && this.win && x >= this.win.x0 && x <= this.win.x1) {
      const h = this.home.dist[this.idx(x, y)];
      if (h < Infinity) homeE = 1.35 * this.home.energy[this.idx(x, y)] + idleUse(s) * h;
      else if (!s.tel2) homeE = this.trip?.returnEnergy ?? Infinity;
    }
    // Infinite battery charging from an adjacent lava rock when the Lava Energy Converter is fitted.
    const inMountain = this.exp2?.active && s.cannon;
    if (inMountain && !this.exp2.recharging && this.canSkipCharge(s)) return false;
    const batGoal = inMountain ? s.batmax - 85
      : (s.baseidx === 1 ? s.batmax - 100 : Math.min(s.batmax - 100, 1500));
    // Keep the battery full through the obsidian, where no lava rocks spawn.
    const batLow = inMountain ? (this.exp2?.recharging ? batGoal : s.batmax - 250) : Math.min(batGoal - 300, 500);
    if (s.converter && (wasCharging ? s.battery < batGoal : s.battery < batLow) && s.fuel + s.battery >= 30
        && s.temp < s.tempmax - 110 && s.mapmode[x][y] !== MAGMA) {
      const dirs = [[1, 0, K.RIGHT], [-1, 0, K.LEFT], [0, 1, K.DOWN], [0, -1, K.UP]];
      for (const [dx, dy, code] of dirs) {
        const tx = x + dx;
        const ty = y + dy;
        if (tx < 0 || tx > 4999 || ty < 5 || ty >= ROWS || m[tx][ty] !== 31) continue;
        this.keys(s);
        this.hold(s, K.CTRL, true);
        this.hold(s, code, true);
        this.beamHeld = true;
        this.beamKey = code;
        this.charging = true;
        this.still = 0;
        this.status = 'Charging the battery from lava rock';
        return true;
      }
    }
    if (s.fuel + s.battery < 30 + homeE + 20) return false;
    const goingHome = this.goal.startsWith('Going home');
    const next = this.path?.[this.at];
    const finalStep = next && this.at === this.path.length - 1;
    const dirs = [[1, 0, K.RIGHT], [0, -1, K.UP], [-1, 0, K.LEFT], [0, 1, K.DOWN]];
    for (const [dx, dy, code] of dirs) {
      const tx = x + dx;
      const ty = y + dy;
      if (tx < 0 || tx > 4999 || ty < 5 || ty >= ROWS) continue;
      const v = m[tx][ty];
      if (!this.beamTileOk(s, tx, ty, v)) continue;
      // On the way home, snatch only Mega parts.
      if (goingHome && !(v >= 42 && v <= 46)) continue;
      // Do not beam an intermediate tile we have to dig through anyway, unless it is a Mega part.
      if (next && !finalStep && next.x === tx && next.y === ty && !(v >= 42 && v <= 46)) continue;
      this.keys(s);
      this.hold(s, K.CTRL, true);
      this.hold(s, code, true);
      this.beamHeld = true;
      this.beamKey = code;
      this.beamTarget = { x: tx, y: ty };
      this.stats.beams = (this.stats.beams ?? 0) + 1;
      this.status = `Tractor beam: ${this.tileName(v)} at ${this.where(tx, ty)}`;
      return true;
    }
    return false;
  }

  /** Whether tile (x, y) of value v is worth pulling in with the tractor beam. */
  beamTileOk(s, x, y, v) {
    if (v >= 42 && v <= 46) return v !== 46 || coolingReady(s);
    if ((v >= 1 && v <= 27) || v === 34) {
      if (v === 27 && s.minerals[27] >= 1) return false;
      const mw = this.missionWorth(s, v);
      if (mw > 0) return s.rx + getRx(v) <= s.biomax || getWeight(v) + s.cargo > s.cargomax;
      if (getWeight(v) + s.cargo > s.cargomax) return false;
      if (s.rx + getRx(v) > s.biomax) return false;
      return this.worth(s, v, x) >= 2000;
    }
    return false;
  }

  canSeekMission(s) {
    return s.baseidx === 0 && s.xmax >= 200 && s.xmax < 400 && s.biomax >= 500
      && s.hullmax >= 250 && s.drillmax >= 500 && s.fuelmax >= 1000;
  }

  startTrip(s) {
    this.stats.trips++;
    this.tripEnd = Infinity;
    this.late = null;
    this.trip = { money: s.money, start: s.time, depart: this.depart, why: '', deepest: 0, hull0: s.hull,
      drill0: s.drill, fuelmax0: s.fuelmax, hullmax0: s.hullmax, tempmax0: s.tempmax };
    this.noWay = undefined;
    this.radAt = null;
  }

  // ---- temperature ----

  /**
   * The day ahead, in steps of 300 ticks from now: when the surface at the base is safe, and the
   * current and next safe spells there, as absolute ticks. The pod's rows are worked out as needed.
   */
  timeline(s) {
    const n = (DAY_MIN * TICKS_PER_MIN) / 300 + 1;
    const lim = this.limits(s);
    const bx = BASEX[s.baseidx] + 1;
    const surf = new Uint8Array(n);
    for (let k = 0; k < n; k++) surf[k] = this.safeAt(s, bx, 4, k * 300, lim) ? 1 : 0;
    let k = 0;
    let cur = null;
    // A spell that begins within the next step counts as the current one: the departure time
    // was chosen by the minute, and may fall a little before the spell by the tick.
    if (surf[0] || surf[1]) {
      k = surf[0] ? 0 : 1;
      while (k < n && surf[k]) k++;
      cur = { from: s.time, to: s.time + k * 300 };
    }
    while (k < n && !surf[k]) k++;
    let nxt = null;
    if (k < n) {
      const a = k;
      while (k < n && surf[k]) k++;
      nxt = { from: s.time + a * 300, to: s.time + k * 300 };
    }
    this.tl = { n, cur, nxt, rows: new Map(), x: s.iposx };
    this.tripEnd = cur ? cur.to : s.time;
    if (this.late) {
      // The spell awaited: once it has begun, the way home starts.
      if (cur && Math.abs(cur.to - this.late.to) <= 600) this.late.leave = Math.min(this.late.leave, s.time);
      else if (!nxt || Math.abs(nxt.to - this.late.to) > 600) this.late = null;
    }
  }

  /** For row y: the step from which the row is next unsafe to wait in, for each step. */
  rowNext(s, y) {
    let r = this.tl.rows.get(y);
    if (r) return r;
    const { n, x } = this.tl;
    // Waiting allows no frost: the limits are the radiator's and the frost limit itself.
    const lim = { hi: Math.min(s.tempmax - 12, HOT_GROUND), lo: s.tempmin };
    r = new Int16Array(n + 1);
    r[n] = n;
    for (let k = n - 1; k >= 0; k--) r[k] = this.safeAt(s, x, y, k * 300, lim) ? r[k + 1] : k;
    this.tl.rows.set(y, r);
    return r;
  }

  /** Whether the pod may wait at row y from dt0 to dt1 ticks from now. */
  waitOk(s, y, dt0, dt1) {
    const r = this.rowNext(s, y);
    const k0 = Math.max(0, Math.floor(dt0 / 300));
    const k1 = Math.min(this.tl.n - 1, Math.ceil(dt1 / 300));
    return r[k0] > k1;
  }

  /**
   * The shallowest row at or below y in column x that the pod could dig down to and wait in,
   * from dt0 ticks from now until dt1: every row on the way safe as it passes, at 60 ticks a
   * row, and no rock or hazard in the way. Returns { y, ticks, e } or null.
   */
  waitBelow(s, x, y, dt0, dt1) {
    const m = s.map;
    for (let wy = y; wy < ROWS - 1; wy++) {
      const d = dt0 + (wy - y) * 60;
      if (wy > y) {
        const v = m[x][wy];
        if (!isOpen(v) && (v === 28 || v === 29 || v === 30 || v === 31 || v === 33 || (v >= 70 && v <= 74))) {
          return null;
        }
        if (s.mapmode[x][wy] === MAGMA || this.isLava(x, wy) || !this.safeAt(s, x, wy, d)) return null;
        // The dig itself as the route search would take it: the engine, the drill and the hull.
        if (!isOpen(v) && this.digCost(s, x, wy, true, tempAt(clockAt(s, d).hrs, x, wy)) === Infinity) return null;
      }
      if (this.waitOk(s, wy, d, dt1)) {
        return { y: wy, ticks: (wy - y) * 60, e: (wy - y) * TICKS[DIG_DOWN] * digUse(0, wy) };
      }
    }
    return null;
  }

  /** Set a conservative search radius for the first profitable strata. */
  firstMineEnd(s) {
    return s.fuelmax < 100 ? 95 : s.fuelmax < 200 ? 195
      : !s.echarger && s.hullmax < 600 && s.xmax <= 300 && !this.emptyTrips ? 298
      : s.xmax < 400 && s.drillmax < 1000 ? 398 : 529;
  }

  /** A routine haul must fit one safe spell. The next departure can be set at
   * the base for free. Wait underground only if the route home turns unsafe. */
  returnOk(s, du, h) {
    return !this.late && s.time + du + RET_K * h + RET_ADD + PICK_SLACK < this.tripEnd;
  }

  /** Energy spent waiting underground for a safe return or tunnel crossing. */
  waitEnergy(s, y, dt0, dt1) {
    let e = 0;
    for (let dt = Math.max(0, dt0); dt < dt1; dt += 300) {
      const tt = tempAt(clockAt(s, dt).hrs, s.iposx, y);
      e += Math.min(300, dt1 - dt) * (0.0015 + extras(s, tt));
    }
    return e;
  }

  clockText(s, tick) {
    const { m } = clockAt(s, tick - s.time);
    return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  }

  /** The highest and lowest temperatures the plans allow. */
  limits(s) {
    // Frost builds below the frost limit: rows that are worked stay above it, and only the
    // surface rows, passed on the way in and out, may be colder: 60 degrees without Heating
    // Units, none with them. Frost grows by a twentieth of the whole cold, not of the cold below
    // the limit, so below a heater's limit of −225 a long glide would freeze the pod.
    return { hi: Math.min(s.tempmax - 12, HOT_GROUND), lo: s.tempmin + 10,
      loTransit: s.tempmin - (s.heater > 0 ? 0 : s.baseidx === 0 && s.xmax > 300 ? 22 : 60) };
  }

  /** Whether the pod may be at column x, row y dt ticks from now. */
  safeAt(s, x, y, dt, lim = this.limits(s)) {
    const into = (s.time % TICKS_PER_MIN) + dt;
    const min = s.hours * 60 + s.minutes + Math.floor(into / TICKS_PER_MIN);
    const m = ((min % DAY_MIN) + DAY_MIN) % DAY_MIN;
    const frac = (((s.time + dt) % TICKS_PER_MIN) + TICKS_PER_MIN) % TICKS_PER_MIN;
    const hrs = ((m / 60) | 0) + (m % 60) / 60 + frac / 19000;
    let t = tempAt(hrs, x, y);
    if (this.hotMap && this.win) {
      const i = x - this.win.x0;
      if (i >= 0 && i < this.win.w && y >= 0 && y < ROWS && this.hotMap[y * this.win.w + i] === 1) t += 100;
    }
    if (t > lim.hi || t < (y <= 5 && lim.loTransit !== undefined ? lim.loTransit : lim.lo)) return false;
    if (y >= 4 && y <= 6 && s.map[x][4] === SPACE && molten(x, m)) return false;
    return true;
  }

  /**
   * Ticks from now until the surface at column x is no longer safe, searched up to a day ahead:
   * the trip must be back by then.
   */
  windowEnd(s, x) {
    const lim = this.limits(s);
    for (let dt = 0; dt < DAY_MIN * TICKS_PER_MIN; dt += 100) {
      if (!this.safeAt(s, x, 4, dt, lim)) return s.time + dt;
    }
    return Infinity;
  }

  // ---- planning ----

  /** Reuses a typed array of at least n entries to avoid per-plan allocations. */
  buf(name, Ctor, n) {
    let a = this.bufs[name];
    if (!a || a.length < n) {
      a = new Ctor(n);
      this.bufs[name] = a;
    }
    return a;
  }

  /**
   * Plans the next part of the trip: the best tile to dig for its worth against the time it
   * takes, if the trip can still reach it and get home in time, or else the way home.
   */
  plan(s) {
    this.stats.plans++;
    // With the converter a cold spell can last for more than 70,000 ticks.
    // Stop gathering spare cash once the kit and any missing upgrades are paid for.
    if (s.baseidx === 1 && s.tel2 && s.iposy > 4 && this.trip?.dug && s.batx >= 6) {
      const funds = s.money + getMineralProfit(s);
      if (funds - this.trip.money >= 400000 && funds >= this.launchBudget(s) + GADGETPRICE[1]
          && this.bail(s, 'expedition funded')) return;
    }
    // The window always takes in the base, for the way home.
    const bx = BASEX[s.baseidx];
    // At the second base, cover all of columns 2,000 to 2,999 (where the Mega parts lie) without
    // crossing column 3,000 during mining: past 3,000 meteors start and missions ask for dark
    // matter and deep crystals that do not lie around this base. Once column 3,000 has been
    // crossed, or three trips in a row have found nothing, reach east as far as column 3,599
    // instead: the crystals those missions want lie there, and by then the ground left under and
    // west of the lava pool is often walled off, by the pool and by the pod's own shafts, since a
    // pod digs sideways only standing on ground.
    const reach = s.baseidx === 1 ? 605 : REACH;
    let x0 = Math.max(0, Math.min(bx, s.iposx - reach));
    let x1 = Math.min(4999, Math.max(bx + 3, s.iposx + reach));
    if (s.baseidx === 0 && !this.emptyTrips) {
      // Stay in the silver and cesium fields. Crossing 300 brings rain, and crossing
      // 400 replaces the single-mineral missions with much longer shopping lists.
      x1 = Math.min(x1, Math.max(this.firstMineEnd(s), s.iposx + 1));
    }
    if (s.baseidx === 1) {
      if (s.xmax >= 3000 || (this.emptyTrips ?? 0) >= 3) this.b2East = true;
      x0 = this.b2East ? Math.max(x0, 2000) : Math.min(x0, 2000);
      x1 = Math.min(x1, this.b2East ? 3599 : 2999);
    }
    this.win = { x0, x1, w: x1 - x0 + 1 };
    this.prepare(s);
    this.timeline(s);
    const here = this.idx(s.iposx, s.iposy);
    // The flood forecast reaches through every open shaft. Actual magma spreads
    // only near the screen. After an earthquake opens a distant leak the current
    // tile can still be dry, but every route to it is already marked impassable.
    if (s.baseidx === 1 && s.iposy > 4 && this.lava[here]) {
      if (this.bail(s, 'flooded shaft')) return;
      if ((s.shield > 0 || s.shieldx) && s.mapmode[s.iposx][s.iposy] !== MAGMA) {
        // Retreat immediately through dry tiles. Save the shield for first contact.
        for (let x = x0; x <= x1; x++) {
          for (let y = 5; y < ROWS; y++) this.lava[this.idx(x, y)] = +(s.mapmode[x][y] === MAGMA);
        }
        this.home = this.homeField(s);
        this.goHome(s, this.home, here, 'escaping a flood');
        return;
      }
    }
    // Use existing tunnels and the route we are about to dig. Only search for a way to
    // drill or blast out if the shaft has actually closed behind us.
    let home = this.homeField(s, true);
    if (!Number.isFinite(home.dist[here])) {
      home = this.homeField(s);
      if (s.baseidx === 0 && !s.tel2 && Number.isFinite(home.dist[here])) {
        home.drill = this.homeDrill(s, home, here);
      }
    }
    this.home = home;
    this.path = null;
    const why = this.homeReason(s, home, here);
    if (why) {
      this.goHome(s, home, here, why);
      return;
    }
    // A move to warmer ground, planned while checking the frost.
    if (this.path) return;
    const left = (this.late ? this.late.leave : this.tripEnd) - s.time;
    // With Radiation Bombs in hand on a trip from the second base, the best places to set them
    // off are targets too.
    this.radSites = s.baseidx === 1 && s.radb >= RAD_MIN && !this.late
      ? this.radSitesIn(s, 2000, this.b2East ? 3599 : 2999) : null;
    let fwd = this.search(s, s.iposx, s.iposy, home, left);
    if (this.missionFails(s)) {
      // The mission ends at the next base, finished or not: with too few of a wanted mineral in
      // reach, its pieces are worth no more than their price.
      this.missionOff = s.mission;
      fwd = this.search(s, s.iposx, s.iposy, home, left);
    }
    if (fwd.best < 0 && this.tryShortcut(s)) return;
    // A row of open shafts can cut off the remaining deposits. The
    // pod can't start a sideways dig in midair. As a last resort, blast up
    // through the ceiling and fly through the side of the opening.
    if (fwd.best < 0 && s.baseidx === 1 && !this.late && s.dyn >= 2 && this.trip && !this.trip.dug) {
      this.openMine = true;
      try {
        fwd = this.search(s, s.iposx, s.iposy, home, left);
        fwd.blasting = true;
      } finally {
        this.openMine = false;
      }
    }
    if (fwd.best < 0 && this.trip && !this.trip.dug && !this.trip.empty) {
      this.trip.empty = true;
      this.emptyTrips = (this.emptyTrips ?? 0) + 1;
      this.lastDiag = { ...this.diag, window: [this.win.x0, this.win.x1], fuel: Math.round(s.fuel),
        clock: this.clockText(s, s.time) };
    }
    if (fwd.best >= 0) this.emptyTrips = 0;
    if (fwd.best < 0 && this.trip && !this.trip.dug && this.depart !== undefined) {
      // A trip that found nothing at all: that departure time is no good for now.
      for (let k = -10; k <= 10; k++) this.badDepart.set((this.depart + k + DAY_MIN) % DAY_MIN, 3);
    }
    if (fwd.best >= 0 && this.trip) this.trip.dug = true;
    if (this.late && home.dist[here] === Infinity && s.time > this.late.leave + 900
        && this.bail(s, 'no way home')) return;
    if (fwd.best < 0 && this.late) {
      // Nothing to dig before the next safe spell on the surface: wait here for it.
      this.path = null;
      this.keys(s);
      this.status = `Waiting underground for the surface to be safe (${this.clockText(s, this.late.leave)})`;
      this.wait = 120;
      return;
    }
    if (fwd.best < 0 && this.diag.reached === 0 && this.warmsSoon(s)) {
      // Nothing at all is safe to reach yet, the pod's own tile included: in the morning the deep
      // rows warm up last. It waits where it is for its tile to turn safe.
      this.path = null;
      this.keys(s);
      this.status = 'Waiting for the ground to warm up';
      this.wait = 120;
      return;
    }
    if (fwd.best < 0) {
      this.goHome(s, home, here, 'nothing more in reach');
      return;
    }
    this.path = this.route(fwd, fwd.best);
    if (fwd.blasting) {
      for (const p of this.path) if (p.how === BLAST) p.openMine = true;
    }
    this.at = 1;
    if (fwd.beam) this.path.at(-1).beam = true;
    this.goalScore = fwd.bestScore;
    // The reverse search only knows tunnels that were open before this dig.
    // Carry the forward search's way back through the new tunnel too.
    if (this.trip) this.trip.returnEnergy = 1.35 * fwd.hbe[fwd.best] + idleUse(s) * fwd.hb[fwd.best];
    const bx2 = (fwd.best % this.win.w) + x0;
    const by2 = Math.floor(fwd.best / this.win.w);
    if (fwd.radSite) {
      this.radAt = { x: bx2, y: by2 };
      this.goal = `Going to set off Radiation Bombs at ${this.where(bx2, by2)}`;
    } else {
      this.goal = `Digging for ${fwd.bestName} at ${this.where(bx2, by2)}`;
    }
    this.status = this.goal;
  }

  /**
   * The expected gain in sale value from n Radiation Bombs on a tile of kind v: each bomb rolls
   * once for every tile, so the chain marble to topaz to diamond to Starstone runs over several.
   * Minerals whose radiation alone passes the shielding's limit can never be carried: no gain.
   */
  radGain(s, v, n) {
    const key = `${v}/${n}/${s.biomax}/${s.money_factor}`;
    this.radCache = this.radCache ?? new Map();
    const c = this.radCache.get(key);
    if (c !== undefined) return c;
    const sale = (u) => (u >= 1 && u <= 27 && getRx(u) <= s.biomax
      ? Math.floor((getPrice(u) * s.money_factor) / 10) * (u === 27 ? 0.3 : 1) : 0);
    let dist = new Map([[v, 1]]);
    for (let k = 0; k < n; k++) {
      const nd = new Map();
      for (const [u, p] of dist) {
        const t = RAD_CHAIN.get(u);
        if (!t) {
          nd.set(u, (nd.get(u) ?? 0) + p);
          continue;
        }
        nd.set(t[0], (nd.get(t[0]) ?? 0) + p * t[1]);
        nd.set(u, (nd.get(u) ?? 0) + p * (1 - t[1]));
      }
      dist = nd;
    }
    let val = 0;
    for (const [u, p] of dist) val += p * sale(u);
    const g = Math.max(0, val - sale(v));
    this.radCache.set(key, g);
    return g;
  }

  /** The expected gain of n bombs set off with the pod standing at (x, y). */
  radSiteWorth(s, x, y, n) {
    const key = `${n}/${s.biomax}/${s.money_factor}`;
    if (this.radTableKey !== key) {
      this.radTableKey = key;
      this.radTable = new Float64Array(256);
      for (let v = 0; v < 256; v++) this.radTable[v] = this.radGain(s, v, n);
    }
    const tab = this.radTable;
    const m = s.map;
    let g = 0;
    for (const [di, dj] of RAD_DISC) {
      const i = x + di;
      const j = y + dj;
      if (i < 0 || i > 4999 || j < 5 || j > 99) continue;
      g += tab[m[i][j] & 255];
    }
    return g;
  }

  /** Whether the pod can dig deep enough, and carry radioactive minerals, to farm with bombs. */
  radReady(s) {
    if (s.baseidx !== 1 || !s.baseok[1] || s.engine < 4 || s.drillx < 4 || s.fuelmax < 1000
        || s.biox < 5) return false;
    if (this.income < POOR_INCOME) return true;
    if (s.money >= 5e6) return false;
    return !this.exp2Ready(s)
      || (s.xmax < EXP2.hill3 && !!s.converter && s.money < this.launchBudget(s));
  }

  // A 1,000 L tank can fire four bombs for a quick return. With more fuel,
  // look for a richer site that justifies spending a full set of eight.
  radThreshold(s, count) {
    return (s.fuelmax < 2000 ? 2 : 4) * count * GADGETPRICE[9];
  }

  /** Save for a first set of four bombs if there is a good site in reach. */
  radSaving(s) {
    if (!this.radReady(s) || s.radb >= RAD_MIN) return false;
    const spare = s.money - this.upkeep(s);
    if (s.radb + Math.floor(spare / GADGETPRICE[9]) >= RAD_MIN) return false;
    return this.radWorthBuying(s);
  }

  /** Whether a place within the next trip's reach would repay a set of bombs. */
  radWorthBuying(s) {
    const v = this.visit;
    if (v.radOk !== undefined) return v.radOk;
    const bx = BASEX[1];
    const x0 = 2000;
    const x1 = Math.min(bx + 605, this.b2East ? 3599 : 2999);
    const count = s.fuelmax < 2000 ? RAD_MIN : RAD_BOMBS;
    const threshold = this.radThreshold(s, count);
    v.radOk = false;
    for (let x = x0 + 7; x <= x1 - 8 && !v.radOk; x += 2) {
      if (Math.abs(x - bx) < 10) continue;
      for (let y = 40; y <= 92; y += 2) {
        if (isOpen(s.map[x][y + 1])) continue;
        if (this.radSiteWorth(s, x, y, count) > threshold) {
          v.radOk = true;
          break;
        }
      }
    }
    return v.radOk;
  }

  /**
   * What the bombs in hand would gain at each place across the columns the trips cover, by
   * column × 100 + row, where it would repay them and the pod can stand: worked
   * out once a trip, and again whenever the number in hand changes. The route search then goes
   * for the place that pays best for the ticks it is from the pod, among those it can reach.
   */
  radSitesIn(s, x0, x1) {
    const n = Math.min(s.radb, 12);
    const key = `${this.stats.trips}/${n}/${x0}/${x1}`;
    if (this.radKey !== key) {
      this.radKey = key;
      this.radW = this.radW ?? new Float32Array(5000 * 100);
      this.radW.fill(0);
      const threshold = this.radThreshold(s, n);
      for (let x = x0 + 7; x <= x1 - 8; x++) {
        if (Math.abs(x - BASEX[s.baseidx]) < 10) continue;
        for (let y = 40; y <= 92; y++) {
          if (isOpen(s.map[x][y + 1])) continue;
          const w = this.radSiteWorth(s, x, y, n);
          if (w > threshold) this.radW[x * 100 + y] = w;
        }
      }
    }
    return this.radW;
  }

  /**
   * At the place chosen, standing, the Radiation Bombs are set off one after another, each
   * once the last has done its work; then the trip plans again, for what they made.
   */
  radFire(s) {
    if (!this.radAt) return false;
    if (s.radb <= 0 && !s.rbomb) {
      this.radAt = null;
      this.path = null;
      return false;
    }
    if (!this.goal?.startsWith('Going to set off')) return false;
    if (Math.abs(s.iposx - this.radAt.x) > 1 || Math.abs(s.iposy - this.radAt.y) > 1) return false;
    if (s.mode !== 1 || s.digtimr !== 0) return false;
    this.keys(s);
    this.path = null;
    this.status = `Setting off Radiation Bombs (${s.radb} left)`;
    const reserve = s.tel2 ? 200 : Math.max(200, (this.trip?.returnEnergy ?? 0) + 20);
    if (!s.rbomb && s.radb > 0 && s.battery + s.fuel >= 150 + reserve) {
      this.tap(s, K.D3);
      this.stats.radBombs = (this.stats.radBombs ?? 0) + 1;
    } else if (!s.rbomb) {
      // Too little energy left for another: the rest are kept.
      this.radAt = null;
      return false;
    }
    return true;
  }

  idx(x, y) {
    return y * this.win.w + (x - this.win.x0);
  }

  /** What the searches need about the window: tiles magma would flow into, and hot tiles. */
  prepare(s) {
    const { x0, w } = this.win;
    const m = s.map;
    const mm = s.mapmode;
    const n = w * ROWS;
    const lava = this.buf('lava', Uint8Array, n);
    lava.fill(0, 0, n);
    const stack = [];
    const present = new Uint8Array(62);
    for (let y = 0; y < ROWS; y++) {
      for (let i = 0; i < w; i++) {
        const x = x0 + i;
        const v = m[x][y];
        if (v > 0 && v < present.length) present[v] = 1;
        if (mm[x][y] === MAGMA) {
          lava[y * w + i] = 1;
          stack.push(y * w + i);
        }
      }
    }
    // Magma spreads into open tiles to its sides and below: those tiles count as magma.
    while (stack.length) {
      const j = stack.pop();
      const i = j % w;
      const y = (j - i) / w;
      const x = x0 + i;
      const spread = [[x - 1, y], [x + 1, y], [x, y + 1]];
      for (const [nx, ny] of spread) {
        if (nx < x0 || nx >= x0 + w || ny >= ROWS) continue;
        const k = ny * w + (nx - x0);
        if (!lava[k] && m[nx][ny] === SPACE) {
          lava[k] = 1;
          stack.push(k);
        }
      }
    }
    this.lava = lava;
    this.present = present;
    // Surface columns that belong to a consecutive glide-clear stretch of at least GLIDE_RUN
    // columns: shorter stretches cannot use the glider, so routes must count them as drives.
    const glidable = this.buf('glidable', Uint8Array, w);
    glidable.fill(0, 0, w);
    let run = 0;
    for (let i = 0; i < w; i++) {
      const x = x0 + i;
      const ok = m[x][4] === SPACE && mm[x][5] !== MAGMA;
      if (ok) run++;
      else run = 0;
      if (run === GLIDE_RUN) {
        for (let k = i - GLIDE_RUN + 1; k <= i; k++) glidable[k] = 1;
      } else if (run > GLIDE_RUN) {
        glidable[i] = 1;
      }
    }
    this.glidable = glidable;
    // The topmost marble below the surface in each column (the window, and 13 columns beyond).
    const top = this.buf('topMarble', Int16Array, w + 26);
    top.fill(999, 0, w + 26);
    for (let i = -13; i < w + 13; i++) {
      const x = x0 + i;
      if (x < 0 || x > 4999) continue;
      for (let y = 5; y < ROWS; y++) {
        if (m[x][y] === 30) {
          top[i + 13] = y;
          break;
        }
      }
    }
    this.topMarbleArr = top;
    // Flowing magma on screen heats the pod by 100 degrees: within 10 columns and 8 rows.
    // The camera can see beyond the search window, including the magma at
    // column 530 on a climb from the last Base 1 mine. Clip the heated area
    // to the window only after looking for its sources on both sides.
    const wide = this.buf('wide', Uint8Array, n);
    wide.fill(0, 0, n);
    const left = Math.max(0, x0 - 10);
    const right = Math.min(4999, x0 + w - 1 + 10);
    for (let y = 0; y < ROWS; y++) {
      for (let x = left; x <= right; x++) {
        const v = m[x][y];
        if (v < 75 || v > 78) continue;
        const i = x - x0;
        wide.fill(1, y * w + Math.max(0, i - 10), y * w + Math.min(w, i + 11));
      }
    }
    const near = this.buf('near', Uint8Array, n);
    near.fill(0, 0, n);
    for (let i = 0; i < w; i++) {
      let last = -99;
      for (let y = 0; y < ROWS; y++) {
        if (wide[y * w + i]) last = y;
        if (y - last <= 8) near[y * w + i] = 1;
      }
      last = ROWS + 99;
      for (let y = ROWS - 1; y >= 0; y--) {
        if (wide[y * w + i]) last = y;
        if (last - y <= 8) near[y * w + i] = 1;
      }
    }
    this.hotMap = near;
    // The columns where the pod may not dig down from the surface, nor into on row 5.
    this.nodig = new Set(s.nodig);
    // Dig costs already worked out for the way home, which reckons every dig at one temperature.
    this.homeDig = null;
  }

  /** Whether a column within 13 of x, a screen's width, has marble between row 5 and row y. */
  marbleOver(s, x, y) {
    for (let i = Math.max(0, x - 13); i <= Math.min(4999, x + 13); i++) {
      if (this.topMarbleArr[i - this.win.x0 + 13] <= y) return true;
    }
    return false;
  }

  isLava(x, y) {
    return this.lava[this.idx(x, y)] === 1;
  }

  /** Damage the hull can still take, beyond what is kept for the way home. */
  headroom(s) {
    return s.hullmax - s.hull;
  }

  /**
   * The cost in ticks of digging tile (x, y) from beside or above it, or Infinity where the pod
   * must not: rock its drill cannot cut, tiles magma would flood, hazards the hull cannot take,
   * and digs the engine cannot power at the temperature t.
   */
  digCost(s, x, y, down, t) {
    const v = s.map[x][y];
    if (v >= 70 && v <= 74) return Infinity;      // hills
    if (v === 33) return Infinity;                // obsidian
    if (v === 46 && !coolingReady(s)) return Infinity;
    if (this.avoided(x, y)) return Infinity;
    if ((v === 29 || v === 30) && s.drill < 200) return Infinity;
    const room = this.headroom(s);
    if (v === 28 && (!s.gasb || t > 200) && room <= 22) return Infinity;
    const shieldLava = this.mountainMode && (s.shield > 0 || s.shieldx || s.hullmax - s.hull + s.hullfix * 250 >= 250);
    if (v === 31 && !s.converter && !shieldLava && room <= 105) return Infinity;
    // Carrying two pieces of dark matter can blow up the pod at any tick.
    if (v === 27 && s.minerals[27] >= 1) return Infinity;
    if (s.mapmode[x][y] === MAGMA) return Infinity;
    // Every tile dug is collected: none whose radiation would pass the shielding's limit.
    if (v >= 1 && v <= 27 && getWeight(v) + s.cargo <= s.cargomax && s.rx + getRx(v) > s.biomax) {
      return Infinity;
    }
    // Magma beside or above would flood the tile once it is open: allowed in mountain mode with Shield.
    if (!shieldLava
        && (this.isLava(x - 1, y) || this.isLava(x + 1, y) || (y > 0 && this.isLava(x, y - 1)))) {
      return Infinity;
    }
    // Marble above in the column may fall on the pod after the dig, 30 damage a rock: room is
    // kept for two.
    if (room <= 92) {
      for (let j = Math.max(0, y - 11); j < y; j++) if (s.map[x][j] === 30) return Infinity;
    }
    // An earthquake, which any dig east of column 200 and below row 15 may start, drops rocks of
    // 80 damage if any column on screen has marble between the pod's row and the surface. Where
    // quakes are rare, room is kept for one rock, else for two.
    if (y > 15) {
      const chance = 0.01 * Math.log(0.005 * x + 0.001);
      const need = chance <= 0 ? 0 : chance < 0.005 ? 85 : 165;
      if (room <= need && this.marbleOver(s, x, y)) return Infinity;
    }
    // The load is checked a little colder and deeper than planned, for the margin.
    if (!this.digLoadOk(s, t, y)) return Infinity;
    // On a trip from the second base 100 points of the drill are kept for the way home, or half
    // of what it left with, if it could not pay for the repair.
    let keep = 1;
    if (!this.homeSearch && !this.mountainMode) {
      if (s.baseidx === 1) keep = Math.min(100, 0.5 * (this.trip?.drill0 ?? s.drill));
      else if (!this.exp?.go) keep = this.home?.drill ?? 1;
    }
    if (wear(v, y, t) > s.drill - keep && !(this.mountainMode && s.drillfix > 0)) return Infinity;
    let c = TICKS[down ? DIG_DOWN : DIG_SIDE];
    // The drill's repair, $3 a point: in the cold every tile wears it several times more.
    c += wear(v, y, t) * (this.mountainMode ? 0.5 : 3 * this.ticksPerDollar(s));
    if (v === 28 && (!s.gasb || t > 200)) c += 20 * 20 * this.ticksPerDollar(s);
    if (v === 31 && !s.converter) c += shieldLava ? 60 : 100 * 20 * this.ticksPerDollar(s);
    if (this.mountainMode && (this.isLava(x - 1, y) || this.isLava(x + 1, y)
        || (y > 0 && this.isLava(x, y - 1)))) {
      c += this.fastDrop ? 80 : this.raidMode ? 25000 : this.uWet ? 5000 : (s.shield <= 6 ? 18000 : 11000);
    }
    return c;
  }

  /** A quake can seal the shaft. Reserve enough drill to reopen every
   * closed tile on the route home. Allow for colder rows and the same
   * 35% margin as fuel. Hard rock needs at least 200 points to start. */
  homeDrill(s, home, here) {
    const { w, x0 } = this.win;
    let used = 0, keep = 1;
    for (let i = here; home.next[i] >= 0; i = home.next[i]) {
      if (home.how[i] !== DIG_DOWN && home.how[i] !== DIG_SIDE) continue;
      const j = home.next[i];
      const x = x0 + j % w;
      const y = Math.floor(j / w);
      const v = s.map[x][y];
      if (v === 29 || v === 30) keep = Math.max(keep, used + 200);
      const dt = home.dist[here] - home.dist[j];
      const t = tempAt(clockAt(s, dt).hrs, x, y);
      used += wear(v, y, Math.min(s.temp, t) - 15);
    }
    return Math.max(keep, 1.35 * used + 1);
  }

  /**
   * The cost of digging a tile on the way home: the home field reckons every dig at one
   * temperature, and a dig down takes as long as one sideways, so each tile is worked out once.
   */
  homeDigCost(s, x, y, t) {
    const i = this.idx(x, y);
    let memo = this.homeDig;
    if (!memo) {
      memo = new Float64Array(this.win.w * ROWS).fill(-1);
      this.homeDig = memo;
    }
    if (memo[i] < 0) memo[i] = this.digCost(s, x, y, true, t);
    return memo[i];
  }

  /** Whether the engine can dig at row y and temperature t, checked colder and deeper. */
  digLoadOk(s, t, y) {
    const tc = t - 15;
    return load(digUse(tc, y + 0.6) + extras(s, tc)) <= 0.97 * s.engmax - 2;
  }

  /**
   * Ticks a dollar is worth: what the trips earn, roughly. At the second base no less than $0.60
   * a tick: trips that lose money to repairs would otherwise price every dig out of reach.
   */
  ticksPerDollar(s) {
    return 1 / Math.max(s.baseidx >= 1 ? POOR_INCOME : 0.05, this.income ?? 0.1);
  }

  avoided(x, y) {
    if (this.game?.shun.has(y * 5000 + x)) return true;
    const t = this.avoid.get(y * 5000 + x);
    return t !== undefined && t > this.tickNo;
  }

  /**
   * The move from tile (ux, uy) to its neighbour (vx, vy): its kind, ticks and energy, or null.
   * t is the temperature at the moment, for digs.
   */
  edge(s, ux, uy, vx, vy, t) {
    const m = s.map;
    const maxY = this.maxRow ?? (ROWS - 1);
    if (vx < this.win.x0 || vx > this.win.x1 || vy < 0 || vy > maxY) return null;
    const v = m[vx][vy];
    const open = isOpen(v);
    const shielded = this.mountainMode && (s.shield > 0 || s.shieldx || s.hullmax - s.hull + s.hullfix * 250 >= 250);
    if (open && this.isLava(vx, vy) && !shielded) return null;
    const uWet = this.mountainMode && (this.isLava(ux, uy) || s.mapmode[ux][uy] === MAGMA);
    this.uWet = uWet;
    const lavaStep = open && (this.isLava(vx, vy) || s.mapmode[vx][vy] === MAGMA);
    const lavaEnter = this.fastDrop ? 120 : this.raidMode ? 25000 : (s.shield <= 6 ? 12000 : 7500);
    const lavaCost = this.fastDrop ? 120 : (uWet ? 1500 : lavaEnter);
    const support = !this.uNoFloor && !isOpen(m[ux][uy + 1]);
    if (vx === ux) {
      if (vy === uy - 1) {
        // On the way home or climbing out of the mountain: a closed tile above is blasted open
        // with dynamite (or TNT for marble).
        const climbCap = s.dyn + 2 * s.tnt;
        const nearExit = vx >= EXP2.winX - 8 || (vx <= EXP2.out3 + 2 && vx >= EXP2.out3 - 8);
        const blastBase = nearExit ? 200 : climbCap <= 20 ? 7000 : climbCap <= 40 ? 2400 : 1200;
        if (!open && this.openMine && v !== 30 && v !== 33 && v < 70 && this.mineBlastOk(s, ux, uy)) {
          // Prefer up to ten ordinary digs to spending a stick.
          return this.move(BLAST, TICKS[BLAST] + 10 * TICKS[DIG_SIDE], TICKS[BLAST],
            TICKS[BLAST] * (flyUse(s) + extras(s, t)));
        }
        if (!open && (this.homeSearch || this.mountainMode) && vy >= 5 && !(v >= 70 && v <= 74)
            && !(vy === 5 && this.nodig.has(vx))
            && (shielded || (s.mapmode[vx][vy] !== MAGMA && !this.isLava(vx, vy - 1)))) {
          if (v !== 30 && v !== 33 && s.dyn > 0 && (!this.mountainMode || this.noNuke(s, ux, uy, 1))) {
            const lp = this.mountainMode && this.blastFloods(ux, uy, 1) ? (uWet ? 5000 : lavaEnter + 5000) : 0;
            const c = this.mountainMode ? blastBase + lp : TICKS[BLAST] + GADGETPRICE[2] * this.ticksPerDollar(s) + 3000;
            return this.move(BLAST, c, TICKS[BLAST], TICKS[BLAST] * 0.0015);
          }
          if (v !== 33 && s.tnt > 0 && (this.mountainMode ? this.noNuke(s, ux, uy, 2) : this.tntSafe(s, ux, uy))) {
            const lp = this.mountainMode && this.blastFloods(ux, uy, 2) ? (uWet ? 5000 : lavaEnter + 5000) : 0;
            const c = this.mountainMode ? blastBase + 300 + lp : TICKS[BLAST_TNT] + GADGETPRICE[3] * this.ticksPerDollar(s) + 5000;
            return this.move(BLAST_TNT, c, TICKS[BLAST_TNT], TICKS[BLAST_TNT] * 0.0015);
          }
        }
        if (!open || vy < (this.noSurface ? 5 : 1)) return null;
        return this.move(UP, lavaStep ? lavaCost : TICKS[UP], TICKS[UP], TICKS[UP] * (flyUse(s) + extras(s, t)));
      }
      if (open) return this.move(FALL, lavaStep ? (this.fastDrop ? 20 : uWet ? 800 : lavaEnter) : TICKS[FALL], TICKS[FALL], TICKS[FALL] * 0.0015);
      if (uy < 4 || uy > 98) return null;
      if (uy === 4 && !this.surfaceDigOk(s, ux)) return null;
      const c = this.homeSearch ? this.homeDigCost(s, vx, vy, t) : this.digCost(s, vx, vy, true, t);
      if (c === Infinity) return null;
      return this.move(DIG_DOWN, c, c, 50 * (digUse(t, vy) + extras(s, t)));
    }
    if (open) {
      const how = support ? DRIVE : AIR;
      const e = TICKS[how] * (driveUse(s, !support) + (support ? 0 : flyUse(s)) + extras(s, t));
      // The glider holds the pod on row 4 across open shafts as well as solid ground.
      // A wall or magma underneath stops it.
      const glide = vy === 4 && this.canGlide(s) && this.glidable[vx - this.win.x0] === 1;
      // In rain the surface rows are struck by lightning and acid: planned through at four
      // times the cost, except in the air or gliding with the Lightning Charger, where
      // lightning charges the battery, and acid costs only by the time spent.
      const wet = s.rain && vy <= 4 && !(s.echarger && (how === AIR || glide));
      const ticks = lavaStep ? lavaCost : glide ? GLIDE_TICKS : TICKS[how];
      return this.move(how, wet ? 4 * ticks : ticks, lavaStep ? 18 : ticks,
        glide ? ticks * (glideUse(s) + extras(s, t)) : e);
    }
    if (uy <= 4) return null;
    if (uy === 5 && this.nodig.has(vx)) return null;
    // Immediately after blasting UP from (ux, uy + 1), the blast already cleared (ux ± 1, uy)
    // unless it is marble (survives dynamite), obsidian, or a hill: the pod flies straight across.
    if ((this.mountainMode || this.openMine) && this.uBlastKind && !(v >= 70 && v <= 74) && v !== 33
        && (this.uBlastKind === BLAST_TNT || v !== 30) && (shielded || !this.isLava(vx, vy))) {
      const e = TICKS[AIR] * (driveUse(s, true) + flyUse(s) + extras(s, t));
      return this.move(AIR, lavaStep ? lavaCost : TICKS[AIR], TICKS[AIR], e);
    }
    // In mountain/Hill 3 mode, when floating in static magma with no solid floor below (e.g.
    // exiting the Magma Chimney), an Ice Bomb freezes magma below into solid earth for footing.
    // Never blast sideways with dynamite/TNT, which destroys the floor under the next tile too.
    const floatExit = !support && this.mountainMode && s.map[ux][uy + 1] === MAGMA && s.iceb > 0;
    if (!support && !floatExit) return null;
    const c = this.homeSearch ? this.homeDigCost(s, vx, vy, t) : this.digCost(s, vx, vy, false, t);
    if (c === Infinity) return null;
    return this.move(DIG_SIDE, floatExit ? c + 3000 : c, c, (floatExit ? 100 : 0) + 50 * (digUse(t, uy) + extras(s, t)));
  }

  /**
   * A move as edge() gives it: its kind, its cost in ticks, the ticks it really takes, and its
   * energy. The one object is used again for every move, so a caller reads it before the next.
   */
  move(how, ticks, real, e) {
    const o = this.moveOut;
    o.how = how;
    o.ticks = ticks;
    o.real = real;
    o.e = e;
    return o;
  }

  /** Whether radius r around (x, y) is free of nuclear bombs (51..53). */
  noNuke(s, x, y, r) {
    const m = s.map;
    for (let dx = -r; dx <= r; dx++) {
      const xx = x + dx;
      if (xx < 0 || xx > 4999) continue;
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy;
        if (yy < 5 || yy >= ROWS) continue;
        const v = m[xx][yy];
        if ((v >= 51 && v <= 53) || (v >= 56 && v <= 61)) return false;
      }
    }
    return true;
  }

  /** Whether blasting radius r at (x, y) would expose the blast box to magma (left, right or above). */
  blastFloods(x, y, r) {
    const x0 = this.win.x0;
    const x1 = this.win.x1;
    const R = r + 1;
    for (let dx = -R; dx <= R; dx++) {
      const xx = x + dx;
      if (xx < x0 || xx > x1) continue;
      for (let dy = -R; dy <= r; dy++) {
        if (Math.abs(dx) === R && dy === -R) continue;
        const yy = y + dy;
        if (yy < 5 || yy >= ROWS) continue;
        if (this.isLava(xx, yy)) return true;
      }
    }
    return false;
  }

  /** Whether any tile within radius r around (x, y) (above or beside) has magma. */
  lavaInBox(s, x, y, r) {
    const mm = s.mapmode;
    for (let dx = -r; dx <= r; dx++) {
      const xx = x + dx;
      if (xx < 0 || xx > 4999) continue;
      for (let dy = -r; dy <= r - 1; dy++) {
        const yy = y + dy;
        if (yy < 5 || yy >= ROWS) continue;
        if (mm[xx][yy] === MAGMA) return true;
      }
    }
    return false;
  }

  // Keep a stick to get home. Recheck both the actual and forecast magma
  // at ignition. Clear only dry rock away from the surface and the bottom.
  mineBlastOk(s, x, y) {
    return s.dyn >= 2 && y >= 8 && y < ROWS - 3 && x >= this.win.x0 + 2 && x <= this.win.x1 - 2
      && this.tntSafe(s, x, y) && !this.blastFloods(x, y, 1);
  }

  /** Whether setting off TNT at (x, y) is safe: no nuclear bombs, Mega parts, weapons, magma or base 1. */
  tntSafe(s, x, y) {
    if (x <= 5) return false;
    const m = s.map;
    const mm = s.mapmode;
    for (let dx = -3; dx <= 3; dx++) {
      const xx = x + dx;
      if (xx < 0 || xx > 4999) continue;
      for (let dy = -3; dy <= 2; dy++) {
        const yy = y + dy;
        if (yy < 5 || yy >= ROWS) continue;
        if (mm[xx][yy] === MAGMA) return false;
        if (Math.abs(dx) <= 2 && Math.abs(dy) <= 2) {
          const v = m[xx][yy];
          if ((v >= 51 && v <= 53) || (v >= 42 && v <= 46) || (v >= 56 && v <= 61)) return false;
        }
      }
    }
    return true;
  }

  /** Whether the pod has the Jet Glider and the engine can take its load, with a margin. */
  canGlide(s) {
    return s.jet === 1 && load(glideUse(s) + s.radf + s.heatf) <= 0.9 * s.engmax;
  }

  /** Whether the pod may dig down from the surface row at column x. */
  surfaceDigOk(s, x) {
    if (x < 4 || x > 4998) return false;
    if (this.nodig.has(x)) return false;
    const m = s.map;
    if (m[x + 1][4] === 71 || m[x + 2][4] === 71) return false;
    if (x > 1 && (m[x - 1][4] === 72 || m[x - 2][4] === 72)) return false;
    return true;
  }

  /**
   * The way home from every tile of the window, searched back from the base's door: ticks and
   * energy to the base, and the first move from each tile.
   */
  homeField(s, openOnly = false) {
    const { x0, x1, w } = this.win;
    const n = w * ROWS;
    // The way home is chosen by its cost, which counts a stick of dynamite as extra time and
    // rain on the surface four times over, but dist is the ticks it takes: the waits and the
    // time left are reckoned from that.
    const cost = this.buf('hCost', Float64Array, n);
    cost.fill(Infinity, 0, n);
    const dist = this.buf('hDist', Float64Array, n);
    dist.fill(Infinity, 0, n);
    const energy = this.buf('hEnergy', Float64Array, n);
    energy.fill(0, 0, n);
    const next = this.buf('hNext', Int32Array, n);
    next.fill(-1, 0, n);
    const how = this.buf('hHow', Int8Array, n);
    how.fill(0, 0, n);
    const heap = new Heap(n + 16);
    const bx = BASEX[s.baseidx];
    if (bx < x0 || bx > x1) return { dist, energy, next, how };
    const t = tempAt(clockAt(s, 0).hrs, s.iposx, s.iposy);
    const door = this.idx(bx, 4);
    this.homeSearch = true;
    this.homeDig = null;
    cost[door] = 0;
    dist[door] = 0;
    heap.push(0, door);
    while (heap.n > 0) {
      const popped = heap.key[0];
      const vI = heap.pop();
      if (popped > cost[vI]) continue;
      const vi = vI % w;
      const vy = (vI - vi) / w;
      const vx = x0 + vi;
      const dv = popped;
      for (let k = 0; k < 4; k++) {
        const ux = k === 2 ? vx - 1 : k === 3 ? vx + 1 : vx;
        const uy = k === 0 ? vy + 1 : k === 1 ? vy - 1 : vy;
        if (ux < x0 || ux > x1 || uy < 0 || uy >= ROWS) continue;
        // The pod in u: it is open, or dug open on the way.
        const uI = this.idx(ux, uy);
        if (cost[uI] <= dv || this.lava[uI] || (openOnly && !isOpen(s.map[ux][uy]))) continue;
        const ed = this.edge(s, ux, uy, vx, vy, t);
        if (!ed) continue;
        const d = dv + ed.ticks;
        if (d < cost[uI]) {
          cost[uI] = d;
          dist[uI] = dist[vI] + (ed.real ?? ed.ticks);
          energy[uI] = energy[vI] + ed.e;
          next[uI] = vI;
          how[uI] = ed.how;
          heap.push(d, uI);
        }
      }
    }
    this.homeSearch = false;
    return { dist, energy, next, how };
  }

  /**
   * Frost is building: a route within 1,500 ticks to a tile that stays at least 20 degrees above
   * the frost limit for 2,000 ticks, through colder tiles if need be. Taken, it returns true; the
   * trip then mines on from there, where the frost melts.
   */
  warmer(s) {
    if (this.goal.startsWith('Moving to warmer ground')) return true;
    const lo = s.tempmin + 20;
    const warm = (x, y, d) => {
      for (const dd of [d, d + 1000, d + 2000]) {
        const tt = tempAt(clockAt(s, dd).hrs, x, y);
        if (tt < lo || tt > s.tempmax - 12) return false;
      }
      return true;
    };
    return this.refuge(s, warm, 'Moving to warmer ground');
  }

  /**
   * A route within 1,500 ticks, through tiles that may be a little too hot or cold on the way,
   * to the nearest tile that passes test(x, y, ticks); taken, it returns true.
   */
  refuge(s, test, label) {
    const n = this.win.w * ROWS;
    const none = { dist: new Float64Array(n), energy: new Float64Array(n) };
    const lim = { ...this.limits(s), lo: s.tempmin - 80, hi: s.tempmax - 2 };
    const fwd = this.search(s, s.iposx, s.iposy, none, 1500, { test }, lim);
    if (fwd.best < 0 || fwd.dist[fwd.best] > 1500) return false;
    if (fwd.best === this.idx(s.iposx, s.iposy)) return true;
    this.path = this.route(fwd, fwd.best);
    this.at = 1;
    const bx = (fwd.best % this.win.w) + this.win.x0;
    this.goal = `${label} at ${this.where(bx, Math.floor(fwd.best / this.win.w))}`;
    this.status = this.goal;
    return true;
  }

  /**
   * Whether the way home from the pod, h ticks long, is safe: each tile on it is checked at the
   * time the pod passes it, both at the planned pace and a third slower, since in the evening
   * arriving early is the danger and in the morning arriving late. The pod climbs first and then
   * crosses the surface, and in the evening the upper rows cool last, so a safe surface on
   * arrival is not enough. Without the way home in hand, the rows are taken as climbed at an
   * even pace, at the pod's column and the base's.
   */
  climbSafe(s, y, h) {
    const home = this.home;
    const { x0, x1, w } = this.win ?? {};
    if (home && s.iposx >= x0 && s.iposx <= x1 && y === s.iposy) {
      const here = this.idx(s.iposx, y);
      const d0 = home.dist[here];
      if (d0 < Infinity) {
        let ok = true;
        for (let j = here, guard = 0; j >= 0 && ok && guard < 5000; j = home.next[j], guard++) {
          const e = d0 - home.dist[j];
          const xi = j % w;
          const yy = (j - xi) / w;
          ok = this.safeAt(s, x0 + xi, yy, e + 60) && this.safeAt(s, x0 + xi, yy, RET_K * e + 60);
        }
        return ok;
      }
    }
    for (const x of [BASEX[s.baseidx] + 1, s.iposx]) {
      for (let k = 0; k <= 6; k++) {
        const yy = Math.round(y + ((4 - y) * k) / 6);
        if (!this.safeAt(s, x, yy, RET_K * h * (k / 6) + 60)) return false;
      }
    }
    return true;
  }

  /** West of column 300 the storm cannot start again. If the Shield
   * has run out, sit one row below the lightning while the weather clears.
   * Leave enough fuel and time to reach the base even if the rain lasts. */
  rideOutRain(s) {
    if (this.trip.rainUntil !== undefined) {
      if (s.time >= this.trip.rainUntil || s.iposy !== 5 || s.mode !== 1) return false;
      this.keys(s);
      this.status = 'Sheltering from lightning';
      return true;
    }
    const x = s.iposx;
    if (s.shieldx || s.shield || s.echarger || s.hullmax - s.hull > 85 || s.iposy !== 4
        || x < 25 || x >= 300 || s.mode !== 1 || s.drill < 2 || !this.goal.startsWith('Going home')
        || !this.surfaceDigOk(s, x) || s.map[x][5] !== 0 || isOpen(s.map[x][6])) return false;
    const back = (this.canGlide(s) ? 7 : 13) * x + 300;
    const delay = Math.min(7500, this.tripEnd - s.time - back - TICKS_PER_MIN);
    if (delay < 450 || !this.safeAt(s, x, 5, delay) || !this.safeAt(s, 1, 4, delay + back)
        || s.fuel + s.battery < 30 + this.waitEnergy(s, 5, 0, delay) + back * (glideUse(s) + idleUse(s))) return false;
    this.glideEnd = undefined;
    this.path = null;
    this.dig(s, { x, y: 5, how: DIG_DOWN });
    if (s.mode === 4) this.trip.rainUntil = s.time + delay;
    return s.mode === 4;
  }

  shieldRocks(s) {
    for (let i = 0; i < s.rockexists.length; i++) {
      if (!s.rockexists[i]) continue;
      const d = s.rockx[i] - s.digx;
      const gap = s.digy - 50 - s.rocky[i];
      if (d > -10 && d < 85 && gap > -65 && gap < 35) {
        this.tap(s, K.V);
        return;
      }
    }
  }

  /**
   * A falling rock that would hit the pod: it moves sideways out of the rock's way, if the
   * tiles beside it are open and it can get clear before the rock arrives. A rock hits when it
   * comes within the pod's 75 pixels across and reaches its height; the pod moves 5 pixels a
   * tick. Returns true while it is dodging.
   */
  dodge(s) {
    if (s.shieldx) return false;
    if (this.mountainMode && s.hullmax - s.hull > 400) return false;
    if (s.mode !== 1 && s.mode !== 3 && s.mode !== 5) return false;
    let threat = null;
    for (let i = 0; i < s.rockexists.length; i++) {
      if (!s.rockexists[i]) continue;
      const d = s.rockx[i] - s.digx;
      const gap = s.digy - 50 - s.rocky[i];
      if (d <= -3 || d >= 78 || gap < 0) continue;
      const ticks = gap / s.rockyspd[i];
      if (!threat || ticks < threat.ticks) threat = { d, ticks };
    }
    if (!threat) {
      // Just out of a rock's way: the pod holds still while a rock above could still come down
      // within a tile of it, rather than move back under it.
      if (this.dodging) {
        for (let i = 0; i < s.rockexists.length; i++) {
          if (!s.rockexists[i]) continue;
          const d = s.rockx[i] - s.digx;
          if (d > -55 && d < 130 && s.digy - 50 - s.rocky[i] >= 0) {
            this.keys(s);
            this.status = 'Dodging a falling rock';
            this.path = null;
            return true;
          }
        }
      }
      return false;
    }
    const m = s.map;
    const x = s.iposx;
    const y = s.iposy;
    const open = (xx) => xx >= 0 && xx < 5000 && isOpen(m[xx][y]);
    // Right, until the pod's left edge is past the rock; left, until its right edge is.
    const ways = [
      { px: threat.d + 3, dir: 1 },
      { px: 78 - threat.d, dir: -1 },
    ].filter((w) => w.px / 5 <= threat.ticks - 1 && open(x + w.dir) && (w.px <= 40 || open(x + 2 * w.dir)));
    if (ways.length === 0) return false;
    const w = ways.reduce((a, b) => (b.px < a.px ? b : a));
    this.keys(s, { left: w.dir < 0, right: w.dir > 0, up: s.mode !== 1 });
    this.status = 'Dodging a falling rock';
    if (!this.dodging) this.stats.dodges = (this.stats.dodges ?? 0) + 1;
    this.dodging = true;
    this.path = null;
    return true;
  }

  /** Why the trip should end now, or ''. */
  homeReason(s, home, here) {
    const h = home.dist[here];
    if (h === Infinity) return '';
    if (this.late) {
      const until = this.late.leave - s.time + 0.5 * h;
      if (s.time >= this.late.leave && this.climbSafe(s, s.iposy, h)) return 'the surface is safe again';
      if (s.time >= this.late.leave + 6000) return 'the surface is safe again';
      // The pod's row turns unsafe before the wait ends: it mines on while the row stays safe
      // long enough to dig down to one that does not, with 900 ticks to spare, then moves.
      const below = this.waitOk(s, s.iposy, 0, until) ? null : this.waitBelow(s, s.iposx, s.iposy, 0, until);
      const safeFor = this.rowNext(s, s.iposy)[0] * 300;
      if (!this.waitOk(s, s.iposy, 0, until) && (!below || safeFor <= below.ticks + 900)) {
        // Too hot or cold to wait here: a row that stays safe, if one is near, with ground to
        // stand on.
        const ok = (x, yy, d) => !isOpen(s.map[x][yy + 1] ?? 0) && this.waitOk(s, yy, d, until);
        if (this.refuge(s, ok, 'Moving to a safe row to wait')) return '';
        if (below && this.digDown(s, below.y, 'Digging down to a safe row to wait')) return '';
        // With no such row near, it goes home only if the climb is safe: climbing through the
        // midday heat is certain loss, staying is not.
        if (this.climbSafe(s, s.iposy, h)) return 'too hot or cold to wait';
      }
    } else if (s.time + RET_K * h + RET_ADD >= this.tripEnd) {
      return 'time to go home';
    }
    const waitE = this.late ? this.waitEnergy(s, s.iposy, 0, this.late.leave - s.time) : 0;
    const fuelPad = s.fuelmax >= 1000 ? 15 : 3;
    // Low on fuel: home, unless the surface would be unsafe on arrival, where going is worse.
    if (s.fuel + s.battery < 1.35 * home.energy[here] + fuelPad + idleUse(s) * h + waitE
        && this.climbSafe(s, s.iposy, h)) return 'low on fuel';
    // Frost on the way home: it grows every 100 ticks by a twentieth of the cold below the limit.
    const tNow = tempAt(clockAt(s, 0).hrs, s.iposx, s.iposy);
    const grow = tNow < s.tempmin ? toInt(-0.05 * tNow) : 0;
    if (s.frostlevel + (1.3 * h * grow) / 100 > 190 && !this.warmer(s)) return 'freezing';
    // Inventory Spheres pay immediately. Bank a large find if another
    // pair of earthquake rocks could destroy the pod.
    if (s.baseidx === 0 && this.trip && s.money - this.trip.money >= 20000
        && s.hullmax - s.hull <= 160 && !s.shield && !s.shieldx
        && this.climbSafe(s, s.iposy, h)) return 'protect the haul';
    if (s.cargo >= s.cargomax - 5 && !this.onMission(s)) return 'the cargo bay is full';
    // Damage taken on this trip: a pod that left damaged, with no money for the repair, goes on.
    if (s.hullmax - s.hull < Math.max(35, 0.4 * s.hullmax) && s.hull > (this.trip?.hull0 ?? 0)
        && this.climbSafe(s, s.iposy, h)) return 'damaged';
    return '';
  }

  /** Worth of collecting tile v, in dollars, or 0. */
  worth(s, v, x = s.iposx) {
    // Coal and petroleum, with the burner and room in the battery, become charge: counted at
    // the energy's worth to a trip, far above their price (skipped at Base 2 once a 2,000 L tank
    // is fitted and energy is healthy, where digging cheap tiles triggers $1,600 earthquakes).
    const cheapFuelOk = s.baseidx !== 1 || s.fuelmax < 2000 || s.fuel + s.battery < 600;
    if (this.exp?.prospectUntil && (v < 15 || v === 54)) return 0;
    if (v === 1 && cheapFuelOk && s.coalb === 1 && s.processor && s.battery + 10 <= s.batmax) return 10 * ENERGY_WORTH;
    if (v === 2 && cheapFuelOk && s.petrolr === 1 && s.processor && s.battery + 20 <= s.batmax) return 20 * ENERGY_WORTH;
    if (v >= 1 && v <= 27) {
      // Carrying two pieces of dark matter can blow up the pod at any tick.
      if (v === 27 && s.minerals[27] >= 1) return 0;
      // A piece the mission wants counts off even when it does not fit in the cargo bay.
      const mission = this.missionWorth(s, v);
      if (getWeight(v) + s.cargo > s.cargomax) return mission;
      // Radiation past the shielding's limit is fatal.
      if (s.rx + getRx(v) > s.biomax) return 0;
      const sale = Math.floor((getPrice(v) * s.money_factor) / 10);
      if (s.baseidx === 0 && s.drillmax >= 500 && s.hullmax >= 250 && !this.emptyTrips) {
        const minimum = s.biomax >= 500 && s.xmax >= 200 ? 750 : 250;
        if (!mission && sale < minimum) return 0;
        if (v === 11) return 2 * sale + mission;
      }
      // At Base 2, skip cheap shallow minerals (< $500) unless wanted by a mission: digging them
      // triggers $1,600 earthquake rocks and loses money every trip.
      if (s.baseidx === 1 && mission === 0 && sale < 500 && s.money >= 50000) return 0;
      return sale + mission;
    }
    if (v === 34) return getWeight(v) + s.cargo > s.cargomax ? 0 : 4e6 * s.money_factor / 10;
    if (v === 46 && !coolingReady(s)) return 0;
    if (this.exp?.prospectUntil && (v === 55 || v >= 42 && v <= 46)
        && s.money + getMineralProfit(s) < 130000) {
      // A teleporter back to this tunnel, repairs and the first refill cost
      // about $130k. Distant bonuses can cost several more trips to Base 1.
      if (x < s.xmax - 80) return 0;
      return 68000;
    }
    if (v >= 42 && v <= 46) return 5e6;
    if (v >= 56 && v <= 61) return 3e6;
    if (v === 54) return s.fuel < s.fuelmax - 50 ? 2.5 * Math.min(200, s.fuelmax - s.fuel) : 0;
    // An Inventory Sphere: money seven times in ten, (1 to 2) × 2 × (19.9 × its column + 500),
    // a save every time, and a few minerals.
    if (v === 55) return 2.1 * (19.9 * x + 500) + SAVE_WORTH + 3000;
    return 0;
  }

  /**
   * Whether the pod's tile, too cold now, turns safe within 1,500 ticks, before the frost it
   * builds meanwhile could freeze the pod, and stays safe long enough to work.
   */
  warmsSoon(s) {
    const x = s.iposx;
    const y = s.iposy;
    if (this.safeAt(s, x, y, 0) || tempAt(clockAt(s, 0).hrs, x, y) > s.tempmin + 10) return false;
    for (let dt = 150; dt <= 1500; dt += 150) {
      if (this.safeAt(s, x, y, dt) && this.safeAt(s, x, y, dt + 2000)) {
        const grow = toInt(-0.05 * tempAt(clockAt(s, 0).hrs, x, y));
        return s.frostlevel + (grow * dt) / 100 < 150;
      }
    }
    return false;
  }

  /** A route straight down the pod's column to row wy, taken; returns true. */
  digDown(s, wy, label) {
    const x = s.iposx;
    const path = [{ x, y: s.iposy, how: 0 }];
    for (let k = s.iposy + 1; k <= wy; k++) path.push({ x, y: k, how: isOpen(s.map[x][k]) ? FALL : DIG_DOWN });
    if (path.length < 2) return false;
    this.path = path;
    this.at = 1;
    this.goal = `${label} at ${this.where(x, wy)}`;
    this.status = this.goal;
    return true;
  }

  /** Whether the mission in hand, if any, can no longer be finished on this trip. */
  missionFails(s) {
    if (!s.is_mission || this.missionOff === s.mission || !this.missionReach) return false;
    // A search that reached nothing at all, as while waiting for the ground to warm up, says
    // nothing about the mission.
    if (!(this.diag?.reached > 0)) return false;
    const m = s.mission;
    let short = false;
    for (let i = 0; i < m.number; i++) {
      const q = m.quantity[i];
      if (q > 0 && (this.missionReach.get(m.minarray[i])?.size ?? 0) < q) short = true;
    }
    // Given up only after three plans in a row that find too few: one plan from a cramped spot,
    // with the ground around too cold for now, finds less than the trip can reach.
    if (this.missionShortFor !== m) this.missionShort = 0;
    this.missionShortFor = m;
    this.missionShort = short ? (this.missionShort ?? 0) + 1 : 0;
    return this.missionShort >= 3;
  }

  /** Whether a mission that can still be finished is in hand. */
  onMission(s) {
    if (!s.is_mission || this.missionOff === s.mission) return false;
    const m = s.mission;
    for (let i = 0; i < m.number; i++) if (m.quantity[i] > 0) return true;
    return false;
  }

  /**
   * What a piece of mineral v adds towards the mission: its share of the bonus, and of the half
   * chance of a save, spread over the pieces still wanted. The mission ends at the next base,
   * finished or not, so the trip goes for them first.
   */
  missionWorth(s, v) {
    const m = s.is_mission ? s.mission : null;
    if (!m || this.missionOff === m) return 0;
    let left = 0;
    let wanted = false;
    for (let i = 0; i < m.number; i++) {
      if (m.quantity[i] > 0) left += m.quantity[i];
      if (m.minarray[i] === v && m.quantity[i] > 0) wanted = true;
    }
    if (!wanted || left === 0) return 0;
    return (m.bonus + 0.5 * SAVE_WORTH) / left;
  }

  // The cost of reaching a new shaft is shared by the ore dug there.
  // Look slightly deeper than the target and count cesium twice, as in worth().
  clusterBonus(s, x, y) {
    let count = 0;
    for (let i = Math.max(0, x - 4); i <= Math.min(s.map.length - 1, x + 4); i++) {
      for (let j = Math.max(5, y - 2); j <= Math.min(ROWS - 1, y + 6); j++) {
        if (i === x && j === y) continue;
        const v = s.map[i][j];
        if (v === 11) count++;
        else if (v === 9 || v === 10 || v === 12) count += 0.5;
      }
    }
    return Math.min(MAX_CLUSTER_BONUS, 0.18 * count);
  }

  // Use a bound on every pickup in this window. Count all reachable mission
  // pieces when checking a contract, and evaluate bomb sites separately.
  rewardCeiling(s) {
    if (!this.present || this.radSites || this.onMission(s)) return Infinity;
    let max = s.tractor && s.converter && s.battery < 450 ? 200000 : 0;
    for (let v = 1; v < this.present.length; v++) {
      // The value of an Inventory Sphere grows eastward.
      if (this.present[v]) max = Math.max(max, this.worth(s, v, this.win.x1));
    }
    return max;
  }

  /**
   * The route search from the pod, timed: each tile is reached at a time, and must be safe then.
   * Each tile worth digging is scored by its worth against the ticks it takes, and must leave
   * the time and energy to get home.
   */
  search(s, px, py, home, left, goal = null, limits = null) {
    const { x0, w } = this.win;
    const n = w * ROWS;
    // Two states for each tile: the pod in it as the map shows it (state i), and the pod in it
    // having come up out of a tile the route dug (state n + i), with nothing under it: the pod
    // digs sideways only standing on ground, so the two lead on differently.
    const dist = this.buf('sDist', Float64Array, 2 * n);
    dist.fill(Infinity, 0, 2 * n);
    const energy = this.buf('sEnergy', Float64Array, 2 * n);
    energy.fill(0, 0, 2 * n);
    const prev = this.buf('sPrev', Int32Array, 2 * n);
    prev.fill(-1, 0, 2 * n);
    const how = this.buf('sHow', Int8Array, 2 * n);
    how.fill(0, 0, 2 * n);
    // The way home from each tile reached: the home field where it is open now, or back along
    // the route, whose tiles are open once dug, to a tile from which the home field leads home.
    const hb = this.buf('sHb', Float64Array, 2 * n);
    hb.fill(0, 0, 2 * n);
    const hbe = this.buf('sHbe', Float64Array, 2 * n);
    hbe.fill(0, 0, 2 * n);
    const heap = new Heap(2 * n + 16);
    const start = this.idx(px, py);
    dist[start] = 0;
    hb[start] = home.dist[start];
    hbe[start] = home.energy[start];
    const up = TICKS[UP] * flyUse(s);
    const side = TICKS[DRIVE] * driveUse(s, false);
    heap.push(0, start);
    const lim = limits ?? this.limits(s);
    const budget = s.fuel + s.battery;
    const hHere = home.dist[start];
    let best = -1;
    let bestScore = 0;
    let bestName = '';
    const newShaft = !goal && s.baseidx === 0 && s.biomax >= 500 && s.drillmax >= 500 && s.iposy < 40;
    const ceiling = goal ? Infinity : this.rewardCeiling(s) * (newShaft ? 1 + MAX_CLUSTER_BONUS : 1);
    let beam = false;
    const goalI = goal ? this.idx(goal.x, goal.y) : -1;
    const diag = { reached: 0, noHome: 0, energy: 0, late: 0, unsafe: 0 };
    this.diag = diag;
    // Count each reachable piece once, even if it can be dug or beamed from several sides.
    const wanted = !goal && this.onMission(s) ? new Map() : null;
    if (wanted) {
      const m = s.mission;
      for (let i = 0; i < m.number; i++) if (m.quantity[i] > 0) wanted.set(m.minarray[i], new Set());
    }
    let far = -1;
    let farX = -1;
    let farDy = Infinity;
    while (heap.n > 0) {
      const popped = heap.key[0];
      const uI = heap.pop();
      if (popped > dist[uI]) continue;
      const du = popped;
      // Dijkstra visits tiles in order of cost. Even the best possible
      // pickup needs another 25 ticks. Stop once it cannot win.
      if (best >= 0 && ceiling / (du + 25) <= bestScore) break;
      const tI = uI < n ? uI : uI - n;
      const ui = tI % w;
      const uy = (tI - ui) / w;
      const ux = x0 + ui;
      // The route changes the map as it goes: a tile entered from below, out of a tile the route
      // dug, has nothing under it (the second state), nor has a tile whose floor the route dug on
      // its way here; the pod would fall back through it. In mountain mode, stepping sideways out
      // of a BLAST/TNT crater only has a solid floor if (ux, uy + 1) is marble (for dynamite) or
      // obsidian.
      this.uNoFloor = uI >= n;
      this.uBlastKind = 0;
      {
        const pI = prev[uI];
        const uh = how[uI];
        if ((this.mountainMode || this.openMine) && (uh === BLAST || uh === BLAST_TNT)) this.uBlastKind = uh;
        if (pI >= 0 && !this.uNoFloor) {
          const pT = pI < n ? pI : pI - n;
          const fromY = (pT - (pT % w)) / w;
          const fromX = x0 + (pT % w);
          if (fromX === ux && fromY === uy + 1) {
            this.uNoFloor = true;
          } else if ((this.mountainMode || this.openMine) && (uh === AIR || uh === DRIVE)
              && (how[pI] === BLAST || how[pI] === BLAST_TNT)) {
            const fv = s.map[ux][uy + 1];
            const survived = how[pI] === BLAST ? (fv === 30 || fv === 33) : fv === 33;
            if (!survived) this.uNoFloor = true;
          } else if (uy + 1 < ROWS && !isOpen(s.map[ux][uy + 1])
              && Math.min(dist[tI + w], dist[n + tI + w]) <= du) {
            for (let j = pI, k = 0; j >= 0 && k < 64; j = prev[j], k++) {
              if ((j < n ? j : j - n) === tI + w) {
                this.uNoFloor = true;
                break;
              }
            }
          }
        }
      }
      // The pod's own tile, dug by the route: flying up out of it leaves it open below.
      const uDug = !isOpen(s.map[ux][uy]);
      if (goal) {
        // Towards a goal: the goal itself (within vertical tolerance if set), or else the tile
        // furthest east reached in time.
        const hit = goal.test ? goal.test(ux, uy, du)
          : goal.tol ? (ux >= goal.x && Math.abs(uy - goal.y) <= goal.tol)
          : tI === goalI;
        if (hit) {
          best = uI;
          break;
        }
        if (!goal.test && ux > px && tI !== start) {
          const dy = Math.abs(uy - goal.y);
          const okY = this.mountainMode ? dy <= 25 : (uy >= goal.y && uy <= goal.y + 1);
          if (okY && (ux > farX || (ux === farX && dy < farDy))) {
            farX = ux;
            farDy = dy;
            far = uI;
          }
        }
      }
      // A place to set off the Radiation Bombs in hand: its expected gain against the ticks to get
      // there and set them all off, with the energy they take. Never the pod's own tile: a pod
      // that cannot set them off where it is (not standing) would plan the same empty route
      // there every tick.
      if (!goal && this.radSites && tI !== start && !this.uNoFloor) {
        const siteW = this.radSites[ux * 100 + uy];
        if (siteW > 0) {
          const h = hb[uI];
          const nb = s.radb;
          const tf = du + 32 * nb;
          const fuelPad = s.fuelmax >= 1000 ? 15 : 3;
          const eNeed = energy[uI] + 150 * nb + 1.35 * hbe[uI] + idleUse(s) * (tf + h) + fuelPad;
          if (h < Infinity && eNeed < budget && this.returnOk(s, tf, h)) {
            const score = siteW / (tf + 30);
            if (score > bestScore) {
              bestScore = score;
              best = uI;
              bestName = -1;
              beam = false;
            }
          }
        }
      }
      // A tile dug: it is a target if worth it.
      const hw = how[uI];
      if (!goal && (hw === DIG_DOWN || hw === DIG_SIDE) && tI !== start) {
        const v = s.map[ux][uy];
        const worth = this.worth(s, v, ux);
        if (worth > 0) {
          const h = hb[uI];
          const fuelPad = s.fuelmax >= 1000 ? 15 : 3;
          const eNeed = energy[uI] + 1.35 * hbe[uI] + idleUse(s) * (du + h) + fuelPad;
          diag.reached++;
          if (h === Infinity) diag.noHome++;
          else if (eNeed >= budget) diag.energy++;
          else if (!this.returnOk(s, du, h)) diag.late++;
          if (h < Infinity && eNeed < budget && this.returnOk(s, du, h)) {
            wanted?.get(v)?.add(tI);
            // At Base 2, weight extra climb-home distance by the tile's share of remaining cargo
            // (MLU 1 rule) so rich deep gems are not priced out by the full return climb.
            const freeCargo = Math.max(1, s.cargomax - s.cargo);
            const share = (v >= 1 && v <= 27)
              ? Math.min(1, Math.max(0.25, getWeight(v) / freeCargo)) : 1;
            const bonus = newShaft && v >= 9 && v <= 12 ? this.clusterBonus(s, ux, uy) : 0;
            const score = worth * (1 + bonus) / (du + 30 + share * Math.max(0, h - hHere));
            if (score > bestScore) {
              bestScore = score;
              best = uI;
              bestName = v;
              beam = false;
            }
          }
        }
      }
      // With the Tractor Beam: standing in tile (ux, uy), any valuable neighbour (including above
      // or beside magma) can be pulled in for 30 energy and 25 ticks with no drill wear or quake.
      if (!goal && s.tractor === 1 && uy >= 5 && tI !== start && !this.uNoFloor
          && !isOpen(s.map[ux][uy + 1])) {
        const h = hb[uI];
        const fuelPad = s.fuelmax >= 1000 ? 15 : 3;
        const eNeed = energy[uI] + 30 + 1.35 * hbe[uI] + idleUse(s) * (du + 25 + h) + fuelPad;
        if (h < Infinity && eNeed < budget && this.returnOk(s, du + 25, h)) {
          for (let bk = 0; bk < 4; bk++) {
            const tx = bk === 2 ? ux - 1 : bk === 3 ? ux + 1 : ux;
            const ty = bk === 0 ? uy - 1 : bk === 1 ? uy + 1 : uy;
            if (tx < x0 || tx >= x0 + w || ty < 5 || ty >= ROWS) continue;
            const bv = s.map[tx][ty];
            if (bv === 31 && s.baseidx === 1 && s.converter && s.battery < 450
                && s.mapmode[ux][uy] !== MAGMA) {
              // Actively route to an adjacent Lava Rock at Base 2 when below beam()'s 500 MW
              // threshold so beam() immediately tops off the battery to batmax - 100 with zero loop.
              const bw = 200000;
              const score = bw / (du + 25 + Math.max(0, h - hHere));
              if (score > bestScore) {
                bestScore = score;
                best = uI;
                bestName = bv;
                beam = true;
              }
              continue;
            }
            if (!this.beamTileOk(s, tx, ty, bv)) continue;
            const bw = this.worth(s, bv, tx);
            if (bw <= 0) continue;
            wanted?.get(bv)?.add(this.idx(tx, ty));
            const freeCargo = Math.max(1, s.cargomax - s.cargo);
            const share = (s.baseidx === 1 && bv >= 1 && bv <= 27)
              ? Math.min(1, Math.max(0.25, getWeight(bv) / freeCargo)) : 1;
            const score = bw / (du + 25 + share * Math.max(0, h - hHere));
            if (score > bestScore) {
              bestScore = score;
              best = uI;
              bestName = bv;
              beam = true;
            }
          }
        }
      }
      if (du > left) continue;
      if (!goal && energy[uI] + idleUse(s) * du >= budget) continue;
      const t = tempAt(clockAt(s, this.mountainMode ? 0 : du).hrs, ux, uy);
      for (let k = 0; k < 4; k++) {
        const vx = k === 2 ? ux - 1 : k === 3 ? ux + 1 : ux;
        const vy = k === 0 ? uy - 1 : k === 1 ? uy + 1 : uy;
        // Every step costs time, so a cheaper route already found to this
        // state wins even before we check heat, wear and explosives. Only an
        // upward move from a newly dug tile removes the destination's floor.
        const vT = this.idx(vx, vy);
        const vI = uDug && vy < uy ? n + vT : vT;
        if (dist[vI] <= du) continue;
        const ed = this.edge(s, ux, uy, vx, vy, t);
        if (!ed) continue;
        let d = du + ed.ticks;
        let waitE = 0;
        if (d >= dist[vI]) continue;
        // Towards a goal, only the next 3,000 ticks are checked (or current time in mountain mode,
        // where magma penalties inflate d far beyond real ticks).
        const checkDt = this.mountainMode ? 0 : d;
        if ((!goal || goal.timed || d < 3000) && !this.safeAt(s, vx, vy, checkDt, lim)) {
          // Not safe yet: the pod may wait where it is, while that stays safe, for up to 3,000
          // ticks until it is, as for deep rows warming up in the morning. It waits only where it
          // can stand still: on ground, which a fall or a hover in the air is not.
          let w = 0;
          const stand = !this.uNoFloor && !isOpen(s.map[ux][uy + 1] ?? 0);
          for (let k = 150; stand && k <= 3000; k += 150) {
            if (!this.safeAt(s, ux, uy, du + k, lim)) break;
            if (this.safeAt(s, vx, vy, du + k + ed.ticks, lim)) {
              w = k;
              break;
            }
          }
          if (w === 0 || du + w + ed.ticks >= dist[vI]) {
            if (!goal && this.worth(s, s.map[vx][vy], vx) > 0) diag.unsafe++;
            continue;
          }
          d = du + w + ed.ticks;
          waitE = w * idleUse(s);
        }
        dist[vI] = d;
        energy[vI] = energy[uI] + ed.e + waitE;
        prev[vI] = uI;
        how[vI] = ed.how;
        // Back from v to u: up the way it came down, down the way it came up, or sideways.
        const back = vy > uy ? TICKS[UP] : vy < uy ? TICKS[FALL] : TICKS[DRIVE];
        const backE = vy > uy ? up : vy < uy ? TICKS[FALL] * 0.0015 : side;
        if (hb[uI] + back < home.dist[vT]) {
          hb[vI] = hb[uI] + back;
          hbe[vI] = hbe[uI] + backE;
        } else {
          hb[vI] = home.dist[vT];
          hbe[vI] = home.energy[vT];
        }
        heap.push(d, vI);
      }
      this.uNoFloor = false;
      this.uBlastKind = 0;
    }
    // A search left early (a goal reached, or a tile past the time left) leaves these set.
    this.uNoFloor = false;
    this.uBlastKind = 0;
    if (goal && !goal.test && best < 0) best = far;
    if (best >= n) {
      // Reached in its second state: the tile's own entries are given the state's, so that the
      // callers, which work in tiles, read them there and the route starts from it.
      const bT = best - n;
      dist[bT] = dist[best];
      energy[bT] = energy[best];
      prev[bT] = prev[best];
      how[bT] = how[best];
      hb[bT] = hb[best];
      hbe[bT] = hbe[best];
      best = bT;
    }
    if (wanted) this.missionReach = wanted;
    return { dist, energy, prev, how, hb, hbe, best, bestScore, beam, radSite: bestName === -1,
      bestName: bestName === -1 ? 'a place for Radiation Bombs' : this.tileName(bestName) };
  }

  tileName(v) {
    const names = { 42: 'the Mega engine', 43: 'the Mega fuel tank', 44: 'the Mega cargo bay',
      45: 'the Mega hull', 46: 'the Mega cooling system', 50: 'Ice9', 51: 'a small bomb',
      52: 'a medium bomb', 53: 'a large bomb', 54: 'a fuel cache', 55: 'an Inventory Sphere' };
    if (names[v]) return names[v];
    if (v >= 56 && v <= 61) return 'a power weapon';
    return getName(v).toLowerCase() || 'minerals';
  }

  /** A tile's place as the indicator gives it: the column and the depth in feet. */
  where(x, y) {
    return `column ${x}, ${((y - 4) * 10).toLocaleString('en')} ft`;
  }

  route(plan, i) {
    this.glideEnd = undefined;
    const out = [];
    const { x0, w } = this.win;
    // The search's states: n and up are the tiles' second states.
    const n = w * ROWS;
    for (let j = i, guard = 0; j >= 0 && guard < 2 * n; j = plan.prev[j], guard++) {
      const t = j < n ? j : j - n;
      const xi = t % w;
      out.push({ x: x0 + xi, y: (t - xi) / w, how: plan.how[j] });
      if (plan.prev[j] < 0) break;
    }
    return out.reverse();
  }

  goHome(s, home, here, why) {
    this.glideEnd = undefined;
    const h = home.dist[here];
    // Once the takings cover a replacement, skip a long return through the
    // lava field. A transmitter sale counts towards the cost too.
    if (s.baseidx === 1 && s.tel2 > 0 && h >= 2700 && (getMineralProfit(s)
        + s.money - (this.trip?.money ?? s.money)) >= 4 * GADGETPRICE[1] && this.bail(s, why)) return;
    const bx = BASEX[s.baseidx] + 1;
    if (h < Infinity && !this.late && !this.safeAt(s, bx, 4, h) && this.tl.nxt && s.dyn >= 2
        && s.tempmax >= LATE_RADIATOR) {
      const leave = this.tl.nxt.from + 200;
      if (this.waitBelow(s, s.iposx, s.iposy, 0, leave - s.time)
          && s.fuel + s.battery > 1.3 * home.energy[here] + this.waitEnergy(s, s.iposy, 0, leave - s.time)
            + idleUse(s) * h + 3) {
        this.late = { leave, to: this.tl.nxt.to };
        if (this.trip) this.trip.late = true;
        this.path = null;
        this.keys(s);
        this.status = `Waiting underground for the surface to be safe (${this.clockText(s, leave)})`;
        this.wait = 120;
        return;
      }
    }
    const out = [{ x: s.iposx, y: s.iposy, how: 0 }];
    const { x0, w } = this.win;
    let j = here;
    let guard = 0;
    while (home.next[j] >= 0 && guard++ < 5000) {
      const nI = home.next[j];
      const xi = nI % w;
      out.push({ x: x0 + xi, y: (nI - xi) / w, how: home.how[j] });
      j = nI;
    }
    if (out.length === 1) {
      this.path = null;
      // A closed shaft can force a dig through rock. The route planner
      // needs room for two quake hits (165) and a drill with at least 200
      // points for granite. Use a kit before waiting on an impossible dig.
      if (s.iposy > 4 && !s.tel2 && s.digtimr === 0) {
        if (s.hullfix && s.hullmax > 165 && s.hullmax - s.hull <= 165) {
          this.keys(s);
          this.tap(s, K.A);
          this.status = 'Repairing the hull to dig a way home';
          return;
        }
        if (s.drillfix && s.drillmax >= 200 && s.drill < 200) {
          this.keys(s);
          this.tap(s, K.S);
          this.status = 'Repairing the drill to dig a way home';
          return;
        }
      }
      // No way home now, often the molten surface: where the pod is safe it waits for one.
      const safe = this.safeAt(s, s.iposx, s.iposy, 0) && this.safeAt(s, s.iposx, s.iposy, 3000)
        && s.fuel + s.battery > 3000 * idleUse(s) + 20;
      // An earthquake shifts tiles deep down and can close a shaft, with marble that dynamite
      // does not break: with no way home for 1,500 ticks, or where it cannot wait, it leaves by
      // Teleporter 2.
      if (this.noWay === undefined) this.noWay = s.time;
      if ((!safe || s.time - this.noWay > 1500) && this.bail(s, 'no way home')) return;
      this.status = safe ? `Waiting for a way home (${why})` : `Stuck: no way home (${why})`;
      // Planned again a second later, not every tick.
      this.wait = 60;
      return;
    }
    this.path = out;
    this.at = 1;
    this.noWay = undefined;
    if (this.trip) this.trip.why = why;
    this.goal = `Going home: ${why}`;
    this.status = this.goal;
  }

  // ---- following a route ----

  follow(s) {
    const P = this.path;
    const x = s.iposx;
    const y = s.iposy;
    if (this.glideEnd !== undefined) {
      this.glideStep(s);
      return;
    }
    let j = -1;
    for (let k = this.at; k < Math.min(P.length, this.at + 6); k++) {
      // A side branch comes back to where it left: its steps are followed one by one.
      if (P[k].branch && k > this.at) break;
      if (P[k].x === x && P[k].y === y && this.arrived(s, P, k)) j = k;
    }
    // The rounded row changes before the pod touches down. A beam target
    // needs solid footing and a free tractor. Replanning in mid-air skips the
    // current tile and can send the pod back and forth across a cave.
    if (j === P.length - 1 && P[j].beam && (s.mode !== 1 || s.tr) && !isOpen(s.map[x][y + 1])) {
      this.keys(s);
      return;
    }
    if (j >= 0) this.at = j + 1;
    if (this.at >= P.length) {
      this.stats.done++;
      this.keys(s);
      this.path = null;
      return;
    }
    const prev = P[this.at - 1];
    const next = P[this.at];
    if (prev.x !== x || prev.y !== y) {
      const near = Math.abs(next.x - x) + Math.abs(next.y - y) <= 1
        && Math.abs(prev.x - x) + Math.abs(prev.y - y) <= 1;
      if (!near) {
        this.stats.offRoute++;
        this.path = null;
        this.keys(s);
        return;
      }
    }
    this.lastNext = next;
    const m = s.map;
    if (y === 4 && (next.how === DRIVE || next.how === AIR) && s.mode === 1 && this.glideStart(s)) return;
    // Every second, the way home and fuel are timed again from here with the field of the last plan.
    if (!this.goal.startsWith('Going home') && this.home && s.time % 60 === 0) {
      const i = this.idx(x, y);
      const h = x >= this.win.x0 && x <= this.win.x1 ? this.home.dist[i] : Infinity;
      const he = x >= this.win.x0 && x <= this.win.x1 ? this.home.energy[i] : Infinity;
      const fuelPad = s.fuelmax >= 1000 ? 15 : 3;
      if (h < Infinity && ((!this.late && s.time + RET_K * h + RET_ADD >= this.tripEnd)
          || s.fuel + s.battery < 1.35 * he + fuelPad + idleUse(s) * h)) {
        this.path = null;
        this.keys(s);
        return;
      }
    }
    // The next tile must be safe when the pod gets there; if it is not, but the pod's own tile
    // is safe for a while, the pod waits where it is and plans again.
    const flim = this.mountainMode ? { hi: s.tempmax - 12, lo: s.tempmin } : undefined;
    if (next.how !== FALL && !this.safeAt(s, next.x, next.y, 30, flim)
        && this.safeAt(s, x, y, 0, flim) && this.safeAt(s, x, y, 600, flim)) {
      this.path = null;
      this.keys(s);
      this.status = 'Waiting: too hot or cold ahead';
      this.wait = 60;
      return;
    }
    // An earthquake dropping rocks: no dig is started, since a pod digging cannot dodge (except
    // when shielded, or in the Mountain with plenty of hull headroom).
    if ((next.how === DIG_DOWN || next.how === DIG_SIDE) && s.earthq && s.rockfall && s.eqtimr < 150
        && !isOpen(m[next.x][next.y]) && !s.shieldx
        && !(this.mountainMode && s.hullmax - s.hull > 400)) {
      this.keys(s);
      this.status = 'Waiting out an earthquake';
      this.stats.quakeWaits = (this.stats.quakeWaits ?? 0) + 1;
      return;
    }
    // A different bomb or weapon can also move inside the blast radius.
    if (this.raidMode && (next.how === BLAST || next.how === BLAST_TNT)
        && !isOpen(m[next.x][next.y]) && !this.noNuke(s, next.x, next.y + 1, next.how === BLAST ? 1 : 2)) {
      this.path = null;
      this.keys(s);
      return;
    }
    switch (next.how) {
      case UP:
        if (!isOpen(m[next.x][next.y])) {
          this.path = null;
          this.keys(s);
          break;
        }
        this.flyUp(s, next);
        break;
      case BLAST:
        if (isOpen(m[next.x][next.y])) {
          next.how = UP;
          this.flyUp(s, next);
        } else if (m[next.x][next.y] === 30 || m[next.x][next.y] === 33
            || (next.openMine && !this.mineBlastOk(s, next.x, next.y + 1))) {
          // Tile turned into marble or obsidian (e.g. Ice Bomb on lava rock, or earthquake): replan.
          this.path = null;
          this.keys(s);
        } else {
          const hover = isOpen(m[x][y + 1]);
          const dx = next.x - s.posx;
          const fire = y === next.y + 1 && x === next.x && !s.expls && s.digtimr === 0;
          // Hold Up as soon as we fire so the pod rises into the newly blasted tile instead of
          // dropping into the crater blown out beneath its feet.
          this.keys(s, { up: fire || (hover && s.posy > next.y + 0.85), left: dx < -0.15, right: dx > 0.15 });
          this.status = 'Blasting a way up with dynamite';
          if (fire) {
            // When climbing 3+ solid rows straight up in the Mountain (e.g. the final climb to
            // Victory), prefer TNT (clears 2 rows at once) if safe from bombs and nearby magma,
            // while keeping Dynamite on short climbs so marble ledges stay intact!
            const next2 = P[this.at + 1];
            const next3 = P[this.at + 2];
            const multiUp = this.mountainMode && next2 && next3
              && next2.x === next.x && next2.y === next.y - 1 && (next2.how === BLAST || next2.how === BLAST_TNT)
              && next3.x === next.x && next3.y === next.y - 2 && (next3.how === BLAST || next3.how === BLAST_TNT)
              && s.tnt > 0 && this.noNuke(s, x, y, 2) && !this.lavaInBox(s, x, y, 3);
            if (multiUp) this.tap(s, K.X);
            else if (s.dyn > 0) this.tap(s, K.Z);
            else this.path = null;
          } else if (s.dyn === 0 && s.tnt === 0) this.path = null;
        }
        break;
      case BLAST_TNT:
        if (isOpen(m[next.x][next.y])) {
          next.how = UP;
          this.flyUp(s, next);
        } else {
          const hover = isOpen(m[x][y + 1]);
          const dx = next.x - s.posx;
          const fire = y === next.y + 1 && x === next.x && !s.expls && s.tnt > 0 && s.digtimr === 0;
          this.keys(s, { up: fire || (hover && s.posy > next.y + 0.85), left: dx < -0.15, right: dx > 0.15 });
          this.status = 'Blasting rock with TNT';
          if (fire) this.tap(s, K.X);
          else if (s.tnt === 0) this.path = null;
        }
        break;
      case FALL:
        if (!isOpen(m[next.x][next.y])) {
          this.path = null;
          this.keys(s);
          break;
        }
        this.keys(s);
        break;
      case DRIVE:
      case AIR:
        if (!isOpen(m[next.x][next.y])) {
          this.path = null;
          this.keys(s);
          break;
        }
        this.sideways(s, next);
        break;
      case DIG_DOWN:
      case DIG_SIDE:
        if (isOpen(m[next.x][next.y])) {
          next.how = next.how === DIG_DOWN ? FALL : isOpen(m[x][y + 1]) ? AIR : DRIVE;
          this.keys(s);
          break;
        }
        // In mountain mode, floating in static magma beside a wall: freeze footing with an Ice Bomb.
        if (this.mountainMode && next.how === DIG_SIDE && isOpen(m[x][y + 1])) {
          this.keys(s, { up: s.posy > y + 0.05 });
          if (s.map[x][y + 1] === MAGMA && s.iceb > 0 && !s.ibomb && s.fuel + s.battery >= 100) {
            this.status = 'Freezing magma for footing';
            this.tap(s, K.D2);
          } else if (s.ibomb) {
            this.status = 'Waiting for magma to freeze';
          } else {
            this.path = null;
          }
          break;
        }
        if (prev.x === x && prev.y === y && this.sideBranch(s, x, y, next)) break;
        this.dig(s, next);
        break;
      default: this.path = null;
    }
  }

  /**
   * A side branch before a dig: a mineral just left or right on the pod's own row, with ground
   * under it, worth more per tick than the target, the dig out to it and the drive back
   * counted. It is put into the route, and the route goes on from where it left.
   */
  sideBranch(s, x, y, next) {
    if (y < 6 || !(this.goalScore > 0) || this.goal.startsWith('Going home')) return false;
    const here = y * 5000 + x;
    if (this.branchFrom === here) return false;
    this.branchFrom = here;
    const m = s.map;
    const t = tempAt(clockAt(s, 0).hrs, x, y);
    let best = null;
    for (const dx of [-1, 1]) {
      const nx = x + dx;
      if (nx < this.win.x0 || nx > this.win.x1 || (nx === next.x && y === next.y)) continue;
      const v = m[nx][y];
      if (isOpen(v) || isOpen(m[nx][y + 1])) continue;
      if (!isOpen(m[x][y]) || isOpen(m[x][y + 1])) continue;
      const worth = this.worth(s, v, nx);
      if (worth <= 0 || !this.safeAt(s, nx, y, 60)) continue;
      const c = this.digCost(s, nx, y, false, t);
      if (c === Infinity) continue;
      const score = worth / (c + TICKS[DRIVE] + 30);
      if (score > (best ? best.score : this.goalScore)) best = { score, nx };
    }
    if (!best) return false;
    this.path.splice(this.at, 0, { x: best.nx, y, how: DIG_SIDE, branch: true },
      { x, y, how: DRIVE, branch: true });
    this.stats.branches = (this.stats.branches ?? 0) + 1;
    return true;
  }

  /**
   * For a long straight run along the surface, turn and start the glider.
   */
  glideStart(s) {
    // In rain too: lightning strikes a pod on the surface rows gliding or not, and the glide
    // spends half the time there.
    const k = this.glideRun(s);
    if (k < 0) return false;
    const dir = Math.sign(this.path[this.at].x - s.iposx);
    this.keys(s);
    if ((dir > 0) !== s.right_side) {
      this.tap(s, dir > 0 ? K.RIGHT : K.LEFT);
      return true;
    }
    this.tap(s, K.SHIFT);
    if (s.flame) this.glideEnd = k;
    return true;
  }

  /** The end of a glide run starting at the route's next step, or -1 if there is none. */
  glideRun(s) {
    if (!this.canGlide(s)) return -1;
    const P = this.path;
    const dir = Math.sign(P[this.at].x - s.iposx);
    if (!dir) return -1;
    let k = this.at;
    while (k + 1 < P.length && (P[k + 1].how === DRIVE || P[k + 1].how === AIR)
      && P[k + 1].y === 4 && P[k + 1].x - P[k].x === dir) k++;
    if (k - this.at + 1 < GLIDE_RUN) return -1;
    const m = s.map;
    for (let i = this.at; i <= k; i++) {
      const xx = P[i].x;
      if (m[xx][4] !== SPACE || s.mapmode[xx][5] === MAGMA) return -1;
    }
    return k;
  }

  /** Shift rounds the position. Turn off over the destination, not a shaft just short of it. */
  glideStep(s) {
    const P = this.path;
    const end = P[this.glideEnd];
    this.keys(s);
    if (!s.flame) {
      // Stopped by itself (the map's edge, or a crash): plan again from here.
      this.glideEnd = undefined;
      this.path = null;
      return;
    }
    const left = (end.x - s.posx) * (s.right_side ? 1 : -1);
    if (left <= 0.45) {
      this.tap(s, K.SHIFT);
      this.at = this.glideEnd;
      this.glideEnd = undefined;
    }
  }

  arrived(s, P, k) {
    const t = P[k];
    if (t.how === DRIVE || t.how === AIR || t.how === DIG_SIDE) {
      const n = P[k + 1];
      const same = n && (n.how === DRIVE || n.how === AIR) && n.y === t.y && k > 0
        && Math.sign(n.x - t.x) === Math.sign(t.x - P[k - 1].x);
      return same || Math.abs(s.posx - t.x) <= 0.12;
    }
    if (t.how === UP) {
      const n = P[k + 1];
      return (n && n.how === UP) || s.posy <= t.y + 0.06;
    }
    return true;
  }

  flyUp(s, t) {
    if (s.flame) this.tap(s, K.SHIFT);
    const dx = t.x - s.posx;
    this.keys(s, { up: true, left: dx < -0.25, right: dx > 0.25 });
  }

  sideways(s, t) {
    if (s.flame) this.tap(s, K.SHIFT);
    const m = s.map;
    const air = isOpen(m[s.iposx][s.fposy + 1]);
    // In rain with the Lightning Charger, the pod keeps in the air on the surface rows, but
    // lands for a glide run ahead, since the glider takes the charge too and is twice as fast,
    // and near the base's door, which it enters only on the ground.
    const hop = s.rain && s.echarger && t.y <= 4 && Math.abs(s.iposx - BASEX[s.baseidx]) > 3
      && this.glideRun(s) < 0;
    const up = (air && s.posy > t.y + 0.1) || (hop && s.posy > t.y - 0.4);
    const dx = t.x - s.posx;
    const dir = Math.abs(dx) > 0.06 ? Math.sign(dx) : 0;
    this.keys(s, { up, left: dir < 0, right: dir > 0 });
  }

  dig(s, t) {
    if (s.flame) this.tap(s, K.SHIFT);
    const m = s.map;
    const standing = s.mode === 1 && !isOpen(m[s.iposx][s.iposy + 1]) && !this.held.has(K.UP);
    this.keys(s);
    if (!standing) return;
    if (this.digWait > 0) {
      if (--this.digWait === 0) {
        this.stats.digFail++;
        this.avoid.set(t.y * 5000 + t.x, this.tickNo + 3000);
        this.path = null;
      }
      return;
    }
    // The dig is checked again with the pod as it is now: damage taken since the plan, say.
    if (this.win && t.x >= this.win.x0 && t.x <= this.win.x1) {
      const tNow = tempAt(clockAt(s, 0).hrs, s.iposx, s.iposy);
      // On the way home the drill's reserve may be spent, as the home field planned it: checked
      // without it, every dig home would be refused once the drill is down to its reserve, and
      // the pod would wander between routes home until its fuel ran out.
      this.homeSearch = this.goal.startsWith('Going home');
      const cNow = this.digCost(s, t.x, t.y, t.how === DIG_DOWN, tNow);
      this.homeSearch = false;
      if (cNow === Infinity) {
        this.avoid.set(t.y * 5000 + t.x, this.tickNo + 2000);
        this.path = null;
        return;
      }
    }
    // The engine is checked again for the temperature the dig will end at.
    const tEnd = tempAt(clockAt(s, 50).hrs, t.x, t.y) - 5;
    const yEnd = t.how === DIG_DOWN ? t.y + 0.3 : t.y;
    if (load(digUse(tEnd, yEnd) + extras(s, tEnd)) > s.engmax - 1) {
      this.stats.engine++;
      this.avoid.set(t.y * 5000 + t.x, this.tickNo + 2000);
      this.path = null;
      return;
    }
    this.lastDig = t;
    if (t.how === DIG_DOWN) {
      this.tap(s, K.DOWN);
    } else {
      const right = t.x > s.iposx;
      if (s.right_side !== right) this.tap(s, right ? K.RIGHT : K.LEFT);
      this.tap(s, K.SPACE);
    }
    if (s.mode !== 2 && s.mode !== 4) this.digWait = 4;
  }

  // ---- the expedition to the second base ------------------------------------------------------

  /** Whether the pod and the money are ready for the expedition, from the first base. */
  expReady(s) {
    if (s.baseidx !== 0 || !s.baseok[1]) return false;
    this.expForgot(s);
    if (this.exp && (this.exp.done || this.tickNo < (this.exp.restUntil ?? 0))) return false;
    for (const [k, tier] of Object.entries(EXP_TIERS)) if (s[k] < tier) return false;
    return true;
  }

  /**
   * A game loaded from a save made before the second base was reached has not reached it: the
   * expedition is to be made again.
   */
  expForgot(s) {
    if (this.exp?.done && s.xmax < EXP.base2) this.exp = null;
  }

  /** Whether the upgrades the expedition needs are in. */
  expTiersMet(s) {
    return Object.entries(EXP_TIERS).every(([k, tier]) => s[k] >= tier);
  }

  /** The gadgets the expedition needs in hand: [shop row, name, count, price]. */
  expNeeds(s) {
    const tunnel = this.tunnelLanding(s) !== null;
    // With the tunnel under way, out by Teleporter 2 and home by another, or, costing less to
    // complete, out by the surface again with three Teleporter 1s and home by Teleporter 2.
    const byTel2 = Math.max(0, 2 - s.tel2) * GADGETPRICE[1];
    const bySurface = Math.max(0, 3 - s.tel1) * GADGETPRICE[0] + Math.max(0, 1 - s.tel2) * GADGETPRICE[1];
    const out2 = tunnel && byTel2 <= bySurface;
    // With the rest of the tunnel short enough to dig in one safe spell, out by Teleporter 2 and
    // on into the second base, with no way home needed.
    const last = tunnel && this.lastLeg(s);
    return [
      [15, 'the Jet Glider', s.jet, 1],
      [18, 'a Matter Transmitter', s.mtrans, tunnel ? 0 : 1],
      [4, 'a Shield', s.shield, tunnel ? 0 : 1],
      [0, 'Teleporter 1', s.tel1, out2 || last ? 0 : 3],
      [1, 'Teleporter 2', s.tel2, out2 && !last ? 2 : 1],
      [5, 'Hull Repair', s.hullfix, s.hullmax < 600 ? 1 : 0],
    ].map(([row, name, have, want]) => ({ row, name, have, want, price: GADGETPRICE[row] }));
  }

  /**
   * The next gadget to buy for the expedition, or null. It is armed once the pod is ready and
   * the whole kit leaves the money kept back for upkeep; it then saves before leaving.
   */
  expKit(s) {
    if (!this.expReady(s)) return null;
    const needs = this.expNeeds(s);
    let cost = 0;
    for (const n of needs) cost += Math.max(0, n.want - n.have) * n.price;
    if (!this.exp?.active) {
      // Mine below the tunnel to pay for the next jump. Leave another
      // $15,000 in the bank in case the first haul is light.
      if (s.money - cost < this.upkeep(s) + 15000) return null;
      this.exp = { active: true, wantSave: true, fails: 0, done: false, lostAt: this.stats.reloads };
    }
    // The last leg, into the second base, keeps $60,000 back too: a Heating Unit and upkeep
    // there. A pod that arrives without them can leave only late in the morning, digs just
    // the rows above the cave under that base, and loses more to earthquakes than it sells.
    const keep = this.exp?.active && this.tunnelLanding(s) && this.lastLeg(s) ? (s.heater ? 10000 : 60000) : 0;
    for (const n of needs) {
      if (n.have < n.want && s.money - n.price >= this.upkeep(s) * 0.5 + keep) {
        return { tab: 3, row: n.row, name: n.name, price: n.price };
      }
    }
    return null;
  }

  /** Whether every gadget the expedition needs is in hand. */
  expKitDone(s) {
    return this.expNeeds(s).every((n) => n.have >= n.want);
  }

  /** Where Teleporter 2 from the surface would drop the pod: the tunnel under the hill, or null. */
  tunnelLanding(s) {
    const x = s.xmax;
    if (x < EXP.hill + 1 || x > EXP.out) return null;
    for (let y = 5; y < 100; y++) {
      if (s.map[x][y] === SPACE) {
        return y <= EXP.row + 1 && !isOpen(s.map[x][4]) ? { x, y } : null;
      }
    }
    return null;
  }

  /**
   * Whether the rest of the tunnel can be dug in one safe spell there, at 52 ticks a column
   * with 1,200 ticks to spare. The last leg then needs no way home.
   */
  lastLeg(s) {
    const land = this.tunnelLanding(s);
    if (!land) return false;
    const day = Math.floor(s.time / (DAY_MIN * TICKS_PER_MIN));
    if (this.legDay !== day || this.legX !== land.x) {
      this.legDay = day;
      this.legX = land.x;
      this.expDepart(s);
      this.legFits = (EXP.out - land.x) * 52 + 1200 <= this.expSpell * TICKS_PER_MIN;
    }
    return this.legFits;
  }

  /**
   * The departure time for the expedition: the base's surface safe as it leaves, the way out
   * safe for 15 minutes when it goes by the surface, then the longest safe spell in the tunnel.
   */
  expDepart(s) {
    const lim = this.limits(s);
    const work = { hi: lim.hi, lo: lim.lo };
    const land = this.tunnelLanding(s);
    const tx = land ? land.x : EXP.dig + 100;
    const at = (m, x, y, L) => {
      const mm = ((m % DAY_MIN) + DAY_MIN) % DAY_MIN;
      const tt = tempAt(Math.floor(mm / 60) + (mm % 60) / 60, x, y);
      return tt <= L.hi && tt >= (y <= 4 ? lim.loTransit : L.lo) && !(y <= 6 && molten(x, mm));
    };
    let best = s.xhours * 60 + s.xminutes;
    let bestLen = -1;
    for (let m = 0; m < DAY_MIN; m++) {
      if (!at(m, BASEX[0] + 2, 4, lim)) continue;
      let k = 0;
      if (!land) {
        let ok = true;
        for (let d = 0; d <= 15 && ok; d += 3) {
          for (const x of [EXP.hop1, EXP.hop2, 1430, EXP.dig]) {
            if (d < 6 && x === EXP.dig) continue;
            if (!at(m + d, x, 4, lim)) ok = false;
          }
        }
        if (!ok) continue;
        k = 12;
      }
      let len = 0;
      while (len < DAY_MIN && at(m + k + len, tx, EXP.row, work)) len++;
      if (len > bestLen) {
        bestLen = len;
        best = m;
      }
    }
    this.expSpell = bestLen;
    return best;
  }

  /** One tick of the expedition, from leaving the first base to entering the second. */
  expedition(s) {
    const e = this.exp;
    if (s.teltimr > 0) {
      // During a teleport's 20 ticks Up stays held where the landing may be over magma.
      this.keys(s, { up: e.hover });
      return;
    }
    if (s.iposy <= 4 && !s.echarger && s.shield && !s.shieldx && s.lightningtimr
       && Math.abs(s.digx - s.lightningx) <= 62) this.tap(s, K.V);
    if (this.exp?.prospectUntil && s.shield > 0 && !s.shieldx && s.fuel + s.battery > 70
        && s.hullmax - s.hull <= 500) this.shieldRocks(s);
    if (s.mode === 2 || s.mode === 4) return;
    if (s.mode === 5 && s.fallspd > 7.9 && !this.held.has(K.UP)) this.tap(s, K.UP);
    const x = s.posx;
    const ix = s.iposx;
    // In the tunnel, or come up at its end beside the second base.
    if (s.iposy >= 5 || ix >= EXP.out - 6) {
      this.tunnel(s);
      return;
    }
    // On the surface, near the first base: out by Teleporter 2 to the tunnel, or the hops.
    if (ix < 600) {
      const land = this.tunnelLanding(s);
      if (land && (s.tel2 >= 2 || (s.tel2 >= 1 && this.lastLeg(s)))) {
        this.status = 'Expedition: Teleporter 2 to the tunnel';
        e.hover = false;
        // Two trips out that get no further: given up for a while.
        if (e.lastOut !== undefined && s.xmax < e.lastOut + 10 && ++e.stalls >= 2) {
          this.expAbort(s, 'no progress in the tunnel');
          return;
        }
        e.lastOut = s.xmax;
        e.stalls = e.stalls ?? 0;
        this.keys(s);
        if (s.flame) this.tap(s, K.SHIFT);
        else this.tap(s, K.W);
        return;
      }
      if (s.tel1 < 2) {
        this.expAbort(s, 'no Teleporter 1s');
        return;
      }
      this.status = 'Expedition: to the first jump';
      if (this.cruise(s, EXP.hop1)) this.hop(s, false);
      return;
    }
    if (ix < 1400) {
      this.status = 'Expedition: to the second jump';
      if (this.cruise(s, EXP.hop2)) this.hop(s, true);
      return;
    }
    if (ix < 1500) {
      // Over the lake: the third jump at once, hovering.
      this.status = 'Expedition: jumping the lake';
      this.hop(s, true);
      return;
    }
    // Past the jumps: fly to the column to dig down at, land and dig.
    e.hover = false;
    const dx = EXP.dig - x;
    this.status = 'Expedition: to the tunnel\'s start';
    if (Math.abs(dx) > 0.15) {
      if (s.flame) this.tap(s, K.SHIFT);
      this.keys(s, { up: s.posy > 3.05 || isOpen(s.map[ix][5]), left: dx < 0, right: dx > 0 });
      return;
    }
    this.keys(s);
    if (s.mode === 1 && s.iposy === 4 && !isOpen(s.map[ix][5])) this.tap(s, K.DOWN);
  }

  /**
   * Moves along the surface to column tx, gliding when far: true once the pod stands there
   * facing east.
   */
  cruise(s, tx) {
    const dx = tx - s.posx;
    if (s.flame) {
      // The glider stops when Shift is pressed again, a few columns short.
      if (dx < 4) this.tap(s, K.SHIFT);
      this.keys(s);
      return false;
    }
    // A Mega Fuel Tank found on the first crossing can overload the
    // original engine once the pod refills at home. Drive to the jump.
    if (dx > 12 && s.mode === 1 && s.right_side && this.canGlide(s) && this.glideClear(s, tx)) {
      this.keys(s);
      this.tap(s, K.SHIFT);
      return false;
    }
    if (Math.abs(dx) > 0.3) {
      this.keys(s, { left: dx < 0, right: dx > 0, up: isOpen(s.map[s.iposx][5]) });
      return false;
    }
    this.keys(s);
    if (!s.right_side) {
      this.tap(s, K.RIGHT);
      return false;
    }
    return s.mode === 1 || s.mode === 3;
  }

  /** Whether the glider can reach column tx without hitting a wall or passing over magma. */
  glideClear(s, tx) {
    for (let x = s.iposx; x <= tx; x++) {
      if (s.map[x][4] !== SPACE || s.mapmode[x][5] === MAGMA) return false;
    }
    return true;
  }

  /** Jumps east by Teleporter 1, holding Up through it where the landing may be over magma. */
  hop(s, hover) {
    this.exp.hover = hover;
    if (!s.right_side) {
      this.tap(s, K.RIGHT);
      return;
    }
    if (s.flame) {
      this.tap(s, K.SHIFT);
      return;
    }
    this.keys(s, { up: hover });
    if (s.digtimr === 0 && s.tel1 > 0 && s.map[s.iposx][s.iposy] === SPACE) this.tap(s, K.Q);
  }

  /**
   * In the tunnel: on towards the second base, until the spell ends or the fuel, drill or hull
   * runs low, then home by Teleporter 2.
   */
  tunnel(s) {
    if (this.exp.deepWait && this.deepWait(s)) return;
    // Once a single trip can finish the tunnel, use the rest of this tank on
    // the rich strata beneath it. Stay west of the return mark so a Teleporter 2
    // will still land on the tunnel floor, even after a long descent.
    // Keep this deadline with the expedition. Switching Autopilot off
    // clears the current trip, but the return jump still has to be made.
    if (!this.exp.prospectUntil && s.tel2 > 0 && s.iposy === EXP.row && s.iposx === s.xmax + 1
        && s.xmax >= EXP.out - 345 && s.fuel + s.battery > 275 && this.lastLeg(s)) {
      this.exp.prospectUntil = s.time + 15000;
      this.path = null;
    }
    let why = this.tunnelHome(s);
    if (!why && this.exp.prospectUntil) {
      this.transmit(s);
      if (this.prospect(s)) return;
      why = 'returning with the tunnel haul';
    }
    // At the end of the morning spell: down to wait out the heat, and on along the tunnel in the
    // evening spell, instead of home by Teleporter 2 and back out by another.
    if (why === 'the spell is ending' && !this.exp.prospectUntil && !(this.exp.noDeepUntil > s.time) && this.goDeep(s)) return;
    if (why) {
      this.keys(s);
      this.path = null;
      if (s.tel2 > 0) {
        this.status = `Expedition: Teleporter 2 home (${why})`;
        this.exp.wantSave = true;
        this.tap(s, K.W);
      } else {
        this.status = `Expedition: stuck in the tunnel (${why})`;
      }
      return;
    }
    if (s.drill < 60 && s.drillfix > 0) this.tap(s, K.S);
    if (s.hullmax - s.hull < 120 && s.hull >= 250 && s.hullfix > 0) this.tap(s, K.A);
    if (!this.path || this.at >= this.path.length) {
      this.stats.plans++;
      const x0 = Math.max(0, s.iposx - 20);
      const x1 = Math.min(4999, EXP.base2 + 3);
      this.win = { x0, x1, w: x1 - x0 + 1 };
      this.prepare(s);
      const n = this.win.w * ROWS;
      const none = { dist: new Float64Array(n), energy: new Float64Array(n) };
      const goal = s.iposx < EXP.out && s.iposy >= 5 ? { x: EXP.out, y: EXP.row } : { x: EXP.base2, y: 4 };
      const fwd = this.search(s, s.iposx, s.iposy, none, 3 * DAY_MIN * TICKS_PER_MIN, goal);
      if (fwd.best < 0 || fwd.best === this.idx(s.iposx, s.iposy)) {
        this.status = 'Expedition: no way on in the tunnel';
        this.wait = 120;
        this.keys(s);
        return;
      }
      this.path = this.route(fwd, fwd.best);
      this.at = 1;
      this.goal = `Expedition: tunnelling to column ${goal.x}`;
      this.status = this.goal;
    }
    this.follow(s);
  }

  /** Mine below the tunnel with an immediate route home via Teleporter 2. */
  prospect(s) {
    if (s.time >= this.exp.prospectUntil || s.money + getMineralProfit(s) >= 310000
        || s.drill < 60 || s.hullmax - s.hull < 120 || s.fuel + s.battery < 60) return false;
    if (!this.path || this.at >= this.path.length) {
      const x1 = s.xmax + 1;
      this.win = { x0: 2040, x1, w: x1 - 2039 };
      this.prepare(s);
      const n = this.win.w * ROWS;
      const home = { dist: new Float64Array(n), energy: new Float64Array(n) };
      const fwd = this.search(s, s.iposx, s.iposy, home, this.exp.prospectUntil - s.time);
      if (fwd.best < 0) return false;
      this.path = this.route(fwd, fwd.best);
      this.at = 1;
      this.goal = this.status = 'Expedition: mining for ' + fwd.bestName;
    }
    this.follow(s);
    return true;
  }

  /**
   * In the tunnel, as its spell ends: a shaft straight down to the shallowest row that stays
   * safe until the evening spell in the tunnel, with the climb back safe then, and the energy for
   * the dig down, the wait, the climb and some tunnel after. Under the hill the molten surface
   * does not fill the shaft in. Taken, it returns true.
   */
  goDeep(s) {
    const x = s.iposx;
    const y = s.iposy;
    if (x >= EXP.out - 6 || y < 5) return false;
    const lim = { hi: s.tempmax - 12, lo: s.tempmin };
    // The evening: the next time row 5 here is safe for 1,500 ticks.
    let eve = -1;
    for (let dt = 1500; dt < DAY_MIN * TICKS_PER_MIN; dt += 150) {
      if (this.safeAt(s, x, 5, dt, lim) && this.safeAt(s, x, 5, dt + 1500, lim)) {
        eve = dt;
        break;
      }
    }
    if (eve < 0) return false;
    const stays = (tx, ty, d0, d1) => {
      for (let d = d0; d < d1; d += 300) if (!this.safeAt(s, tx, ty, d, lim)) return false;
      return this.safeAt(s, tx, ty, d1, lim);
    };
    // The rows above, climbed back in the evening, each safe as the pod passes it.
    const climbOk = (tx, ty) => {
      for (let yy = ty - 1; yy >= 5; yy--) if (!this.safeAt(s, tx, yy, eve + (ty - yy) * TICKS[UP], lim)) return false;
      return true;
    };
    // The nearest tile below the tunnel, by a route timed tile by tile, where the pod can stand
    // and wait until the evening and climb back: the route dug is the way back up.
    const test = (tx, ty, d) => ty > y + 2 && !isOpen(s.map[tx][ty + 1] ?? 0)
      && stays(tx, ty, d, eve + (ty - 5) * TICKS[UP] + 300) && climbOk(tx, ty);
    const n = this.win.w * ROWS;
    const none = { dist: new Float64Array(n), energy: new Float64Array(n) };
    const fwd = this.search(s, x, y, none, 8000, { test, timed: true }, lim);
    if (fwd.best < 0 || fwd.best === this.idx(x, y)) return false;
    const bx = (fwd.best % this.win.w) + this.win.x0;
    const by = Math.floor(fwd.best / this.win.w);
    const du = fwd.dist[fwd.best];
    const need = fwd.energy[fwd.best] + this.waitEnergy(s, by, du, eve)
      + (by - 5 + Math.abs(bx - x)) * TICKS[UP] * flyUse(s) + 150;
    if (s.fuel + s.battery < 1.2 * need) return false;
    this.path = this.route(fwd, fwd.best);
    this.at = 1;
    this.home = null;
    this.exp.deepWait = { until: s.time + eve, row: by, x: bx, climbing: false, back: this.path.slice() };
    this.stats.deepWaits = (this.stats.deepWaits ?? 0) + 1;
    this.status = `Expedition: down to ${this.where(bx, by)} to wait out the heat`;
    return true;
  }

  /** The wait deep below the tunnel: down, wait, and back up to it. Returns true while busy. */
  deepWait(s) {
    const w = this.exp.deepWait;
    if (this.path && this.at < this.path.length) {
      this.follow(s);
      return true;
    }
    // Short of its row, the route dropped: down again, once.
    if (!w.climbing && s.iposy < w.row && s.iposx === w.x && !w.retried && w.straight) {
      w.retried = true;
      if (this.digDown(s, w.row, 'Expedition: down to wait out the heat')) return true;
    }
    // Its tile turning unsafe, or out of fuel: the wait is given up, and the tunnel's rules,
    // Teleporter 2 home among them, take over.
    if (!w.climbing && (!this.safeAt(s, s.iposx, s.iposy, 500) || s.fuel + s.battery < 30)) {
      this.exp.deepWait = null;
      this.exp.noDeepUntil = s.time + 3000;
      this.path = null;
      return false;
    }
    if (!w.climbing && s.time < w.until) {
      this.keys(s);
      this.path = null;
      this.status = `Expedition: waiting deep for the evening spell (${this.clockText(s, w.until)})`;
      return true;
    }
    if (!w.climbing && s.iposy > 5) {
      w.climbing = true;
      // Back the way it came: up where it dug down, sideways where it dug sideways.
      const path = [{ x: s.iposx, y: s.iposy, how: 0 }];
      for (let k = w.back.length - 2; k >= 0; k--) {
        const p = w.back[k];
        const q = path[path.length - 1];
        path.push({ x: p.x, y: p.y, how: p.y < q.y ? UP : p.y > q.y ? FALL : isOpen(s.map[p.x][p.y + 1] ?? 0) ? AIR : DRIVE });
      }
      this.path = path;
      this.at = 1;
      this.status = 'Expedition: back up to the tunnel';
      this.follow(s);
      return true;
    }
    this.exp.deepWait = null;
    this.path = null;
    return false;
  }

  /** Why the pod should leave the tunnel now, or ''. */
  tunnelHome(s, lim = undefined, exit = EXP.out) {
    if (!this.safeAt(s, s.iposx, s.iposy, 500, lim)) return 'the spell is ending';
    if (s.fuel + s.battery < 30) return 'low on fuel';
    // Each warm tile costs one point. Keep enough for the last few digs
    // and the climb out, even with the 500-point drill.
    const reserve = Math.min(40, Math.max(0, exit - s.iposx) + 2);
    if (s.drill < reserve && s.drillfix === 0) return 'the drill is worn';
    if (s.hullmax - s.hull < 90 && s.hullfix === 0) return 'damaged';
    if (s.frostlevel > 150) return 'freezing';
    return '';
  }

  /** Gives up the expedition for now and goes back to mining. */
  expAbort(s, why) {
    this.status = `Expedition given up: ${why}`;
    this.exp = { active: false, done: false, restUntil: this.tickNo + 200000 };
  }

  // ---- the endgame expedition (Base 2 -> column 4,980 victory) ---------------------------------

  /** Whether a specific Mega part tile id still exists in the Base 2 zone (cols 2,000..2,999). */
  hasMegaTile(s, id) {
    const m = s.map;
    for (let x = 2000; x < 3000; x++) {
      const col = m[x];
      for (let y = 55; y < ROWS; y++) if (col[y] === id) return true;
    }
    return false;
  }

  launchBudget(s) {
    // About $3M for the Mountain kit, plus the weapon raids and several
    // teleports to the staging shaft. Credit gear already in hand.
    const stock = Math.min(5, s.tel2) * GADGETPRICE[1] + Math.min(20, s.iceb) * GADGETPRICE[8]
      + Math.min(20, s.shield) * GADGETPRICE[4] + Math.min(20, s.hullfix) * GADGETPRICE[5];
    const price = (col, tier) => s[TIER[col]] >= tier ? 0 : getUpgradePrice(7 * col + tier - 1);
    return 4200000 - stock + price(E, 7) + price(F, 7) + price(H, 7) + price(D, 5)
      + price(X, 6) + price(R, 5);
  }

  /** Is another trip to look for a free tank, hull or cooler worthwhile? */
  megaNeededLeft(s) {
    if (s.money >= this.launchBudget(s)) return false;
    if (s.xmax >= 3500 || (this.emptyTrips ?? 0) >= 2 || (this.noMegaTrips ?? 0) >= 2) return false;
    const need43 = s.fuelmax < 6000;
    const need45 = s.hullmax < 2000;
    // Never wait for Mega Cooling System (46) unless the pod already has the 6,000 L fuel tank
    // that digCost/worth require before touching it (otherwise an unreachable 43 deadlocks 46).
    const need46 = s.tempmax < 1200 && coolingReady(s);
    if (!need43 && !need45 && !need46) return false;
    const m = s.map;
    for (let x = 2000; x < 3000; x++) {
      const col = m[x];
      for (let y = 55; y < ROWS; y++) {
        const v = col[y];
        if ((v === 43 && need43) || (v === 45 && need45) || (v === 46 && need46)) return true;
      }
    }
    return false;
  }

  /** Whether the pod's shop upgrades meet the endgame expedition's minimums (ignoring pending Mega parts). */
  exp2UpgradesMet(s) {
    for (const [k, tier] of Object.entries(EXP2_TIERS)) if (s[k] < tier) return false;
    return s.fuelmax >= EXP2_FUEL && s.hullmax >= EXP2_HULL;
  }

  /** Whether the pod's upgrades (and reachable Base 2 Mega parts) meet the endgame expedition's minimums. */
  exp2TiersMet(s) {
    if (!this.exp2UpgradesMet(s)) return false;
    return !this.megaNeededLeft(s);
  }

  /**
   * Whether the pod can launch Stage 0 Power Weapon Raids (needs only a 2,000 L fuel tank once
   * the free Mega Fuel Tank is out of 2,000 L reach: raiding the Lava Energy Converter unlocks
   * +5,900 MW Lava Rock battery charging at Base 2 to reach the free Mega Fuel Tank, Mega Cooling
   * System, Mega Hull, and Mega Engine).
   */
  canRaidWeapons(s) {
    const w = this.nextWeapon(s);
    if (!w) return false;
    if (s.engine < 6 || s.drillx < EXP2_TIERS.drillx
        || s.radiator < EXP2_TIERS.radiator || s.batx < 6) return false;
    if (s.hullmax < EXP2_HULL) return false;
    if (s.fuelmax >= EXP2_FUEL) return s.engine >= EXP2_TIERS.engine && !this.megaNeededLeft(s);
    // On a 2,000 L tank with Battery 6 (6,000 MW) installed, raid Lava Energy Converter (58)
    // first so Base 2 trips can charge +5,900 MW from Lava Rocks (7,900 total energy) to collect
    // the free Mega Fuel Tank (43), Mega Cooling (46) and Mega Engine (42) before buying Engine 7.
    return w.id === 58 && s.fuelmax >= 2000 && (this.noMegaTrips ?? 0) >= 2;
  }

  /** Next Ancient Power Weapon to raid under the volcano zone (cols 3,070..3,520), or null. */
  nextWeapon(s) {
    const skip = this.exp2?.skipWeapons;
    const order = [
      [58, !s.converter, 'Lava Energy Converter'],
      [56, !s.cannon, 'Laser Cannon'],
      [60, !s.nanobots, 'Nanobots'],
    ];
    const m = s.map;
    for (const [id, want, name] of order) {
      if (!want || skip?.has(id)) continue;
      for (let x = 3060; x <= 3540; x++) {
        const col = m[x];
        for (let y = 55; y < ROWS; y++) {
          if (col[y] === id) return { id, x, y, name };
        }
      }
    }
    return null;
  }

  /** Whether the endgame expedition may be armed/continued from the second base. */
  exp2Ready(s) {
    if (s.baseidx !== 1 || !s.baseok[1]) return false;
    if (this.exp2 && this.tickNo < (this.exp2.restUntil ?? 0)) return false;
    return this.exp2TiersMet(s) || this.canRaidWeapons(s);
  }

  /** Where Teleporter 2 from Base 2's surface would drop the pod inside the Hill 3 tunnel, or null. */
  tunnel2Landing(s) {
    const x = s.xmax;
    if (x < EXP2.hill3 + 1 || x > EXP2.out3) return null;
    for (let y = 5; y < 100; y++) {
      if (s.map[x][y] === SPACE) {
        return y <= 45 ? { x, y } : null;
      }
    }
    return null;
  }

  /** Gadgets the endgame expedition needs in hand at Base 2: [shop row, name, have, want]. */
  exp2Needs(s) {
    const land = this.tunnel2Landing(s);
    const weapon = this.nextWeapon(s);
    const staged = !weapon && land !== null && land.x >= STAGE_LAND;
    // The longer flights to the weapons need enough Shields to cross the volcanoes
    // against a headwind. Leave Ice Bombs and the bulk of repair kits until the Mountain.
    if (weapon) {
      const rows = [
        [17, 'a Heating Unit', s.heater, 5],
        [0, 'Teleporter 1', s.tel1, 2],
        [1, 'Teleporter 2', s.tel2, 2],
        [4, 'Shield', s.shield, weapon.x >= 3300 && weapon.x <= 3480 ? 20 : 18],
        [5, 'Hull Repair', s.hullfix, 4],
        [6, 'Drill Repair', s.drillfix, s.drillmax < 5000 ? 2 : 1],
        [3, 'TNT', s.tnt, 6],
        [2, 'dynamite', s.dyn, 16],
      ];
      return rows.map(([row, name, have, want]) => ({ row, name, have, want, price: GADGETPRICE[row] }));
    }
    // A short final leg does not need a complete restock. Keep one
    // outbound jump, a return if still tunnelling, and one night reset.
    const lean = land && !this.exp2?.fails && s.money < 3 * GADGETPRICE[1];
    const rows = [
      [17, 'a Heating Unit', s.heater, 5],
      [0, 'Teleporter 1', s.tel1, land ? 0 : 2],
      [1, 'Teleporter 2', s.tel2, (staged ? 5 : 6) - (lean ? 2 : 0)],
      [4, 'Shield', s.shield, lean ? 18 : 20],
      [5, 'Hull Repair', s.hullfix, lean ? 16 : 20],
      [6, 'Drill Repair', s.drillfix, (s.drillmax < 5000 ? 3 : 2) - (lean ? 1 : 0)],
      [3, 'TNT', s.tnt, lean ? 22 : 30],
      [2, 'dynamite', s.dyn, lean ? 38 : 50],
      [8, 'Ice Bomb', s.iceb, lean ? 18 : 20],
    ];
    return rows.map(([row, name, have, want]) => ({ row, name, have, want, price: GADGETPRICE[row] }));
  }

  /** Next gadget to buy for the endgame expedition at Base 2, or null. */
  exp2Kit(s) {
    if (!this.exp2Ready(s) || this.visit?.farm || this.radSaving(s)) return null;
    const needs = this.exp2Needs(s);
    const land = this.tunnel2Landing(s);
    const weapon = this.nextWeapon(s);
    const staged = !weapon && land !== null && land.x >= STAGE_LAND;
    // Once staged, past 3,500, or launching/running a Stage 0 weapon raid, keep only a small refuel margin.
    const keep = staged || s.xmax >= 3500 || (weapon && (this.exp2?.active || weapon.id === 58))
      ? Math.min(30000, this.upkeep(s) * 0.25) : this.upkeep(s);
    let cost = 0;
    for (const n of needs) cost += Math.max(0, n.want - n.have) * n.price;
    if (!this.exp2?.active) {
      // Before first crossing col 3,000, wait until we can afford the Stage 0 raid kit plus a small
      // restock reserve (Weapon #1 unlocks Lava Energy Converter for +5,900 MW Base 2 battery charging).
      const fullExtra = land || s.xmax >= 3500 ? 0 : (weapon ? (weapon.id === 58 ? 40000 : 100000) : 350000);
      if (s.money - cost < keep + fullExtra) return null;
      this.exp2 = { active: true, wantSave: true, fails: 0, finalPush: staged };
    }
    if (staged) this.exp2.finalPush = true;
    // While the rest of the kit cannot all be paid for now, the trips go on mining for it, and
    // keep their upkeep: a pod that cannot pay for its repairs digs less and less.
    const reserve = s.money - cost < keep ? Math.max(keep, this.upkeep(s)) : keep;
    for (const n of needs) {
      if (n.have < n.want && s.money - n.price >= reserve) {
        return { tab: 3, row: n.row, name: n.name, price: n.price };
      }
    }
    // Base 3 has no shop. On the last stop, spare cash can buy extra
    // round trips to reset the clock while the Nanobots work. Never
    // delay departure to earn these, or buy them ahead of the kit.
    if (staged && cost === 0 && s.tel2 < 13 && s.money >= keep + GADGETPRICE[1]) {
      return { tab: 3, row: 1, name: 'Teleporter 2', price: GADGETPRICE[1] };
    }
    // With the Mountain's kit complete and the money to spare, the 10,000 MW battery: nothing is
    // refuelled beyond column 3,990, and the laser that cuts through the Mountain runs on energy.
    const bat7 = getUpgradePrice(7 * X + 6);
    if (!weapon && cost === 0 && s.batx < 7 && !s.upgrades[X][6] && s.money - bat7 >= keep + 2e6) {
      return { tab: 2, col: X, row: 6, name: 'batx 7', price: bat7 };
    }
    return null;
  }

  exp2KitDone(s) {
    return this.exp2Needs(s).every((n) => n.have >= n.want);
  }

  /**
   * Departure time from Base 2 for the endgame expedition: Base 2 surface safe, surface along the
   * volcano hops safe if going by surface, and a long safe spell at the target tunnel column.
   * For the final push, also ensures Base 3 (col 4,000) is safe on arrival so saving there works.
   */
  exp2Depart(s) {
    const lim = this.limits(s);
    const work = { hi: s.tempmax - 15, lo: s.tempmin };
    const land = this.tunnel2Landing(s);
    const weapon = this.nextWeapon(s);
    const staged = !weapon && land !== null && land.x >= STAGE_LAND;
    const tx = weapon ? weapon.x : staged ? EXP2.base3 : land ? land.x : EXP2.dig3 + 60;
    const ty = weapon ? 25 : EXP2.row;
    const at = (m, x, y, L) => {
      const mm = ((m % DAY_MIN) + DAY_MIN) % DAY_MIN;
      const tt = tempAt(Math.floor(mm / 60) + (mm % 60) / 60, x, y);
      return tt <= L.hi && tt >= (y <= 4 ? lim.loTransit : L.lo) && !(y <= 6 && molten(x, mm));
    };
    let best = s.xhours * 60 + s.xminutes;
    let bestLen = -1;
    for (let m = 0; m < DAY_MIN; m++) {
      if (!at(m, BASEX[1] + 2, 4, lim)) continue;
      if (weapon) {
        const volcLim = { hi: s.tempmax - 115, lo: s.tempmin, loTransit: lim.loTransit };
        let ok = true;
        for (let d = 0; d <= 15 && ok; d += 3) {
          if (!at(m + d, weapon.x, 1, volcLim) || !at(m + d, weapon.x, 4, lim)) ok = false;
        }
        if (!ok) continue;
      } else if (staged) {
        // Must also be safe at Base 3 (col 4,000) with margin so loadSafe() passes for saving there.
        const b3Lim = { hi: lim.hi - 4, lo: lim.lo, loTransit: lim.loTransit + 4 };
        let b3ok = true;
        for (let d = 0; d <= 15 && b3ok; d += 3) {
          if (!at(m + d, EXP2.base3 + 3, 4, b3Lim) || this.magmaHot(s, m + d, EXP2.out3)
              || this.magmaHot(s, m + d, EXP2.base3 + 3)) b3ok = false;
        }
        if (!b3ok) continue;
      } else if (!land) {
        let ok = true;
        // Over the volcanoes (cols 3,060..3,580) flowing magma adds 100 degrees at row 1.
        const volcLim = { hi: s.tempmax - 115, lo: s.tempmin, loTransit: lim.loTransit };
        for (let d = 0; d <= 12 && ok; d += 3) {
          if (!at(m + d, 3120, 1, volcLim) || !at(m + d, EXP2.hop2, 1, volcLim)
              || !at(m + d, 3600, 1, volcLim) || !at(m + d, EXP2.dig3, 4, lim)) ok = false;
        }
        if (!ok) continue;
      }
      let len = 0;
      while (len < DAY_MIN && at(m + len, tx, ty, work)) len++;
      // With Mega Cooling System (radf = 0.06 > 50 F), prefer cool departures to save radiator fuel.
      const t0 = tempAt(Math.floor(m / 60) + (m % 60) / 60, tx, ty);
      const score = len * 10 - (s.radf >= 0.05 && t0 > 50 ? t0 : 0);
      if (score > bestLen) {
        bestLen = score;
        best = m;
      }
    }
    return best;
  }

  /**
   * Departure time from Base 3 (col 4,000) into the Mountain: picks the warmest start time that
   * keeps col 4,003 surface safe for 15 minutes and gives a long continuous safe spell on row 42
   * (and row 5 for the initial 73 tiles) to minimize cold-ground fuel and drill wear.
   */
  mountainDepart(s) {
    // After a loss, start closer to the coldest part of the night.
    // Only the full set of heaters can safely cover this departure.
    if ((this.game?.mtnLosses ?? 0) % 2 && s.cannon && s.tempmin <= -400 && s.xmax < 4200) return 30;
    const lim = this.limits(s);
    const work = { hi: s.tempmax - 15, lo: s.tempmin };
    const at = (m, x, y, L) => {
      const mm = ((m % DAY_MIN) + DAY_MIN) % DAY_MIN;
      const tt = tempAt(Math.floor(mm / 60) + (mm % 60) / 60, x, y);
      return tt <= L.hi && tt >= (y <= 4 ? lim.loTransit : L.lo) && !(y <= 6 && molten(x, mm));
    };
    let best = s.xhours * 60 + s.xminutes;
    let bestScore = -Infinity;
    // Choose a cool start with at least 150 safe minutes on row 5. Allow
    // for the extra heat of nearby magma as far as the end of the tunnel.
    if (s.cannon) {
      const row5Hi = s.tempmax - 115;
      for (let m = 0; m < DAY_MIN; m++) {
        let ok = true;
        for (let d = 0; d <= 12 && ok; d += 3) {
          if (!at(m + d, EXP2.base3 + 3, 4, lim) || this.magmaHot(s, m + d, EXP2.base3 + 3)) ok = false;
        }
        if (!ok) continue;
        let len = 0;
        while (len < DAY_MIN) {
          const mm = (m + len) % DAY_MIN;
          const hrs = Math.floor(mm / 60) + (mm % 60) / 60;
          const t1 = tempAt(hrs, 4150, 5);
          const t2 = tempAt(hrs, 4850, 5);
          if (t1 > row5Hi || t2 > row5Hi || t1 < s.tempmin || t2 < s.tempmin) break;
          len++;
        }
        if (len < 150) continue;
        // Always depart cool/cold (<= +45 F on resets or with Mega Cooling System, <= +180 F on
        // initial entry) so Ice Bombs immediately have full 15-tick radius, Mega Cooling burns zero
        // radiator fuel, and Nanobots still get 250+ minutes of sub-zero night to heal!
        const isReset = s.xmax >= 4200;
        const highRadFuel = s.radf >= 0.05;
        const mm0 = m % DAY_MIN;
        const t0 = tempAt(Math.floor(mm0 / 60) + (mm0 % 60) / 60, isReset ? s.xmax : 4004, 5) + 100;
        const maxT0 = (isReset || highRadFuel) ? 45 : Math.min(180, s.tempmax - 150);
        if (t0 > maxT0) continue;
        let subZeroMin = 0;
        for (let d = 0; d <= 260; d += 2) {
          const mm = (m + d) % DAY_MIN;
          const hrs = Math.floor(mm / 60) + (mm % 60) / 60;
          if (tempAt(hrs, 4650, 5) + 100 <= 0) subZeroMin += 2;
        }
        const score = subZeroMin * 500 + len * 200 - t0;
        if (score > bestScore) {
          bestScore = score;
          best = m;
        }
      }
      return best;
    }
    for (let m = 0; m < DAY_MIN; m++) {
      let ok = true;
      for (let d = 0; d <= 15 && ok; d += 3) {
        if (!at(m + d, EXP2.base3 + 3, 4, lim) || this.magmaHot(s, m + d, EXP2.base3 + 3)) ok = false;
      }
      if (!ok) continue;
      // Row 5 at col 4,050 must stay safe for at least 20 minutes to reach the dive at 4,090.
      for (let d = 0; d <= 20 && ok; d += 5) {
        if (!at(m + d, 4050, EXP2.row, work)) ok = false;
      }
      if (!ok) continue;
      // Count continuous safe minutes on row 42 at col 4,500, rewarding warmer (lower-energy) temps.
      let len = 0;
      let warm = 0;
      while (len < 260 && at(m + len, 4500, EXP2.deepRow, work)) {
        const mm = (m + len) % DAY_MIN;
        const tt = tempAt(Math.floor(mm / 60) + (mm % 60) / 60, 4500, EXP2.deepRow);
        warm += Math.min(50, tt);
        len++;
      }
      const score = len * 200 + warm;
      if (score > bestScore) {
        bestScore = score;
        best = m;
      }
    }
    return best;
  }

  /**
   * Does the flood on row 5 come from a roof stream that costs a whole Shield
   * just to drive under? Follow connected magma back, since it follows the
   * pod beyond the last roof tile. A dry pod only counts the wall it is
   * about to open, and only when it has no way to seal the crossing.
   */
  longRoofCrossing(s, ix, wall) {
    const mm = s.mapmode;
    const row = EXP2.row;
    if (ix < 4748 || s.iposy !== row || s.iceb > 1) return false;
    const wet = mm[ix][row] === MAGMA;
    if (!wet && (s.iceb > 0 || mm[wall][row - 1] !== MAGMA)) return false;
    let start = wet ? ix : wall;
    while (wet && start > 4748 && mm[start - 1][row] === MAGMA) start--;
    let run = 0;
    for (let x = start; x < EXP2.winX; x++) {
      if (mm[x][row - 1] === MAGMA) {
        run++;
        if (run * 10 > 200) return true;  // 10 driving ticks per column
      } else {
        if (x >= wall) break;
        run = 0;
      }
    }
    return false;
  }

  /**
   * How far apart two magma crossings on the Mountain's row 5 may lie for the pod to take them
   * as one, swimming the tunnel between them and sealing once behind the second. Each seal
   * takes an Ice Bomb and the pod carries 20; a pod that leaves the Magma Chimney with none has
   * its magma follow it down the tunnel to the exit, which no hull or stock of Shields outlasts.
   * Count streams at the roof too and widen the gap until the remaining Ice Bombs can
   * cover them. Hold two for contingencies up to the Chimney, one just past it. Vary the
   * reserve after a loss so that a reload can take different groups of crossings.
   */
  sealGap(s, ix) {
    const mm = s.mapmode;
    const losses = this.game?.mtnLosses ?? 0;
    // After two failures, try to carry one Shield across the gap (14
    // columns), then leave more time for the seal (10). Try each at
    // both departure temperatures, then go back to counting streams.
    const retry = Math.floor(losses / 2) % 3;
    if (retry) return retry === 1 ? 14 : 10;
    const spare = ix >= 4850 ? 0 : ix >= 4748 ? 1 : 2;
    for (const gap of [6, 10, 14, 18, 22, 26, 30]) {
      let groups = 0;
      let last = -99;
      for (let x = ix + 1; x < EXP2.winX; x++) {
        if (mm[x][EXP2.row] !== MAGMA && mm[x][EXP2.row - 1] !== MAGMA) continue;
        if (x - last > gap) groups++;
        last = x;
      }
      if (groups + spare <= s.iceb || gap === 30) {
        // On a retry, break up long swims in obsidian. If even that
        // failed, try shorter swims throughout the Mountain.
        if (losses && losses % 2 === 0) return ix < 4300 ? 7 : Math.min(gap, 12);
        return losses && ix < 4300 ? Math.min(gap, 10) : gap;
      }
    }
    return 6;
  }

  /**
   * Whether the surface at column x, at minute m of the day, is too hot for the radiator once
   * flowing magma on screen adds its 100 degrees, as it does around the third base.
   */
  magmaHot(s, m, x) {
    const mm = ((m % DAY_MIN) + DAY_MIN) % DAY_MIN;
    return tempAt(Math.floor(mm / 60) + (mm % 60) / 60, x, 4) + 100 > s.tempmax - 15;
  }

  /** Whether magma could flood tile (x, y) when opened: left, right or above (magma never flows up). */
  lavaFlood(s, x, y) {
    const mm = s.mapmode;
    return (x > 0 && mm[x - 1][y] === MAGMA) || (x < 4999 && mm[x + 1][y] === MAGMA)
      || (y > 0 && mm[x][y - 1] === MAGMA);
  }

  /** Budget 200-tick Shields for the magma crossings left. The first one is the next
   * crossing (or the rest of the current one), whose uncovered ticks cost 10 hull each.
   * Give priority to stretches too long to soak with a full hull, then to full Shields,
   * then to the longest tails. A short contact is cheaper to repair than a long swim. */
  crossingBudget(s) {
    const ix = s.iposx;
    const iy = s.iposy;
    const e = this.exp2;
    const wet = s.mapmode[ix][iy] === MAGMA;
    const key = [ix, iy, s.shield, s.hullfix, s.iceb, wet].join('/');
    if (key === e.forecastKey) return e.forecast;
    // If the gap takes less than a full hull or Shield to cross, budget
    // for one continuous swim. A leak can follow us beyond the first vein.
    const retry = (this.game?.mtnLosses ?? 0) > 0;
    const gap = this.sealGap(s, ix);
    const reach = retry ? gap : Math.max(gap, Math.floor(Math.min(200, s.hullmax / 10) / 14));
    const spans = [];
    let last = -99;
    for (let x = ix; x <= EXP2.winX; x++) {
      const y = x <= ix + 6 ? iy : EXP2.row;
      if (s.mapmode[x][y] !== MAGMA && s.mapmode[x][y - 1] !== MAGMA) continue;
      if (x - last > reach) spans.push({ x });
      last = x;
      spans.at(-1).last = x;
    }
    const uses = [];
    for (const c of spans) {
      const obs = c.x >= 4095 && c.x < 4300;
      const len = c.last - c.x;
      c.ticks = (obs ? 150 : 110) + (obs ? 26 : 14) * len;
      if (c.x < 4750 && c.last >= 4700) c.ticks -= 3 * Math.max(0, Math.min(c.last, 4749) - Math.max(c.x, 4700));
      if (wet && c.x === ix) c.ticks = Math.max(20, c.ticks - 30);
      // A continuous ceiling leak cannot be plugged from row 5. At
      // ten ticks per column it costs at least 100 hull per tile.
      let run = 0, roof = 0;
      for (let x = c.x; x <= c.last; x++) {
        run = s.mapmode[x][EXP2.row - 1] === MAGMA ? run + 1 : 0;
        roof = Math.max(roof, run);
      }
      c.n = 0;
      for (let t = c.ticks; t > 0; t -= 200) {
        const priority = Math.min(t, 200) + (t * 10 + 400 > s.hullmax ? 300 : 0)
          + (c.x >= 4650 ? 22 : 0)
          + (roof * 100 > s.hullmax && t === c.ticks ? 80 : 0);
        uses.push({ c, priority });
      }
    }
    uses.sort((a, b) => b.priority - a.priority);
    const spare = retry ? (ix < 4400 ? 4 : ix < 4700 ? 2 : ix < 4750 ? 1 : 0)
      : ix < 4700 ? 1 : 0;
    for (const u of uses.slice(0, Math.max(0, s.shield - spare))) u.c.n++;
    const first = spans[0];
    // Start to spend the repair kits on single veins early enough for the Nanobots
    // to be useful. The hull can be restored en route, a spent Shield cannot.
    const soak = retry ? ix < 4700 || s.shield < 4 : s.hullfix >= 3 && ix < 4670;
    if (first && soak && first.ticks <= 135) first.n = 0;
    const ticks = first ? Math.max(0, first.ticks - 200 * first.n) : 0;
    e.forecastKey = key;
    e.forecast = { shield: first?.n > 0, ticks, distance: first ? first.x - ix : Infinity };
    return e.forecast;
  }

  /** One tick of the endgame expedition, from Base 2 to Victory at column 4,980. */
  endgame(s) {
    if (!this.exp2) this.exp2 = { active: true, go: true, finalPush: true, fails: 0 };
    const e = this.exp2;
    if (s.teltimr > 0) {
      this.keys(s, { up: e.hover });
      return;
    }
    const x = s.posx;
    const ix = s.iposx;
    const iy = s.iposy;

    // Keep Shield up on the surface when meteors can fall, or in magma during long stretches
    // (the Base 3 magma drop, the Magma Chimney, or when hull headroom/repair kits run low).
    // Short single-vein magma contacts in the Mountain are soaked with Hull Repairs (20 x 250 HP)
    // so Shields are conserved for the Chimney and sustained magma passages.
    const inMagma = s.mapmode[ix][iy] === MAGMA;
    let magmaRun = 0;
    for (let dx = 1; dx <= 20 && ix + dx < 5000; dx++) {
      if (s.mapmode[ix + dx][iy] === MAGMA) magmaRun++;
      else break;
    }
    const flowNear = (xx) => {
      const v = s.map[Math.min(4999, Math.max(0, xx))][iy];
      return v >= 75 && v <= 78;
    };
    // Use Shields for high-utilization crossings (>=150 ticks in magma: entering an Obsidian vein,
    // wide magma runs / Magma Chimney that exceed hull headroom, or horizontal Row-4 magma veins)
    // so we SAVE Hull Repairs (20 x 250 HP) + Hull bar (2000 HP) to soak short 70-tick non-Obsidian
    // veins and Chimney/Obsidian exit tails with ZERO Shield ticks wasted dry!
    const enteringVein = flowNear(ix) || flowNear(ix + 1) || flowNear(ix + 2);
    const enteringObsVein = ix >= 4095 && ix <= 4295 && enteringVein
      && (s.map[Math.min(4999, ix + 1)][iy] === 33
        || s.map[Math.min(4999, ix + 2)][iy] === 33
        || s.map[Math.min(4999, ix + 3)][iy] === 33);
    const row4MagmaRun = iy === 5 && s.mapmode[ix][4] === MAGMA && s.mapmode[Math.min(4999, ix + 1)][4] === MAGMA;
    const hullHeadroom = s.hullmax - s.hull - 45;
    // When Hull Repairs are spent and we are entering a full flowing vein without enough hull
    // headroom (>= 780 HP) to soak the vein, pop Shield IMMEDIATELY instead of wasting our
    // 100..750 HP headroom before popping a Shield anyway!
    const cantSoakVein = s.hullfix === 0 && enteringVein
      && hullHeadroom < (ix >= 4300 ? 420 : 780);
    const longMagmaRun = magmaRun >= 5 && (magmaRun * 105 + 150 > hullHeadroom + s.hullfix * 250);
    const bigMagma = (!s.cannon && ix >= EXP2.base3 && ix < 4025 && iy < 26)
      || longMagmaRun
      || row4MagmaRun
      || (ix < EXP2.base3 && iy >= 5)
      || (enteringObsVein && s.hullfix > 0 && s.shield > 4)
      || cantSoakVein;
    // Soak short magma contacts (and the last ticks of an Obsidian vein) on Hull + Hull Repairs
    // down to 45 HP headroom before popping a precious Shield (checked every tick, magma is 10 HP/tick).
    const lowHull = (s.hullmax - s.hull < 45) || (s.temp >= s.tempmax - 115);
    const base3SafeEntry = ix >= 4000 && ix <= 4004 && iy === 4
      && ((s.xmax >= 4020 && s.tel2 > 0) || s.hullmax - s.hull > 400);
    const onOpenSurface = iy <= 4 && !base3SafeEntry && (ix < 4004 || ix >= EXP2.winX - 6 || s.map[ix][0] === SPACE);
    // The short climb into Base 3 arcs through row 3. Keep that Shield
    // for a full magma crossing while the hull can still take two hits.
    const safeLanding = s.xmax >= STAGE_LAND && s.hullmax - s.hull > 600 && iy <= 4
      && (ix < BASEX[1] + 8 || (ix >= 3996 && ix <= 4004));
    if (!s.shieldx && s.shield > 0 && !safeLanding) {
      const mountain = ix >= 4005 && iy >= 5 && s.cannon;
      const needShield = (onOpenSurface && (ix >= 2990 || s.xmax > 3500))
        || (inMagma && (lowHull || (mountain ? this.crossingBudget(s).shield : bigMagma)));
      if (needShield) this.tap(s, K.V);
    }

    // The pod enters the next column midway through a 50-tick side dig.
    // Freeze the tile it left while the wall is still solid (before tick 45).
    // This closes the shaft without blowing away the floor under the laser.
    if (e.drillSeal != null) {
      if (s.mode === 2) {
        if (ix > e.drillSeal && s.digtimr < 40 && s.map[e.drillSeal][iy] === MAGMA) {
          this.tap(s, K.D2);
          e.drillSeal = null;
          this.status = 'Endgame: freezing the tunnel during a dig';
        }
        return;
      }
      e.drillSeal = null;
    }
    if (s.mode === 2 || s.mode === 4) return;
    if (s.mode === 5 && s.fallspd > 7.9 && !this.held.has(K.UP)) this.tap(s, K.UP);

    // Auto-repair drill & hull during the endgame push (use full 250 HP per Hull Repair, zero waste).
    if (s.drill < 400 && s.drillfix > 0 && s.digtimr === 0) this.tap(s, K.S);
    if (s.hull >= 250 && s.hullfix > 0 && s.digtimr === 0) this.tap(s, K.A);
    // Hold still while an Ice Bomb is expanding (15 ticks) OR while night-cold auto-freeze
    // (s.freezetimr, cols > 4,400 when temp < -300 F) is about to harden all surrounding magma for free!
    // A pulsed Laser Cannon burst (see mountainLaser, step 1) goes on meanwhile: it holds the pod
    // still too, and left alone its charge would run out after a single hit.
    const pulsing = s.cannonx && s.lasertimr > 0 && s.mode === 1;
    // The night's cold never hardens the pod's own tile. A pod standing in magma does not wait
    // for it: its magma would flood the tile the laser has just opened, the cold would harden
    // that tile again before the pod moved in, and the pod would cut the same tile for ever.
    const freezeWait = s.freezetimr > 0 && (ix < 3000 || ix > 4400) && s.map[ix][iy] !== MAGMA;
    // The first hit takes nine ticks. Once the near side is sealed, the
    // remaining freeze and the charge can run at the same time.
    const charge = s.ibomb && s.itimr >= 7 && iy === 5 && ix >= 4008 && ix < EXP2.winX
      && s.mode === 1 && s.cannon && !isOpen(s.map[ix - 1][iy]) && !isOpen(s.map[ix + 1][iy]) && s.map[ix][iy] === MAGMA;
    if (!pulsing && !charge && (s.ibomb || freezeWait)) {
      this.keys(s, { up: isOpen(s.map[ix][iy + 1]) && s.posy > iy + 0.05 });
      this.status = s.ibomb ? 'Endgame: waiting for magma to freeze' : 'Endgame: night-freezing surrounding magma';
      return;
    }
    // Magma airlock seal inside the Mountain once below the rows 6..24 magma layer (and outside
    // the Magma Chimney):
    //  1) Dynamite vaporizes all static MAGMA (79) inside its 3x3 box (|dx|<=1, |dy|<=1). If no
    //     flowing magma (75..78) is inside that 3x3 box and no magma sits on its outer rim
    //     (dx=±2, dy=-1..1 or dy=-2, dx=-1..1), 1 Dynamite leaves us 100% dry immediately.
    //  2) Otherwise, if static magma is leaking onto us from behind or above and no flowing magma
    //     is immediately adjacent (|dx|<=1, dy=-1..0), freeze a solid plug with 1 Ice Bomb so
    //     stepping 1 tile east puts the plug on the outer rim and lets Dynamite clear us dry.
    // Row-5/6 Laser Highway zero-dynamite magma seal: if we just stepped onto dry SPACE with
    // static MAGMA (79) right behind us (ix - 1, iy), firing 1 Ice Bomb while our own tile is
    // still SPACE freezes (ix - 1, iy) into solid earth while keeping our own tile 100% dry
    // (no dynamite needed, no hole blown in Row 6!).
    const chimneyAhead = (ix >= 4700 && ix <= 4747)
      || (s.mapmode[Math.min(4999, ix + 1)][iy] === MAGMA
        && s.mapmode[Math.min(4999, ix + 2)][iy] === MAGMA
        && s.mapmode[Math.min(4999, ix + 3)][iy] === MAGMA);
    const nightAutoFreezeNow = ix > 4400 && (s.freezetimr > 0 || s.temp < -300);
    if (s.cannon && !s.cannonx && !s.ibomb && !s.expls && s.digtimr === 0
        && ix >= 4008 && !chimneyAhead && !nightAutoFreezeNow && iy >= 5 && iy <= 10
        && s.map[ix][iy] === SPACE && s.map[ix - 1][iy] === MAGMA
        && s.mapmode[ix][iy - 1] !== MAGMA
        && s.mapmode[Math.min(4999, ix + 1)][iy] !== MAGMA
        && s.iceb > 0 && s.fuel + s.battery >= 100 && s.temp < 780
        && Math.abs(ix - (e.lastAirlockX ?? -99)) >= 3) {
      e.lastAirlockX = ix;
      this.status = 'Endgame: dry-sealing magma behind pod with Ice Bomb';
      this.tap(s, K.D2);
      this.path = null;
      return;
    }
    const flowAhead = (xx) => {
      const v = s.map[Math.min(4999, xx)][iy];
      return v >= 75 && v <= 78;
    };
    const inDryZone = !s.cannonx && ix >= EXP2.base3 && !chimneyAhead
      && ((iy >= 26)
        || (s.cannon && iy >= 5 && iy <= 10
          && ix >= 4010 && !flowAhead(ix + 1) && !flowAhead(ix + 2))
        || (!s.cannon && iy === 5 && !isOpen(s.map[ix][6]) && ix >= 4300
          && !flowAhead(ix + 1) && !flowAhead(ix + 2)));
    const minAirlockGap = s.cannon && iy <= 10 ? 4 : 2;
    const explReady = this.tickNo - (e.lastExplTick ?? -99) >= 5;
    if (inDryZone && s.map[ix][iy] === MAGMA && !s.ibomb && s.digtimr === 0) {
      let dynRimMagma = false;
      const rimMaxDy = s.cannon && iy === 5 ? 0 : 1;
      for (let dx = -2; dx <= 2 && !dynRimMagma; dx++) {
        const xx = ix + dx;
        if (xx < 0 || xx > 4999) continue;
        for (let dy = -2; dy <= 1; dy++) {
          const yy = iy + dy;
          if (yy < 4 || yy >= ROWS) continue;
          // Dynamite never clears Row 4 (j > 4), so ANY magma on Row 4 directly above our 3x3
          // blast (dx=-1..1, yy=4) immediately re-floods Row 5!
          const row4Ceiling = iy === 5 && yy === 4 && Math.abs(dx) <= 1;
          const onRim = row4Ceiling || (Math.abs(dx) === 2 && dy >= -1 && dy <= rimMaxDy) || (dy === -2 && Math.abs(dx) <= 1);
          if (onRim) {
            if (s.mapmode[xx][yy] === MAGMA) { dynRimMagma = true; break; }
          } else if (Math.abs(dx) <= 1 && Math.abs(dy) <= rimMaxDy) {
            const v = s.map[xx][yy];
            if (v >= 75 && v <= 78) { dynRimMagma = true; break; }
          }
        }
      }
      const dryClimbDyn = iy > 5 && ix >= 4750 ? Math.min(3, iy - 5) : 0;
      const dryClimbTnt = Math.ceil(dryClimbDyn / 2);
      const canDryDyn = s.dyn > dryClimbDyn && this.noNuke(s, ix, iy, 1);
      const canDryTnt = s.tnt > dryClimbTnt && this.noNuke(s, ix, iy, 2);
      if (!dynRimMagma && explReady && (canDryDyn || canDryTnt)) {
        e.lastExplTick = this.tickNo;
        this.status = canDryDyn ? 'Endgame: clearing magma airlock with dynamite' : 'Endgame: clearing magma airlock with TNT';
        this.tap(s, canDryDyn ? K.Z : K.X);
        this.path = null;
        return;
      }
      const leak = (ix > 0 && s.map[ix - 1][iy] === MAGMA) || (iy > 4 && s.map[ix][iy - 1] === MAGMA);
      // East of col 4,400 when s.temp < -300 F (deep night), opening the next tile triggers
      // s.freezetimr = 5 which auto-freezes all surrounding static magma for FREE (0 Ice Bombs!).
      const nightAutoFreeze = ix > 4400 && (s.freezetimr > 0 || s.temp < -300);
      if (dynRimMagma && leak && !nightAutoFreeze && s.iceb > 0 && (s.dyn > 0 || s.tnt > 0)
          && s.fuel + s.battery >= 100 && s.temp < 780 && Math.abs(ix - (e.lastAirlockX ?? -99)) >= minAirlockGap) {
        // Do not waste an Ice Bomb if:
        //  1) flowing magma (75..78) is directly adjacent (|dx|<=1, dy=minDy..0), OR
        //  2) another flowing magma vein lies within 6 tiles east (cross both together, seal once!), OR
        //  3) ceiling magma on row iy-1 lies within 1..4 tiles east (would immediately re-flood us!).
        // With no floor we must blast our way out. Leave two columns
        // for the frozen plug so that dynamite cannot reopen the leak.
        const behind = s.map[ix - 2][iy];
        let badSeal = iy === 5 && s.cannon && isOpen(s.map[ix][iy + 1])
          && behind >= 75 && behind <= 78 && s.map[ix + 1][iy] === MAGMA;
        const minDy = iy === 6 ? -2 : -1;
        for (let dx = -1; dx <= 1 && !badSeal; dx++) {
          const xx = ix + dx;
          if (xx < 0 || xx > 4999) continue;
          for (let dy = minDy; dy <= 0; dy++) {
            const yy = iy + dy;
            if (yy < 4 || yy >= ROWS) continue;
            const v = s.map[xx][yy];
            if (v >= 75 && v <= 78) { badSeal = true; break; }
          }
        }
        if (!badSeal && s.cannon && iy >= 5 && iy <= 10) {
          const gap = iy === EXP2.row ? this.sealGap(s, ix) : 6;
          for (let dx = 1; dx <= gap && ix + dx < 5000 && !badSeal; dx++) {
            const v = s.map[ix + dx][iy];
            if (v >= 75 && v <= 78) badSeal = true;
            if (dx <= 4 && s.mapmode[ix + dx][iy - 1] === MAGMA) badSeal = true;
            if (iy === 6 && dx <= 4 && s.mapmode[ix + dx][4] === MAGMA) badSeal = true;
          }
        }
        if (!badSeal) {
          const v = s.map[ix + 1][iy];
          if (iy === 5 && s.cannon && s.right_side && s.mode === 1 && s.drill > 60
              && v < 29 && s.mapmode[ix + 1][4] !== MAGMA && s.mapmode[ix + 2][5] !== MAGMA
              && !s.scannon && (s.shieldx && s.shieldtimr < 168 || s.hullmax - s.hull > 345)) {
            this.keys(s);
            this.tap(s, K.SPACE);
            if (s.mode === 2) {
              e.lastAirlockX = e.drillSeal = ix;
              this.status = 'Endgame: drilling past magma before freezing';
              return;
            }
          }
          e.lastAirlockX = ix;
          this.status = 'Endgame: freezing magma shaft behind pod';
          this.tap(s, K.D2);
          this.path = null;
          return;
        }
      }
    }

    // Stage 2: At Base 3 or inside the Mountain (col >= 4,000, or past Base 2).
    if (s.baseidx === 2 || ix >= EXP2.base3) {
      this.mountain(s);
      return;
    }
    // Stage 1B: Inside Hill 3 tunnel (or surfacing to enter Base 3).
    if (ix >= EXP2.dig3 - 2 && (iy >= 5 || ix >= EXP2.out3 - 2)) {
      this.hill3Tunnel(s);
      return;
    }
    // Stage 0: Power Weapon Raids (Lava Energy Converter 58, Laser Cannon 56, Nanobots 60) under
    // the volcano zone (cols 3,070..3,520, rows 60..98) using single-hop Teleporter 1 jumps from
    // the Base 2 flat surface, direct drilling (never Tractor Beam!), and Teleporter 2 home.
    if (s.baseidx === 1 && s.baseok[1]) {
      const weapon = this.nextWeapon(s);
      // Just finished collecting a weapon underground in the volcano zone: Teleporter 2 home!
      if (ix >= 3050 && ix < EXP2.dig3 - 2 && iy >= 5 && (!weapon || (e.raidId && e.raidId !== weapon.id))) {
        this.keys(s);
        this.path = null;
        e.raidId = null;
        e.raidEntry = null;
        e.raidStuck = 0;
        if (s.tel2 > 0 && s.digtimr === 0) {
          e.wantSave = true;
          this.status = 'Endgame: weapon collected — Teleporter 2 to Base 2';
          this.tap(s, K.W);
        }
        return;
      }
      if (weapon) {
        this.raidWeapon(s, weapon);
        return;
      }
    }
    // Stage 1A: On Base 2 surface -> Teleporter 2 into Hill 3 tunnel, or Teleporter 1 over volcanoes.
    if (ix < 3050) {
      const land = this.tunnel2Landing(s);
      const staged = land !== null && land.x >= STAGE_LAND;
      if (land && (s.tel2 >= 2 || (staged && s.tel2 >= 1))) {
        // For the last leg, the surface at the third base must not be too hot to reach now, with
        // flowing magma's 100 degrees: else back into the second base for a cooler departure.
        const m = clockAt(s, 0).m;
        if (staged && (this.magmaHot(s, m, EXP2.out3) || this.magmaHot(s, m + 10, EXP2.base3 + 3))) {
          this.status = 'Endgame: returning to Base 2 for a cooler departure';
          this.keys(s, { left: true });
          return;
        }
        this.status = 'Endgame: Teleporter 2 to Hill 3 tunnel';
        e.hover = false;
        this.keys(s);
        if (s.flame) this.tap(s, K.SHIFT);
        else this.tap(s, K.W);
        return;
      }
      if (s.tel1 < 2) {
        this.exp2 = { active: false, restUntil: this.tickNo + 100000 };
        return;
      }
      // Safety check: if the volcano sky at row 1 is currently too hot (with +100 F flowing
      // magma), step back into Base 2 to choose a cooler departure time rather than jumping.
      const vTemp = tempAt(clockAt(s, 30).hrs, 3130, 1) + 100;
      if (vTemp > s.tempmax - 15) {
        this.status = 'Endgame: returning to Base 2 for a cooler departure';
        this.keys(s, { left: true });
        return;
      }
      this.status = 'Endgame: first jump over Hill 2';
      if (!s.shieldx && s.shield > 0) this.tap(s, K.V);
      if (this.cruise(s, EXP2.hop1)) {
        e.hover = true;
        this.keys(s, { up: true });
        if (s.digtimr === 0 && s.tel1 > 0 && s.map[ix][iy] === SPACE) this.tap(s, K.Q);
      }
      return;
    }
    // Over the volcano zone (3,050..3,584): hover at row 1 with Shield and jump from col 3,084
    // (or fly east if a strong east wind blocks flying west).
    if (ix < 3585) {
      e.hover = true;
      if (s.flame) {
        this.tap(s, K.SHIFT);
        return;
      }
      if (s.tel1 > 0 && ix <= 3170 && !(s.wind && s.windspd >= 15)) {
        if (ix > 3089 || iy > 2) {
          this.status = 'Endgame: positioning over volcanoes for second jump';
          this.keys(s, { up: s.posy > 1.2, left: ix > 3088, right: ix < 3070 });
          return;
        }
        if (!s.right_side) {
          this.keys(s, { up: s.posy > 1.2 });
          this.tap(s, K.RIGHT);
          return;
        }
        this.status = 'Endgame: jumping over the volcanoes';
        this.keys(s, { up: true });
        if (s.digtimr === 0 && s.map[ix][iy] === SPACE) this.tap(s, K.Q);
        return;
      }
      // Fallback: fly east at row 1 straight across the volcano zone.
      this.status = 'Endgame: flying east over volcanoes';
      this.keys(s, { up: s.posy > 1.2, right: true });
      return;
    }
    // Past the volcanoes (3,585..3,639): move to col 3,637, land and dig down under Hill 3
    // (or drop straight in if a meteor already opened row 5 there).
    e.hover = false;
    const dx = EXP2.dig3 - x;
    this.status = 'Endgame: to Hill 3 tunnel entrance';
    if (Math.abs(dx) > 0.2) {
      if (s.flame) this.tap(s, K.SHIFT);
      this.keys(s, { up: s.posy > 3.05 || (isOpen(s.map[ix][5]) && ix !== EXP2.dig3), left: dx < 0, right: dx > 0 });
      return;
    }
    this.keys(s);
    if (s.mode === 1 && iy === 4 && !isOpen(s.map[ix][5])) this.tap(s, K.DOWN);
  }

  /**
   * Stage 0: Raids one Ancient Power Weapon (58 Lava Energy Converter, 56 Laser Cannon, or 60
   * Nanobots) under cols 3,070..3,520 via a single Teleporter 1 jump from the flat Base 2 surface,
   * direct drilling to (w.x, w.y) (Tractor Beam cannot collect ancient weapons), and Teleporter 2
   * straight back into Base 2 to restock and save.
   */
  raidWeapon(s, w) {
    const e = this.exp2;
    const x = s.posx;
    const ix = s.iposx;
    const iy = s.iposy;
    const m = s.map;
    if (e.raidId !== w.id) {
      e.raidId = w.id;
      e.raidEntry = null;
      e.raidStuck = 0;
      this.path = null;
    }
    // 1. On Base 2 surface (valley 2,601..2,649 before Hill 2B at 2,650):
    //    If a previous raid already opened a shaft at s.xmax right near w.x, Teleporter 2 straight
    //    into (s.xmax, 5) with 20 fresh Shields! Otherwise drive to tx in 2,606..2,644 and
    //    Teleporter 1 straight over Hill 2B into the volcano sky (3,106..3,194).
    if (ix < 3050) {
      let raidTel2Y = -1;
      if (s.xmax >= w.x - 50 && s.xmax <= w.x + 50 && s.tel2 >= 2) {
        for (let j = 5; j < 98; j++) {
          if (m[s.xmax][j] === SPACE) { raidTel2Y = j; break; }
        }
      }
      if (raidTel2Y >= 5) {
        this.keys(s);
        if (s.flame) this.tap(s, K.SHIFT);
        else if (s.digtimr === 0) this.tap(s, K.W);
        this.status = `Endgame: Teleporter 2 straight to shaft (${s.xmax}, ${raidTel2Y}) for ${w.name}`;
        return;
      }
      // A single jump reaches about 3,169. A second lands near 3,609,
      // but it also takes a westbound flight to line it up. Budget for
      // both flights at the pod's 5 pixels per tick plus the actual drift.
      const drift = s.wind ? toInt(0.3 * s.windspd) : 0;
      const east = (w.x - 3169) / Math.max(1, 5 + drift);
      const west = (3609 - w.x + 47) / Math.max(1, 5 - drift);
      const needTel1 = west < east ? 2 : 1;
      e.raidSkyTicks = 0;
      if (s.tel1 < needTel1 || s.tel2 < 1) {
        this.keys(s, { left: true, up: isOpen(m[ix][5]) || s.posy > 3.8 });
        this.status = `Endgame: returning to Base 2 for teleporters (${w.name})`;
        return;
      }
      const vTemp = tempAt(clockAt(s, 30).hrs, w.x, 1) + 100;
      if (vTemp > s.tempmax - 15) {
        this.status = `Endgame: returning to Base 2 for cooler volcano sky (${w.name})`;
        this.keys(s, { left: true, up: isOpen(m[ix][5]) || s.posy > 3.8 });
        return;
      }
      e.secondHop = needTel1 === 2;
      const tx = e.secondHop ? EXP2.hop1 : Math.min(2644, Math.max(2606, w.x - 525));
      this.status = `Endgame: driving to col ${tx} to jump for ${w.name}`;
      if (this.cruise(s, tx)) {
        if (!s.right_side) {
          this.keys(s);
          this.tap(s, K.RIGHT);
          return;
        }
        e.hover = true;
        if (!s.shieldx && s.shield > 0) this.tap(s, K.V);
        this.keys(s, { up: true });
        if (s.digtimr === 0 && s.tel1 > 0 && m[ix][iy] === SPACE) this.tap(s, K.Q);
      }
      return;
    }
    // 2. In volcano sky (iy <= 4): for far-east weapons (w.x > 3,340) while west of 3,200, take a
    //    second Teleporter 1 jump from col 3,084 -> ~3,600 (only ~80 cols from 3,520 instead of
    //    flying 360 cols across the volcano sky!). Then fly at row 1..2 to nearest safe entry col.
    if (iy <= 4) {
      e.hover = true;
      if (s.flame) {
        this.tap(s, K.SHIFT);
        return;
      }
      // Take Jump #2 (3,084 -> ~3,600) for far-east weapons unless a strong east wind (windspd > 8)
      // would make flying west from 3,600 slow.
      if (e.secondHop && ix <= 3190 && s.tel1 > 0 && (!s.wind || s.windspd <= 8)) {
        if (ix > 3089 || iy > 2) {
          this.status = `Endgame: positioning at 3084 for second jump (${w.name})`;
          this.keys(s, { up: s.posy > 1.2, left: ix > 3088, right: ix < 3070 });
          return;
        }
        if (!s.right_side) {
          this.keys(s, { up: s.posy > 1.2 });
          this.tap(s, K.RIGHT);
          return;
        }
        this.status = `Endgame: second jump toward ${w.name}`;
        this.keys(s, { up: true });
        if (s.digtimr === 0 && m[ix][iy] === SPACE) this.tap(s, K.Q);
        return;
      }
      e.raidSkyTicks = (e.raidSkyTicks ?? 0) + 1;
      if (e.raidSkyTicks === 1 || e.raidSkyTicks % 150 === 0) {
        if (e.raidSkyTicks >= 150 && Math.abs(ix - (e.skyCheckX ?? ix)) < 4) {
          e.skyStallCount = (e.skyStallCount ?? 0) + 1;
        } else {
          e.skyStallCount = 0;
        }
        e.skyCheckX = ix;
      }
      // Drop underground if the wind blocks the flight or Shields run low.
      const headwindBlock = s.wind && ((w.x < ix - 8 && s.windspd >= 8) || (w.x > ix + 8 && s.windspd <= -8));
      const skyStalled = headwindBlock || (e.skyStallCount ?? 0) >= 2 || (e.raidSkyTicks > 200 && s.shield <= 5);
      const anchor = skyStalled ? Math.min(3555, Math.max(3060, ix)) : w.x;
      if (!e.raidEntry || skyStalled || m[e.raidEntry][4] !== SPACE || s.mapmode[e.raidEntry][5] === MAGMA) {
        const nodig = new Set(s.nodig);
        let bestX = -1, bestScore = Infinity;
        for (let sx = Math.max(3060, anchor - 55); sx <= Math.min(3555, anchor + 55); sx++) {
          if (m[sx][4] !== SPACE || nodig.has(sx) || m[sx][5] === 33 || s.mapmode[sx][5] === MAGMA) continue;
          let mag = 0;
          for (let y = 5; y <= 15; y++) if (s.mapmode[sx][y] === MAGMA) mag++;
          const sc = Math.abs(sx - anchor) + mag * 25;
          if (sc < bestScore) { bestScore = sc; bestX = sx; }
        }
        e.raidEntry = bestX >= 0 ? bestX : Math.min(3555, Math.max(3060, anchor));
        if (skyStalled) { e.raidSkyTicks = 0; e.skyStallCount = 0; }
      }
      const sx = e.raidEntry;
      const dx = sx - x;
      if (Math.abs(dx) > 1.2 || (Math.abs(dx) > 0.25 && iy < 4 && m[ix][4] !== SPACE)) {
        this.status = `Endgame: flying to entry col ${sx} for ${w.name}`;
        this.keys(s, { up: s.posy > 1.6, left: dx < 0, right: dx > 0 });
        return;
      }
      e.hover = false;
      this.status = `Endgame: descending at col ${sx} for ${w.name}`;
      if (iy < 4 || Math.abs(dx) > 0.25) {
        this.keys(s, { up: s.mode === 5 && s.fallspd > 6.5, left: dx < -0.15, right: dx > 0.15 });
        return;
      }
      this.keys(s);
      if (isOpen(m[ix][5])) return;
      if (s.mode === 1 && s.digtimr === 0) this.tap(s, K.DOWN);
      return;
    }
    // 3. Underground under volcano zone: dig straight to (w.x, w.y) and drill it directly!
    e.hover = false;
    e.raidSkyTicks = 0;
    const raidLim = { hi: s.tempmax - 15, lo: s.tempmin, loTransit: s.tempmin };
    const bail = s.fuel + s.battery < 400
      || (s.drill < 100 && s.drillfix === 0)
      || (s.hullmax - s.hull < 200 && s.hullfix === 0)
      || (s.shield <= 2 && !s.shieldx)
      || !this.safeAt(s, ix, iy, 400, raidLim);
    if (bail) {
      this.keys(s);
      this.path = null;
      if (s.tel2 > 0 && s.digtimr === 0) {
        this.status = `Endgame: Teleporter 2 to Base 2 (raid bailout for ${w.name})`;
        this.tap(s, K.W);
      }
      return;
    }
    const here = iy * 5000 + ix;
    if (here === this.lastPos) this.still++;
    else { this.still = 0; this.lastPos = here; }
    if (this.still > 300) {
      this.stats.stuck++;
      this.still = 0;
      this.path = null;
      if (this.lastNext) this.avoid.set(this.lastNext.y * 5000 + this.lastNext.x, this.tickNo + 2500);
      if (++e.raidStuck >= 6 && s.tel2 > 0) {
        e.skipWeapons = e.skipWeapons ?? new Set();
        e.skipWeapons.add(w.id);
        this.tap(s, K.W);
        return;
      }
    }
    this.mountainMode = true;
    this.raidMode = true;
    this.noSurface = true;
    this.maxRow = ROWS - 1;
    try {
      // Do not dodge surface meteors while shielded or near row 5 (would stall at row 5 holding Up!).
      if (!s.shieldx && iy >= 8 && this.dodge(s)) return;
      this.dodging = false;
      // Quakes move the weapon. A blast on the old route could now
      // destroy it, leaving the Mountain without the Laser Cannon.
      if (!this.path || this.at >= this.path.length || e.raidX !== w.x || e.raidY !== w.y) {
        e.raidX = w.x;
        e.raidY = w.y;
        this.stats.plans++;
        const x0 = Math.max(3050, Math.min(ix, w.x) - 45);
        const x1 = Math.min(3580, Math.max(ix, w.x) + 45);
        this.win = { x0, x1, w: x1 - x0 + 1 };
        this.prepare(s);
        const n = this.win.w * ROWS;
        const none = { dist: new Float64Array(n), energy: new Float64Array(n) };
        const fwd = this.search(s, ix, iy, none, 1e8, { x: w.x, y: w.y }, raidLim);
        if (fwd.best < 0 || fwd.best === this.idx(ix, iy)) {
          // If unreachable from this shaft, teleport home (and skip after 2 failures).
          e.raidFails = e.raidFails ?? {};
          e.raidFails[w.id] = (e.raidFails[w.id] ?? 0) + 1;
          if (e.raidFails[w.id] >= 2) {
            e.skipWeapons = e.skipWeapons ?? new Set();
            e.skipWeapons.add(w.id);
          }
          this.keys(s);
          if (s.tel2 > 0) this.tap(s, K.W);
          this.status = `Endgame: no path to ${w.name} — returning to Base 2`;
          return;
        }
        this.path = this.route(fwd, fwd.best);
        this.at = 1;
        this.goal = `Endgame: raiding ${w.name} at (${w.x}, ${w.y})`;
        this.status = this.goal;
      }
      this.follow(s);
    } finally {
      this.mountainMode = false;
      this.raidMode = false;
      this.noSurface = false;
      this.maxRow = null;
    }
  }

  /** Stage 1B: Tunnelling under Hill 3 (3,637..3,985 -> refuel at Base 2 -> 3,997 -> Base 3). */
  hill3Tunnel(s) {
    const e = this.exp2;
    const ix = s.iposx;
    const iy = s.iposy;
    // Before the final push: stop at col 3,985 (short of 3,990 which destroys Base 2) or if the
    // spell/fuel/drill runs low, and Teleporter 2 back to Base 2 to refuel, restock and save.
    const h3Lim = { hi: s.tempmax - 15, lo: s.tempmin, loTransit: s.tempmin };
    if (!e.finalPush && s.baseok[1]) {
      const land = this.tunnel2Landing(s);
      const doneStage = ix >= EXP2.stage - 3 && land !== null && land.x >= STAGE_LAND;
      const why = doneStage ? 'staged before 3990'
        : (s.shield <= 2 && !s.shieldx) ? 'low on shields'
        : this.tunnelHome(s, h3Lim, EXP2.stage);
      if (why) {
        this.keys(s);
        this.path = null;
        if (s.tel2 > 0) {
          this.status = `Endgame: Teleporter 2 to Base 2 (${why})`;
          e.wantSave = true;
          this.tap(s, K.W);
        }
        return;
      }
    }
    // Hill 3 has a straight row of earth above a broken, often flooded floor.
    // Cut it from stable ground, keeping the Mountain supplies for the next base.
    if (s.cannon && iy === EXP2.row && (ix < EXP2.out3 || s.cannonx)) {
      this.path = null;
      this.mountainLaser(s);
      return;
    }
    // Stuck guard inside Hill 3.
    const here3 = iy * 5000 + ix;
    if (here3 === this.lastPos) this.still++;
    else {
      this.still = 0;
      this.lastPos = here3;
    }
    if (this.still > 300) {
      this.stats.stuck++;
      this.still = 0;
      this.path = null;
      if (this.lastNext) this.avoid.set(this.lastNext.y * 5000 + this.lastNext.x, this.tickNo + 2000);
    }
    this.mountainMode = true;
    // Stay in rows 5..14 under Hill 3: zero granite, marble, earthquakes, gas or nuclear bombs.
    this.maxRow = Math.max(14, iy + 2);
    try {
      if (this.dodge(s)) return;
      this.dodging = false;
      if (!this.path || this.at >= this.path.length) {
        this.stats.plans++;
        const x0 = Math.max(EXP2.dig3 - 5, ix - 20);
        const x1 = !e.finalPush ? Math.min(4999, EXP2.stage + 5)
          : iy >= 5 ? EXP2.out3 + 1 : Math.min(4999, EXP2.base3 + 3);
        this.win = { x0, x1, w: x1 - x0 + 1 };
        this.prepare(s);
        const n = this.win.w * ROWS;
        const none = { dist: new Float64Array(n), energy: new Float64Array(n) };
        const goal = !e.finalPush
          ? { x: EXP2.stage, y: EXP2.row }
          : (iy >= 5 ? { x: EXP2.out3, y: 4 } : { x: EXP2.base3, y: 4 });
        const lim = { hi: s.tempmax - 12, lo: s.tempmin, loTransit: s.tempmin };
        const fwd = this.search(s, ix, iy, none, 1e8, goal, lim);
        if (fwd.best < 0 || fwd.best === this.idx(ix, iy)) {
          this.status = 'Endgame: no way on under Hill 3';
          this.wait = 120;
          this.keys(s);
          return;
        }
        this.path = this.route(fwd, fwd.best);
        this.at = 1;
        this.goal = `Endgame: tunnelling Hill 3 to column ${goal.x}`;
        this.status = this.goal;
      }
      this.follow(s);
    } finally {
      this.mountainMode = false;
      this.maxRow = null;
    }
  }

  /**
   * Stage 2 with Laser Cannon: stays on Row 5 (y = 5) from Base 3 (4,004) straight to Victory
   * (4,980+, y = 4), cutting Obsidian Mass 1 and earth with the Laser Cannon, recharging battery
   * infinitely from Row 6 Lava Rock via Tractor Beam + Lava Energy Converter, and gliding across
   * the narrow top of the Magma Chimney (45 cols wide) on Row 5.
   */
  mountainLaser(s) {
    const hill = s.iposx < EXP2.base3;
    const endX = hill ? EXP2.out3 + 1 : EXP2.winX;
    const e = this.exp2;
    const ix = s.iposx;
    const iy = s.iposy;
    const m = s.map;

    // 1. Keep driving on a solid floor while the laser pulses. Only flying or falling
    //    interrupts the shot. Stop short of gaps and the unbroken wall.
    //    The beam lands a hit each time the charge runs down onto 7 (mod 8), and the cannon charges
    //    again whenever D is pressed, even while it fires. So the pod pulses the cannon: it charges
    //    to 8, lets go for one tick (the charge falls to 7 and a hit lands), presses D for one tick
    //    (back to 8), lets go again, and so on. A hit then costs 3 energy and 2 ticks after the
    //    first, where running a full charge down costs about 22 energy and 16 ticks a hit: an
    //    obsidian tile takes about 25 energy instead of 130. At 130 a tile the 12,000 energy on
    //    board cuts some 90 tiles, and Obsidian Mass 1 can put 180 of them on row 5 with no lava
    //    rock to recharge from, which emptied the tank at its centre every time.
    //    Once the last hit has landed (lasertimr === 7 while firing), the rest of the charge deals
    //    no hits and only burns energy; tap Up for 1 tick to cut the dead tail!
    if (s.cannonx) {
      const right = s.right_side && ix < endX - (hill ? 1 : 2) && s.mode === 1
        && isOpen(m[ix + 1][iy]) && !isOpen(m[ix][iy + 1]) && !isOpen(m[ix + 1][iy + 1]);
      if (s.laser_bar) {
        if (s.lasertimr >= 8) {
          this.hold(s, K.D, false);
          e.laserHits = (e.laserHits ?? 1) - 1;
        }
      } else if (s.lasertimr > 0 && s.lasertimr <= 7) {
        this.keys(s, { right });
        // While driving through a bed of obsidian, carry the existing charge to
        // the next face. Finish the burst to handle a gap or a new vein separately.
        if (s.lasertimr === 7 && !e.laserHits && right && ix >= 4090 && ix < 4300) {
          let wall = ix + 1;
          while (wall < ix + 5 && isOpen(m[wall][iy])) wall++;
          if (m[wall][iy] === 33 && (!this.lavaFlood(s, wall, iy)
              || (wall <= ix + 2 && s.mapmode[ix][iy] === MAGMA))) e.laserHits = 1;
        }
        if (s.lasertimr === 7 && (e.laserHits ?? 0) > 0 && s.mode === 1 && s.battery + s.fuel > 8) {
          this.hold(s, K.D, true);
          this.status = `Endgame: firing Laser Cannon on row ${iy}`;
          return;
        }
        this.hold(s, K.D, false);
        this.keys(s, { right, up: true });
        this.status = 'Endgame: ending Laser Cannon cooldown';
        return;
      }
      this.keys(s, { right });
      this.status = `Endgame: firing Laser Cannon on row ${iy}`;
      return;
    }
    this.hold(s, K.D, false);

    // 2. Finish any active Tractor Beam battery charge from Lava Rock.
    if (this.beam(s)) return;

    // 3. Victory exit: east of col 4,980 with open sky on row 4, fly straight up whenever the tile
    //    directly above is open (if solid, fall through to Step 5 to blast up!).
    if (ix >= 4980 && isOpen(m[ix][4]) && isOpen(m[ix][iy - 1])) {
      this.keys(s, { up: true });
      this.status = 'Endgame: surfacing for Victory!';
      return;
    }

    // 4. Just left Base 3 on row 4: if we already dug into the Mountain and returned to Base 3
    //    to reset the clock to a fresh cold night, Teleporter 2 straight back into (s.xmax, j)!
    //    Otherwise drive east to col 4,004 (past Base 3 nodig) and dig down to row 5.
    if (iy <= 4 && ix <= 4005) {
      // A loaded game starts beside the base at the departure time saved, which was chosen for
      // another leg and may be a hot one. If it is not within 20 minutes of the time the pod
      // would choose now, it goes back into the base and chooses again.
      if (s.baseok[2] && ix >= EXP2.base3 && ix <= EXP2.base3 + 4 && !s.flame) {
        const now = clockAt(s, 0).m;
        const want = this.mountainDepart(s);
        const off = Math.min((now - want + DAY_MIN) % DAY_MIN, (want - now + DAY_MIN) % DAY_MIN);
        if (off > 20) {
          this.keys(s, { left: true });
          this.status = 'Endgame: returning to Base 3 for a cooler departure';
          return;
        }
      }
      let tel2Row = -1;
      if (s.xmax >= 4020 && s.tel2 > 0) {
        for (let j = 5; j <= 12; j++) {
          if (m[s.xmax][j] === SPACE) { tel2Row = j; break; }
        }
      }
      if (tel2Row >= 5 && s.digtimr === 0) {
        this.keys(s);
        if (s.flame) this.tap(s, K.SHIFT);
        else this.tap(s, K.W);
        this.status = `Endgame: Teleporter 2 back to Mountain (${s.xmax}, ${tel2Row})`;
        return;
      }
      const tx = 4004;
      if (ix < tx || Math.abs(s.posx - tx) > 0.25) {
        this.keys(s, { right: s.posx < tx, left: s.posx > tx + 0.25, up: isOpen(m[ix][5]) });
        this.status = 'Endgame: to Mountain row 5 entrance';
        return;
      }
      this.keys(s);
      if (isOpen(m[ix][5])) return;
      if (s.mode === 1 && s.digtimr === 0) this.tap(s, K.DOWN);
      this.status = 'Endgame: entering Mountain row 5';
      return;
    }

    // 4b. Row-4 ceiling-blast bridge inside the Mountain (col 4,006..4,975):
    //     Firing Dynamite from (ix, 4) clears (ix + 1, 5) WITHOUT touching row 6 (dy = +2),
    //     leaving (ix + 1, 6) 100% solid floor so we drop right back onto Row 5 with solid footing!
    if (iy === 4 && ix > 4005 && ix < EXP2.winX - 4) {
      const w5 = m[ix + 1][5];
      if (!isOpen(w5) && w5 !== 33 && s.dyn > 0 && this.noNuke(s, ix, iy, 1)) {
        this.keys(s, { up: isOpen(m[ix][5]) && s.posy > 4.05 });
        if (!s.expls && s.digtimr === 0) this.tap(s, K.Z);
        this.status = `Endgame: ceiling-blasting col ${ix + 1}, row 5 from row 4`;
        return;
      }
      // Once (ix + 1, 5) is open (or Obsidian), fly east/drop back onto Row 5!
      this.keys(s, { right: isOpen(m[ix + 1][4]) || isOpen(m[ix + 1][5]) });
      this.status = `Endgame: dropping onto solid Row 5 at col ${ix + 1}`;
      return;
    }

    // 5. If dropping down to solid floor below from Step 9b, finish falling to the target row first.
    if (e.droppingToY) {
      if (iy < e.droppingToY && isOpen(m[ix][iy + 1])) {
        this.keys(s);
        this.status = `Endgame: dropping to floor at col ${ix}, row ${e.droppingToY}`;
        return;
      }
      e.droppingToY = 0;
    }
    // If below row 5, only return up automatically when the tile above is ALREADY open AND NOT
    // magma (free & dry), not under a Row-4 horizontal magma vein, and won't trap us under
    // Obsidian over a hole — OR when near Victory exit.
    if (iy <= 5) e.dropUntilX = undefined;
    const climbObsTrap = iy > 5 && ix + 1 < 5000 && m[ix + 1][iy - 1] === 33 && isOpen(m[ix][iy]) && isOpen(m[ix + 1][iy]);
    const row4MagmaAbove = iy === 6 && (s.mapmode[ix][4] === MAGMA
      || s.mapmode[Math.min(4999, ix + 1)][4] === MAGMA
      || s.mapmode[Math.min(4999, ix + 2)][4] === MAGMA);
    if (iy > 5 && ix >= (e.dropUntilX ?? 0) && !climbObsTrap && !row4MagmaAbove) {
      if (isOpen(m[ix][iy - 1]) && s.mapmode[ix][iy - 1] !== MAGMA) {
        this.keys(s, { up: true });
        this.status = `Endgame: returning to row ${iy - 1}`;
        return;
      }
      // Blast back up from Row 6+ onto clean Row 5 with 1 Dynamite ONLY when we have ample
      // Dynamite (> 20) and solid floor ahead on iy (so climbing up doesn't drop us into a gap!).
      const above = m[ix][iy - 1];
      const explReady = this.tickNo - (e.lastExplTick ?? -99) >= 5;
      if (m[ix][iy] === SPACE && above < 75 && above !== 33 && above !== 30
          && !isOpen(m[Math.min(4999, ix + 1)][iy])
          && s.dyn > 20 && explReady && s.digtimr === 0 && this.noNuke(s, ix, iy, 1)) {
        let upMagma = false;
        for (let dx = -2; dx <= 2 && !upMagma; dx++) {
          for (let dy = -2; dy <= 0; dy++) {
            const xx = ix + dx, yy = iy + dy;
            if (xx >= 0 && xx < 5000 && yy >= 4 && yy < ROWS && s.mapmode[xx][yy] === MAGMA) {
              upMagma = true;
              break;
            }
          }
        }
        if (!upMagma) {
          e.lastExplTick = this.tickNo;
          this.keys(s, { up: isOpen(m[ix][iy + 1]) && s.posy > iy + 0.05 });
          this.tap(s, K.Z);
          this.status = `Endgame: blasting back up to row ${iy - 1}`;
          return;
        }
      }
      if (ix >= 4980 && isOpen(m[ix][4])) {
        if (above !== 33 && explReady && s.digtimr === 0) {
          if (above !== 30 && s.dyn > 0 && this.noNuke(s, ix, iy, 1)) {
            e.lastExplTick = this.tickNo;
            this.keys(s, { up: true });
            this.tap(s, K.Z);
            this.status = `Endgame: blasting up to Victory exit`;
            return;
          }
          if (s.tnt > 0 && this.noNuke(s, ix, iy, 2)) {
            e.lastExplTick = this.tickNo;
            this.keys(s, { up: true });
            this.tap(s, K.X);
            this.status = `Endgame: TNT up to Victory exit`;
            return;
          }
        }
      }
    }

    // 5b. On a retry, dodge long Row-4 horizontal magma veins (>= 5 cols wide, which pour down onto Row 5
    //     for 5+ tiles and cannot be sealed!): drop 1 row to Row 6 ONLY if Row 6 ahead is not itself
    //     a magma lake, so solid Row 5 shields us 100% dry!
    //     Only as far as Obsidian Mass 1 reaches (column 4,300), where row 6 is mostly solid. East
    //     of it the rows under row 5 are riddled with magma pockets: every one the pod opens down
    //     there takes an Ice Bomb and a dynamite, whose blast opens the next and drops the pod a
    //     row further, and one duck cost 8 Ice Bombs in 90 columns. Under such a vein the pod
    //     now stays on row 5 and swims its width with the Shield up.
    if (this.game?.mtnLosses >= 2 && iy === 5 && m[ix][5] === SPACE && ix >= 4008 && ix < 4300) {
      let row4VeinAhead = false;
      for (let dx = 1; dx <= 3 && ix + dx + 4 < 5000; dx++) {
        if (s.mapmode[ix + dx][4] === MAGMA
            && s.mapmode[ix + dx + 1][4] === MAGMA
            && s.mapmode[ix + dx + 2][4] === MAGMA
            && s.mapmode[ix + dx + 3][4] === MAGMA
            && s.mapmode[ix + dx + 4][4] === MAGMA) {
          // Verify Row 6 under the vein isn't already flooded with magma.
          let r6Mag = 0;
          for (let k = 1; k <= 4; k++) if (s.mapmode[ix + dx + k][6] === MAGMA) r6Mag++;
          if (r6Mag <= 1) row4VeinAhead = true;
          break;
        }
      }
      const canDropAt = (x) => s.mapmode[x][6] !== MAGMA && m[x][6] !== 33
        && (isOpen(m[x][6]) || s.drill >= 200 || (m[x][6] !== 29 && m[x][6] !== 30));
      if (row4VeinAhead || e.dropAtX !== undefined) {
        if (e.dropAtX === undefined) {
          for (let x = ix; x >= Math.max(4005, ix - 14); x--) {
            if (x < ix && m[x][5] !== SPACE) break;
            if (canDropAt(x)) { e.dropAtX = x; break; }
          }
        }
        if (e.dropAtX !== undefined) {
          if (ix === e.dropAtX) {
            if (!canDropAt(ix)) {
              e.dropAtX = undefined;
            } else if (isOpen(m[ix][6])) {
              e.dropAtX = undefined;
              e.dropUntilX = ix + 4;
              this.keys(s);
              this.status = `Endgame: dropping to row 6 under Row-4 magma vein`;
              return;
            } else {
              this.keys(s);
              if (s.mode === 1 && s.digtimr === 0) {
                e.dropAtX = undefined;
                e.dropUntilX = ix + 4;
                this.tap(s, K.DOWN);
              }
              this.status = `Endgame: drilling to row 6 under Row-4 magma vein`;
              return;
            }
          } else if (ix > e.dropAtX && m[ix - 1][5] === SPACE) {
            const air = isOpen(m[ix][6]);
            this.keys(s, { up: air && s.posy > 5.05, left: true });
            this.status = `Endgame: backing up to col ${e.dropAtX} to duck Row-4 magma vein`;
            return;
          } else {
            e.dropAtX = undefined;
          }
        }
      }
    } else if (iy !== 5) {
      e.dropAtX = undefined;
    }

    // 5c. Overheat protection (especially with a 500 F radiator if Mega Cooling was unreachable):
    //     before morning heat reaches tempmax, Teleporter 2 to Base 3 for a fresh cold night.
    if (iy >= 5 && iy <= 12 && s.temp >= s.tempmax - 65 && s.tel2 >= 2 && s.baseok[2]
        && s.xmax >= 4020 && s.digtimr === 0) {
      let tel2Land = -1;
      for (let j = 5; j <= 12; j++) {
        if (m[s.xmax][j] === SPACE) { tel2Land = j; break; }
      }
      if (tel2Land === iy) {
        e.recharging = false;
        e.nanoHeal = false;
        this.keys(s);
        this.tap(s, K.W);
        this.status = `Endgame: Teleporter 2 to Base 3 to avoid overheat (col ${s.xmax})`;
        return;
      }
    }

    // 6. On our current Laser Highway row (rows 5..12): recharge battery from the nearest dry Lava Rock (31) behind us!
    let walkBackLR = -1;
    if (iy >= 5 && iy <= 12 && s.converter && s.tractor === 1) {
      let lrX = -1;
      for (let x = ix; x >= 4004; x--) {
        if (!isOpen(m[x][iy]) || (x < ix && s.mapmode[x][iy] === MAGMA)) break;
        if (m[x][iy + 1] === 31 && s.mapmode[x][iy] !== MAGMA) {
          lrX = x;
          break;
        }
      }
      walkBackLR = lrX;
      const inObsZone = ix >= 4095 && ix <= 4275;
      const batGoal = inObsZone ? s.batmax - 85 : s.batmax - 100;
      const batTrigger = inObsZone ? Math.min(s.batmax * 0.65, s.batmax - 400) : Math.min(600, s.batmax * 0.45);
      // Prefer charging from underfoot while the route still needs energy.
      const onLavaRock = lrX === ix && s.battery < batGoal - 250;
      // Before crossing a magma vein inside Obsidian Mass 1 (4,095..4,270) whose Ice Bomb seal will
      // cut off our access to Lava Rocks behind us, walk back and top off battery to 100% first!
      let veinSoon = false;
      if (inObsZone && lrX >= 0 && ix - lrX <= 120 && s.mapmode[ix][iy] !== MAGMA && s.battery < batGoal - 50) {
        for (let dx = 1; dx <= 8 && ix + dx < 5000; dx++) {
          const mv = m[ix + dx][iy];
          if (s.mapmode[ix + dx][iy] === MAGMA || (mv >= 75 && mv <= 79)) { veinSoon = true; break; }
        }
      }
      if (s.battery >= batGoal || lrX < 0 || this.canSkipCharge(s)) e.recharging = false;
      else if (onLavaRock || (s.battery < batTrigger && (ix - lrX <= 220 || s.fuel < 2500)) || veinSoon) e.recharging = true;
      if (e.recharging) {
        if (ix === lrX && Math.abs(s.posx - lrX) <= 0.25 && s.mode === 1) {
          this.keys(s);
          this.beam(s);
          return;
        }
        const air = isOpen(m[ix][iy + 1]);
        this.keys(s, {
          up: air && s.posy > iy + 0.05,
          left: s.posx > lrX + 0.12,
          right: s.posx < lrX - 0.12,
        });
        this.status = `Endgame: back to lava rock at col ${lrX} to recharge`;
        return;
      }
    }

    // On dry ground, Nanobots repair one hit every 40 ticks. Wait only
    // for the headroom needed at the next crossing. With a safe landing
    // at xmax, two Teleporter 2s can take us home and back on a cooler night.
    if (s.nanobots && s.hullfix === 0 && m[ix][iy] === SPACE && !s.shieldx && s.mode === 1
        && !isOpen(m[ix][iy + 1]) && ix >= 4120 && ix < EXP2.winX - 5
        && !(ix < 4300 && walkBackLR < 0)) {
      let tel2Land = -1;
      if (s.tel2 >= 2 && s.baseok[2] && s.xmax >= 4250) {
        for (let j = 5; j <= 12; j++) {
          if (m[s.xmax][j] === SPACE) { tel2Land = j; break; }
        }
      }
      // The Teleporter 2 back drops the pod into the first open tile of the furthest column, and
      // it falls from there: a dry shaft down to the pod's row is as good as landing on it.
      while (tel2Land >= 5 && tel2Land < iy && m[s.xmax][tel2Land + 1] === SPACE) tel2Land++;
      const canNightReset = tel2Land === iy && s.digtimr === 0 && s.fuel + s.battery > 750;
      const postChimneyLow = ix >= 4748 && s.shield <= 5;
      // With no seals left, allow healing within the radiator's headroom.
      // The forecast already adds 100 for nearby magma. Allow another 100
      // for direct contact plus 15 degrees of margin on high-tier radiators.
      const retry = (this.game?.mtnLosses ?? 0) > 0;
      const resetCap = retry ? Math.min(350, s.tempmax - 125) : 60;
      const travelTempCap = canNightReset ? resetCap : (postChimneyLow
        ? (s.iceb === 0 ? Math.max(420, s.tempmax - 115) : 420)
        : (ix >= 4645 && s.shield <= 2 ? 280 : 100));
      let coolMins = 0;
      for (let dm = 5; dm <= 300; dm += 5) {
        const hrs = clockAt(s, dm * TICKS_PER_MIN).hrs;
        const hrsNext = clockAt(s, (dm + 5) * TICKS_PER_MIN).hrs;
        const t = tempAt(hrs, EXP2.winX, 5) + 100;
        const tNext = tempAt(hrsNext, EXP2.winX, 5) + 100;
        if (t > travelTempCap && tNext > t) break;
        coolMins = dm;
      }
      const obsLeft = ix < 4300 ? Math.max(0, 4290 - ix) : 0;
      const rockLeft = Math.max(0, EXP2.winX - Math.max(ix, 4290));
      const estMinsLeft = Math.ceil((obsLeft * 95 + rockLeft * 18 + 1500) / TICKS_PER_MIN);
      const nearChimney = ix >= 4645 && ix < 4702 && s.shield <= 10;
      const next = this.crossingBudget(s);
      const healTarget = Math.max(0, s.hullmax - 10 * next.ticks - 190);
      const needHeal = next.ticks > 0 && next.distance <= 20;
      const healStart = healTarget + 1;
      const fuelOk = s.fuel + s.battery > (nearChimney || postChimneyLow ? 500 : 1000)
        || (walkBackLR >= 0 && s.fuel + s.battery > 500);
      const tNowEst = tempAt(clockAt(s, 0).hrs, ix, iy) + 100;
      const tNext10 = tempAt(clockAt(s, 10 * TICKS_PER_MIN).hrs, ix, iy) + 100;
      const isMorning = s.hours >= 2 && s.hours <= 5 && tNext10 > tNowEst;
      const safeToWaitHot = (retry && s.temp < resetCap - 10) || (s.radf >= 0.05
        ? (!isMorning ? s.temp <= 120 : (s.temp <= 45 && tNext10 <= 50))
        : (!isMorning ? s.temp <= 250 : (s.temp <= 120 && tNext10 <= 140)));
      // Reserve 4 Teleporter 2s for post-Chimney (col >= 4,745) so we always have 2 fresh cold
      // nights for the final sprint to Victory; before the Chimney, don't reset early while still
      // deep-cold (temp <= -80 F) with 30+ cool minutes left!
      const minTel2Reset = retry || ix >= 4745 ? 2 : (!safeToWaitHot ? 4 : 6);
      const proactiveReset = s.tel2 >= minTel2Reset && (s.temp > -80 || coolMins < 30)
        && ((s.hull <= healTarget && coolMins <= estMinsLeft + 10)
          || (!e.nanoHeal && coolMins <= estMinsLeft + 10 && (s.shield <= 10 || s.hull >= 400)));
      if (canNightReset && ((!safeToWaitHot && s.tel2 >= minTel2Reset) || proactiveReset)) {
        e.nanoHeal = false;
        this.keys(s);
        this.tap(s, K.W);
        this.status = `Endgame: Teleporter 2 to Base 3 for fresh cold night (col ${s.xmax})`;
        return;
      }
      if (!needHeal || !fuelOk || s.hull <= healTarget
          || (!canNightReset && coolMins <= estMinsLeft + 8)
          || (canNightReset && !safeToWaitHot)) {
        e.nanoHeal = false;
      } else if (s.hull >= healStart && (canNightReset ? safeToWaitHot : coolMins > estMinsLeft + 18)) {
        e.nanoHeal = true;
      }
      if (e.nanoHeal) {
        this.keys(s);
        this.status = `Endgame: Nanobots healing hull (${Math.round(s.hull)}/${s.hullmax})`;
        return;
      }
    } else {
      e.nanoHeal = false;
    }

    // 6b. If backing up to a solid Row-5 tile behind us to laser an Obsidian wall over a hole:
    if (e.backupToX !== undefined) {
      if (ix <= e.backupToX && !isOpen(m[ix][iy + 1])) {
        e.backupToX = undefined;
      } else if (ix < e.backupToX || !isOpen(m[ix - 1]?.[iy])) {
        e.backupToX = undefined;
      } else {
        const air = isOpen(m[ix][iy + 1]);
        this.keys(s, { up: air && s.posy > iy + 0.05, left: true });
        this.status = `Endgame: backing up to col ${e.backupToX} to laser`;
        return;
      }
    }

    // 7. Find the first solid tile east of us on our current row iy.
    let wx = ix + 1;
    while (wx < endX && isOpen(m[wx][iy])) wx++;
    const wall = wx < endX;
    const dist = wx - ix;
    const onFloor = s.mode === 1 && !isOpen(m[ix][iy + 1]);
    if (onFloor) e.gapBlasts = 0;

    // Check how far ahead the next solid footing on row iy + 1 is.
    let nextFloorX = EXP2.winX;
    for (let x = ix + 1; x <= EXP2.winX; x++) {
      if (!isOpen(m[x][iy + 1])) {
        nextFloorX = x;
        break;
      }
    }
    const floorAhead = nextFloorX < wx;

    // 7b. (Disabled: every Ice Bomb is precious for magma airlocks; pre-freezing static magma
    //     ahead wastes 1..4 Ice Bombs that are needed past the Magma Chimney!)

    // 8. If standing on solid ground and a wall is in Laser Cannon range (wx < s.framex + 24) with
    //    either dist === 1, OR standing in magma facing Obsidian within 4 tiles, OR no solid
    //    footing ahead (and not Obsidian over a >10-col hole): shoot the Laser!
    //    Allow shooting a wall with magma behind it when !floorAhead (better to laser from dry
    //    solid floor behind a gap and keep Row 6 intact than to blast a Dynamite domino chain!).
    const magmaBehindFarWall = dist > 1 && floorAhead && wx + 1 < 5000
      && (s.mapmode[wx + 1][iy] === MAGMA || (iy === 5 && s.mapmode[wx][4] === MAGMA));
    const safeShot = wall && wx < Math.min(5000, s.framex + 24) && m[wx][iy] < 75
      && !(m[wx][iy] >= 51 && m[wx][iy] <= 53) && !magmaBehindFarWall;
    const obsInMagmaShot = s.mapmode[ix][iy] === MAGMA && wall && m[wx][iy] === 33
      && ((dist <= 3 && m[wx - 1][iy] >= 75 && m[wx - 1][iy] <= 78)
        || (dist <= 4 && s.mapmode[wx][iy] === 0 && wx - 2 >= 0 && m[wx - 2][iy] >= 75 && m[wx - 2][iy] <= 78));

    // 8a. Energy-short Obsidian TNT assist: if trapped east of a magma seal inside Obsidian Mass 1
    //     with NO walk-back Lava Rock and not enough total energy to reach the next Row-(iy+1) Lava
    //     Rock via Laser Cannon alone, spend surplus TNT when BOTH (wx, iy) and (wx+1, iy) are
    //     Obsidian (0.4 expected tiles/TNT), or as a last ditch on a single Obsidian tile when
    //     energy < 400, holding fire during the 5-tick cooldown so a pulsed shot is not wasted.
    const desperateTnt = s.fuel + s.battery < 400;
    if (wall && dist === 1 && m[wx][iy] === 33
        && (desperateTnt || (wx + 1 < 5000 && m[wx + 1][iy] === 33))
        && walkBackLR < 0 && ix >= 4115 && ix <= 4270
        && (desperateTnt || s.mapmode[ix][iy] !== MAGMA) && s.tnt > 0
        && s.digtimr === 0 && this.noNuke(s, ix, iy, 2)) {
      let obsAhead = 0;
      for (let x = Math.min(wx, 4300); x <= 4300; x++) {
        if (m[x][iy + 1] === 31) break;
        if (m[x][iy] === 33) obsAhead++;
      }
      // A pulsed obsidian tile costs about 25 energy (see step 1); 30 allows for the cut tails.
      if (desperateTnt || s.fuel + s.battery < obsAhead * 30 + 600) {
        let tntMagma = false;
        if (!desperateTnt) {
          for (let dx = -3; dx <= 3 && !tntMagma; dx++) {
            for (let dy = -2; dy <= 2; dy++) {
              const xx = ix + dx, yy = iy + dy;
              if (xx >= 0 && xx < 5000 && yy >= 4 && yy < ROWS && s.mapmode[xx][yy] === MAGMA) {
                tntMagma = true;
                break;
              }
            }
          }
        }
        if (!tntMagma) {
          const hover = isOpen(m[ix][iy + 1]) && s.posy > iy + 0.05;
          this.keys(s, { up: hover });
          if (this.tickNo - (e.lastExplTick ?? -99) >= 5) {
            e.lastExplTick = this.tickNo;
            this.tap(s, K.X);
          }
          this.status = `Endgame: TNT conserving energy on obsidian at col ${wx}`;
          return;
        }
      }
    }

    // 8b. No-Ice-Bomb Magma Sprint: if we are out of Ice Bombs (cannot seal behind us anyway)
    //     and standing in magma against non-Obsidian rock, blast with TNT (2 tiles / 1 tick) or
    //     Dynamite (1 tile / 1 tick) — 2x faster than Laser Cannon! Past col 4,750 always reserve
    //     at least 1 TNT (or 2 Dynamite if out of TNT) even while on Row 5, since a blast or gap
    //     can drop us to Row 6–7 before col 4,980 and we need a blast (capable of breaking Marble)
    //     to climb straight up into Row 4 Victory sky!
    const climbReserve = ix >= 4750 ? Math.max(s.tnt === 0 ? 2 : 0, iy > 5 ? Math.min(3, iy - 5) : 0) : 0;
    const tntClimbReserve = ix >= 4750 ? Math.max(1, iy > 5 ? Math.ceil((iy - 5) / 2) : 0) : 0;
    //     The pulsed Laser Cannon now opens six tiles in some 20 ticks for 24 energy, as fast as
    //     the blasts, so the sprint is kept for a pod that cannot fire: one with no floor under
    //     it or no energy to spare. The explosives stay for the airlocks and the climb out.
    if (s.iceb === 0 && s.mapmode[ix][iy] === MAGMA && wall && dist === 1 && m[wx][iy] !== 33
        && (!onFloor || s.fuel + s.battery < 300)
        && this.tickNo - (e.lastExplTick ?? -99) >= 5 && s.digtimr === 0) {
      const hover = isOpen(m[ix][iy + 1]) && s.posy > iy + 0.05;
      if (s.tnt > tntClimbReserve && this.noNuke(s, ix, iy, 2)) {
        e.lastExplTick = this.tickNo;
        this.keys(s, { up: hover });
        this.tap(s, K.X);
        this.status = `Endgame: TNT sprinting through magma at col ${wx}`;
        return;
      }
      if (s.dyn > climbReserve && m[wx][iy] !== 30 && this.noNuke(s, ix, iy, 1)) {
        e.lastExplTick = this.tickNo;
        this.keys(s, { up: hover });
        this.tap(s, K.Z);
        this.status = `Endgame: dynamite sprinting through magma at col ${wx}`;
        return;
      }
    }

    if (onFloor && safeShot && (dist === 1 || obsInMagmaShot || !floorAhead)) {
      const v = m[wx][iy];
      // If we just sealed magma behind us with an Ice Bomb (solid tile at ix - 1 while standing in
      // static magma), only open 1 tile ahead so stepping onto ix + 1 puts the solid plug at dx=-2
      // and solid rock at dx=+2, letting 1 Dynamite vaporize our puddle 100% dry!
      const oneStepSeal = s.map[ix][iy] === MAGMA && ix > 0 && !isOpen(m[ix - 1][iy]) && dist === 1;
      // If standing in magma next to non-Obsidian rock WITH solid floor on the next tile, open 1
      // tile fast (9 ticks) so we clear the vein and seal behind us in a single Shield! If there is
      // an open hole ahead (!floorAhead), blast all tiles up to the next solid footing in 1 shot.
      const inMagmaFast = s.mapmode[ix][iy] === MAGMA && v !== 33 && floorAhead;
      // A pod that will not seal here swims on: out of Ice Bombs, or with the next crossing near
      // enough to take as one with this (see sealGap). It then opens as many tiles as a burst
      // can, each further hit costing 2 ticks in the magma where a fresh shot costs a dozen.
      let swim = false;
      if (s.mapmode[ix][iy] === MAGMA && !oneStepSeal) {
        swim = s.iceb === 0;
        const gap = iy === EXP2.row ? this.sealGap(s, ix) : 6;
        for (let dx = 1; dx <= gap && ix + dx < EXP2.winX && !swim; dx++) {
          if (m[ix + dx][iy] >= 75 && m[ix + dx][iy] <= 78) swim = true;
        }
      }
      const longSwim = !oneStepSeal && this.longRoofCrossing(s, ix, wx);
      let roofEnd = wx;
      if (!oneStepSeal && !longSwim && s.mapmode[ix][iy] === MAGMA && iy === 5) {
        while (roofEnd < EXP2.winX && s.mapmode[roofEnd][4] === MAGMA) roofEnd++;
      }
      let needHits;
      // Pre-Vein Dry Laser Piercing: the Laser beam passes straight through magma (75..79)!
      // When standing DRY right against a 1-tile wall holding back a flowing magma vein (75..78):
      //  - Obsidian wall: pre-weaken to mapmode=0 while DRY, then fire a dry-charged 6-hit shot
      //    whose 1st hit opens the wall and hits 2..6 immediately weaken the Obsidian past the vein!
      //  - Normal rock wall: fire a dry-charged multi-hit shot that breaks the near wall AND up to
      //    2 non-obsidian tiles past the vein in a single burst (16 ticks of magma instead of 90)!
      const dryAtVein = s.mapmode[ix][iy] !== MAGMA && (dist === 1 || !floorAhead) && wx + 1 < 5000
        && m[wx + 1][iy] >= 75 && m[wx + 1][iy] <= 78;
      if (v === 33) {
        if (dryAtVein && s.mapmode[wx][iy] > 0) {
          needHits = s.mapmode[wx][iy];
        } else if (dryAtVein && s.mapmode[wx][iy] === 0 && wx + 2 < 5000 && m[wx + 2][iy] === 33) {
          needHits = 6;
        } else if (s.mapmode[ix][iy] === MAGMA && s.mapmode[wx][iy] === 0 && wx + 1 < 5000 && m[wx + 1][iy] === 33) {
          needHits = 6;
        } else {
          needHits = s.mapmode[wx][iy] + 1;
        }
      } else if (dryAtVein) {
        // Count near wall (1) + up to 2 safe non-obsidian tiles past the flowing vein(s).
        needHits = 1;
        let past = 0;
        let vx = wx + 1;
        while (vx < EXP2.winX && m[vx][iy] >= 75 && m[vx][iy] <= 78) vx++;
        for (let k = 0; k < 2 && vx + k < EXP2.winX; k++) {
          const tv = m[vx + k][iy];
          if (tv >= 75 || tv === 33 || (tv >= 51 && tv <= 53)) break;
          if (iy === 5 && s.mapmode[vx + k][4] === MAGMA) break;
          past++;
        }
        needHits += past;
      } else if (longSwim || roofEnd > wx + 1) {
        // Look ten columns ahead (half a Shield of driving). Count only solid
        // targets in range. The beam passes through the flowing tiles for free.
        // Leave the one-step seal and the exit climb to their usual rules.
        needHits = 0;
        const end = Math.min(longSwim ? wx + 10 : roofEnd + 1, s.framex + 24, EXP2.winX);
        for (let x = wx; x < end; x++) {
          const tile = m[x][iy];
          if (tile === 33 || (tile >= 51 && tile <= 53)) break;
          if (!isOpen(tile)) needHits++;
        }
      } else if (oneStepSeal || (inMagmaFast && !swim)) {
        needHits = 1;
      } else {
        // Count how many consecutive non-obsidian, non-bomb tiles we can safely blast without
        // puncturing a magma vein (75..79) or a Row-4 horizontal magma ceiling from afar!
        const maxHits = !swim && s.mapmode[ix][iy] === MAGMA && !floorAhead
          ? Math.min(6, Math.max(1, nextFloorX - wx + 1))
          : 6;
        needHits = 0;
        for (let k = 0; k < maxHits && wx + k < EXP2.winX; k++) {
          const tx = wx + k;
          const tv = m[tx][iy];
          if (tv >= 75) break;
          if (tv === 33 || (tv >= 51 && tv <= 53)) break;
          if (k > 0 && iy === 5 && s.mapmode[tx][4] === MAGMA) break;
          // Stop 1 tile short of any magma vein so we stay 100% dry until right next to it
          // (where Step 7b can pre-freeze static magma through the wall!).
          if (k > 0 && tx + 1 < 5000 && s.mapmode[tx + 1][iy] === MAGMA) break;
          needHits++;
        }
        if (needHits === 0) needHits = 1;
      }
      // Pulsed (see step 1), the first hit costs 9 energy and each one after it 3.
      if (hill) needHits = Math.min(needHits, endX - wx);
      needHits = Math.min(longSwim ? 10 : roofEnd > wx + 1 ? 16 : 6, Math.max(1, needHits));
      const energyNeed = 6 + needHits * 3;
      if (s.battery + s.fuel > energyNeed + 5) {
        if (!s.right_side) {
          this.keys(s);
          this.tap(s, K.RIGHT);
          return;
        }
        e.laserHits = needHits;
        this.keys(s);
        this.hold(s, K.D, true);
        this.status = `Endgame: lasering ${v === 33 ? 'obsidian' : 'rock'} at col ${wx}, row ${iy}`;
        return;
      }
      if (dist === 1 && v !== 33 && s.digtimr === 0) {
        if (!s.right_side) {
          this.keys(s);
          this.tap(s, K.RIGHT);
          return;
        }
        this.keys(s);
        this.tap(s, K.SPACE);
        this.status = `Endgame: drilling row ${iy} at col ${wx}`;
        return;
      }
    }

    // 9. Standing over solid floor against a wall but still airborne: release keys 1 tick to land.
    if (!isOpen(m[ix][iy + 1]) && wall && dist === 1 && s.mode !== 1) {
      this.keys(s);
      return;
    }

    // 9b. Hovering over a genuinely open hole right against a solid wall:
    if (isOpen(m[ix][iy + 1]) && wall && dist === 1) {
      const hover = isOpen(m[ix][iy + 1]) && s.posy > iy + 0.05;
      // First check if there is DRY solid floor behind us within Laser Cannon range (wx - 13 .. ix - 1)
      // AND we aren't facing Obsidian over a huge (>10 col) open channel! Never back up into magma!
      // Backing up to Laser preserves Row 6 floor 100% intact (preventing 25-Dynamite domino chains!).
      let bx = -1;
      // Driving out over the gap can bring a longer shot into view. Back up
      // only if the wall will still be within the beam's reach after scrolling.
      if (wx < s.framex + 24) {
        for (let x = ix - 1; x >= Math.max(4004, wx - 18); x--) {
          if (!isOpen(m[x][iy]) || s.mapmode[x][iy] === MAGMA) break;
          if (!isOpen(m[x][iy + 1])) { bx = x; break; }
        }
      }
      // A long shot into a vein floods the entire gap. Blast from here instead
      // of swimming all the way back across that gap under a Shield.
      if (bx >= 0 && ix - bx > 4 && s.dyn >= 10 && m[wx][iy] < 29) {
        for (let q = wx; q <= Math.min(EXP2.winX, wx + 6); q++) {
          if (s.mapmode[q][iy] === MAGMA || s.mapmode[q][iy - 1] === MAGMA) bx = -1;
        }
      }
      if (bx >= 0) {
        e.backupToX = bx;
        this.keys(s, { up: hover, left: true });
        this.status = `Endgame: backing up to col ${bx} to laser`;
        return;
      }
      // If hovering over an open hole right next to a wall:
      const gapChain = (e.gapBlasts ?? 0);
      const explReady = this.tickNo - (e.lastExplTick ?? -99) >= 5;
      const gapDynKeep = s.tnt === 0 ? 1 : (iy > 5 ? 1 : 0);
      // 0) If the floor tile 1 col ahead (ix+1, iy+1) is Marble (30) or Obsidian (33), Dynamite
      //    clears the wall while leaving that floor tile 100% intact (unlike TNT, which destroys
      //    Marble and kicks off a 14-TNT domino chain!). Always prefer 1 Dynamite here!
      if (m[wx][iy] !== 33 && m[wx][iy] !== 30
          && (m[ix + 1][iy + 1] === 30 || m[ix + 1][iy + 1] === 33)
          && s.dyn > Math.max(climbReserve, gapDynKeep) && this.noNuke(s, ix, iy, 1)) {
        this.keys(s, { up: hover });
        if (explReady && s.digtimr === 0) {
          e.lastExplTick = this.tickNo;
          this.tap(s, K.Z);
          e.gapBlasts = gapChain + 1;
        }
        this.status = `Endgame: blasting row ${iy} wall onto solid footing`;
        return;
      }
      // Make a footing from still magma at an obsidian wall, after a long
      // sequence of blasts with Ice Bombs to spare, or as a last resort.
      // Lava rock freezes into marble that will support a laser after a
      // dynamite blast. Use that option before a gap eats the last charges.
      const marble = m[wx][iy + 1] === 31 && s.dyn >= 3 && m[wx][iy] < 30
        && gapChain >= 3 && s.dyn + 2 * s.tnt < 45;
      const freezeBelow = m[ix][iy + 1] === MAGMA && (m[wx][iy] === 33
        || (gapChain >= 8 && s.iceb >= 5) || (s.dyn <= 1 && s.tnt === 0));
      if ((marble || freezeBelow) && s.iceb > 0 && !s.ibomb && s.fuel + s.battery >= 100) {
        this.keys(s, { up: hover });
        this.tap(s, K.D2);
        e.gapBlasts = 0;
        this.status = `Endgame: freezing magma footing on row ${iy + 1}`;
        return;
      }
      // TNT sometimes breaks obsidian over a single gap. Over a channel,
      // drop into it instead of spending the exit supplies on repeated blasts.
      if (iy === 5 && m[wx][iy] === 33 && m[ix][iy + 1] >= 75 && m[ix][iy + 1] <= 78
          && (m[wx][iy + 1] !== 77 && m[wx][iy + 1] !== 78)
          && s.tnt > 10 && this.noNuke(s, ix, iy, 2)) {
        this.keys(s, { up: hover });
        if (explReady && s.digtimr === 0) {
          e.lastExplTick = this.tickNo;
          this.tap(s, K.X);
        }
        this.status = 'Endgame: blasting unsupported obsidian with TNT';
        return;
      }
      // 2) Limit consecutive wall-over-gap blasts so we never burn 15+ TNT/Dynamite in a domino
      //    chain: drop onto solid footing 1–2 rows below (dry SPACE holes of 1–2 rows, or magma
      //    75..79 holes once gapChain >= 3 and Ice Bombs are low or flowing magma cannot be frozen).
      const belowV = m[ix][iy + 1];
      const belowMagma = belowV >= 75 && belowV <= 79;
      const allowTwoRowDrop = ix >= 4300 && iy <= 6;
      const dryDropFloor = belowV === SPACE && ((!isOpen(m[ix][iy + 2]))
        || (allowTwoRowDrop && m[ix][iy + 2] === SPACE && iy + 3 < ROWS && !isOpen(m[ix][iy + 3])));
      const magmaDropFloor = belowMagma && gapChain >= 3
        && (belowV !== MAGMA || s.iceb < 3) && iy <= 6
        && (!isOpen(m[ix][iy + 2]) || (allowTwoRowDrop && iy + 3 < ROWS && !isOpen(m[ix][iy + 3])));
      if ((iy > 5 || s.tnt < 3 && s.dyn < 5) && (dryDropFloor || magmaDropFloor) && iy < 10) {
        e.dropUntilX = Math.max(e.dropUntilX ?? 0, ix + 1);
        if (allowTwoRowDrop) e.droppingToY = !isOpen(m[ix][iy + 2]) ? iy + 1 : iy + 2;
        e.gapBlasts = 0;
        this.keys(s);
        this.status = `Endgame: dropping to floor at col ${ix}, row ${e.droppingToY || iy + 1}`;
        return;
      }
      // Preserve Dynamite for magma airlocks: if we hit a 3+ tile wall-over-gap domino chain
      // where dropping wasn't possible, switch to TNT (clears 2 tiles per blast instead of 1)
      // once gapChain >= 2 and TNT is available (and no magma nearby).
      const useTntGap = gapChain >= 2 && s.tnt > tntClimbReserve
        && !(s.dyn > 8 && (m[ix + 2][iy + 1] === 30 || m[ix + 2][iy + 1] === 33)) && m[wx][iy] !== 33 && this.noNuke(s, ix, iy, 2)
        && (s.mapmode[ix][iy] === MAGMA || !this.lavaInBox(s, ix, iy, 3) || (iy === 5 && ix > 4300 && m[ix + 1][6] >= 75 && m[ix + 2][6] <= 78 && m[ix + 2][6] >= 75));
      if (useTntGap) {
        this.keys(s, { up: hover });
        if (explReady && s.digtimr === 0) {
          e.lastExplTick = this.tickNo;
          this.tap(s, K.X);
          e.gapBlasts = gapChain + 1;
        }
        this.status = `Endgame: TNT blasting row ${iy} wall over gap`;
        return;
      }
      // Preserve last 8 Dynamites for magma airlocks (and always keep 1 final explosive when tnt=0
      // so we can blast up from Row 6 to Row 4 Victory exit at col 4,984!).
      if (m[wx][iy] !== 33 && m[wx][iy] !== 30 && s.dyn > 8 && this.noNuke(s, ix, iy, 1)) {
        this.keys(s, { up: hover });
        if (explReady && s.digtimr === 0) {
          e.lastExplTick = this.tickNo;
          this.tap(s, K.Z);
          e.gapBlasts = gapChain + 1;
        }
        this.status = `Endgame: blasting row ${iy} wall over gap`;
        return;
      }
      if (m[wx][iy] !== 33 && s.tnt > tntClimbReserve && this.noNuke(s, ix, iy, 2)) {
        this.keys(s, { up: hover });
        if (explReady && s.digtimr === 0) {
          e.lastExplTick = this.tickNo;
          this.tap(s, K.X);
          e.gapBlasts = gapChain + 1;
        }
        this.status = `Endgame: TNT blasting row ${iy} wall over gap`;
        return;
      }
      if (m[wx][iy] !== 33 && m[wx][iy] !== 30 && s.dyn > Math.max(climbReserve, gapDynKeep) && this.noNuke(s, ix, iy, 1)) {
        this.keys(s, { up: hover });
        if (explReady && s.digtimr === 0) {
          e.lastExplTick = this.tickNo;
          this.tap(s, K.Z);
          e.gapBlasts = gapChain + 1;
        }
        this.status = `Endgame: blasting row ${iy} wall over gap`;
        return;
      }
      // Genuine long non-freezable gap under Obsidian/Marble, OR out of spendable Dynamite & TNT:
      // drop down 1 tile into the open hole beneath us so we land on solid floor and keep moving!
      const noGapExpl = s.dyn <= Math.max(climbReserve, gapDynKeep) && s.tnt <= tntClimbReserve;
      if ((m[wx][iy] === 33 || m[wx][iy] === 30 || noGapExpl) && isOpen(m[ix][iy + 1]) && iy < 95) {
        e.dropUntilX = Math.max(e.dropUntilX ?? 0, ix + 2);
        this.keys(s);
        this.status = `Endgame: dropping at col ${ix} to row ${iy + 1}`;
        return;
      }
    }

    // 10. Advance east along row iy (settling onto solid floor first if we should shoot from here).
    if (!isOpen(m[ix][iy + 1]) && safeShot && !floorAhead && s.mode !== 1) {
      this.keys(s);
      return;
    }
    const air = isOpen(m[ix][iy + 1]);
    this.keys(s, { up: air && s.posy > iy + 0.05, right: true });
    this.status = `Endgame: opening row ${iy} with the laser (column ${ix} to ${hill ? EXP2.out3 : EXP2.winX})`;
  }

  /** Stage 2: Base 3 (4,000) through the Mountain (4,017..4,985) to Victory at col 4,980+. */
  mountain(s) {
    if (s.cannon) {
      this.mountainLaser(s);
      return;
    }
    const ix = s.iposx;
    const iy = s.iposy;
    // Stuck guard inside the Mountain.
    const here = iy * 5000 + ix;
    if (here === this.lastPos) this.still++;
    else {
      this.still = 0;
      this.lastPos = here;
    }
    if (this.still > 400) {
      this.stats.stuck++;
      this.still = 0;
      this.path = null;
      if (this.lastNext) this.avoid.set(this.lastNext.y * 5000 + this.lastNext.x, this.tickNo + 2000);
    }

    this.mountainMode = true;
    const inDrop = ix < 4025 && iy < 26;
    this.fastDrop = inDrop;
    // Drop straight through rows 6..24 magma in cols 4,004..4,018 (only 2-3 Shields), then run
    // one global Dijkstra to Victory (4,985, 4) capped above Obsidian Mass 2 (rows 60..99).
    this.maxRow = inDrop ? 27 : Math.max(65, iy + 2);
    try {
      if (this.dodge(s)) return;
      this.dodging = false;
      if (!this.path || this.at >= this.path.length) {
        this.stats.plans++;
        const x0 = Math.max(EXP2.base3, ix - 20);
        const x1 = inDrop ? 4020 : 4992;
        this.win = { x0, x1, w: x1 - x0 + 1 };
        this.prepare(s);
        const n = this.win.w * ROWS;
        const none = { dist: new Float64Array(n), energy: new Float64Array(n) };
        const goal = inDrop
          ? { test: (ux, uy) => uy >= 26 && ux >= 4004 && ux <= 4018 }
          : { x: EXP2.winX, y: 4 };
        const lim = { hi: s.tempmax - 12, lo: s.tempmin, loTransit: s.tempmin };
        let fwd = this.search(s, ix, iy, none, 1e8, goal, lim);
        if (!inDrop && (fwd.best < 0 || fwd.best === this.idx(ix, iy))) {
          this.maxRow = 96;
          fwd = this.search(s, ix, iy, none, 1e8, goal, lim);
        }
        if (fwd.best < 0 || fwd.best === this.idx(ix, iy)) {
          this.status = 'Endgame: waiting for a safe route in the Mountain';
          this.wait = 120;
          this.keys(s);
          return;
        }
        this.path = this.route(fwd, fwd.best);
        this.at = 1;
        this.goal = inDrop ? 'Endgame: Mountain to below magma layer (row 26)'
          : 'Endgame: Mountain to Victory at column 4985, 0 ft';
        this.status = this.goal;
      }
      this.follow(s);
    } finally {
      this.mountainMode = false;
      this.fastDrop = false;
      this.maxRow = null;
    }
  }

  // ---- the base ----------------------------------------------------------------------------------

  /** One step of a visit to the base: sell and repair, buy, perhaps save, then leave. */
  base(s) {
    const v = this.visit;
    if (s.storeBusy) return;
    if (s.pop_up) {
      this.tap(s, K.ENTER);
      return;
    }
    if (++v.n > 3000 || (this.emptyTrips ?? 0) >= 30) {
      // Thirty trips in a row that found nothing to dig: it stays in the base.
      this.status = 'Stalled in the base';
      return;
    }
    if (s.baseidx === 2) {
      // The abandoned base (col 4,000): save once if safe, before the Mountain is begun (see
      // shouldSave), then leave for the Mountain.
      if (v.step === 'update') {
        const ok = !this.savedBase3 && s.xmax < EXP2.dig4 && s.saves > 0 && s.saveok;
        v.step = ok && this.loadSafe(s) ? 'save' : 'leave';
        if (v.step === 'save') this.savedBase3 = true;
      }
    } else if (s.baseidx >= 3) {
      // The last base: nothing to buy.
      v.step = 'leave';
    }
    switch (v.step) {
      case 'update': {
        // Sell, refuel, then the drill before the hull, a row at a time: with too little money
        // for everything, Update All would spend it on the hull first and leave a worn drill
        // that can dig nothing, and the trips would stall for good.
        if (this.toTab(s, 1)) return;
        const rows = [2, 3, 4, 5];
        v.rep = v.rep ?? 0;
        if (this.toRow(s, rows[v.rep])) return;
        this.tap(s, K.SPACE);
        if (++v.rep < rows.length) return;
        if (this.trip) {
          v.shortcut = this.trip.empty && !this.trip.jumped;
          this.recordTrip(s);
        }
        // Once Lava Energy Converter (or Battery 6 alongside it) is newly fitted, reset Base 2
        // Mega-part counters before 'buy' so we skip $3M Fuel Tank 7 and grab the free 6,000 L
        // Mega Fuel Tank (43) and Mega Cooling System (46) with +6,000 MW battery charging.
        if (s.baseidx === 1 && s.converter && (!this.hadConverter || (s.batx >= 6 && !this.hadBat6Conv))) {
          this.hadConverter = true;
          if (s.batx >= 6) this.hadBat6Conv = true;
          this.noMegaTrips = 0;
          this.emptyTrips = 0;
          this.badDepart.clear();
        }
        v.step = 'buy';
        this.status = 'Selling and repairing';
        return;
      }
      case 'buy': {
        const want = this.nextBuy(s) ?? this.expKit(s) ?? this.exp2Kit(s);
        if (!want) {
          v.step = 'refuel';
          return;
        }
        this.status = `Buying ${want.name}`;
        if (want.tab === 2) {
          if (this.toTab(s, 2)) return;
          if (s.selx !== want.col) {
            this.tap(s, K.RIGHT);
            return;
          }
          if (this.toRow(s, want.row)) return;
        } else {
          if (this.toTab(s, 3)) return;
          if (this.toRow(s, want.row)) return;
        }
        const before = s.money;
        this.tap(s, K.SPACE);
        this.stats.bought = (this.stats.bought ?? 0) + before - s.money;
        this.badDepart.clear();
        this.emptyTrips = 0;
        return;
      }
      case 'refuel': {
        // The same again after buying: the fuel, the drill, then the hull.
        if (this.toTab(s, 1)) return;
        const rows = [3, 4, 5];
        v.fix = v.fix ?? 0;
        if (this.toRow(s, rows[v.fix])) return;
        this.tap(s, K.SPACE);
        if (++v.fix < rows.length) return;
        // No save at the third base once the Mountain is begun (see shouldSave).
        const begun = s.baseidx === 2 && s.xmax >= EXP2.dig4;
        if (this.exp?.wantSave && (this.exp.active || this.exp.done) && this.loadSafe(s) && !begun) {
          this.exp.wantSave = false;
          v.step = s.saves > 0 && s.saveok ? 'save' : 'leave';
          return;
        }
        if (this.exp2?.wantSave && this.exp2.active && this.loadSafe(s) && !begun) {
          this.exp2.wantSave = false;
          // Reserve one save at the end of this tunnel and one for Base 3.
          const keep = this.exp2.finalPush ? 1 : 2;
          v.step = s.saves > keep && s.saveok ? 'save' : 'leave';
          return;
        }
        v.step = this.shouldSave(s) ? 'save' : 'leave';
        return;
      }
      case 'save':
        if (this.toRow(s, 1)) return;
        this.tap(s, K.SPACE);
        this.game.saved = true;
        this.game.savedWorth = this.worthNow(s);
        this.game.savedDay = s.days;
        this.stats.saves++;
        this.status = 'Saving the game';
        v.step = 'leave';
        return;
      case 'leave': {
        if (!s.leave) {
          // The expedition goes out only with its whole kit; until then the trips mine.
          if (this.exp?.active) this.exp.go = s.baseidx === 0 && this.expKitDone(s);
          if (this.exp2?.active && s.baseidx === 1) {
            if (!this.exp2Ready(s)) {
              this.exp2.active = false;
              this.exp2.go = false;
            } else {
              this.exp2.go = !v.farm && this.exp2KitDone(s);
            }
          }
          this.depart = s.baseidx === 2 ? this.mountainDepart(s)
            : this.exp2?.go && s.baseidx === 1 ? this.exp2Depart(s)
            : this.exp?.go ? this.expDepart(s)
            : this.departTime(s);
          this.tap(s, K.ESC);
          return;
        }
        const want = this.depart;
        const now = s.xhours * 60 + s.xminutes;
        if (now !== want) {
          const fwd = (want - now + DAY_MIN) % DAY_MIN;
          for (let i = 0; i < 8 && (s.xhours * 60 + s.xminutes) !== want; i++) {
            this.tap(s, fwd <= DAY_MIN / 2 ? K.RIGHT : K.LEFT);
          }
          this.status = 'Choosing the departure time';
          return;
        }
        this.tap(s, K.ESC);
        this.status = 'Leaving the base';
        return;
      }
      default:
    }
  }

  toTab(s, tab) {
    if (s.tab === tab) return false;
    this.tap(s, K.ENTER);
    return true;
  }

  toRow(s, row) {
    if (s.sely === row) return false;
    this.tap(s, s.sely < row ? K.DOWN : K.UP);
    return true;
  }

  /** The money a trip earned per tick, as a running average that prices the time. */
  recordTrip(s) {
    const earned = s.money - this.trip.money;
    const ticks = Math.max(1, s.time - this.trip.start);
    this.stats.tripLog = this.stats.tripLog ?? [];
    this.stats.tripLog.push({ depart: this.trip.depart, ticks, earned, why: this.trip.why,
      deepest: this.trip.deepest, late: this.trip.late ?? false });
    if (ticks > 600) this.income = 0.7 * (this.income ?? earned / ticks) + 0.3 * (earned / ticks);
    // A trip home with nothing to sell: its departure time is set aside, as for one that found
    // nothing at all, and it counts towards a stall.
    if (s.minprof === 0 && !this.trip.transmitted && this.trip.depart !== undefined && !this.exp?.go && !this.exp2?.go) {
      for (let k = -10; k <= 10; k++) this.badDepart.set((this.trip.depart + k + DAY_MIN) % DAY_MIN, 3);
      this.emptyTrips = (this.emptyTrips ?? 0) + 1;
    } else if (s.minprof > 0 || this.trip.transmitted) {
      this.emptyTrips = 0;
    }
    if (s.baseidx === 1 && s.engine >= 6 && s.drillx >= 5 && s.fuelmax >= 2000 && s.radiator >= 5
        && !this.exp2?.go) {
      const gotMega = s.fuelmax > this.trip.fuelmax0
        || s.hullmax > this.trip.hullmax0 || s.tempmax > this.trip.tempmax0;
      if (gotMega) this.noMegaTrips = 0;
      else this.noMegaTrips = (this.noMegaTrips ?? 0) + 1;
    }
    this.trip = null;
  }

  /** Money kept back from buying: a tank and a half of fuel, and repairs after a bad trip. */
  upkeep(s) {
    // At the second base a whole drill and 60 % of the hull: an earthquake's rocks cost $1,600
    // each to mend, and a pod that cannot pay for its repairs digs less and less.
    if (s.baseidx === 1) return 1.5 * 2.5 * s.fuelmax + 3 * s.drillmax + 0.6 * 20 * s.hullmax;
    return 1.5 * 2.5 * s.fuelmax + 0.5 * 3 * s.drillmax + 0.3 * 20 * s.hullmax;
  }

  /** The next thing to buy, or null. */
  nextBuy(s) {
    const spare = s.money - this.upkeep(s);
    if (s.baseidx >= 2) return null;
    // An earthquake can sever the only route to the rich side of the
    // pool. After a search with no targets, fund a jump in both directions
    // before saving for upgrades or a set of Radiation Bombs.
    if (s.baseidx === 1 && this.visit?.shortcut && s.tel2 < 2
        && spare >= (2 - s.tel2) * GADGETPRICE[1] && this.shortcutRow(s) >= 0) {
      return { tab: 3, row: 1, name: 'Teleporter 2', price: GADGETPRICE[1] };
    }
    // Avoid the rain until the hull can take a strike. Protect the last
    // part of the trip with a Shield, then buy the Charger at Base 2.
    if (!s.echarger && s.baseidx === 1 && s.money >= 120000 && spare >= GADGETPRICE[19]) {
      return { tab: 3, row: 19, name: 'the Lightning Charger', price: GADGETPRICE[19] };
    }
    // The Jet Glider, once the engine can take its load: trips cross the surface far faster.
    if (!s.jet && s.engine >= 4 && spare >= GADGETPRICE[15]) {
      return { tab: 3, row: 15, name: 'the Jet Glider', price: GADGETPRICE[15] };
    }
    // The Coal Burner once the battery holds 100 MW (MLU 1 rule: pays for itself in 1 trip), and
    // the Petroleum Refinery once the battery holds 400 MW: coal and petroleum become free charge.
    if (s.batx >= 2 && s.coalb !== 1 && spare >= GADGETPRICE[10]) {
      return { tab: 3, row: 10, name: 'the Coal Burner', price: GADGETPRICE[10] };
    }
    if (s.batx >= 3 && s.petrolr !== 1 && spare >= GADGETPRICE[11]) {
      return { tab: 3, row: 11, name: 'the Petroleum Refinery', price: GADGETPRICE[11] };
    }
    // Heating Units: one once it has the 1,000 L tank, a second once it has the 2,000-point
    // shielding. Each lowers the frost limit, from −100 to −150 and then −225, so every safe
    // spell starts earlier in the morning and ends later in the evening, and the deep rows open
    // sooner; each draws 0.005 energy a tick below −10 degrees. At the second base it keeps
    // four (−375): the ground left in reach there is deep and cold, under and west of the lava
    // pool, and with two the pod mines out what is warm enough and then finds nothing more in
    // reach. In the trials three earned no more than two, and five (−425) less than four, with
    // more pods lost.
    const heaters = s.baseidx === 1 ? (s.fuelmax >= 2000 ? BASE2_HEATERS : 1)
      : s.fueltank >= 5 ? (s.biox >= 5 ? 2 : 1) : 0;
    // Once the expedition's upgrades are in, the money is saved for its kit instead.
    this.expForgot(s);
    const saving = s.baseidx === 0 && s.baseok[1] && !this.exp?.done && this.expTiersMet(s);
    // The same Shield can cover the jumps to the tunnel if it goes unused.
    if (s.baseidx === 0 && !s.echarger && s.hullmax >= 600 && !s.shield && spare >= 20000) {
      return { tab: 3, row: 4, name: 'Shield', price: GADGETPRICE[4] };
    }
    // A single slab of marble can trap the pod after a quake.
    // Dynamite cannot reopen that shaft.
    if (s.baseidx === 1 && !s.tel2 && !s.tnt && spare >= GADGETPRICE[3]) {
      return { tab: 3, row: 3, name: 'TNT', price: GADGETPRICE[3] };
    }
    if (s.heater < heaters && spare >= GADGETPRICE[17] && (!saving || !s.heater)) {
      return { tab: 3, row: 17, name: 'a Heating Unit', price: GADGETPRICE[17] };
    }
    // At the second base: the Natural Gas Burner turns the deep gas pockets into battery charge,
    // and the Tractor Beam pulls in rich minerals and Mega parts with no drill wear or earthquakes.
    if (s.baseidx === 1 && s.gasb !== 1 && s.fuelmax >= 2000 && spare >= GADGETPRICE[12]) {
      return { tab: 3, row: 12, name: 'the Natural Gas Burner', price: GADGETPRICE[12] };
    }
    if (s.baseidx === 1 && s.tractor !== 1 && s.fuelmax >= 1000 && spare >= GADGETPRICE[16]) {
      return { tab: 3, row: 16, name: 'the Tractor Beam', price: GADGETPRICE[16] };
    }
    if (this.canSeekMission(s) && s.mtrans < 1 && spare >= 15000
        || s.baseidx === 1 && s.biomax >= 2000 && s.fuelmax >= 1000 && s.mtrans < 3 && spare >= 50000) {
      return { tab: 3, row: 18, name: 'a Matter Transmitter', price: GADGETPRICE[18] };
    }
    // At the second base, a Teleporter 2 kept in hand once it can spare $200,000: earthquakes
    // there shift tiles deep down and close shafts, and a pod with no way home is lost.
    if (s.baseidx === 1 && s.tel2 < 1 && spare >= 2 * GADGETPRICE[1] && s.fuelmax >= 2000) {
      return { tab: 3, row: 1, name: 'Teleporter 2', price: GADGETPRICE[1] };
    }
    // An earthquake drops several rocks of 80 damage at a time.
    // Carry one kit, then two for the longer trips on a 2,000 L tank.
    if (s.baseidx === 1 && s.hullfix < (s.fuelmax >= 2000 ? 2 : 1) && spare >= 3 * GADGETPRICE[5]) {
      return { tab: 3, row: 5, name: 'Hull Repair', price: GADGETPRICE[5] };
    }
    if (s.baseidx === 1 && s.shield < (s.xmax >= 3000 ? 4 : 1) && spare >= 4 * GADGETPRICE[4]) {
      return { tab: 3, row: 4, name: 'Shield', price: GADGETPRICE[4] };
    }
    // TNT at the second base: breaks marble that earthquakes shift into a shaft, costing $10,000
    // instead of a $100,000 Teleporter 2.
    if (s.baseidx === 1 && s.tnt < 4 && spare >= 100000) {
      return { tab: 3, row: 3, name: 'TNT', price: GADGETPRICE[3] };
    }
    // Three sticks of dynamite, once the radiator lets a trip wait deep through midday: the way
    // out is then blasted through the filled-in shaft. Eight at the second base, where shafts
    // closed by earthquakes are blasted open too.
    if (s.dyn < (s.baseidx === 1 ? 8 : 3) && s.tempmax >= LATE_RADIATOR && spare >= GADGETPRICE[2]) {
      return { tab: 3, row: 2, name: 'dynamite', price: GADGETPRICE[2] };
    }
    // Fund a set of Radiation Bombs only while there is a profitable site in reach.
    if (this.radReady(s) && s.radb < (s.fuelmax < 2000 ? RAD_MIN : RAD_BOMBS) && spare >= GADGETPRICE[9]
        && s.radb + Math.floor(spare / GADGETPRICE[9]) >= RAD_MIN && this.radWorthBuying(s)) {
      // Use this set before spending the remaining reserve on the expedition.
      this.visit.farm = true;
      return { tab: 3, row: 9, name: 'a Radiation Bomb', price: GADGETPRICE[9] };
    }
    // Until it can pay for four, the money is kept for them.
    if (this.radSaving(s)) return null;
    // At the second base, once the endgame upgrades (or Stage 0 weapon raid minimums) are in, save
    // for the endgame kit instead of non-essential top-tier upgrades.
    const saving2 = s.baseidx === 1 && s.baseok[1] && (this.exp2UpgradesMet(s) || this.canRaidWeapons(s));
    if (saving2) return null;
    // Each base has its own shopping list. Skip intermediate tiers and keep the
    // money for the crossing once the list is complete.
    const exp = s.baseidx === 0 && s.baseok[1] && !this.exp?.done;
    for (const [col, tier] of exp ? FIRST_UPGRADES : s.baseidx === 1 ? SECOND_UPGRADES : UPGRADE_PLAN) {
      if (s.upgrades[col][tier - 1] || s[TIER[col]] >= tier) continue;
      // At Base 2, do not spend $3M on Fuel Tank 7 while the free 6,000 L Mega Fuel Tank (43) is
      // still present and potentially reachable under Base 2.
      if (s.baseidx === 1 && col === F && tier === 7 && (this.noMegaTrips ?? 0) < 2
          && s.money < this.launchBudget(s) && this.hasMegaTile(s, 43)) return null;
      const price = getUpgradePrice(7 * col + tier - 1);
      // For major Base 2 endgame upgrades ($1M+), keep only $15,000 for 1 refill rather than the
      // full $46k upkeep reserve so we don't stall just short of Battery 6 or Engine 7.
      const avail = s.baseidx === 1 && price >= 1000000 ? s.money - 15000 : spare;
      // At the second base, while the trips no longer pay, the next upgrade it can pay for:
      // the one next in order may cost more than what is left in reach will ever bring in.
      if (price > avail && s.baseidx === 1 && this.income < POOR_INCOME) continue;
      if (price > avail) return null;
      return { tab: 2, col, row: tier - 1, name: `${TIER[col]} ${tier}`, price };
    }
    return null;
  }

  /** What the game is worth now, for deciding when to save: money and upgrades. */
  worthNow(s) {
    let w = s.money;
    for (let col = 0; col < 8; col++) {
      for (let t = 1; t < 7; t++) if (s.upgrades[col][t]) w += getUpgradePrice(7 * col + t);
    }
    // The gadgets too: the expedition's kit alone is worth $180,000.
    w += s.tel1 * GADGETPRICE[0] + s.tel2 * GADGETPRICE[1] + s.dyn * GADGETPRICE[2] + s.tnt * GADGETPRICE[3]
      + s.mtrans * GADGETPRICE[18] + s.shield * GADGETPRICE[4] + s.hullfix * GADGETPRICE[5] + s.drillfix * GADGETPRICE[6]
      + s.sonb * GADGETPRICE[7] + s.iceb * GADGETPRICE[8] + s.radb * GADGETPRICE[9]
      + (s.coalb === 1 ? GADGETPRICE[10] : 0) + (s.petrolr === 1 ? GADGETPRICE[11] : 0)
      + (s.gasb === 1 ? GADGETPRICE[12] : 0) + (s.nuc === 1 ? GADGETPRICE[13] : 0)
      + (s.nucx === 1 ? GADGETPRICE[14] : 0) + (s.jet === 1 ? GADGETPRICE[15] : 0)
      + (s.tractor === 1 ? GADGETPRICE[16] : 0) + s.heater * GADGETPRICE[17]
      + (s.echarger ? GADGETPRICE[19] : 0);
    return w;
  }

  /**
   * Whether a game saved now would start safely when loaded: it starts on the surface beside
   * this base at the last departure time chosen, which may have been chosen at another base.
   */
  loadSafe(s) {
    // For the 10 minutes from the departure time the surface beside the base stays within the
    // limits, 2 degrees inside them: the departure is chosen at a safe spell's start, often just
    // above the frost limit, where no frost builds and the morning only warms.
    const x = BASEX[s.baseidx] + 3;
    const m0 = s.xhours * 60 + s.xminutes;
    const lim = this.limits(s);
    for (let m = m0; m <= m0 + 10; m++) {
      const mm = m % DAY_MIN;
      const t = tempAt(Math.floor(mm / 60) + (mm % 60) / 60, x, 4);
      if (t > lim.hi || t < lim.loTransit + 2 || molten(x, mm)) return false;
      // At the third base flowing magma on screen adds 100 degrees.
      if (s.baseidx === 2 && t + 100 > s.tempmax - 15) return false;
    }
    return true;
  }

  /** Whether to spend a save now: once the game is worth a fair share more than at the last save. */
  shouldSave(s) {
    if (s.saves <= 0 || !s.saveok || (s.baseidx === 1 && s.saves <= 2)) return false;
    // Never a game that could not go on: the tank full, the money for the next refills, and a
    // safe start when loaded.
    if (s.fuel < s.fuelmax - 1 || s.money < this.upkeep(s) || !this.loadSafe(s)) return false;
    // Nor once the Mountain is begun. A save made on a night's return to the third base holds a
    // spent kit and a damaged hull, starts at the time of the departure before, which may be a
    // hot one, and from column 4,600 on loads with the base itself destroyed: no way back in
    // to choose a time, to wait out a day or to save again. The save made on first reaching the
    // base, with the whole kit, is the one to keep.
    if (s.baseidx === 2 && s.xmax >= EXP2.dig4) return false;
    const last = this.game.saved ? this.game.savedWorth ?? 0 : 0;
    const gain = this.worthNow(s) - last;
    const reserve = s.baseidx === 0 ? 10 : 8;
    if (s.saves <= reserve) return gain > 4 * Math.max(5000, last);
    // Plenty of saves: at the first base every $15,000 gained (at most a quarter of the worth)
    // while more than 25 saves remain; at the second base every $250,000 (at most a quarter of
    // the worth) while more than 18 saves remain, keeping plenty for the way east.
    if (s.baseidx === 0 && s.saves > 25) {
      return gain > Math.max(1500, Math.min(15000, 0.25 * last))
        || (s.days - (this.game.savedDay ?? 0) >= 8 && gain > -0.1 * last);
    }
    if (s.baseidx === 1 && s.saves > 18) {
      return gain > Math.max(50000, Math.min(250000, 0.25 * last))
        || (s.days - (this.game.savedDay ?? 0) >= 12 && gain > -0.1 * last);
    }
    return gain > Math.max(1500, 0.25 * last);
  }

  /**
   * The departure time: the minute of the day that gives the longest safe spell on the surface
   * at the base, for the trip to fit in.
   */
  departTime(s) {
    const bx = BASEX[s.baseidx] + 2;
    const lim = this.limits(s);
    // For each minute of the day: whether the surface is safe, and whether some row the trips
    // reach can be dug then.
    const surface = new Uint8Array(DAY_MIN);
    const digs = new Uint8Array(DAY_MIN);
    for (let m = 0; m < DAY_MIN; m++) {
      const hrs = Math.floor(m / 60) + (m % 60) / 60;
      const t = tempAt(hrs, bx, 4);
      surface[m] = t <= lim.hi && t >= lim.loTransit && !molten(bx, m) ? 1 : 0;
      for (let y = 6; y <= 98; y += 2) {
        const ty = tempAt(hrs, bx, y);
        if (ty > lim.hi || ty < lim.lo) continue;
        if (this.digLoadOk(s, ty, y)) {
          digs[m] = 1;
          break;
        }
      }
    }
    // Count workable minutes in this safe spell, leaving a short margin for the return.
    // Evening starts warm enough to mine the deep rows at the first base immediately.
    let best = s.xhours * 60 + s.xminutes;
    let bestScore = -Infinity;
    for (const ignoreBad of [false, true]) {
      if (bestScore > 0) break;
      for (let m0 = 0; m0 < DAY_MIN; m0++) {
        if (!surface[m0] || (this.badDepart.has(m0) && !ignoreBad)) continue;
        let len = 0;
        while (len < DAY_MIN && surface[(m0 + len) % DAY_MIN]) len++;
        let score = s.baseidx === 0 && m0 > DAY_MIN / 2 ? 20 : 0;
        for (let k = 0; k < len - 4; k++) score += digs[(m0 + k) % DAY_MIN] ? 1 : -0.5;
        if (score > bestScore) {
          bestScore = score;
          best = m0;
        }
      }
    }
    // Each visit brings the departures that found nothing a step nearer being tried again.
    for (const [m, n] of this.badDepart) {
      if (n <= 1) this.badDepart.delete(m);
      else this.badDepart.set(m, n - 1);
    }
    return best;
  }
}

export { HOW_NAME };
