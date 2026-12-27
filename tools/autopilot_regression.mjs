// Short, deterministic MLU 1 scenarios. Run with node tools/autopilot_regression.mjs.
import assert from 'node:assert/strict';
import { createAutopilot } from '../web/mlu1/autopilot.js';
import { createState } from '../web/mlu1/state.js';
import { EMPTY, GRANITE, ICE9, LAVA, MAGMA } from '../web/mlu1/data.js';
import { tick } from '../web/mlu1/game.js';
import { repairsAction } from '../web/mlu1/shop.js';

const x = 23;
const y = 2350;

function rig() {
  const s = createState(undefined, { music: false, sounds: false });
  Object.assign(s, { menu: false, startpage: false, posx: x, iposx: x, posy: y, iposy: y,
    framey: y - 4, engine: 8, engmax: 3000, fueltank: 8, fuel: 6000, fuelmax: 6000,
    radiator: 8, tempmax: 1200, hullx: 8, hullmax: 2000, cargobay: 8, cargomax: 15000,
    drillx: 7, drill: 10000, drillmax: 10000, batx: 6, batmax: 6000, tel2: 15, tractor: 1,
    iceb: 20, drillfix: 10 });
  s.map[x][y] = EMPTY;
  const ap = createAutopilot();
  ap.setOn(s, true);
  return { s, ap };
}

// A free Mega cargo bay can arrive well before the Mega tank. Returning
// from the gem seam should still be possible on a nearly empty load.
{
  const { s, ap } = rig();
  Object.assign(s, { fuelmax: 2000, fuel: 1500, engmax: 1500, radf: 0.06, jet: 1,
    iposx: 44, iposy: 975, posx: 44, posy: 975, money: 30000, tel2: 3 });
  for (let i = 4; i <= 975; i++) s.map[44][i] = EMPTY;
  for (let i = 45; i <= 47; i++) s.map[i][4] = EMPTY;
  const light = ap.homeWay(s, 44, 975).energy;
  assert.equal(ap.homeReason(s, 44, 975), '');
  s.cargo = 7500;
  ap.field = null;
  assert.ok(ap.homeWay(s, 44, 975).energy > light, 'cover cargo actually on board');
}

// A bad trip can leave less than the hull repair alone costs. Get a
// usable drill before the shop spends the last of the cash on damage.
{
  const { s, ap } = rig();
  Object.assign(s, { money: 12028, hull: 850, drill: 5, drillmax: 2000,
    fuel: 1700, fuelmax: 2000, drillfix: 0, tel2: 0 });
  ap.visit = { sold: true };
  s.sely = ap.shopping(s).row;
  assert.equal(s.sely, 4);
  repairsAction(s);
  assert.equal(s.drill, s.drillmax);
  assert.equal(ap.shopping(s).row, 0);
}

// A hard blockage can consume most of the early drill. Leave it for
// a later trip, unless an explosive can open it without losing ore.
{
  const { s, ap } = rig();
  Object.assign(s, { drill: 200, drillmax: 200, drillfix: 0, dyn: 0, tnt: 0 });
  s.map[44][28] = GRANITE;
  s.map[44][29] = 0;
  ap.shaftJob = true;
  ap.shaftEnd = 30;
  ap.shaftSkip = 27;
  assert.equal(ap.shaftTarget(s, 44, 27).y, 29);
  s.dyn = 1;
  assert.equal(ap.shaftTarget(s, 44, 27).y, 28);
}

// Keep the long-range jump for deeper rows. A Teleporter 1 cannot
// replace it even one row below 8,000 ft.
{
  const { s, ap } = rig();
  Object.assign(s, { money: 25e6, tel1: 1, tel2: 1 });
  assert.equal(ap.teleportPays(s, 4), null);
  assert.equal(ap.teleportPays(s, 804), 'tel1');
  assert.equal(ap.teleportPays(s, 805), 'tel2');
  s.money = 0;
  assert.equal(ap.teleportPays(s, y), 'tel2');
  s.tel2 = 0;
  assert.equal(ap.teleportPays(s, y), null);
}

// Four short jumps from row 1,271 left too little fuel to fly
// home. In a mined-out pocket the likely jumps are shorter still.
{
  const { s, ap } = rig();
  for (const col of s.map) col.fill(EMPTY);
  assert.equal(ap.telAt(s, 1100), 2);
  assert.equal(ap.telAt(s, 1271), 5);
  assert.equal(ap.telAt(s, 2999), 16);

  const pocket = rig();
  for (const col of pocket.s.map) {
    col.fill(0);
    col.fill(EMPTY, 1128, 1271);
  }
  assert.ok(pocket.ap.telAt(pocket.s, 1271) > ap.telAt(s, 1271));
}

// A tractor pull can pay for itself en route to the deep material layer.
{
  const { s, ap } = rig();
  Object.assign(s, { nuc: 1, nucx: 1, money: 9e7, processor: true, biomax: 2000 });
  s.map[x + 1][y] = 22;
  assert.equal(ap.value(s, 22), 0, 'no separate trip to sell plutonium');
  s.fuel = 200;
  assert.ok(s.fuel < ap.teleportEnergy(s) + 30);
  assert.ok(!ap.beam(s, x, y, y), 'keep the energy for the return jump');
  s.fuel = s.fuelmax;
  assert.ok(ap.beam(s, x, y, y));
  tick(s);
  assert.ok(s.battery > 469 && s.battery <= 470);
  assert.equal(s.rx, 0);
  assert.equal(s.cargo, 0);
}

