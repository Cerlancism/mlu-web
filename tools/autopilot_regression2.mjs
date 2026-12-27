// Short, deterministic MLU 2 scenarios. Run with node tools/autopilot_regression2.mjs.
import assert from 'node:assert/strict';
import { createAutopilot } from '../web/mlu2/autopilot.js';
import { createState } from '../web/mlu2/state.js';
import { MAGMA, SPACE } from '../web/mlu2/data.js';
import { tick } from '../web/mlu2/game.js';
import { getPrice, getRx, getWeight } from '../web/mlu2/stats.js';

function rig(x = 2800, y = 50) {
  const s = createState({ settings: { music: false, sounds: false } });
  Object.assign(s, { menu: false, startpage: false, baseidx: 1, posx: x, iposx: x, posy: y,
    iposy: y, xmax: x, framex: x - 8, framey: Math.max(y - 5, 0), fuelmax: 2000, fuel: 2000,
    engmax: 600, hullmax: 600, biomax: 2000, drill: 2000, drillmax: 2000,
    heater: 5, echarger: 1, gasb: 1, tractor: 1, jet: 1, money: 100000, mode: 1 });
  s.map[x][y] = SPACE;
  const ap = createAutopilot();
  ap.setOn(s, true);
  return { s, ap };
}

// A player can enable the pilot for the first time in the shop. The save
// decision needs the game name and level before the first field tick.
{
  const { s, ap } = rig(2603, 4);
  Object.assign(s, { inputstr: 'shop', level: 3, menu: true, tab: 1, sely: 0, saves: 5 });
  ap.step(s);
  assert.equal(ap.game.name, 'shop');
  assert.equal(ap.game.level, 3);
  assert.equal(ap.game.saved, false);
}

// The glider holds its height over a shaft and rounds to the destination
// column when switched off. Use the same controls and physics as the page.
{
  const { s, ap } = rig(50, 4);
  Object.assign(s, { baseidx: 0, right_side: true, hours: 2, minutes: 0, xmax: 80, tempmax: 500 });
  s.transarr.fill(5001);
  for (let x = 30; x <= 100; x++) s.map[x].fill(SPACE, 0, 5);
  s.map[62][5] = SPACE;
  ap.path = Array.from({ length: 26 }, (_, i) => ({ x: 50 + i, y: 4, how: i === 12 ? 4 : 3 }));
  ap.at = 1;
  s.mapmode[62][5] = MAGMA;
  assert.equal(ap.glideRun(s), -1, 'a molten shaft is unsafe');
  s.mapmode[62][5] = 0;
  assert.ok(ap.glideStart(s) && s.flame);
  for (let i = 0; i < 240 && s.flame; i++) {
    tick(s);
    assert.ok(!s.msg, s.msgstr);
    assert.equal(s.iposy, 4);
    ap.glideStep(s);
  }
  assert.ok(!s.flame);
  assert.equal(s.posx, 75);
}

// A Mega tank collected during the first expedition can come home on
// a 600 HP engine. A full refill then makes the glider too heavy to use.
{
  const { s, ap } = rig(50, 4);
  Object.assign(s, { baseidx: 0, fuelmax: 6000, fuel: 6000, right_side: true,
    hours: 2, minutes: 0, tempmax: 500 });
  s.transarr.fill(5001);
  for (let x = 30; x <= 100; x++) s.map[x].fill(SPACE, 0, 5);
  assert.equal(ap.cruise(s, 90), false);
  assert.ok(!s.flame, 'drive to the jump with the heavy load');
  tick(s);
  assert.ok(!s.msg, s.msgstr);
  assert.ok(s.posx > 50);
  s.engmax = 3000;
  ap.cruise(s, 90);
  assert.ok(s.flame, 'glide when the engine can carry the tank');
  tick(s);
  assert.ok(!s.msg, s.msgstr);
}

// The camera can see the first magma strip from the last mine.
// At 05:58 the climb is safe until flowing magma adds 100 degrees.
{
  const { s, ap } = rig(524, 8);
  Object.assign(s, { baseidx: 0, hours: 5, minutes: 58, time: 0, tempmax: 500 });
  ap.win = { x0: 500, x1: 529, w: 30 };
  ap.prepare(s);
  assert.ok(ap.safeAt(s, 524, 8, 0));
  s.map[530][5] = 76;
  s.map[499][5] = 78;
  ap.prepare(s);
  assert.ok(!ap.safeAt(s, 524, 8, 0), 'magma beyond the right edge');
  assert.ok(!ap.safeAt(s, 505, 8, 0), 'magma beyond the left edge');
  assert.ok(ap.safeAt(s, 515, 8, 0), 'outside both heated areas');
  assert.ok(ap.safeAt(s, 524, 8, 1200), 'cool enough to climb later');
}

