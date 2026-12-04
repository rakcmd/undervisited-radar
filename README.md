# Undervisited Radar: Rank the Next Roblox Breakout

Entry for the make.fun bounty
[Undervisited Radar: Rank the Next Roblox Breakout](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
($500, free).

## What it does

Given one snapshot JSON (`{"snapshot_date", "games": [...]}`) of 240–340 Roblox
games, it writes a ranked shortlist of at most 10 game ids most likely to
**break out**: eligible games (visits < 25,000) whose visits reach 100,000
within the next 30 days. It writes an empty list when no game plausibly
breaks out.

## How it works

- **Eligible only**: visits < 25,000.
- **Per game**: a Theil–Sen slope of log(daily visits) vs day estimates the
  sustained daily growth rate (robust to a lone spike day), and the median of
  the last 5 real days (since release) is the spike-resistant recent level.
  The next 30 days are projected geometrically at that growth (decaying),
  scaled by staying power (favorites share, session length), and divided by a
  spike penalty. Games are ranked by projected total visits; only games
  projected to reach the 100,000 line are listed.
- **Week kind**: the platform drift — the median over established games
  (visits ≥ 25,000) of log(mean last-3 daily / mean first-3 daily) — tells
  whether the week is viral (list up to 10), quiet/normal (list up to 6), or
  a no-breakout week (output `[]`, because any pick scores 0 then).
- Young games with fewer than 4 real days of history use an assumed growth
  prior instead of a noisy measured slope.

## Run

```sh
node main.ts
```

It reads `$MAKEFUN_INPUT_DIR/<id>.in` (default `/input`) and writes
`$MAKEFUN_OUTPUT_DIR/<id>.out` (default `/output`) as `{"ranked": [...]}`.
Node 22, stdlib only, deterministic, no network. Runs in ~0.2 s per case.

## Practice results

92/100 points on the kit's 12 practice snapshots + brief example
(12 of 13 pass; the one miss is a quiet 2-breakout week, score 0.17 vs the
0.4 bar).
