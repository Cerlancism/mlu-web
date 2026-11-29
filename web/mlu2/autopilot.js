// The autopilot: a virtual player that plays MLU 2 on its own. It presses and releases the same
// keys a player would, once before each tick, so the game's rules are untouched; it sees the
// whole game state, the map included, and follows docs/mlu2/strategy.md.
// See "Autopilot" in docs/mlu2/specifications.md, and "The autopilot's rules" in strategy.md.
//
// It keeps its own plans here, never in the game state, so snapshots and saves do not hold them.

import { MAGMA, SPACE, BASEX, GADGETPRICE } from './data.js';
import { keyDown, keyUp } from './controls.js';
import { getPrice, getWeight, getRx, getUpgradePrice, getUpgradeAmount2 } from './stats.js';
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
const HOW_NAME = ['', 'up', 'fall', 'drive', 'air', 'dig down', 'dig side'];
const TICKS = [0, 16, 7, 11, 18, 52, 52];

/** The way home is planned to take this much longer than its estimate, and this many ticks more. */
const RET_K = 1.35;
const RET_ADD = 600;

/** Columns either side of the pod that a route search covers. */
const REACH = 250;
const ROWS = 100;

// ---- What to buy ------------------------------------------------------------------------------

// Upgrade columns of the shop's grid.
const TIER = ['engine', 'fueltank', 'cargobay', 'radiator', 'hullx', 'biox', 'drillx', 'batx'];
const E = 0; const F = 1; const C = 2; const R = 3; const H = 4; const B = 5; const D = 6;

