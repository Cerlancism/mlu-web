# tools

- `serve.py`: the local web server. It serves `web/` under `/mlu-web/web/`, where GitHub Pages publishes it. Run `python3 tools/serve.py [port]`, then open `http://localhost:8000/mlu-web/web/`.
- `make_icons.py`: makes the site icons from the games' sprites. It needs Pillow.
- `make_og_images.py`: makes the link-preview images (`og-image.jpg`) from the games' start pages and sprites. It needs Pillow.
- `autopilot_sim.mjs`: tests the MLU 1 autopilot without a browser, playing whole games much faster than real time with seeded random numbers. Run `node tools/autopilot_sim.mjs [--seed n] [--games n] [--level 1|2|3] [--ticks n] [--log n]`.
- `autopilot_sim2.mjs`: the same for MLU 2. Difficulty is `--level 1` (Easy, the default), `--level 2` (Normal), or `--level 3` (Hard). It is applied before a new map is generated. With `--load file`, the save's difficulty and remaining saves take precedence over `--level`.

Both simulators accept `--tree path/to/web/mlu1` or `--tree path/to/web/mlu2` for the corresponding game. This lets the same simulator run against two local checkouts. Use the same Node version and seeds for both.

## Autopilot regression checks

Run the checks from the repository root with Node 24. They need no extra packages.

```sh
node tools/autopilot_regression.mjs
node tools/autopilot_regression2.mjs
node tools/autopilot_level_regression2.mjs
node tools/autopilot_roof_regression2.mjs
```

The MLU 1 scenarios exercise fuel and repair budgets, shaft blockages, blast safety, the tractor beam, ship materials and the final dive. The MLU 2 scenarios exercise gliding, missions, shopping, mining, teleports, flood escapes, the laser and magma crossings. The level checks run the simulator CLI against the real game modules and generated saves. The roof checks cover the Mountain entrance.

## Timing a run

Use the total tick count through the victory transmission. It includes shopping, waiting and, in MLU 2, any failed attempts and reloads. At normal speed 216,000 ticks take one hour. In-game clocks can stop in a base or jump to a chosen departure time. The simulator's processing rate depends on the machine.

MLU 1 reports base visits and ends on the first loss. For each difficulty, use the following command with `--level 1`, `2` or `3`.

```sh
node tools/autopilot_sim.mjs --seed 1 --games 16 --level 1 --ticks 6000000 --log 6000000
```

MLU 2 reports trips and can carry on from a save. When comparing strategies, report wins out of all starts. For time savings, compare the mean ticks only for seeds where both versions won at the same difficulty. Report stalls, losses and time limits separately.

## Time to victory

These runs compare the pilots in `d177fb4` with the revised pilots using Node 24.24.0. Each row covers fresh games on seeds 1–16, with the same difficulty and starting resources. The limits were 6,000,000 ticks for MLU 1 and 3,500,000 ticks for MLU 2. To repeat the baseline with the current simulator, add `--tree` pointing to the corresponding game directory in a checkout of that commit.

The first mean includes every revised win. The two paired means include only maps both pilots won. The reduction is one minus the ratio of the paired means, calculated before rounding.

| Game | Difficulty | Original wins | Revised wins | Revised mean ticks | Paired original | Paired revised | Reduction |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| MLU 1 | Easy | 16/16 | 16/16 | 1,234,576 | 3,312,539 | 1,234,576 | 62.7% |
| MLU 1 | Normal | 16/16 | 16/16 | 1,405,212 | 3,660,598 | 1,405,212 | 61.6% |
| MLU 1 | Hard | 14/16 | 16/16 | 1,581,498 | 3,753,152 | 1,577,377 | 58.0% |
| MLU 2 | Easy | 16/16 | 16/16 | 440,294 | 1,593,604 | 440,294 | 72.4% |
| MLU 2 | Normal | 11/16 | 16/16 | 571,561 | 2,308,548 | 582,250 | 74.8% |
| MLU 2 | Hard | 0/16 | 16/16 | 641,242 | — | — | — |

The original MLU 1 pilot stalled twice on Hard. The original MLU 2 pilot hit the limit five times on Normal, stalled 13 times on Hard and hit the limit three times on Hard. There were no other unfinished games. The revised MLU 2 pilot used six automatic reloads across five games, all on Easy or Normal.

Across difficulties, the revised pilots finished sooner on all 73 shared wins. MLU 1 took 60.8% fewer ticks on 46 maps, with mean base visits falling from 202 to 81. MLU 2 took 73.6% fewer ticks on 27 maps, with mean trips falling from 133 to 55. There is no paired Hard time for MLU 2.

On 32 additional seeds per difficulty (17–48), each revised pilot won all 96 games. MLU 2 used 18 automatic reloads across 16 of those games. No revised run needed a restart. These are results on the tested maps, and other seeds can generate different hazards.

## MLU 2 difficulty benchmark

Use the same fresh seeds 1–16 and 3,500,000-tick limit as PR #1. Keep each level's results separate:

```sh
mkdir -p build/benchmarks
node --version
git rev-parse HEAD
node tools/autopilot_sim2.mjs --seed 1 --games 16 --level 1 --ticks 3500000 --log 3500000 > build/benchmarks/easy.log
node tools/autopilot_sim2.mjs --seed 1 --games 16 --level 2 --ticks 3500000 --log 3500000 > build/benchmarks/normal.log
node tools/autopilot_sim2.mjs --seed 1 --games 16 --level 3 --ticks 3500000 --log 3500000 > build/benchmarks/hard.log
```

The large log interval suppresses progress rates while retaining each game's result, losses and mission history. `--games 16 --seed 1` uses seeds 1 through 16. Omitting `--level` is equivalent to `--level 1`; the simulator's default tick limit is still 3,000,000, so keep the explicit 3,500,000-tick limit for the PR #1 comparison. The 16/16 result from that PR applies to Easy.

To verify the default and explicit Easy runs agree:

```sh
node tools/autopilot_sim2.mjs --seed 1 --games 16 --ticks 3500000 --log 3500000 > build/benchmarks/default.log
diff -u build/benchmarks/default.log build/benchmarks/easy.log
```

For this fresh-game benchmark, omit `--load`, `--money` and `--set`, and use the same game-module checkout for every run. A loaded save keeps its original difficulty even if a different `--level` is supplied; it does not provide a fresh run at that requested level.
