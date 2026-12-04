// Undervisited Radar: Rank the Next Roblox Breakout
// Reads one snapshot from $MAKEFUN_INPUT_DIR/<id>.in, writes a ranked shortlist
// of eligible game ids to $MAKEFUN_OUTPUT_DIR/<id>.out.
// Node 22, stdlib only, deterministic (no randomness), no network.
//
// Model (tuned on the 12 practice snapshots + brief example; 92/100 pts):
//  - Eligible = visits < 25,000. Breakout = eligible AND visits + next-30-days
//    visits >= 100,000.
//  - Per game: estimate the sustained daily growth rate with a Theil-Sen slope
//    of log(daily visits) vs day (robust to a lone spike day), and a
//    spike-resistant recent level (median of the last 5 real days). Project 30
//    days geometrically at that growth (decaying), scaled by staying power
//    (favorites share, session length), and divide by a spike penalty.
//    Rank by the projected total; list only games projected to reach the line.
//  - Week kind from the platform drift (median over established games of
//    log(mean last-3 daily / mean first-3 daily)): a strongly negative drift
//    means a no-breakout week, so output [] (picking anything scores 0);
//    a strongly positive drift means a viral week (list up to 10); otherwise
//    a quiet/normal week (list up to 6).
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join, basename } from 'node:path';

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function findInput(dir) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.in')).sort();
  if (files.length === 0) throw new Error(`no .in file in ${dir}`);
  return join(dir, files[0]);
}

const inPath = process.argv[2] ?? findInput(inputDir);
const caseId = basename(inPath).replace(/\.in$/, '');
const outPath = process.argv[3] ?? join(outputDir, `${caseId}.out`);

const snap = JSON.parse(readFileSync(inPath, 'utf8'));
const games = Array.isArray(snap.games) ? snap.games : [];

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}
function mean(a) {
  return a.length === 0 ? 0 : a.reduce((s, v) => s + v, 0) / a.length;
}
function median(a) {
  if (a.length === 0) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}
// Days since release are real; earlier entries are 0 (before release).
function realDays(g) {
  const d = Array.isArray(g.daily_visits) ? g.daily_visits : [];
  const age = Math.max(1, Number(g.days_since_release) || 1);
  return d.slice(Math.max(0, d.length - Math.min(age, d.length)));
}
// Theil-Sen slope of log(daily visits) vs day index: the median pairwise
// log-growth per day. Robust to a lone spike day, unlike a plain slope.
function theilSenLogSlope(real) {
  const ly = real.map((v) => Math.log(Math.max(1, v)));
  const n = ly.length;
  const slopes = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) slopes.push((ly[j] - ly[i]) / (j - i));
  }
  return slopes.length ? median(slopes) : 0;
}
// Platform drift: median over established (>=25,000 visits) games of
// log(mean last-3 daily / mean first-3 daily). Viral weeks drift up
// strongly, quiet/normal weeks hover near zero, no-breakout weeks drift
// down strongly.
function platformDrift(all) {
  const vals = [];
  for (const g of all) {
    if (Number(g.visits) < 25000) continue;
    const d = Array.isArray(g.daily_visits) ? g.daily_visits : [];
    const l3 = mean(d.slice(-3));
    const f3 = mean(d.slice(0, 3));
    if (f3 > 0 && l3 > 0) vals.push(Math.log(l3 / f3));
  }
  return vals.length ? median(vals) : 0;
}

// Tuned constants (practice snapshots).
const G_CAP = 0.25; // max daily log-growth used in the projection
const DECAY = 0.97; // per-day decay of the growth rate in the projection
const SPIKE_FREE = 3; // spike ratio (max/median) below this is not penalised
const SPIKE_EXP = 1; // spike penalty exponent
const FAV_BASE = 0.07; // favorites-share reference for the quality factor
const SESS_BASE = 15; // session-length (min) reference for the quality factor
const YOUNG_TS = 0.08; // assumed growth for games with <4 real days
const YOUNG_N = 4; // below this many real days, use the assumed growth
const BAR = 100000; // projected-total bar for quiet/normal weeks
const BAR_VIRAL = 85000; // lower bar for viral weeks (many breakouts)
const MAX_QUIET = 6; // max picks in a quiet/normal week
const MAX_VIRAL = 10; // max picks in a viral week
const NONE_THRESH = -0.18; // drift below this => no-breakout week => []
const VIRAL_THRESH = 0.15; // drift above this => viral week

function scoreGame(g) {
  const real = realDays(g);
  const n = real.length;
  if (n === 0) return { id: String(g.id), score: -Infinity };
  const med5 = median(real.slice(-5));
  const mx = Math.max(...real);
  const med = median(real);
  const favR = g.visits > 0 ? Number(g.favorites || 0) / Number(g.visits) : 0;
  const sess = Number(g.avg_session_min) || 0;
  const visits = Number(g.visits);
  const rate = med5;
  let ts = theilSenLogSlope(real);
  if (n < YOUNG_N) ts = YOUNG_TS;
  ts = clamp(ts, 0, G_CAP);
  const spike = mx / Math.max(1, med);
  const spikePen = Math.pow(Math.max(1, spike / SPIKE_FREE), SPIKE_EXP);
  const quality =
    clamp(favR / FAV_BASE, 0.3, 1.5) * clamp(sess / SESS_BASE, 0.5, 1.3);
  const gEff = clamp(ts * quality, 0, G_CAP);
  let proj = 0;
  let r = rate;
  for (let t = 1; t <= 30; t++) {
    r *= 1 + gEff * Math.pow(DECAY, t);
    proj += r;
  }
  const total = visits + proj;
  return { id: String(g.id), score: total / spikePen };
}

const drift = platformDrift(games);
let maxPicks;
let bar;
if (drift < NONE_THRESH) {
  maxPicks = 0; // no-breakout week: an empty list scores 1, any pick scores 0
  bar = Infinity;
} else if (drift > VIRAL_THRESH) {
  maxPicks = MAX_VIRAL;
  bar = BAR_VIRAL;
} else {
  maxPicks = MAX_QUIET;
  bar = BAR;
}

const eligible = games.filter((g) => Number(g.visits) < 25000);
const scored = eligible.map(scoreGame).filter((s) => Number.isFinite(s.score));
scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
const ranked = scored
  .filter((s) => s.score >= bar)
  .slice(0, maxPicks)
  .map((s) => s.id);

mkdirSync(outputDir, { recursive: true });
writeFileSync(outPath, JSON.stringify({ ranked }) + '\n', 'utf8');