// The rounded row reaches a ledge a few ticks before the pod can fire.
// In a cave with two ledges, replanning during that fall skipped both.
{
  const { s, ap } = rig(2609, 10);
  Object.assign(s, { hours: 6, minutes: 30, tempmax: 500, mode: 5, fallspd: 7 });
  s.transarr.fill(5001);
  for (const col of s.map) col.fill(SPACE, 0, 5);
  s.map[2609].fill(SPACE, 5, 13);
  s.map[2609][13] = 24;
  ap.startTrip(s);
  ap.plan(s);
  assert.ok(ap.path.at(-1).beam);
  let landed = false;
  for (let i = 0; i < 40; i++) {
    if (ap.beam(s)) {
      tick(s);
      landed = true;
      break;
    }
    ap.follow(s);
    assert.ok(ap.path, 'keep the route while settling');
    tick(s);
  }
  assert.ok(landed);
  assert.equal(s.minerals[24], 1);
}

// The reverse map predates the dig. A beam fired inside a new tunnel
// still needs to leave enough charge for the climb back to the base.
{
  const { s, ap } = rig(2609, 10);
  Object.assign(s, { hours: 6, minutes: 30, tempmax: 500, tractor: 0 });
  for (const col of s.map) col.fill(SPACE, 0, 5);
  s.map[2609].fill(SPACE, 5, 11);
  s.map[2609][13] = 19;
  ap.startTrip(s);
  ap.plan(s);
  const reserve = ap.trip.returnEnergy;
  assert.ok(reserve > 0 && Number.isFinite(reserve));
  assert.equal(ap.home.dist[ap.idx(2609, 12)], Infinity);
  s.map[2609].fill(SPACE, 11, 13);
  Object.assign(s, { iposy: 12, posy: 12, tractor: 1, fuel: reserve + 40, battery: 0 });
  assert.ok(!ap.beam(s), 'keep the return fuel');
  s.fuel += 20;
  assert.ok(ap.beam(s), 'collect if the beam fits in the budget');
}

// The cheaper drill can have fewer than 40 points left near the exit.
// The reserve must cover the remaining digs and let the pod surface.
{
  const { s, ap } = rig(2598, 5);
  Object.assign(s, { baseidx: 0, hours: 2, minutes: 40, tempmax: 500, tempmin: -150,
    drillmax: 500, drill: 39, drillfix: 0, tel2: 0 });
  assert.equal(ap.tunnelHome(s), '');
  s.drill = 2;
  assert.equal(ap.tunnelHome(s), 'the drill is worn');
  Object.assign(s, { iposx: 2601, iposy: 4, drill: 36 });
  assert.equal(ap.tunnelHome(s), '');
  Object.assign(s, { baseidx: 1, iposx: 3720, iposy: 5, tempmax: 800, tempmin: -425 });
  assert.equal(ap.tunnelHome(s, undefined, 3988), 'the drill is worn');
}

// A trip under the first hill can pay for the next teleporter. Stay
// west of the landing and leave as soon as the haul funds the crossing.
{
  const { s, ap } = rig(2257, 5);
  Object.assign(s, { baseidx: 0, hours: 2, minutes: 12, xmax: 2256, tempmax: 500,
    tempmin: -150, fuel: 600, money: 30000, tel2: 1, tractor: 0 });
  s.map[2256][4] = 70;
  s.map[2256][5] = SPACE;
  s.map[2257][6] = 19;
  ap.exp = { active: true, go: true, fails: 0 };
  ap.startTrip(s);
  assert.ok(ap.lastLeg(s));
  ap.tunnel(s);
  assert.equal(ap.exp.prospectUntil, s.time + 15000);
  assert.ok(ap.path.every(p => p.x <= s.xmax + 1));
  assert.equal(ap.worth(s, 55, 2050), 0, 'avoid an unfunded detour');
  assert.ok(ap.worth(s, 55, 2250) > 0);
  assert.equal(s.tel2, 1);
  ap.setOn(s, false);
  ap.setOn(s, true);
  assert.equal(ap.worth(s, 55, 2050), 0, 'keep the tunnel plan across a toggle');
  s.money = 310000;
  assert.ok(ap.worth(s, 55, 2050) > 0);
  s.mode = 1;
  s.digtimr = 0;
  ap.tunnel(s);
  assert.equal(s.tel2, 0);
  assert.equal(s.telmode, 2);
  ap.lost(s);
  assert.equal(ap.exp.prospectUntil, 0, 'the old haul is gone on a reload');
}

