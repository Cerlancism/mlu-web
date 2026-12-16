# tools

- `serve.py`: the local web server. It serves `web/` under `/mlu-web/web/`, where GitHub Pages publishes it. Run `python3 tools/serve.py [port]`, then open `http://localhost:8000/mlu-web/web/`.
- `make_icons.py`: makes the site icons from the games' sprites. It needs Pillow.
- `make_og_images.py`: makes the link-preview images (`og-image.jpg`) from the games' start pages and sprites. It needs Pillow.
- `autopilot_sim.mjs`: tests the MLU 1 autopilot without a browser, playing whole games much faster than real time with seeded random numbers. Run `node tools/autopilot_sim.mjs [--seed n] [--games n] [--level 1|2|3] [--ticks n] [--log n]`.
- `autopilot_sim2.mjs`: the same for MLU 2. Difficulty is `--level 1` (Easy, the default), `--level 2` (Normal), or `--level 3` (Hard). It is applied before a new map is generated. With `--load file`, the save's difficulty and remaining saves take precedence over `--level`.

## MLU 2 regression checks

Run from the repository root with Node 24; no packages are needed:

```sh
node tools/autopilot_level_regression2.mjs
node tools/autopilot_roof_regression2.mjs
```

The level checks run the simulator CLI against the real game modules and generated save files. They check new-game difficulty, the unchanged default Easy setup, each game in a batch, and saved difficulty before the autopilot remembers it.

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