{
  const { s, ap } = rig();
  s.map[x + 1][y] = MAGMA;
  assert.ok(ap.blastOk(s, x, y, 1), 'isolated magma inside the blast is cleared');
  s.map[x + 2][y] = MAGMA;
  assert.ok(!ap.blastOk(s, x, y, 1), 'a source on the rim can flood the opening');
  s.map[x + 2][y] = 0;
  s.cargo = s.cargomax;
  for (const v of [47, 48, 49, ICE9, 51, 52, 53]) {
    s.map[x - 1][y] = v;
    assert.ok(!ap.blastOk(s, x, y, 1), 'preserve tile ' + v + ' even with no room');
  }
  s.map[x - 1][y] = 0;
  s.map[x][y + 2] = EMPTY;
  s.map[x][y + 3] = MAGMA;
  assert.ok(!ap.blastOk(s, x, y, 1), 'a clear rim can still leave a lethal fall');
}

// Count the haul on board towards the first trip for materials. Later
// trips can spend some of the reserve on repairs and still go straight down.
{
  const { s, ap } = rig();
  Object.assign(s, { money: 24500000, money_factor: 10, posy: 2000, iposy: 2000 });
  s.map[x][2000] = EMPTY;
  ap.trip = {};
  assert.ok(!ap.descend(s, x, 2000, 2600));
  s.minerals[41] = 1;
  assert.ok(ap.descend(s, x, 2000, 2600));
  assert.equal(ap.path.at(-1).y, 2110);
  s.minerals[41] = 0;
  s.money = 16000000;
  s.mith = 30;
  ap.trip = {};
  assert.ok(ap.descend(s, x, 2000, 2600));
  assert.equal(ap.trip.materialRow, 2300);

  Object.assign(s, { money: 36000000, drillx: 6, drill: 5000, drillmax: 5000 });
  assert.deepEqual(ap.nextUpgrade(s, 35000000), [6, 7]);
  assert.notDeepEqual(ap.nextUpgrade(s, 34000000), [6, 7]);
}

{
  const { s, ap } = rig();
  Object.assign(s, { mith: 150, unob: 75, adam: 94, ice9: 110, money: 105000000 });
  s.map[x][2305] = 49;
  for (let i = 0; i < 6; i++) {
    s.map[x][2400 + i] = 47;
    s.map[x][2700 + i] = 49;
  }
  assert.equal(ap.materialRow(s), 2690, 'pass an isolated part and an already completed material');
  assert.equal(ap.value(s, 47), 0);
  assert.ok(ap.value(s, 49) > ap.value(s, 41));
  s.adam = 100;
  assert.equal(ap.homeReason(s, x, y), 'super-ship');
  ap.visit = {};
  assert.equal(ap.shopping(s).row, 15, 'buy the ship before optional upgrades');
  s.explorer = true;
  s.tel2 = 1;
  assert.equal(ap.nextGadget(s, 100000), 'tel2');
}

{
  const { s, ap } = rig();
  Object.assign(s, { explorer: true, nux: 44000, ice9: 200, battery: 5000, batx: 6 });
  assert.ok(ap.value(s, ICE9, y) > 0 && ap.value(s, 53, y) > 0);
  assert.equal(ap.nextUpgrade(s, 1e7), null, 'keep the money for launch supplies');
  s.ice9 = 465;
  assert.ok(!ap.diveReady(s), 'still needs bombs');
  s.nux = 45600;
  assert.ok(!ap.diveReady(s), 'coolant margin for the long approach');
  s.iposy = 2998;
  assert.ok(ap.diveReady(s), 'no need for a second descent with two rows left');
  assert.equal(ap.value(s, 53, y), 0);
  s.fuel = 1500;
  assert.ok(!ap.diveReady(s));
  assert.equal(ap.homeReason(s, x, y), 'refuel', 'even a full battery would not suffice');
}

// A short Teleporter 2 hop from an exhausted vein can put the ship
// within reach of the last bombs even when the return shaft is sealed.
{
  const { s, ap } = rig();
  Object.assign(s, { explorer: true, nux: 45300, ice9: 430, battery: 5800, tel2: 1 });
  const row = s.framey - 200;
  s.map[24][row] = EMPTY;
  s.map[25][row] = 53;
  ap.emptyUntil = 1200;
  const random = Math.random;
  try {
    Math.random = () => 0.5;
    ap.goHome(s, x, y, 'nothing left in reach');
  } finally {
    Math.random = random;
  }
  assert.equal(s.iposy, row);
  assert.equal(s.tel2, 0);
  assert.equal(ap.homeBound, '');
  assert.equal(ap.emptyUntil, 0);
  ap.decide(s, s.iposx, s.iposy);
  assert.match(ap.goal, /large bomb/);
}

// The actual game tick must collect the beam target. Ice9 takes no lasting cargo
// space, but the game still checks it fits before crediting the coolant.
for (const v of [ICE9, 53]) {
  const { s, ap } = rig();
  s.explorer = true;
  s.map[x + 1][y] = v;
  s.cargo = s.cargomax;
  assert.ok(!ap.beam(s, x, y, y));
  s.cargo = 0;
  s.map[x][y + 1] = LAVA;
  assert.ok(ap.beam(s, x, y, y));
  tick(s);
  assert.equal(s.map[x + 1][y], 0);
  assert.ok(v === ICE9 ? s.ice9 > 9 : s.nux === 300);
  ap.beam(s, x, y, y);
  assert.ok(!s.ctrl && !s.right_key);
}

{
  const { s, ap } = rig();
  s.explorer = true;
  s.map[x][y + 1] = LAVA;
  assert.ok(ap.beam(s, x, y, y));
  tick(s);
  assert.ok(s.battery > 69);
  assert.equal(s.map[x][y + 1], LAVA);
}
console.log('MLU 1 autopilot regression checks passed.');