// The only way out of this pocket is up through a soft ceiling. The
// pod can fly across the opening and stand on the obsidian beyond it.
{
  const { s, ap } = rig(2608, 12);
  const x = s.iposx;
  const y = s.iposy;
  Object.assign(s, { hours: 2, minutes: 30, tempmax: 500, tempmin: -425, dyn: 2, tractor: 0, nodig: [] });
  for (let c = 2000; c < 3000; c++) s.map[c].fill(33);
  for (let c = 2603; c <= x; c++) s.map[c][y] = SPACE;
  for (let r = 4; r <= y; r++) s.map[2603][r] = SPACE;
  s.map[x][y - 1] = s.map[x + 1][y - 1] = 0;
  s.map[x + 2][y - 1] = 19;
  ap.startTrip(s);
  ap.plan(s);
  assert.ok(ap.path.some(p => p.openMine));
  assert.equal(ap.path.at(-1).x, x + 2);
  s.map[x + 1][y] = 56;
  ap.follow(s);
  assert.equal(s.dyn, 2, 'an earthquake moved a weapon into the blast area');
  assert.equal(ap.path, null);
  s.map[x + 1][y] = 33;
  ap.startTrip(s);
  ap.plan(s);
  ap.follow(s);
  assert.equal(s.dyn, 1);
  assert.equal(s.map[x + 1][y - 1], SPACE);
  assert.equal(s.map[x + 2][y - 1], 19);
  assert.ok(!ap.mineBlastOk(s, x, y), 'keep the last stick for home');
  s.dyn = 2;
  ap.lava[ap.idx(x + 2, y)] = 1;
  assert.ok(!ap.mineBlastOk(s, x, y), 'avoid opening a flooded shaft');
}

// An earthquake shifts the Laser Cannon after the route was planned.
{
  const { s, ap } = rig(3185, 80);
  Object.assign(s, { hours: 2, minutes: 30, tempmax: 500, tempmin: -425, shieldx: true,
    dyn: 6, tnt: 2, converter: true, cannon: false });
  s.map[3187][80] = 56;
  ap.exp2 = {};
  ap.raidWeapon(s, ap.nextWeapon(s));
  assert.equal(ap.path.at(-1).x, 3187);
  s.map[3187][80] = 0;
  s.map[3186][80] = 56;
  ap.raidWeapon(s, ap.nextWeapon(s));
  assert.equal(ap.path.at(-1).x, 3186);
  assert.equal(s.dyn, 6);
}

// A second buried weapon can move into the blast radius even when the
// target itself hasn't moved. Check again after the previous blast ends.
{
  const { s, ap } = rig(3185, 80);
  Object.assign(s, { hours: 2, minutes: 30, tempmax: 500, tempmin: -425, shieldx: true,
    dyn: 6, tnt: 0, converter: true, cannon: false, expls: true, nodig: [] });
  for (let x = 3100; x < 3250; x++) s.map[x].fill(33);
  s.map[3185][80] = SPACE;
  s.map[3185][79] = s.map[3186][79] = 0;
  s.map[3187][79] = 56;
  ap.exp2 = {};
  ap.raidWeapon(s, ap.nextWeapon(s));
  assert.equal(ap.path.at(-1).x, 3187);
  s.expls = false;
  s.map[3186][80] = 60;
  ap.raidWeapon(s, ap.nextWeapon(s));
  assert.equal(ap.path, null);
  assert.equal(s.dyn, 6);
  assert.equal(s.map[3186][80], 60);
}

{
  const { s, ap } = rig(2604, 4);
  Object.assign(s, { xmax: 2800, hours: 2, minutes: 30, tempmax: 500, tel2: 1 });
  s.transarr.fill(5001);
  ap.startTrip(s);
  ap.trip.empty = true;
  ap.visit = { step: 'update', rep: 3, n: 0 };
  Object.assign(s, { menu: true, tab: 1, sely: 5 });
  ap.base(s);
  assert.equal(ap.trip, null);
  assert.ok(ap.visit.shortcut);
  s.money = 157640;
  assert.notEqual(ap.nextBuy(s)?.row, 1, 'no open shaft at the far end');
  s.map[2800][65] = SPACE;
  assert.equal(ap.nextBuy(s).row, 1, 'buy a return jump before saving up for bombs');
  s.money = 100000;
  assert.notEqual(ap.nextBuy(s)?.row, 1, 'keep the repair money');
  s.menu = false;
  ap.startTrip(s);
  ap.win = { x0: 2000, x1: 2999, w: 1000 };
  ap.prepare(s);
  assert.ok(!ap.tryShortcut(s), 'keep one teleporter for the return');
  s.tel2 = 2;
  s.hours = 4;
  assert.ok(!ap.tryShortcut(s), 'do not jump into an overheated mine');
  s.hours = 2;
  assert.ok(ap.tryShortcut(s));
  for (let i = 0; i < 20 && s.teltimr; i++) tick(s);
  assert.equal(s.iposx, 2800);
  assert.equal(s.iposy, 65);
  assert.equal(s.tel2, 1);
}

