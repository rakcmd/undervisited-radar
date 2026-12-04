// Undervisited Radar: rank the next Roblox breakout.
// Reads one snapshot from /input/<id>.in, writes {"ranked": [...]} to
// /output/<id>.out. Node 22, stdlib only, deterministic, no network.
//
// Model (tuned on the 12 practice snapshots + brief example):
// - Only games with visits < 25,000 are eligible. A breakout is an eligible
//   game whose visits + next-30-days visits reach 100,000.
// - Work only with a game's real days (since release; earlier entries are 0
//   and would corrupt any slope). Estimate sustained growth with a Theil-Sen
//   slope of log daily visits over the real days, clamped, with an assumed
//   growth for very young games (< 4 real days). Project 30 days
//   geometrically with a decaying growth rate, scaled by staying power
//   (favorites share, session length), then divide by a spike penalty.
// - Read the week kind from the platform drift: the median, over established
//   games (visits >= 25,000), of log(mean last-3 daily / mean first-3 daily).
//   Strongly negative drift means a no-breakout week (output []); strongly
//   positive drift means a viral week (up to 10 picks, lower bar); otherwise
//   a quiet/normal week (up to 6 picks, bar 100,000).
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

const clamp = (x: number, lo: number, hi: number): number =>
  x < lo ? lo : x > hi ? hi : x;
const mean = (xs: number[]): number =>
  xs.length === 0 ? 0 : xs.reduce((s, v) => s + v, 0) / xs.length;
function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Real days only: the entries since release. Leading zeros (before release)
// would fake a huge slope, so drop them.
function realDays(g: Game): number[] {
  const d = g.daily_visits ?? [];
  const age = Math.max(1, g.days_since_release || 1);
  return d.slice(Math.max(0, d.length - Math.min(age, d.length)));
}

// Theil-Sen slope of log daily visits vs day index over the real days.
// Robust to a lone spike day, unlike a plain least-squares slope.
function logGrowth(real: number[]): number {
  const ly = real.map((v) => Math.log(Math.max(1, v)));
  const slopes: number[] = [];
  for (let i = 0; i < ly.length; i++) {
    for (let j = i + 1; j < ly.length; j++) slopes.push((ly[j] - ly[i]) / (j - i));
  }
  return slopes.length ? median(slopes) : 0;
}

// Platform drift: median over established games of log(last-3 mean /
// first-3 mean). Viral weeks drift up, no-breakout weeks drift down.
function platformDrift(games: Game[]): number {
  const vals: number[] = [];
  for (const g of games) {
    if (g.visits < 25000) continue;
    const d = g.daily_visits ?? [];
    const last3 = mean(d.slice(-3));
    const first3 = mean(d.slice(0, 3));
    if (first3 > 0 && last3 > 0) vals.push(Math.log(last3 / first3));
  }
  return vals.length ? median(vals) : 0;
}

// Tuned on the practice snapshots.
const MAX_GROWTH = 0.25; // max daily log-growth used in the projection
const DECAY = 0.97; // per-day decay of the growth rate
const SPIKE_FREE = 3; // spike ratio (max/median) below this is not penalised
const FAV_REF = 0.07; // favorites-share reference for the quality factor
const SESS_REF = 15; // session-length (min) reference for the quality factor
const YOUNG_GROWTH = 0.08; // assumed growth for games with < 4 real days
const YOUNG_DAYS = 4;
const BAR = 100000; // projected-total bar, quiet/normal weeks
const BAR_VIRAL = 85000; // lower bar, viral weeks (many breakouts)
const MAX_QUIET = 6;
const MAX_VIRAL = 10;
const NONE_BELOW = -0.18; // drift below this => no-breakout week => []
const VIRAL_ABOVE = 0.15; // drift above this => viral week

function scoreGame(g: Game): { id: string; score: number } {
  const real = realDays(g);
  if (real.length === 0) return { id: String(g.id), score: -Infinity };
  const level = median(real.slice(-5));
  const peak = Math.max(...real);
  const med = median(real);
  const favShare = g.visits > 0 ? g.favorites / g.visits : 0;
  const sess = g.avg_session_min || 0;
  let growth = logGrowth(real);
  if (real.length < YOUNG_DAYS) growth = YOUNG_GROWTH;
  growth = clamp(growth, 0, MAX_GROWTH);
  const spikeRatio = peak / Math.max(1, med);
  const spikePenalty = Math.max(1, spikeRatio / SPIKE_FREE);
  const quality =
    clamp(favShare / FAV_REF, 0.3, 1.5) * clamp(sess / SESS_REF, 0.5, 1.3);
  const effGrowth = clamp(growth * quality, 0, MAX_GROWTH);
  let projected = 0;
  let rate = level;
  for (let t = 1; t <= 30; t++) {
    rate *= 1 + effGrowth * Math.pow(DECAY, t);
    projected += rate;
  }
  const total = g.visits + projected;
  return { id: String(g.id), score: total / spikePenalty };
}

function main(): void {
  // Allow the harness to pass the input / output paths as arguments
  // (node main.ts <in> <out>); otherwise find the .in file in the input dir.
  const argIn = process.argv[2];
  const argOut = process.argv[3];
  const inPath = argIn ?? (() => {
    const files = readdirSync(inputDir).filter((f) => f.endsWith(".in")).sort();
    if (files.length === 0) throw new Error(`no .in file in ${inputDir}`);
    return join(inputDir, files[0]);
  })();
  const id = inPath.split("/").pop()!.replace(/\.in$/, "");
  const snap = JSON.parse(readFileSync(inPath, "utf8")) as {
    snapshot_date: string;
    games: Game[];
  };
  const games = snap.games ?? [];

  const drift = platformDrift(games);
  let maxPicks: number;
  let bar: number;
  if (drift < NONE_BELOW) {
    maxPicks = 0; // no-breakout week: an empty list scores 1, any pick scores 0
    bar = Infinity;
  } else if (drift > VIRAL_ABOVE) {
    maxPicks = MAX_VIRAL;
    bar = BAR_VIRAL;
  } else {
    maxPicks = MAX_QUIET;
    bar = BAR;
  }

  const eligible = games.filter((g) => g.visits < 25000);
  const scored = eligible
    .map(scoreGame)
    .filter((s) => Number.isFinite(s.score));
  scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
  const ranked = scored
    .filter((s) => s.score >= bar)
    .slice(0, maxPicks)
    .map((s) => s.id);

  const outPath = argOut ?? join(outputDir, `${id}.out`);
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(outPath, JSON.stringify({ ranked }) + "\n", "utf8");

  // Post-write integrity check: ranked ids must be eligible (visits < 25000),
  // unique, at most 10, and present in this snapshot. Fail loudly instead of
  // shipping an invalid answer.
  const parsed = JSON.parse(readFileSync(outPath, "utf8")) as { ranked: string[] };
  const byId = new Map(games.map((g) => [String(g.id), g]));
  if (parsed.ranked.length > 10) throw new Error("ranked list exceeds 10");
  if (new Set(parsed.ranked).size !== parsed.ranked.length) {
    throw new Error("ranked list has duplicate ids");
  }
  for (const rid of parsed.ranked) {
    const g = byId.get(rid);
    if (!g) throw new Error(`ranked id ${rid} not in snapshot`);
    if (g.visits >= 25000) throw new Error(`ranked id ${rid} is not eligible`);
  }
}

main();
