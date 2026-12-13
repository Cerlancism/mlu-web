// Run from a patched checkout with node tools/autopilot_roof_regression2.mjs.
import assert from 'node:assert/strict';
import { createAutopilot } from '../web/mlu2/autopilot.js';
import { createState } from '../web/mlu2/state.js';
import { MAGMA, SPACE } from '../web/mlu2/data.js';

const s = createState({settings: {sounds: false, music: false}});
const ap = createAutopilot();
const ix = 4800;
function reset(width = 21) {
  Object.assign(s, {iposx: ix, iposy: 5, posx: ix, posy: 5, framex: ix - 8,
    iceb: 1, right_side: true, fuel: 3000, battery: 1000, menu: false,
    startpage: false, cannon: true, cannonx: false, laser_bar: false,
    mode: 1, digtimr: 0, nanobots: false, tel2: 0});
  ap.held.clear();
  ap.exp2 = {};
  for (let x = ix - 40; x <= ix + 40; x++) {
    s.map[x].fill(0);
    s.mapmode[x].fill(0);
    if (x > ix && x <= ix + width) {
      s.map[x][4] = 77;
      s.mapmode[x][4] = MAGMA;
    }
  }
  for (const x of [ix-1,ix]) s.map[x][5] = s.mapmode[x][5] = MAGMA;
}
function hits() {
  ap.mountainLaser(s);
  assert.equal(s.cannonx, true);
  return ap.exp2.laserHits;
}

reset(20);
assert.equal(ap.longRoofCrossing(s,ix,ix+1),false,'one Shield covers travel');
reset();
assert.equal(hits(),10,'cap ordinary cuts at ten columns');
reset();
s.iceb = 2;
assert.equal(ap.longRoofCrossing(s,ix,ix+1),false,'keep ordinary policy with spare seals');
reset();
s.iposy = 6;
assert.equal(ap.longRoofCrossing(s,ix,ix+1),false,'other rows');
reset();
s.map[ix][5] = SPACE;
s.mapmode[ix][5] = 0;
assert.equal(ap.longRoofCrossing(s,ix,ix+1),false,'dry with a seal');
s.iceb = 0;
assert.equal(hits(),10,'dry, about to open an unsealable roof');
reset();
s.map[ix - 1][5] = s.mapmode[ix - 1][5] = 0;
assert.equal(hits(),1,'preserve the single step after a plug');
reset();
s.map[ix+5][5] = 75;
s.mapmode[ix+5][5] = MAGMA;
assert.equal(hits(),9,'open flow consumes no hit');
for (const tile of [33, 51, 52, 53]) {
  reset();
  s.map[ix+4][5] = tile;
  assert.equal(hits(),3,'stop before tile '+tile);
}
reset();
s.framex = ix - 12;
s.map[ix+1][5] = s.map[ix+2][5] = SPACE;
s.map[ix+1][6] = s.map[ix+2][6] = SPACE;
s.map[ix+3][6] = SPACE;
assert.equal(hits(),9,'last in-range target is framex + 23');
reset(0);
for (let x = ix - 28; x <= ix; x++) {
  s.map[x][5] = s.mapmode[x][5] = MAGMA;
  if (x <= ix-8) s.mapmode[x][4] = MAGMA;
}
assert.equal(ap.longRoofCrossing(s,ix,ix+1),true,'connected flooded tail');
s.map[ix-4][5] = s.mapmode[ix-4][5] = 0;
assert.equal(ap.longRoofCrossing(s,ix,ix+1),false,'a plug breaks the connection');
console.log('Mountain roof regression checks passed.');