{
  const { s, ap } = rig();
  Object.assign(s, { engine: 4, drillx: 4, fueltank: 5, fuelmax: 1000, biox: 5 });
  ap.visit = {};
  assert.ok(ap.radReady(s));
  assert.ok(!ap.radWorthBuying(s), 'plain earth cannot repay the bombs');
  for (let x = 2750; x < 2770; x++) s.map[x].fill(30, 70, 90);
  ap.visit = {};
  assert.ok(ap.radWorthBuying(s), 'marble can turn into gems');
  s.biox = 4;
  assert.ok(!ap.radReady(s), 'wait for shielding');
  s.biox = 5;
  s.fuelmax = 500;
  assert.ok(!ap.radReady(s), 'four bombs alone need 600 energy');
}

{
  const { s, ap } = rig();
  Object.assign(s, { engine: 7, drillx: 5, radiator: 5, batx: 6, hullx: 7, hullmax: 1200, fueltank: 6 });
  s.map[2750][80] = 43;
  const need = ap.launchBudget(s);
  assert.ok(ap.megaNeededLeft(s), 'seek the free tank while short of cash');
  s.money = need;
  assert.ok(!ap.megaNeededLeft(s), 'move on when the tank and supplies are funded');
  s.fueltank = 7;
  s.fuelmax = 3000;
  assert.equal(need - ap.launchBudget(s), 3000000);
  assert.ok(ap.exp2Ready(s));
  s.engine = 6;
  assert.ok(!ap.exp2Ready(s), 'the loaded rig still needs the 1,500 HP engine');
}

// Extra night resets are optional. The essential crossing kit comes first.
{
  const { s, ap } = rig();
  Object.assign(s, { xmax: 3984, money: 600000, engine: 7, drillx: 5, radiator: 5,
    batx: 6, hullx: 7, hullmax: 1200, fueltank: 7, fuelmax: 3000, heater: 5,
    tel2: 5, hullfix: 20, iceb: 19, shield: 20, drillfix: 3, dyn: 50, tnt: 30 });
  s.map[3984][5] = SPACE;
  ap.visit = {};
  assert.equal(ap.exp2Kit(s).row, 8, 'seal a leak before buying more teleports');
  s.iceb++;
  assert.ok(ap.exp2KitDone(s));
  assert.equal(ap.exp2Kit(s).row, 1);
  s.money = 50000;
  assert.equal(ap.exp2Kit(s), null);
  assert.ok(ap.exp2KitDone(s), 'leave now on a tight budget');
}

{
  const { s, ap } = rig();
  s.map[2801][50] = 46;
  for (const [engine, tank] of [[600, 6000], [1000, 2000]]) {
    s.engmax = engine;
    s.fuelmax = tank;
    assert.equal(ap.worth(s, 46), 0);
    assert.equal(ap.beamTileOk(s, 2801, 50, 46), false);
    assert.equal(ap.digCost(s, 2801, 50, false, 0), Infinity);
    assert.ok(ap.worth(s, 43) > 0, 'the Mega tank is still useful');
  }
  s.engmax = 1000;
  s.fuelmax = 6000;
  assert.ok(ap.worth(s, 46) > 0 && ap.beamTileOk(s, 2801, 50, 46));
}

{
  const { s, ap } = rig();
  assert.equal(ap.nextBuy(s).row, 3, 'pack an escape from a marble blockage before mining');
  s.tnt = 1;
  assert.equal(ap.nextBuy(s).row, 18);
  s.mtrans = 2;
  s.minerals[25] = 1;
  s.rx = getRx(25);
  s.cargo = getWeight(25);
  const money = s.money;
  ap.trip = { money, start: 0, depart: 320 };
  ap.transmit(s);
  assert.equal(s.mtrans, 1);
  assert.equal(s.rx, 0);
  assert.equal(s.money - money, getPrice(25));
  ap.transmit(s);
  assert.equal(s.mtrans, 1, 'keep the second transmitter for another load');
  s.minprof = 0;
  s.time = 1000;
  ap.recordTrip(s);
  assert.equal(ap.emptyTrips, 0, 'a fully transmitted haul is a successful trip');
  assert.equal(ap.income, getPrice(25) / 1000);
  assert.equal(ap.badDepart.size, 0);
}