/** Upgrades in the order they are bought, as [column, tier 1 to 7]. */
const UPGRADE_PLAN = [
  [E, 2], [F, 2], [H, 2], [B, 2], [C, 2], [D, 2], [R, 2], [E, 3], [F, 3], [H, 3], [C, 3],
  [R, 3], [B, 3], [H, 4], [D, 3], [E, 4], [F, 4], [C, 4], [R, 4], [B, 4], [H, 5], [E, 5], [C, 5],
  [F, 5], [D, 4], [R, 5], [B, 5], [H, 6], [E, 6], [C, 6], [R, 6], [D, 5], [F, 6], [H, 7], [E, 7],
  [C, 7], [R, 7], [B, 6],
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
    // Departure minutes whose trip found nothing to dig, until the next purchase.
    this.badDepart = new Map();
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
    this.stats.deaths[why] = (this.stats.deaths[why] ?? 0) + 1;
    this.lastMsg = '';
    // Loaded again, the game would go the same way: the tile it was going for is left alone
    // from then on, in this game.
    if (this.game && this.lastNext) this.game.shun.add(this.lastNext.y * 5000 + this.lastNext.x);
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

  startTrip(s) {
    this.stats.trips++;
    this.tripEnd = Infinity;
    this.late = null;
    this.trip = { money: s.money, start: s.time, depart: this.depart, why: '', deepest: 0 };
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
    if (surf[0]) {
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
    const lim = { hi: s.tempmax - 12, lo: s.tempmin };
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
   * Whether a tile reached du ticks from now, h ticks from home, at row y, leaves a way home: in
   * the current safe spell, or by waiting at its row for the next one, with spare energy.
   */
  returnOk(s, du, h, y, spare) {
    if (!this.late && s.time + du + RET_K * h + RET_ADD < this.tripEnd) return true;
    const nxt = this.tl.nxt;
    const leave = this.late ? this.late.leave : nxt ? nxt.from + 200 : Infinity;
    const to = this.late ? this.late.to : nxt ? nxt.to : 0;
    if (leave === Infinity || leave + RET_K * h + RET_ADD >= to) return false;
    if (s.time + du + 50 > leave) return false;
    if (idleUse(s) * (leave - s.time - du) > spare) return false;
    return this.waitOk(s, y, du, leave - s.time);
  }

  clockText(s, tick) {
    const { m } = clockAt(s, tick - s.time);
    return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  }

  /** The highest and lowest temperatures the plans allow. */
  limits(s) {
    // Frost builds below the frost limit: rows that are worked stay above it, and only the
    // surface rows, passed on the way in and out, may be colder.
    return { hi: s.tempmax - 12, lo: s.tempmin + 10, loTransit: s.tempmin - 60 };
  }

  /** Whether the pod may be at column x, row y dt ticks from now. */
  safeAt(s, x, y, dt, lim = this.limits(s)) {
    const { m, hrs } = clockAt(s, dt);
    const t = tempAt(hrs, x, y) + (this.hot && this.hot(x, y) ? 100 : 0);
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

  /**
   * Plans the next part of the trip: the best tile to dig for its worth against the time it
   * takes, if the trip can still reach it and get home in time, or else the way home.
   */
  plan(s) {
    this.stats.plans++;
    // The window always takes in the base, for the way home.
    const bx = BASEX[s.baseidx];
    const x0 = Math.max(0, Math.min(bx, s.iposx - REACH));
    const x1 = Math.min(4999, Math.max(bx + 3, s.iposx + REACH));
    this.win = { x0, x1, w: x1 - x0 + 1 };
    this.prepare(s);
    this.timeline(s);
    const home = this.homeField(s);
    this.home = home;
    const here = this.idx(s.iposx, s.iposy);
    const why = this.homeReason(s, home, here);
    if (why) {
      this.goHome(s, home, here, why);
      return;
    }
    const left = (this.late ? this.late.leave : this.tripEnd) - s.time;
    const fwd = this.search(s, s.iposx, s.iposy, home, left);
    if (fwd.best < 0 && this.trip && !this.trip.dug && this.depart !== undefined) {
      // A trip that found nothing at all: that departure time is no good for now.
      for (let k = -10; k <= 10; k++) this.badDepart.set((this.depart + k + DAY_MIN) % DAY_MIN, 3);
    }
    if (fwd.best >= 0 && this.trip) this.trip.dug = true;
    if (fwd.best < 0 && this.late) {
      // Nothing to dig before the next safe spell on the surface: wait here for it.
      this.path = null;
      this.keys(s);
      this.status = `Waiting underground for the surface to be safe (${this.clockText(s, this.late.leave)})`;
      this.wait = 120;
      return;
    }
    if (fwd.best < 0) {
      this.goHome(s, home, here, 'nothing more in reach');
      return;
    }
    this.path = this.route(fwd, fwd.best);
    this.at = 1;
    this.goal = `Digging for ${fwd.bestName} at ${((fwd.best % this.win.w) + x0)}, row ${Math.floor(fwd.best / this.win.w)}`;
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
    const lava = new Uint8Array(n);
    const flowing = new Uint8Array(n);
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
    // The topmost marble below the surface in each column (the window, and 8 columns beyond).
    const top = new Int16Array(w + 26).fill(999);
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
    const near = new Uint8Array(n);
    for (let j = 0; j < n; j++) {
      if (!flowing[j]) continue;
      const i = j % w;
      const y = (j - i) / w;
      for (let yy = Math.max(0, y - 8); yy <= Math.min(ROWS - 1, y + 8); yy++) {
        for (let ii = Math.max(0, i - 10); ii <= Math.min(w - 1, i + 10); ii++) near[yy * w + ii] = 1;
      }
    }
    this.hotMap = near;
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
    if (this.avoided(x, y)) return Infinity;
    if ((v === 29 || v === 30) && s.drill < 200) return Infinity;
    const room = this.headroom(s);
    if (v === 28 && !s.gasb && room <= 22) return Infinity;
    if (v === 31 && !s.converter && room <= 105) return Infinity;
    if (s.mapmode[x][y] === MAGMA) return Infinity;
    // Every tile dug is collected: none whose radiation would pass the shielding's limit.
    if (v >= 1 && v <= 27 && s.rx + getRx(v) > s.biomax) return Infinity;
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
    if (wear(v, y, t) > s.drill - 1) return Infinity;
    let c = TICKS[down ? DIG_DOWN : DIG_SIDE];
    if (v === 29 || v === 30) c += wear(v, y, t) * 3 * this.ticksPerDollar(s);
    if (v === 28 && !s.gasb) c += 20 * 20 * this.ticksPerDollar(s);
    if (v === 31 && !s.converter) c += 100 * 20 * this.ticksPerDollar(s);
    return c;
  }

  /** Whether the engine can dig at row y and temperature t, checked colder and deeper. */
  digLoadOk(s, t, y) {
    const tc = t - 15;
    return load(digUse(tc, y + 0.6) + extras(s, tc)) <= 0.97 * s.engmax - 2;
  }

  /** Ticks a dollar is worth: what the trips earn, roughly. */
  ticksPerDollar(s) {
    return 1 / Math.max(0.05, this.income ?? 0.1);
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
        if (!open || vy < 1) return null;
        return { how: UP, ticks: TICKS[UP], e: TICKS[UP] * (flyUse(s) + extras(s, t)) };
      }
      if (open) return { how: FALL, ticks: TICKS[FALL], e: TICKS[FALL] * 0.0015 };
      if (uy < 4 || uy > 98) return null;
      if (uy === 4 && !this.surfaceDigOk(s, ux)) return null;
      const c = this.digCost(s, vx, vy, true, t);
      if (c === Infinity) return null;
      return { how: DIG_DOWN, ticks: c, e: 50 * (digUse(t, vy) + extras(s, t)) };
    }
    if (open) {
      const how = support ? DRIVE : AIR;
      const e = TICKS[how] * (driveUse(s, !support) + (support ? 0 : flyUse(s)) + extras(s, t));
      return { how, ticks: TICKS[how], e };
    }
    if (uy <= 4 || !support) return null;
    if (uy === 5 && s.nodig.includes(vx)) return null;
    const c = this.digCost(s, vx, vy, false, t);
    if (c === Infinity) return null;
    return { how: DIG_SIDE, ticks: c, e: 50 * (digUse(t, uy) + extras(s, t)) };
  }

  /** Whether the pod may dig down from the surface row at column x. */
  surfaceDigOk(s, x) {
    if (x < 4 || x > 4998) return false;
    if (s.nodig.includes(x)) return false;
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
    const dist = new Float64Array(n).fill(Infinity);
    const energy = new Float64Array(n);
    const next = new Int32Array(n).fill(-1);
    const how = new Int8Array(n);
    const heap = new Heap(n + 16);
    const bx = BASEX[s.baseidx];
    if (bx < x0 || bx > x1) return { dist, energy, next, how };
    const t = tempAt(clockAt(s, 0).hrs, s.iposx, s.iposy);
    const door = this.idx(bx, 4);
    dist[door] = 0;
    heap.push(0, door);
    while (heap.n > 0) {
      const vI = heap.pop();
      const vi = vI % w;
      const vy = (vI - vi) / w;
      const vx = x0 + vi;
      const dv = dist[vI];
      for (const [ux, uy] of [[vx, vy + 1], [vx, vy - 1], [vx - 1, vy], [vx + 1, vy]]) {
        if (ux < x0 || ux > x1 || uy < 0 || uy >= ROWS) continue;
        // The pod in u: it is open, or dug open on the way.
        const uI = this.idx(ux, uy);
        if (this.lava[uI]) continue;
        const ed = this.edge(s, ux, uy, vx, vy, t);
        if (!ed) continue;
        const d = dv + ed.ticks;
        if (d < dist[uI]) {
          dist[uI] = d;
          energy[uI] = energy[vI] + ed.e;
          next[uI] = vI;
          how[uI] = ed.how;
          heap.push(d, uI);
        }
      }
    }
    return { dist, energy, next, how };
  }

  /** Why the trip should end now, or ''. */
  homeReason(s, home, here) {
    const h = home.dist[here];
    if (h === Infinity) return '';
    if (this.late) {
      if (s.time >= this.late.leave) return 'the surface is safe again';
      if (!this.waitOk(s, s.iposy, 0, this.late.leave - s.time)) return 'too hot or cold to wait';
    } else if (s.time + RET_K * h + RET_ADD >= this.tripEnd) {
      // The surface is about to turn unsafe: the trip goes home, or stays down until the next
      // safe spell if the pod's row stays safe and the fuel lasts.
      const nxt = this.tl.nxt;
      const leave = nxt ? nxt.from + 200 : Infinity;
      const idle = idleUse(s) * (leave - s.time + h);
      if (nxt && leave + RET_K * h + RET_ADD < nxt.to && this.waitOk(s, s.iposy, 0, leave - s.time)
          && s.fuel + s.battery > 1.3 * home.energy[here] + idle + 5) {
        this.late = { leave, to: nxt.to };
        if (this.trip) this.trip.late = true;
      } else {
        return 'time to go home';
      }
    }
    const waitE = this.late ? idleUse(s) * Math.max(0, this.late.leave - s.time) : 0;
    if (s.fuel + s.battery < 1.3 * home.energy[here] + 3 + idleUse(s) * h + waitE) return 'low on fuel';
    // Frost on the way home: it grows every 100 ticks by a twentieth of the cold below the limit.
    const tNow = tempAt(clockAt(s, 0).hrs, s.iposx, s.iposy);
    const grow = tNow < s.tempmin ? toInt(-0.05 * tNow) : 0;
    if (s.frostlevel + (1.3 * h * grow) / 100 > 190) return 'freezing';
    if (s.cargo >= s.cargomax - 5) return 'the cargo bay is full';
    if (s.hullmax - s.hull < Math.max(35, 0.4 * s.hullmax) && s.hull > 0) return 'damaged';
    return '';
  }

  /** Worth of collecting tile v, in dollars, or 0. */
  worth(s, v) {
    if (v >= 1 && v <= 27) {
      if (getWeight(v) + s.cargo > s.cargomax) return 0;
      // Radiation past the shielding's limit is fatal.
      if (s.rx + getRx(v) > s.biomax) return 0;
      return Math.floor((getPrice(v) * s.money_factor) / 10);
    }
    if (v === 34) return getWeight(v) + s.cargo > s.cargomax ? 0 : 4e6 * s.money_factor / 10;
    if (v >= 42 && v <= 46) return 5e6;
    if (v >= 56 && v <= 61) return 3e6;
    if (v === 54) return s.fuel < s.fuelmax - 50 ? 2.5 * Math.min(200, s.fuelmax - s.fuel) : 0;
    if (v === 55) return 2 * (19.9 * 100 + 500) + 1500;
    return 0;
  }

  /**
   * The route search from the pod, timed: each tile is reached at a time, and must be safe then.
   * Each tile worth digging is scored by its worth against the ticks it takes, and must leave
   * the time and energy to get home.
   */
  search(s, px, py, home, left) {
    const { x0, w } = this.win;
    const n = w * ROWS;
    const dist = new Float64Array(n).fill(Infinity);
    const energy = new Float64Array(n);
    const prev = new Int32Array(n).fill(-1);
    const how = new Int8Array(n);
    // The way home from each tile reached: the home field where it is open now, or back along
    // the route, whose tiles are open once dug, to a tile from which the home field leads home.
    const hb = new Float64Array(n);
    const hbe = new Float64Array(n);
    const heap = new Heap(n + 16);
    const start = this.idx(px, py);
    dist[start] = 0;
    hb[start] = home.dist[start];
    hbe[start] = home.energy[start];
    const up = TICKS[UP] * flyUse(s);
    const side = TICKS[DRIVE] * driveUse(s, false);
    heap.push(0, start);
    const lim = this.limits(s);
    const budget = s.fuel + s.battery;
    const hHere = home.dist[start];
    let best = -1;
    let bestScore = 0;
    let bestName = '';
    while (heap.n > 0) {
      const uI = heap.pop();
      const du = dist[uI];
      const ui = uI % w;
      const uy = (uI - ui) / w;
      const ux = x0 + ui;
      // A tile dug: it is a target if worth it.
      const hw = how[uI];
      if ((hw === DIG_DOWN || hw === DIG_SIDE) && uI !== start) {
        const v = s.map[ux][uy];
        const worth = this.worth(s, v);
        if (worth > 0) {
          const h = hb[uI];
          const eNeed = energy[uI] + 1.3 * hbe[uI] + idleUse(s) * (du + h) + 3;
          if (h < Infinity && eNeed < budget && this.returnOk(s, du, h, uy, budget - eNeed)) {
            const score = worth / (du + 30 + Math.max(0, h - hHere));
            if (score > bestScore) {
              bestScore = score;
              best = uI;
              bestName = v;
            }
          }
        }
        // A dug tile is open from then on, but the search goes on through it only for
        // plain earth and minerals.
      }
      if (du > left) continue;
      const t = tempAt(clockAt(s, du).hrs, ux, uy);
      for (const [vx, vy] of [[ux, uy - 1], [ux, uy + 1], [ux - 1, uy], [ux + 1, uy]]) {
        const ed = this.edge(s, ux, uy, vx, vy, t);
        if (!ed) continue;
        const d = du + ed.ticks;
        const vI = this.idx(vx, vy);
        if (d >= dist[vI]) continue;
        if (!this.safeAt(s, vx, vy, d, lim)) continue;
        dist[vI] = d;
        energy[vI] = energy[uI] + ed.e;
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
    return { dist, prev, how, hb, best, bestName: this.tileName(bestName) };
  }

  tileName(v) {
    const names = { 42: 'a Mega part', 43: 'a Mega part', 44: 'a Mega part', 45: 'a Mega part',
      46: 'a Mega part', 54: 'a fuel cache', 55: 'an Inventory Sphere', 34: 'alexxzandrite' };
    if (names[v]) return names[v];
    if (v >= 56 && v <= 61) return 'a power weapon';
    return `mineral ${v}`;
  }

  route(plan, i) {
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
    const h = home.dist[here];
    const bx = BASEX[s.baseidx] + 1;
    if (h < Infinity && !this.late && !this.safeAt(s, bx, 4, h) && this.tl.nxt) {
      const leave = this.tl.nxt.from + 200;
      if (this.waitOk(s, s.iposy, 0, leave - s.time)
          && s.fuel + s.battery > 1.3 * home.energy[here] + idleUse(s) * (leave - s.time + h) + 3) {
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
      this.status = `Stuck: no way home (${why})`;
      // Planned again a second later, not every tick.
      this.wait = 60;
      return;
    }
    this.path = out;
    this.at = 1;
    if (this.trip) this.trip.why = why;
    this.goal = `Going home: ${why}`;
    this.status = this.goal;
  }

  // ---- following a route ----

  follow(s) {
    const P = this.path;
    const x = s.iposx;
    const y = s.iposy;
    let j = -1;
    for (let k = this.at; k < Math.min(P.length, this.at + 6); k++) {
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
    // Every second, the way home is timed again from here with the field of the last plan.
    if (!this.goal.startsWith('Going home') && this.home && s.time % 60 === 0) {
      const i = this.idx(x, y);
      const h = x >= this.win.x0 && x <= this.win.x1 ? this.home.dist[i] : Infinity;
      if (h < Infinity && !this.late && s.time + RET_K * h + RET_ADD >= this.tripEnd) {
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
    switch (next.how) {
      case UP: this.flyUp(s, next); break;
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
        this.dig(s, next);
        break;
      default: this.path = null;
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
    const up = air && s.posy > t.y + 0.1;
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

  // ---- the base ----------------------------------------------------------------------------------

  /** One step of a visit to the base: sell and repair, buy, perhaps save, then leave. */
  base(s) {
    const v = this.visit;
    if (s.storeBusy) return;
    if (s.pop_up) {
      this.tap(s, K.ENTER);
      return;
    }
    if (++v.n > 3000) {
      this.status = 'Stalled in the base';
      return;
    }
    if (s.baseidx >= 2) {
      // The last two bases: nothing to buy.
      v.step = 'leave';
    }
    switch (v.step) {
      case 'update':
        if (this.toTab(s, 1)) return;
        if (this.toRow(s, 0)) return;
        this.tap(s, K.SPACE);
        if (this.trip) this.recordTrip(s);
        v.step = 'buy';
        this.status = 'Selling and repairing';
        return;
      case 'buy': {
        const want = this.nextBuy(s);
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
        this.tap(s, K.SPACE);
        this.badDepart.clear();
        return;
      }
      case 'refuel':
        if (this.toTab(s, 1)) return;
        if (this.toRow(s, 0)) return;
        this.tap(s, K.SPACE);
        v.step = this.shouldSave(s) ? 'save' : 'leave';
        return;
      case 'save':
        if (this.toRow(s, 1)) return;
        this.tap(s, K.SPACE);
        this.game.saved = true;
        this.game.savedWorth = this.worthNow(s);
        this.stats.saves++;
        this.status = 'Saving the game';
        v.step = 'leave';
        return;
      case 'leave': {
        if (!s.leave) {
          this.depart = this.departTime(s);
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
    this.trip = null;
  }

  /** What a full refuel and repair costs. */
  /** Money kept back from buying: a tank and a half of fuel, and repairs after a bad trip. */
  upkeep(s) {
    return 1.5 * 2.5 * s.fuelmax + 0.5 * 3 * s.drillmax + 0.3 * 20 * s.hullmax;
  }

  /** The next thing to buy, or null. */
  nextBuy(s) {
    const spare = s.money - this.upkeep(s);
    if (s.baseidx >= 2) return null;
    for (const [col, tier] of UPGRADE_PLAN) {
      if (s.upgrades[col][tier - 1] || s[TIER[col]] >= tier) continue;
      const price = getUpgradePrice(7 * col + tier - 1);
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
    return w;
  }

  /** Whether to spend a save now: once the game is worth a fair share more than at the last save. */
  shouldSave(s) {
    if (s.saves <= 0 || !s.saveok) return false;
    // Never a game that could not go on: the tank full and the money for the next refills.
    if (s.fuel < s.fuelmax - 1 || s.money < this.upkeep(s)) return false;
    const last = this.game.saved ? this.game.savedWorth ?? 0 : 0;
    const gain = this.worthNow(s) - last;
    const reserve = 5;
    if (s.saves <= reserve) return gain > 4 * Math.max(5000, last);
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
    // the next one if some row stays safe to wait in between them.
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
      const refuge = waitRows.some((ok) => {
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
