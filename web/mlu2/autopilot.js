// The autopilot: a virtual player that plays MLU 2 on its own. It presses and releases the same
// keys a player would, once before each tick, so the game's rules are untouched; it sees the
// whole game state, the map included, and follows docs/mlu2/strategy.md.
// See "Autopilot" in docs/mlu2/specifications.md, and "The autopilot's rules" in strategy.md.
//
// It keeps its own plans here, never in the game state, so snapshots and saves do not hold them.

import { MAGMA, SPACE, BASEX, GADGETPRICE } from './data.js';
import { keyDown, keyUp } from './controls.js';
import { getPrice, getWeight, getRx, getName, getUpgradePrice, getUpgradeAmount2 } from './stats.js';
import { toInt } from './jmath.js';

// ---- Keys ------------------------------------------------------------------------------------

const K = {
  BACK: 8, ENTER: 10, SHIFT: 16, CTRL: 17, ESC: 27, SPACE: 32, LEFT: 37, UP: 38, RIGHT: 39,
  DOWN: 40, D1: 49, D2: 50, D3: 51, A: 65, C: 67, Q: 81, S: 83, T: 84, V: 86, W: 87, X: 88, Z: 90,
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
 * empties a smaller tank in one trip through warm ground.
 */
const COOLING_TANK = 3000;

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

/** Ticks the Jet Glider takes for a column of the surface, on a long run. */
const GLIDE_TICKS = 5;
/** The shortest run along the surface the glider is used for, in columns. */
const GLIDE_RUN = 10;

/** Columns either side of the pod that a route search covers. */
const REACH = 560;
const ROWS = 100;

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
  [D, 6], [E, 7], [X, 6], [C, 7], [F, 7], [B, 7], [R, 6], [R, 7],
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
    this.digWait = 0;
    this.avoid = new Map();
    this.wait = 0;
    this.visit = null;
    this.screen = '';
    this.tripEnd = Infinity;
    this.trip = null;
    this.startStep = 0;
    this.lastPos = -1;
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
      this.releaseAll(s);
      this.path = null;
      if (screen === 'base') this.visit = { step: 'update', n: 0 };
      if (screen === 'base' && s.baseidx === 1 && this.exp && !this.exp.done) {
        // The second base: the expedition is over, and the arrival is saved.
        this.exp = { active: false, done: true, wantSave: true };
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
    // Three losses on the expedition: back to mining for a while.
    if (this.exp?.active && ++this.exp.fails >= 3) this.expAbort(s, 'lost three times');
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
    if (this.game === null) {
      this.game = { name: s.inputstr, level: s.level, saved: false, shun: new Set() };
    }
    if (!s.msg) this.lastWorth = this.worthNow(s);
    if (s.msg) {
      this.releaseAll(s);
      this.lastMsg = s.msgstr;
      this.status = `Lost: ${s.msgstr}`;
      return;
    }
    if (s.trans) {
      this.releaseAll(s);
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
    if (s.entrytimr > 0 || s.teltimr > 0) {
      this.releaseAll(s);
      return;
    }
    // A long fall is braked with a tap of Up before it gets fast enough to hurt.
    if (s.mode === 5 && s.fallspd > 7.9 && !this.held.has(K.UP)) this.tap(s, K.UP);
    if (s.mode === 2 || s.mode === 4) {
      // Digging: wait for the dig to end.
      this.digWait = 0;
      return;
    }
    // At the second base, a hull repair kit when the hull has no more than one earthquake rock
    // left, or two while an earthquake drops rocks.
    if (s.baseidx === 1 && s.hullfix > 0 && s.hull >= 250
        && s.hullmax - s.hull < (s.earthq && s.rockfall && s.eqtimr < 150 ? 170 : 90)) this.tap(s, K.A);
    if (this.danger(s)) return;
    if (this.dodge(s)) return;
    this.dodging = false;
    if (this.beam(s)) return;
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
    }
    // Infinite battery charging from an adjacent lava rock when the Lava Energy Converter is fitted.
    if (s.converter && s.battery < s.batmax - 100 && s.fuel + s.battery >= 30
        && s.temp < s.tempmax - 120) {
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
    if (v >= 42 && v <= 46) return v !== 46 || s.fuelmax >= COOLING_TANK;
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

  startTrip(s) {
    this.stats.trips++;
    this.tripEnd = Infinity;
    this.late = null;
    this.trip = { money: s.money, start: s.time, depart: this.depart, why: '', deepest: 0, hull0: s.hull,
      drill0: s.drill };
    this.noWay = undefined;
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

  /**
   * Whether a trip may start a wait underground through midday for the next safe spell: not
   * from the second base, where the wait takes as long as four trips, the radiator's fuel
   * leaves little to dig with, and earthquakes close the shaft meanwhile.
   */
  lateOk(s) {
    return s.baseidx !== 1;
  }

  /**
   * Whether a tile at column x, row y, reached du ticks from now, h ticks from home, leaves a
   * way home: in the current safe spell, or by waiting for the next one at its row or at a row
   * below it dug down to, with spare energy.
   */
  returnOk(s, du, h, x, y, spare) {
    // A target needs 400 ticks more in hand than the trip needs to go on, so that one chosen
    // stays within reach when the trip plans again on the way to it.
    if (!this.late && s.time + du + RET_K * h + RET_ADD + PICK_SLACK < this.tripEnd) return true;
    // Waiting for the next spell outlasts the molten surface, which fills the shafts in: the
    // way out is then blasted with dynamite, two sticks at most.
    if (s.dyn < 2 || s.tempmax < LATE_RADIATOR || (!this.late && !this.lateOk(s))) return false;
    const nxt = this.tl.nxt;
    const leave = this.late ? this.late.leave : nxt ? nxt.from + 200 : Infinity;
    const to = this.late ? this.late.to : nxt ? nxt.to : 0;
    if (leave === Infinity || leave + RET_K * h + RET_ADD >= to) return false;
    if (s.time + du + 50 > leave) return false;
    // The row waited in must stay safe until the pod has climbed out of it, not just until it
    // sets off. A row dug down to lengthens the climb.
    const w = this.waitBelow(s, x, y, du + 60, leave - s.time + 0.5 * (h + (ROWS - y) * TICKS[UP]));
    if (!w) return false;
    const h2 = h + (w.y - y) * TICKS[UP];
    if (leave + RET_K * h2 + RET_ADD >= to) return false;
    return this.waitEnergy(s, w.y, du + w.ticks, leave - s.time) + w.e <= spare;
  }

  /** Energy to stand still at row y from dt0 to dt1 ticks from now, at the temperatures then. */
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
      loTransit: s.tempmin - (s.heater > 0 ? 0 : 60) };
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
    // The window always takes in the base, for the way home.
    const bx = BASEX[s.baseidx];
    // At the second base, cover all of columns 2,000 to 2,999 (where the Mega parts lie) without
    // crossing column 3,000 during mining: past 3,000 meteors start and missions ask for dark
    // matter and deep crystals that do not lie around this base.
    const reach = s.baseidx === 1 ? 605 : REACH;
    let x0 = Math.max(0, Math.min(bx, s.iposx - reach));
    let x1 = Math.min(4999, Math.max(bx + 3, s.iposx + reach));
    if (s.baseidx === 1) {
      x0 = Math.min(x0, 2000);
      x1 = Math.min(x1, 2999);
    }
    this.win = { x0, x1, w: x1 - x0 + 1 };
    this.prepare(s);
    this.timeline(s);
    const home = this.homeField(s);
    this.home = home;
    const here = this.idx(s.iposx, s.iposy);
    this.path = null;
    const why = this.homeReason(s, home, here);
    if (why) {
      this.goHome(s, home, here, why);
      return;
    }
    // A move to warmer ground, planned while checking the frost.
    if (this.path) return;
    const left = (this.late ? this.late.leave : this.tripEnd) - s.time;
    let fwd = this.search(s, s.iposx, s.iposy, home, left);
    if (this.missionFails(s)) {
      // The mission ends at the next base, finished or not: with too few of a wanted mineral in
      // reach, its pieces are worth no more than their price.
      this.missionOff = s.mission;
      fwd = this.search(s, s.iposx, s.iposy, home, left);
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
    this.at = 1;
    this.goalScore = fwd.bestScore;
    this.goal = `Digging for ${fwd.bestName} at ${this.where((fwd.best % this.win.w) + x0, Math.floor(fwd.best / this.win.w))}`;
    this.status = this.goal;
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
    const flowing = this.buf('flowing', Uint8Array, n);
    flowing.fill(0, 0, n);
    const stack = [];
    for (let y = 0; y < ROWS; y++) {
      for (let i = 0; i < w; i++) {
        const x = x0 + i;
        const v = m[x][y];
        if (mm[x][y] === MAGMA) {
          lava[y * w + i] = 1;
          stack.push(y * w + i);
        }
        if (v >= 75 && v <= 78) flowing[y * w + i] = 1;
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
    // Surface columns that belong to a consecutive glide-clear stretch of at least GLIDE_RUN
    // columns: shorter stretches cannot use the glider, so routes must count them as drives.
    const glidable = this.buf('glidable', Uint8Array, w);
    glidable.fill(0, 0, w);
    let run = 0;
    for (let i = 0; i < w; i++) {
      const x = x0 + i;
      const ok = m[x][4] === SPACE && !isOpen(m[x][5]) && mm[x][5] !== MAGMA;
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
    // Worked out along the rows first, then down the columns.
    const wide = this.buf('wide', Uint8Array, n);
    wide.fill(0, 0, n);
    for (let y = 0; y < ROWS; y++) {
      let last = -99;
      for (let i = 0; i < w; i++) {
        if (flowing[y * w + i]) last = i;
        if (i - last <= 10) wide[y * w + i] = 1;
      }
      last = w + 99;
      for (let i = w - 1; i >= 0; i--) {
        if (flowing[y * w + i]) last = i;
        if (last - i <= 10) wide[y * w + i] = 1;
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
    this.hot = (x, y) => x >= x0 && x < x0 + w && y >= 0 && y < ROWS && near[y * w + (x - x0)] === 1;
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
    if (v === 46 && s.fuelmax < COOLING_TANK) return Infinity;
    if (this.avoided(x, y)) return Infinity;
    if ((v === 29 || v === 30) && s.drill < 200) return Infinity;
    const room = this.headroom(s);
    if (v === 28 && (!s.gasb || t > 200) && room <= 22) return Infinity;
    if (v === 31 && !s.converter && room <= 105) return Infinity;
    // Carrying two pieces of dark matter can blow up the pod at any tick.
    if (v === 27 && s.minerals[27] >= 1) return Infinity;
    if (s.mapmode[x][y] === MAGMA) return Infinity;
    // Every tile dug is collected: none whose radiation would pass the shielding's limit.
    if (v >= 1 && v <= 27 && getWeight(v) + s.cargo <= s.cargomax && s.rx + getRx(v) > s.biomax) {
      return Infinity;
    }
    // Magma beside or above would flood the tile once it is open.
    if (this.isLava(x - 1, y) || this.isLava(x + 1, y) || (y > 0 && this.isLava(x, y - 1))) {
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
    const keep = this.homeSearch || s.baseidx !== 1 ? 1 : Math.min(100, 0.5 * (this.trip?.drill0 ?? s.drill));
    if (wear(v, y, t) > s.drill - keep) return Infinity;
    let c = TICKS[down ? DIG_DOWN : DIG_SIDE];
    // The drill's repair, $3 a point: in the cold every tile wears it several times more.
    c += wear(v, y, t) * 3 * this.ticksPerDollar(s);
    if (v === 28 && (!s.gasb || t > 200)) c += 20 * 20 * this.ticksPerDollar(s);
    if (v === 31 && !s.converter) c += 100 * 20 * this.ticksPerDollar(s);
    return c;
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
    if (vx < this.win.x0 || vx > this.win.x1 || vy < 0 || vy >= ROWS) return null;
    const v = m[vx][vy];
    const open = isOpen(v);
    if (open && this.isLava(vx, vy)) return null;
    const support = !isOpen(m[ux][uy + 1]);
    if (vx === ux) {
      if (vy === uy - 1) {
        // On the way home only: a closed tile above, such as a shaft the molten surface or an
        // earthquake has filled in, is blasted open with dynamite (or TNT for marble).
        if (!open && this.homeSearch && vy >= 5 && v !== 33 && !(v >= 70 && v <= 74)
            && s.mapmode[vx][vy] !== MAGMA && !this.isLava(vx, vy - 1)) {
          if (v !== 30 && s.dyn > 0) {
            const c = TICKS[BLAST] + GADGETPRICE[2] * this.ticksPerDollar(s) + 3000;
            return this.move(BLAST, c, TICKS[BLAST], TICKS[BLAST] * 0.0015);
          }
          if (v === 30 && s.tnt > 0 && this.tntSafe(s, ux, uy)) {
            const c = TICKS[BLAST_TNT] + GADGETPRICE[3] * this.ticksPerDollar(s) + 5000;
            return this.move(BLAST_TNT, c, TICKS[BLAST_TNT], TICKS[BLAST_TNT] * 0.0015);
          }
        }
        if (!open || vy < 1) return null;
        return this.move(UP, TICKS[UP], TICKS[UP], TICKS[UP] * (flyUse(s) + extras(s, t)));
      }
      if (open) return this.move(FALL, TICKS[FALL], TICKS[FALL], TICKS[FALL] * 0.0015);
      if (uy < 4 || uy > 98) return null;
      if (uy === 4 && !this.surfaceDigOk(s, ux)) return null;
      const c = this.homeSearch ? this.homeDigCost(s, vx, vy, t) : this.digCost(s, vx, vy, true, t);
      if (c === Infinity) return null;
      return this.move(DIG_DOWN, c, c, 50 * (digUse(t, vy) + extras(s, t)));
    }
    if (open) {
      const how = support ? DRIVE : AIR;
      const e = TICKS[how] * (driveUse(s, !support) + (support ? 0 : flyUse(s)) + extras(s, t));
      // Along the surface row, over a glide-clear run of solid ground, the Jet Glider covers a
      // column in about 5 ticks.
      const glide = how === DRIVE && vy === 4 && this.canGlide(s) && this.glidable[vx - this.win.x0] === 1;
      // In rain the surface rows are struck by lightning and acid: planned through at four
      // times the cost, except in the air or gliding with the Lightning Charger, where
      // lightning charges the battery, and acid costs only by the time spent.
      const wet = s.rain && vy <= 4 && !(s.echarger && (how === AIR || glide));
      const ticks = glide ? GLIDE_TICKS : TICKS[how];
      return this.move(how, wet ? 4 * ticks : ticks, ticks, glide ? ticks * (glideUse(s) + extras(s, t)) : e);
    }
    if (uy <= 4 || !support) return null;
    if (uy === 5 && this.nodig.has(vx)) return null;
    const c = this.homeSearch ? this.homeDigCost(s, vx, vy, t) : this.digCost(s, vx, vy, false, t);
    if (c === Infinity) return null;
    return this.move(DIG_SIDE, c, c, 50 * (digUse(t, uy) + extras(s, t)));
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
  homeField(s) {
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
        if (this.lava[uI]) continue;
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

  /**
   * A falling rock that would hit the pod: it moves sideways out of the rock's way, if the
   * tiles beside it are open and it can get clear before the rock arrives. A rock hits when it
   * comes within the pod's 75 pixels across and reaches its height; the pod moves 5 pixels a
   * tick. Returns true while it is dodging.
   */
  dodge(s) {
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
      // The surface is about to turn unsafe: the trip goes home, or stays down until the next
      // safe spell if the pod's row stays safe and the fuel lasts.
      const nxt = this.tl.nxt;
      const leave = nxt ? nxt.from + 200 : Infinity;
      const idle = this.waitEnergy(s, s.iposy, 0, leave - s.time) + idleUse(s) * h;
      if (nxt && s.dyn >= 2 && this.lateOk(s) && s.tempmax >= LATE_RADIATOR && leave + RET_K * h + RET_ADD < nxt.to
          && this.waitBelow(s, s.iposx, s.iposy, 0, leave - s.time + 0.5 * h)
          && s.fuel + s.battery > 1.3 * home.energy[here] + idle + 5) {
        this.late = { leave, to: nxt.to };
        if (this.trip) this.trip.late = true;
      } else {
        return 'time to go home';
      }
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
    if (s.cargo >= s.cargomax - 5 && !this.onMission(s)) return 'the cargo bay is full';
    // Damage taken on this trip: a pod that left damaged, with no money for the repair, goes on.
    if (s.hullmax - s.hull < Math.max(35, 0.4 * s.hullmax) && s.hull > (this.trip?.hull0 ?? 0)
        && this.climbSafe(s, s.iposy, h)) return 'damaged';
    return '';
  }

  /** Worth of collecting tile v, in dollars, or 0. */
  worth(s, v, x = s.iposx) {
    // Coal and petroleum, with the burner and room in the battery, become charge: counted at
    // the energy's worth to a trip, far above their price.
    if (v === 1 && s.coalb === 1 && s.processor && s.battery + 10 <= s.batmax) return 10 * ENERGY_WORTH;
    if (v === 2 && s.petrolr === 1 && s.processor && s.battery + 20 <= s.batmax) return 20 * ENERGY_WORTH;
    if (v >= 1 && v <= 27) {
      // Carrying two pieces of dark matter can blow up the pod at any tick.
      if (v === 27 && s.minerals[27] >= 1) return 0;
      // A piece the mission wants counts off even when it does not fit in the cargo bay.
      const mission = this.missionWorth(s, v);
      if (getWeight(v) + s.cargo > s.cargomax) return mission;
      // Radiation past the shielding's limit is fatal.
      if (s.rx + getRx(v) > s.biomax) return 0;
      return Math.floor((getPrice(v) * s.money_factor) / 10) + mission;
    }
    if (v === 34) return getWeight(v) + s.cargo > s.cargomax ? 0 : 4e6 * s.money_factor / 10;
    if (v === 46 && s.fuelmax < COOLING_TANK) return 0;
    if (v >= 42 && v <= 46) return 5e6;
    if (v >= 56 && v <= 61) return 3e6;
    if (v === 54) return s.fuel < s.fuelmax - 50 ? 2.5 * Math.min(200, s.fuelmax - s.fuel) : 0;
    // An Inventory Sphere: money seven times in ten, (1 to 2) × 2 × (19.9 × its column + 500),
    // a save every time, and a few minerals.
    if (v === 55) return 2.1 * (19.9 * x + 500) + SAVE_WORTH + 3000;
    return 0;
  }

  /**
   * What a piece of mineral v adds towards the mission: its share of the bonus, and of the half
   * chance of a save, spread over the pieces still wanted. The mission ends at the next base,
   * finished or not, so the trip goes for them first.
   */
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
      if (q > 0 && (this.missionReach.get(m.minarray[i]) ?? 0) < q) short = true;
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

  /**
   * The route search from the pod, timed: each tile is reached at a time, and must be safe then.
   * Each tile worth digging is scored by its worth against the ticks it takes, and must leave
   * the time and energy to get home.
   */
  search(s, px, py, home, left, goal = null, limits = null) {
    const { x0, w } = this.win;
    const n = w * ROWS;
    const dist = this.buf('sDist', Float64Array, n);
    dist.fill(Infinity, 0, n);
    const energy = this.buf('sEnergy', Float64Array, n);
    energy.fill(0, 0, n);
    const prev = this.buf('sPrev', Int32Array, n);
    prev.fill(-1, 0, n);
    const how = this.buf('sHow', Int8Array, n);
    how.fill(0, 0, n);
    // The way home from each tile reached: the home field where it is open now, or back along
    // the route, whose tiles are open once dug, to a tile from which the home field leads home.
    const hb = this.buf('sHb', Float64Array, n);
    hb.fill(0, 0, n);
    const hbe = this.buf('sHbe', Float64Array, n);
    hbe.fill(0, 0, n);
    const heap = new Heap(n + 16);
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
    const goalI = goal ? this.idx(goal.x, goal.y) : -1;
    const diag = { reached: 0, noHome: 0, energy: 0, late: 0, unsafe: 0 };
    this.diag = diag;
    // The pieces of each mineral the mission still wants that the trip could reach and get home
    // from, for whether the mission can be finished.
    const wanted = !goal && s.is_mission ? new Map() : null;
    if (wanted) {
      const m = s.mission;
      for (let i = 0; i < m.number; i++) if (m.quantity[i] > 0) wanted.set(m.minarray[i], 0);
    }
    let far = -1;
    let farX = -1;
    while (heap.n > 0) {
      const popped = heap.key[0];
      const uI = heap.pop();
      if (popped > dist[uI]) continue;
      const du = popped;
      const ui = uI % w;
      const uy = (uI - ui) / w;
      const ux = x0 + ui;
      if (goal) {
        // Towards a goal: the goal itself, or else the tile furthest east reached in time.
        if (goal.test ? goal.test(ux, uy, du) : uI === goalI) {
          best = uI;
          break;
        }
        if (!goal.test && ux > farX && uy >= goal.y && uy <= goal.y + 1 && uI !== start) {
          farX = ux;
          far = uI;
        }
      }
      // A tile dug: it is a target if worth it.
      const hw = how[uI];
      if (!goal && (hw === DIG_DOWN || hw === DIG_SIDE) && uI !== start) {
        const v = s.map[ux][uy];
        const worth = this.worth(s, v, ux);
        if (worth > 0) {
          const h = hb[uI];
          const fuelPad = s.fuelmax >= 1000 ? 15 : 3;
          const eNeed = energy[uI] + 1.35 * hbe[uI] + idleUse(s) * (du + h) + fuelPad;
          diag.reached++;
          if (h === Infinity) diag.noHome++;
          else if (eNeed >= budget) diag.energy++;
          else if (!this.returnOk(s, du, h, ux, uy, budget - eNeed)) diag.late++;
          if (h < Infinity && eNeed < budget && this.returnOk(s, du, h, ux, uy, budget - eNeed)) {
            if (wanted?.has(v)) wanted.set(v, wanted.get(v) + 1);
            const score = worth / (du + 30 + Math.max(0, h - hHere));
            if (score > bestScore) {
              bestScore = score;
              best = uI;
              bestName = v;
            }
          }
        }
      }
      // With the Tractor Beam: standing in tile (ux, uy), any valuable neighbour (including above
      // or beside magma) can be pulled in for 30 energy and 25 ticks with no drill wear or quake.
      if (!goal && s.tractor === 1 && uy >= 5 && uI !== start && !isOpen(s.map[ux][uy + 1])) {
        const h = hb[uI];
        const fuelPad = s.fuelmax >= 1000 ? 15 : 3;
        const eNeed = energy[uI] + 30 + 1.35 * hbe[uI] + idleUse(s) * (du + 25 + h) + fuelPad;
        if (h < Infinity && eNeed < budget && this.returnOk(s, du + 25, h, ux, uy, budget - eNeed)) {
          for (let bk = 0; bk < 4; bk++) {
            const tx = bk === 2 ? ux - 1 : bk === 3 ? ux + 1 : ux;
            const ty = bk === 0 ? uy - 1 : bk === 1 ? uy + 1 : uy;
            if (tx < x0 || tx >= x0 + w || ty < 5 || ty >= ROWS) continue;
            const bv = s.map[tx][ty];
            if (!this.beamTileOk(s, tx, ty, bv)) continue;
            const bw = this.worth(s, bv, tx);
            if (bw <= 0) continue;
            if (wanted?.has(bv)) wanted.set(bv, wanted.get(bv) + 1);
            const score = bw / (du + 25 + Math.max(0, h - hHere));
            if (score > bestScore) {
              bestScore = score;
              best = uI;
              bestName = bv;
            }
          }
        }
      }
      if (du > left) continue;
      const t = tempAt(clockAt(s, du).hrs, ux, uy);
      for (let k = 0; k < 4; k++) {
        const vx = k === 2 ? ux - 1 : k === 3 ? ux + 1 : ux;
        const vy = k === 0 ? uy - 1 : k === 1 ? uy + 1 : uy;
        const ed = this.edge(s, ux, uy, vx, vy, t);
        if (!ed) continue;
        let d = du + ed.ticks;
        let waitE = 0;
        const vI = this.idx(vx, vy);
        if (d >= dist[vI]) continue;
        // Towards a goal, only the next 3,000 ticks are checked: the pod leaves by teleporter
        // when the spell ends, and goes on from there next time.
        if ((!goal || goal.timed || d < 3000) && !this.safeAt(s, vx, vy, d, lim)) {
          // Not safe yet: the pod may wait where it is, while that stays safe, for up to 3,000
          // ticks until it is, as for deep rows warming up in the morning. It waits only where it
          // can stand still: on ground, which a fall or a hover in the air is not.
          let w = 0;
          const stand = !isOpen(s.map[ux][uy + 1] ?? 0);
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
        if (hb[uI] + back < home.dist[vI]) {
          hb[vI] = hb[uI] + back;
          hbe[vI] = hbe[uI] + backE;
        } else {
          hb[vI] = home.dist[vI];
          hbe[vI] = home.energy[vI];
        }
        heap.push(d, vI);
      }
    }
    if (goal && !goal.test && best < 0) best = far;
    if (wanted) this.missionReach = wanted;
    return { dist, energy, prev, how, hb, best, bestScore, bestName: this.tileName(bestName) };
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
    for (let j = i; j >= 0; j = plan.prev[j]) {
      const xi = j % w;
      out.push({ x: x0 + xi, y: (j - xi) / w, how: plan.how[j] });
      if (plan.prev[j] < 0) break;
    }
    return out.reverse();
  }

  goHome(s, home, here, why) {
    this.glideEnd = undefined;
    const h = home.dist[here];
    const bx = BASEX[s.baseidx] + 1;
    if (h < Infinity && !this.late && !this.safeAt(s, bx, 4, h) && this.tl.nxt && s.dyn >= 2
        && s.tempmax >= LATE_RADIATOR) {
      const leave = this.tl.nxt.from + 200;
      if (this.waitBelow(s, s.iposx, s.iposy, 0, leave - s.time)
          && s.fuel + s.battery > 1.3 * home.energy[here] + this.waitEnergy(s, s.iposy, 0, leave - s.time)
            + idleUse(s) * h + 3) {
        this.late = { leave, to: this.tl.nxt.to };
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
    if (next.how === DRIVE && y === 4 && s.mode === 1 && this.glideStart(s)) return;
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
    if (next.how !== FALL && !this.safeAt(s, next.x, next.y, 30)
        && this.safeAt(s, x, y, 0) && this.safeAt(s, x, y, 600)) {
      this.path = null;
      this.keys(s);
      this.status = 'Waiting: too hot or cold ahead';
      this.wait = 60;
      return;
    }
    // An earthquake dropping rocks: no dig is started, since a pod digging cannot dodge.
    if ((next.how === DIG_DOWN || next.how === DIG_SIDE) && s.earthq && s.rockfall && s.eqtimr < 150
        && !isOpen(m[next.x][next.y])) {
      this.keys(s);
      this.status = 'Waiting out an earthquake';
      this.stats.quakeWaits = (this.stats.quakeWaits ?? 0) + 1;
      return;
    }
    switch (next.how) {
      case UP: this.flyUp(s, next); break;
      case BLAST:
        if (isOpen(m[next.x][next.y])) {
          next.how = UP;
          this.flyUp(s, next);
        } else {
          this.keys(s);
          this.status = 'Blasting a way up with dynamite';
          if (!s.expls && s.dyn > 0 && s.digtimr === 0) this.tap(s, K.Z);
          else if (s.dyn === 0) this.path = null;
        }
        break;
      case BLAST_TNT:
        if (isOpen(m[next.x][next.y])) {
          next.how = UP;
          this.flyUp(s, next);
        } else {
          this.keys(s);
          this.status = 'Blasting marble with TNT';
          if (!s.expls && s.tnt > 0 && s.digtimr === 0) this.tap(s, K.X);
          else if (s.tnt === 0) this.path = null;
        }
        break;
      case FALL: this.keys(s); break;
      case DRIVE:
      case AIR: this.sideways(s, next); break;
      case DIG_DOWN:
      case DIG_SIDE:
        if (isOpen(m[next.x][next.y])) {
          next.how = next.how === DIG_DOWN ? FALL : isOpen(m[x][y + 1]) ? AIR : DRIVE;
          this.keys(s);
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
   * A run of at least GLIDE_RUN drives along the surface row, one way, over open sky and solid
   * ground: the pod faces that way and switches the glider on. Returns true if it did.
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
    while (k + 1 < P.length && P[k + 1].how === DRIVE && P[k + 1].y === 4
      && P[k + 1].x - P[k].x === dir) k++;
    if (k - this.at + 1 < GLIDE_RUN) return -1;
    const m = s.map;
    for (let i = this.at; i <= k; i++) {
      const xx = P[i].x;
      if (m[xx][4] !== SPACE || isOpen(m[xx][5]) || s.mapmode[xx][5] === MAGMA) return -1;
    }
    return k;
  }

  /** While gliding: the glider goes off a column or so before the run's end. */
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
    if (left <= 0.3 + 0.02 * s.glidespd * 2) {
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
      if (this.digCost(s, t.x, t.y, t.how === DIG_DOWN, tNow) === Infinity) {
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
      [0, 'Teleporter 1', s.tel1, out2 || last ? 0 : 3],
      [1, 'Teleporter 2', s.tel2, last ? 1 : out2 ? 2 : 1],
      [5, 'Hull Repair', s.hullfix, 1],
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
      // The first leg tunnels about half way; the second needs Teleporter 2s again. Past
      // column 1,000 the missions at this base ask for minerals not found near it, so it sets
      // out only with the money for one Teleporter 2 more kept back as well.
      if (s.money - cost < this.upkeep(s) + GADGETPRICE[1]) return null;
      this.exp = { active: true, wantSave: true, fails: 0, done: false, lostAt: this.stats.reloads };
    }
    // The last leg, into the second base, keeps $70,000 back too: a Heating Unit and upkeep
    // there. A pod that arrives without them can leave only late in the morning, digs just
    // the rows above the cave under that base, and loses more to earthquakes than it sells.
    const keep = this.exp?.active && this.tunnelLanding(s) && this.lastLeg(s) ? 70000 : 0;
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
   * Whether the rest of the tunnel can be dug in one safe spell there, at 55 ticks a column
   * with 1,500 ticks to spare: the last leg then needs no way home.
   */
  lastLeg(s) {
    const land = this.tunnelLanding(s);
    if (!land) return false;
    const day = Math.floor(s.time / (DAY_MIN * TICKS_PER_MIN));
    if (this.legDay !== day || this.legX !== land.x) {
      this.legDay = day;
      this.legX = land.x;
      this.expDepart(s);
      this.legFits = (EXP.out - land.x) * 55 + 1500 <= this.expSpell * TICKS_PER_MIN;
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
          for (const x of [EXP.hop1, EXP.hop2, 1430, EXP.dig]) if (!at(m + d, x, 4, lim)) ok = false;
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
    if (dx > 12 && s.jet === 1 && s.mode === 1 && s.right_side && this.glideClear(s, tx)) {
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

  /** Whether the surface row is clear for the glider to column tx: open sky over solid ground. */
  glideClear(s, tx) {
    for (let x = s.iposx; x <= tx; x++) {
      if (s.map[x][4] !== SPACE || s.mapmode[x][5] === MAGMA || isOpen(s.map[x][5])) return false;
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
    const why = this.tunnelHome(s);
    // At the end of the morning spell: down to wait out the heat, and on along the tunnel in the
    // evening spell, instead of home by Teleporter 2 and back out by another.
    if (why === 'the spell is ending' && !(this.exp.noDeepUntil > s.time) && this.goDeep(s)) return;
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
  tunnelHome(s) {
    if (!this.safeAt(s, s.iposx, s.iposy, 500)) return 'the spell is ending';
    if (s.fuel + s.battery < 30) return 'low on fuel';
    if (s.drill < 40 && s.drillfix === 0) return 'the drill is worn';
    if (s.hullmax - s.hull < 90 && s.hullfix === 0) return 'damaged';
    if (s.frostlevel > 150) return 'freezing';
    return '';
  }

  /** Gives up the expedition for now and goes back to mining. */
  expAbort(s, why) {
    this.status = `Expedition given up: ${why}`;
    this.exp = { active: false, done: false, restUntil: this.tickNo + 200000 };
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
    if (s.baseidx >= 2) {
      // The last two bases: nothing to buy.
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
        if (this.trip) this.recordTrip(s);
        v.step = 'buy';
        this.status = 'Selling and repairing';
        return;
      }
      case 'buy': {
        const want = this.nextBuy(s) ?? this.expKit(s);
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
        if (this.exp?.wantSave && (this.exp.active || this.exp.done) && this.loadSafe(s)) {
          this.exp.wantSave = false;
          v.step = s.saves > 0 && s.saveok ? 'save' : 'leave';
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
          this.depart = this.exp?.go ? this.expDepart(s) : this.departTime(s);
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
    if (s.minprof === 0 && this.trip.depart !== undefined && !this.exp?.go) {
      for (let k = -10; k <= 10; k++) this.badDepart.set((this.trip.depart + k + DAY_MIN) % DAY_MIN, 3);
      this.emptyTrips = (this.emptyTrips ?? 0) + 1;
    } else if (s.minprof > 0) {
      this.emptyTrips = 0;
    }
    this.trip = null;
  }

  /** What a full refuel and repair costs. */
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
    // Once trips have gone past column 300, where rain begins, the Lightning Charger: lightning
    // then charges the battery of a pod in the air instead of striking it. Save for it ahead of
    // dearer upgrades once the pod has the 400 F radiator and 250-hit hull.
    if (!s.echarger && s.xmax > 300) {
      if (spare >= GADGETPRICE[19]) {
        return { tab: 3, row: 19, name: 'the Lightning Charger', price: GADGETPRICE[19] };
      }
      if (s.radiator >= 4 && s.hullx >= 5 && s.biox >= 4) return null;
    }
    // The Jet Glider, once the engine can take its load: trips cross the surface far faster.
    if (!s.jet && s.engine >= 4 && spare >= GADGETPRICE[15]) {
      return { tab: 3, row: 15, name: 'the Jet Glider', price: GADGETPRICE[15] };
    }
    // The Coal Burner and the Petroleum Refinery, once the battery holds 400 MW: coal and
    // petroleum, worth little in the base, then charge the battery, which is used before the fuel.
    if (s.batx >= 3 && s.coalb !== 1 && spare >= GADGETPRICE[10]) {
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
    const heaters = s.baseidx === 1 ? BASE2_HEATERS : s.fueltank >= 5 ? (s.biox >= 5 ? 2 : 1) : 0;
    // Once the expedition's upgrades are in, the money is saved for its kit instead.
    this.expForgot(s);
    const saving = s.baseidx === 0 && s.baseok[1] && !this.exp?.done && this.expTiersMet(s);
    if (s.heater < heaters && spare >= GADGETPRICE[17] && !saving) {
      return { tab: 3, row: 17, name: 'a Heating Unit', price: GADGETPRICE[17] };
    }
    // At the second base: the Natural Gas Burner turns the deep gas pockets into battery charge,
    // and the Tractor Beam pulls in rich minerals and Mega parts with no drill wear or earthquakes.
    if (s.baseidx === 1 && s.gasb !== 1 && spare >= GADGETPRICE[12]) {
      return { tab: 3, row: 12, name: 'the Natural Gas Burner', price: GADGETPRICE[12] };
    }
    if (s.baseidx === 1 && s.tractor !== 1 && s.fuelmax >= 2000 && spare >= GADGETPRICE[16]) {
      return { tab: 3, row: 16, name: 'the Tractor Beam', price: GADGETPRICE[16] };
    }
    // At the second base, a Teleporter 2 kept in hand once it can spare $200,000: earthquakes
    // there shift tiles deep down and close shafts, and a pod with no way home is lost.
    if (s.baseidx === 1 && s.tel2 < 1 && spare >= 2 * GADGETPRICE[1]) {
      return { tab: 3, row: 1, name: 'Teleporter 2', price: GADGETPRICE[1] };
    }
    // And two hull repair kits there, once it can spare $60,000: an earthquake drops several
    // rocks of 80 damage at a time.
    if (s.baseidx === 1 && s.hullfix < 2 && spare >= 3 * GADGETPRICE[5]) {
      return { tab: 3, row: 5, name: 'Hull Repair', price: GADGETPRICE[5] };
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
    // Before the expedition to the second base, only the upgrades it needs; once they are in,
    // the money goes to its kit, apart from the 1,000 L tank and the 600-hit hull, since
    // lightning (70) and earthquake rocks (80) come three or four at a time, and the 500 F
    // radiator: the ground near the first base is mined out by then, and the hotter rows it
    // opens keep the trips paying while the money for the kit comes in.
    const exp = s.baseidx === 0 && s.baseok[1] && !this.exp?.done;
    for (const [col, tier] of UPGRADE_PLAN) {
      if (s.upgrades[col][tier - 1] || s[TIER[col]] >= tier) continue;
      if (exp && this.expTiersMet(s) && !(col === F && tier <= 5) && !(col === H && tier <= 6)
          && !(col === R && tier <= 5)) continue;
      // Until then the shielding, which lets the trips take radioactive minerals, the cargo bay
      // up to tier 4 and the 1,000 L fuel tank, which doubles what a trip can dig, stay on the
      // list too.
      if (exp && EXP_TIERS[TIER[col]] === undefined && !(col === B && tier <= 5) && !(col === C && tier <= 4)
          && !(col === X && tier <= 4)) continue;
      if (exp && EXP_TIERS[TIER[col]] !== undefined && tier > EXP_TIERS[TIER[col]] && !(col === F && tier <= 5)
          && !(col === H && tier <= 6) && !(col === R && tier <= 5)) continue;
      const price = getUpgradePrice(7 * col + tier - 1);
      // At the second base, while the trips no longer pay, the next upgrade it can pay for:
      // the one next in order may cost more than what is left in reach will ever bring in.
      if (price > spare && s.baseidx === 1 && this.income < POOR_INCOME) continue;
      if (price > spare) return null;
      return { tab: 2, col, row: tier - 1, name: `${TIER[col]} ${tier}`, price };
    }
    void GADGETPRICE;
    void getUpgradeAmount2;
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
      + s.shield * GADGETPRICE[4] + s.hullfix * GADGETPRICE[5] + s.drillfix * GADGETPRICE[6]
      + s.sonb * GADGETPRICE[7] + s.iceb * GADGETPRICE[8]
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
      if (t > lim.hi - 2 || t < lim.loTransit + 2 || molten(x, mm)) return false;
    }
    return true;
  }

  /** Whether to spend a save now: once the game is worth a fair share more than at the last save. */
  shouldSave(s) {
    if (s.saves <= 0 || !s.saveok) return false;
    // Never a game that could not go on: the tank full, the money for the next refills, and a
    // safe start when loaded.
    if (s.fuel < s.fuelmax - 1 || s.money < this.upkeep(s) || !this.loadSafe(s)) return false;
    const last = this.game.saved ? this.game.savedWorth ?? 0 : 0;
    const gain = this.worthNow(s) - last;
    const reserve = 8;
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
    // Rows where the pod can wait, without frost, through each minute of the day.
    const waitRows = [];
    for (let y = 30; y <= 98; y += 4) {
      const ok = new Uint8Array(DAY_MIN);
      for (let m = 0; m < DAY_MIN; m++) {
        const ty = tempAt(Math.floor(m / 60) + (m % 60) / 60, bx, y);
        ok[m] = ty <= lim.hi && ty >= s.tempmin ? 1 : 0;
      }
      waitRows.push(ok);
    }
    // The departure with the most minutes of digging before the trip must be home, less half a
    // point for each minute spent waiting. A trip ends with the surface's safe spell, or with
    // the next one if some row stays safe to wait in between them and the trip may wait.
    let best = s.xhours * 60 + s.xminutes;
    let bestScore = -Infinity;
    for (const ignoreBad of [false, true]) {
    if (bestScore > 0) break;
    for (let m0 = 0; m0 < DAY_MIN; m0++) {
      if (!surface[m0] || (this.badDepart.has(m0) && !ignoreBad)) continue;
      let len = 0;
      while (len < DAY_MIN && surface[(m0 + len) % DAY_MIN]) len++;
      let gap = 0;
      while (len + gap < DAY_MIN && !surface[(m0 + len + gap) % DAY_MIN]) gap++;
      const refuge = this.lateOk(s) && waitRows.some((ok) => {
        for (let k = len - 6; k < len + gap + 4; k++) if (!ok[(m0 + k + DAY_MIN) % DAY_MIN]) return false;
        return true;
      });
      const span = refuge ? len + gap + 10 : len - 4;
      let score = 0;
      for (let k = 0; k < span; k++) score += digs[(m0 + k) % DAY_MIN] ? 1 : -0.5;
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