{
  const { s, ap } = rig();
  Object.assign(s, { fuelmax: 1000, tnt: 1, mtrans: 3, hullfix: 0 });
  assert.equal(ap.nextBuy(s).row, 5, 'one repair before the 2,000 L tank');
  s.hullfix = 1;
  assert.equal(ap.nextBuy(s).row, 4, 'then protect against rockfall');
  s.fuelmax = 2000;
  assert.equal(ap.nextBuy(s).row, 5, 'two repairs on the longer trips');
}

{
  const { s, ap } = rig(254, 85);
  Object.assign(s, { baseidx: 0, hull: 100, hullmax: 250, hours: 6, minutes: 1,
    tempmax: 500, tempmin: -150 });
  ap.startTrip(s);
  const home = { dist: [2800], energy: [200] };
  s.money += 20000;
  assert.equal(ap.homeReason(s, home, 0), 'protect the haul');
  s.shield = 1;
  assert.equal(ap.homeReason(s, home, 0), '');
}

// A quake closes the only shaft during a dig. With three drill points
// left, spend two reopening the return tunnel before mining any more.
{
  const { s, ap } = rig(210, 9);
  Object.assign(s, { baseidx: 0, hours: 1, minutes: 50, temp: 100, tempmax: 500,
    tempmin: -425, drill: 3, drillmax: 500, dyn: 0, tnt: 0, tractor: 0, nodig: [] });
  for (let x = 0; x < 400; x++) {
    s.map[x].fill(33);
    s.map[x][4] = SPACE;
  }
  for (let y = 4; y <= 9; y++) s.map[207][y] = SPACE;
  s.map[208][9] = s.map[209][9] = s.map[210][9] = SPACE;
  s.map[211][9] = 11;
  s.transarr.fill(5001);
  s.digx = (s.iposx - s.framex) * 50 - 10;
  s.digy = (s.iposy - s.framey) * 50 + 50;
  ap.startTrip(s);
  ap.plan(s);
  assert.equal(ap.path.at(-1).x, 211);
  s.map[208][9] = s.map[209][9] = 0;
  s.earthq = true;
  s.rockfall = false;
  ap.play(s);
  assert.match(ap.goal, /^Going home/);
  assert.ok(ap.home.drill > 3, 'reserve both digs with a margin for cold');
  assert.equal(ap.path[1].x, 209);
  for (let i = 0; i < 130 && s.iposx > 207; i++) {
    tick(s);
    ap.play(s);
  }
  assert.equal(s.iposx, 207);
  assert.equal(s.drill, 1);
  assert.equal(s.map[209][9], SPACE);
  assert.equal(s.map[208][9], SPACE);
  assert.equal(s.map[211][9], 11);
}

// A quake can leave no way home even with hull and drill kits on board.
// A rig with 109 hits left is too frail to plan a dig under marble.
{
  const { s, ap } = rig(2801, 75);
  Object.assign(s, { hull: 491, hullfix: 2, drill: 165, drillfix: 1, tel2: 0 });
  const blocked = { dist: [Infinity], next: [-1] };
  ap.win = { x0: 2801, w: 1 };
  ap.goHome(s, blocked, 0, 'damaged');
  assert.equal(s.hull, 241);
  assert.equal(s.hullfix, 1);
  assert.equal(s.drillfix, 1);
  ap.goHome(s, blocked, 0, 'damaged');
  assert.equal(s.drill, s.drillmax);
  assert.equal(s.drillfix, 0);
  assert.equal(ap.wait, 0);
}

// A return through a storm with less than one lightning hit left.
// Stop the glide, dig a shallow shelter, and leave before the cold.
{
  const { s, ap } = rig(120, 4);
  Object.assign(s, { baseidx: 0, hours: 6, minutes: 24, tempmin: -150, tempmax: 500,
    hull: 540, shield: 0, echarger: 0, rain: true, nodig: [], right_side: false });
  for (const col of s.map) col.fill(SPACE, 0, 5);
  ap.startTrip(s);
  ap.goal = 'Going home: damaged';
  ap.win = { x0: 0, x1: 300, w: 301 };
  ap.prepare(s);
  ap.tripEnd = s.time + 1000;
  assert.equal(ap.rideOutRain(s), false, 'too little time to wait');
  ap.tripEnd = s.time + 4500;
  s.map[120][6] = SPACE;
  assert.equal(ap.rideOutRain(s), false, 'the floor must support the pod');
  s.map[120][6] = 0;
  s.flame = true;
  assert.ok(ap.rideOutRain(s));
  assert.ok(!s.flame);
  assert.equal(s.mode, 4);
  s.rain = false;
  s.transarr.fill(5001);
  for (let i = 0; i < 58; i++) tick(s);
  assert.equal(s.iposy, 5);
  s.rain = true;
  assert.ok(ap.rideOutRain(s));
  s.time = ap.trip.rainUntil;
  assert.equal(ap.rideOutRain(s), false);
  assert.ok(s.time + 7 * s.iposx < ap.tripEnd);
}

// An earthquake opens a leak beyond the visible screen. The forecast
// reaches the pod, but there is still time to fly up through a dry shaft.
for (const tel2 of [0, 1]) {
  const { s, ap } = rig(2609, 12);
  Object.assign(s, { hours: 2, minutes: 30, tempmax: 500, tempmin: -150, shield: 1, tel2 });
  for (const col of s.map) col.fill(SPACE, 0, 5);
  s.map[2609].fill(SPACE, 5, 13);
  for (let x = 2610; x < 2630; x++) s.map[x][12] = SPACE;
  s.map[2630][12] = s.mapmode[2630][12] = MAGMA;
  ap.startTrip(s);
  ap.plan(s);
  assert.equal(s.shield, 1, 'wait until the magma actually reaches the pod');
  if (tel2) {
    assert.equal(s.telmode, 2);
    assert.equal(s.tel2, 0);
  } else {
    assert.equal(ap.goal, 'Going home: escaping a flood');
    assert.ok(ap.path.every(p => s.mapmode[p.x][p.y] !== MAGMA));
    s.mapmode[2609][12] = MAGMA;
    ap.play(s);
    assert.ok(s.shieldx);
  }
}

// When starting a new shaft, prefer a group of deposits over a nearer
// single piece. A new target may still win after finding the first piece.
{
  const { s, ap } = rig(250, 25);
  Object.assign(s, { baseidx: 0, hours: 2, minutes: 15, tempmax: 500, tempmin: -150, tractor: 0 });
  s.map[246][25] = s.map[256][25] = 11;
  ap.startTrip(s);
  ap.win = { x0: 240, x1: 260, w: 21 };
  ap.timeline(s);
  const home = { dist: new Float64Array(2100), energy: new Float64Array(2100) };
  const target = () => {
    ap.prepare(s);
    const plan = ap.search(s, 250, 25, home, 2000);
    return ap.route(plan, plan.best).at(-1).x;
  };
  assert.equal(target(), 246);
  s.map[257].fill(11, 26, 32);
  s.map[258].fill(11, 26, 32);
  assert.equal(target(), 256);
  s.drill = s.drillmax = 200;
  assert.equal(target(), 246, 'a starter drill cannot exploit a large vein');
}

// The same piece of cesium can be dug or beamed from several sides.
// Its contribution to a contract is still exactly one piece.
{
  const { s, ap } = rig();
  Object.assign(s, { hours: 2, minutes: 30, tempmax: 800, tempmin: -425, is_mission: true,
    mission: { number: 1, quantity: [2], minarray: [11], bonus: 50000 } });
  s.map[2801][50] = 11;
  ap.startTrip(s);
  ap.win = { x0: 2798, x1: 2802, w: 5 };
  ap.prepare(s);
  ap.timeline(s);
  const home = { dist: new Float64Array(500), energy: new Float64Array(500) };
  for (let i = 1; i <= 3; i++) {
    const route = ap.search(s, 2800, 50, home, 2000);
    assert.ok(route.best >= 0);
    assert.equal(ap.missionFails(s), i === 3);
  }
  s.map[2799][50] = 11;
  ap.search(s, 2800, 50, home, 2000);
  assert.ok(!ap.missionFails(s), 'two distinct pieces can fulfil the contract');
}

{
  const { s, ap } = rig(310, 85);
  s.baseidx = 0;
  s.mtrans = 1;
  s.biomax = 500;
  s.minerals[11] = 20;
  s.rx = 20 * getRx(11);
  s.cargo = 20 * getWeight(11);
  ap.transmit(s);
  assert.equal(s.mtrans, 1, 'save the transmitter for a lucrative mission');
  s.is_mission = true;
  s.mission = { number: 1, quantity: [4], minarray: [11], bonus: 90000 };
  ap.transmit(s);
  assert.equal(s.rx, 0);
  assert.ok(ap.worth(s, 11) > getPrice(11), 'now the rest of the contract fits');
}

{
  const { s, ap } = rig();
  Object.assign(s, { hull: 540, shield: 1, mode: 2, digtimr: 3 });
  s.rockexists[0] = true;
  s.rockx[0] = s.digx + 35;
  s.rocky[0] = s.digy - 250;
  ap.play(s);
  assert.equal(s.shield, 1);
  s.rocky[0] = s.digy - 55;
  ap.play(s);
  assert.ok(s.shieldx, 'protect a vulnerable hull during an uninterruptible dig');
}

{
  const { s, ap } = rig(4610, 5);
  ap.exp2 = {};
  Object.assign(s, { hullmax: 1200, iceb: 8, shield: 8, hullfix: 10 });
  s.mapmode[4618][5] = MAGMA;
  assert.equal(ap.crossingBudget(s).shield, false, 'soak a short crossing with repairs');
  for (let x = 4699; x <= 4747; x++) s.mapmode[x][5] = MAGMA;
  s.iposx = 4690;
  const wide = ap.crossingBudget(s);
  assert.ok(wide.shield, 'use shields on the chimney');
  assert.equal(wide.distance, 9);
  s.shield = 0;
  const bare = ap.crossingBudget(s);
  assert.ok(!bare.shield && bare.ticks > wide.ticks, 'reconsider after spending a shield');
}

// Once the obsidian is behind us, don't waste a Shield charging a
// battery that can already power the rest of the tunnel.
for (const [x, battery, charge] of [[4200, 5000, true], [4600, 5000, false], [4600, 500, true]]) {
  const { s, ap } = rig(x, 5);
  ap.exp2 = { active: true };
  Object.assign(s, { baseidx: 2, cannon: true, converter: true, batmax: 6000, battery,
    shieldx: true, temp: 0, tempmax: 500 });
  s.map[x][6] = 31;
  assert.equal(ap.beam(s), charge);
  assert.equal(!!ap.charging, charge);
}

// Only one Shield remains. The first long swim has breaks where a
// plug can stop the flow. The second has an uninterrupted molten roof.
{
  const { s, ap } = rig(4800, 5);
  ap.exp2 = {};
  Object.assign(s, { hullmax: 1200, iceb: 8, shield: 1, hullfix: 0 });
  for (let x = 4810; x <= 4830; x += 5) s.mapmode[x][5] = MAGMA;
  for (let x = 4900; x <= 4912; x++) s.mapmode[x][4] = MAGMA;
  assert.equal(ap.crossingBudget(s).shield, false);
  s.iposx = 4899;
  assert.equal(ap.crossingBudget(s).shield, true);
}

{
  const { s, ap } = rig(4940, 5);
  s.iceb = 1;
  s.mapmode[4960][5] = s.mapmode[4974][4] = MAGMA;
  assert.equal(ap.sealGap(s, 4940), 14, 'include the last leak before the exit');
}

// Two leaks a dozen columns apart can form one continuous swim.
// Plan for the longer crossing while the Mega hull can span the gap.
for (const [hullmax, combined] of [[1200, false], [2000, true]]) {
  const { s, ap } = rig(4830, 5);
  Object.assign(s, { hullmax, iceb: 8, shield: 0, hullfix: 0 });
  ap.exp2 = {};
  s.mapmode[4835][5] = MAGMA;
  s.mapmode[4847][4] = MAGMA;
  const next = ap.crossingBudget(s);
  assert.equal(next.distance, 5);
  assert.equal(next.ticks > 200, combined);
}

// The last few ticks of flight into Base 3 can take the pod above row 4.
// A healthy pod can withstand a meteor here. A damaged one needs cover.
for (const [damage, shields] of [[0, 20], [1000, 19]]) {
  const { s, ap } = rig(3997, 3);
  Object.assign(s, { hullmax: 1200, hull: damage, shield: 20, cannon: true, mode: 3 });
  s.map[3997][4] = SPACE;
  s.map[3997][5] = SPACE;
  ap.exp2 = { active: true, go: true, finalPush: true };
  ap.endgame(s);
  assert.equal(s.shield, shields);
}

{
  const { s, ap } = rig(4120, 5);
  Object.assign(s, { baseidx: 2, cannon: true, tempmin: -425, iceb: 3 });
  ap.game = { shun: new Set() };
  ap.exp2 = { active: true, go: true, forecastKey: 'spent', nanoHeal: true, drillSeal: 4118 };
  for (let x = 4130; x < 4300; x += 15) s.mapmode[x][5] = MAGMA;
  assert.ok(ap.sealGap(s, 4120) > 10);
  ap.lost(s);
  assert.equal(ap.exp2.forecastKey, undefined);
  assert.equal(ap.exp2.nanoHeal, false);
  assert.equal(ap.exp2.drillSeal, null);
  assert.equal(ap.mountainDepart(s), 30);
  assert.equal(ap.sealGap(s, 4120), 10);
  for (const gap of [14, 14, 10, 10, 7]) {
    ap.lost(s);
    assert.equal(ap.sealGap(s, 4120), gap);
  }
}

{
  const { s, ap } = rig(4191, 5);
  ap.exp2 = {};
  Object.assign(s, { framex: 4180, cannon: true, right_side: true, tnt: 20 });
  s.map[4191][6] = 33;
  s.map[4192][5] = SPACE;
  s.map[4193][5] = 33;
  s.mapmode[4193][5] = 5;
  for (let x = 4192; x <= 4208; x++) {
    s.map[x][6] = 77;
    s.mapmode[x][6] = MAGMA;
  }
  ap.mountainLaser(s);
  assert.ok(s.cannonx && ap.exp2.laserHits > 0, 'fire across the gap from solid footing');
  assert.equal(s.tnt, 20);
}

// A full burst in Hill 3, then a short one at the exit. Never cut past
// the point where the pod is supposed to surface for the base.
for (const [x, hits] of [[3790, 6], [3995, 2]]) {
  const { s, ap } = rig(x, 5);
  ap.exp2 = { active: true, go: true, finalPush: true };
  Object.assign(s, { cannon: true, right_side: true, shield: 20, iceb: 20 });
  ap.hill3Tunnel(s);
  assert.ok(s.cannonx);
  assert.equal(ap.exp2.laserHits, hits);
  assert.equal(s.shield + s.iceb, 40);
}

// A seal made only two columns beyond a flowing stream would be
// blown open by the next blast. With no footing, move one column first.
{
  const x = 4942;
  const { s, ap } = rig(x, 5);
  Object.assign(s, { baseidx: 2, cannon: true, right_side: true, mode: 3, iceb: 1,
    dyn: 22, tnt: 28, shieldx: true, shieldtimr: 100, hullmax: 2000, hull: 1124,
    hours: 0, minutes: 12, tempmax: 500, tempmin: -425, digx: 390, digy: 300,
    framex: x - 8, framey: 0, nodig: [] });
  s.transarr.fill(5001);
  for (let i = x - 2; i <= x + 1; i++) s.map[i][5] = s.mapmode[i][5] = MAGMA;
  s.map[x - 2][5] = 76;
  for (let i = x - 4; i <= x + 6; i++) {
    s.map[i][6] = 77;
    s.mapmode[i][6] = MAGMA;
  }
  ap.exp2 = { active: true, go: true };
  for (let t = 0; t < 40 && s.dyn === 22; t++) {
    ap.endgame(s);
    if (!t) assert.equal(s.iceb, 1);
    tick(s);
    assert.ok(!s.msg, s.msgstr);
  }
  assert.equal(s.iceb, 0);
  assert.equal(s.dyn, 21);
  assert.equal(s.tnt, 28);
  assert.equal(s.map[x - 1][5], 0);
  assert.equal(s.map[x + 1][5], SPACE);
}

// The Ice Bomb needs to reach the flooded tile after we leave it but
// before the new wall opens. Exercise a real side dig, including gravity,
// the blast radius and the game's check for fresh leaks.
{
  const x = 4540;
  const { s, ap } = rig(x, 5);
  Object.assign(s, { baseidx: 2, cannon: true, right_side: true, shield: 12, hullmax: 1200,
    hullfix: 8, iceb: 12, dyn: 20, hours: 7, tempmax: 800, tempmin: -425,
    digx: 390, digy: 300, framex: x - 8, framey: 0, nodig: [] });
  s.transarr.fill(5001);
  for (let i = x - 3; i <= x; i++) s.map[i][5] = s.mapmode[i][5] = MAGMA;
  s.map[x - 3][5] = 75;
  ap.exp2 = { active: true, go: true };
  for (let t = 0; t < 50; t++) {
    ap.endgame(s);
    if (!t) assert.equal(s.mode, 2);
    tick(s);
    assert.ok(!s.msg, s.msgstr);
  }
  assert.equal(s.iceb, 11);
  assert.equal(s.dyn, 20);
  assert.equal(s.map[x][5], 0);
  assert.equal(s.map[x + 1][5], SPACE);
  assert.equal(s.map[x + 1][6], 0);
}
console.log('MLU 2 autopilot regression checks passed.');
