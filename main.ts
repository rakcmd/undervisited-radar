// Undervisited Radar: rank the next Roblox breakout.
// Node 22, stdlib only, deterministic, no network.
// Reads one snapshot JSON from /input/<id>.in (MAKEFUN_INPUT_DIR, default
// /input; argv[2] may name the input file) and writes {"ranked": [...]} + "\n"
// to /output/<id>.out (MAKEFUN_OUTPUT_DIR, default /output; argv[3] overrides).
// Ranked = eligible games (visits < 25,000) likeliest to break out, i.e.
// visits + next-30-days visits >= 100,000. Empty list is a valid answer.

import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';

const CFG = {
  eligibleBelow: 25000,
  breakoutBar: 100000,
  viralBar: 85000,
  maxQuiet: 6,
  maxViral: 10,
  growthCap: 0.25,
  decay: 0.97,
  youngDays: 4,
  youngGrowth: 0.08,
  favRef: 0.07,
  sessRef: 15,
  spikeFree: 3,
  driftNone: -0.18,
  driftViral: 0.15,
};

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function median(xs) {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function mean(xs) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

// Days since release only; the zeros before release would fake a huge slope.
function recentDays(g) {
  const d = g.daily_visits || [];
  const age = clamp(g.days_since_release || 1, 1, 14);
  return d.slice(d.length - age);
}

// Theil-Sen slope of log daily visits over the real days: the median of all
// pairwise log-growths per day. Robust to one spike day. Clamped to [0, cap].
function theilSenLogGrowth(real) {
  if (real.length < CFG.youngDays) return CFG.youngGrowth;
  const ly = real.map((v) => Math.log(Math.max(1, v)));
  const slopes = [];
  for (let i = 0; i < ly.length; i++)
    for (let j = i + 1; j < ly.length; j++)
      slopes.push((ly[j] - ly[i]) / (j - i));
  return slopes.length ? clamp(median(slopes), 0, CFG.growthCap) : CFG.youngGrowth;
}

// Projected 30-day total, divided by a spike penalty.
function projectedScore(g) {
  const real = recentDays(g);
  if (real.length === 0) return -Infinity;
  const growth = theilSenLogGrowth(real);
  const favShare = g.visits > 0 ? g.favorites / g.visits : 0;
  const quality =
    clamp(favShare / CFG.favRef, 0.3, 1.5) *
    clamp((g.avg_session_min || 0) / CFG.sessRef, 0.5, 1.3);
  const eff = clamp(growth * quality, 0, CFG.growthCap);
  let rate = median(real.slice(-5));
  let sum = 0;
  for (let t = 1; t <= 30; t++) {
    rate *= 1 + eff * Math.pow(CFG.decay, t);
    sum += rate;
  }
  const total = g.visits + sum;
  const spike = Math.max(...real) / Math.max(1, median(real));
  return total / Math.max(1, spike / CFG.spikeFree);
}

// Platform drift: median over established games of
// log(mean last-3 daily / mean first-3 daily).
function driftOf(games) {
  const vals = [];
  for (const g of games) {
    if (g.visits < CFG.eligibleBelow) continue;
    const d = g.daily_visits || [];
    const first = mean(d.slice(0, 3));
    const last = mean(d.slice(-3));
    if (first > 0 && last > 0) vals.push(Math.log(last / first));
  }
  return vals.length ? median(vals) : 0;
}

function main() {
  const argIn = process.argv[2];
  const argOut = process.argv[3];
  const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

  let inPath;
  if (argIn) {
    inPath = argIn;
  } else {
    const files = readdirSync(inputDir).filter((f) => f.endsWith('.in')).sort();
    if (files.length === 0) throw new Error(`no .in file in ${inputDir}`);
    inPath = join(inputDir, files[0]);
  }
  const id = basename(inPath).replace(/\.in$/, '');
  const snap = JSON.parse(readFileSync(inPath, 'utf8'));
  const games = Array.isArray(snap.games) ? snap.games : [];

  const drift = driftOf(games);
  let ranked = [];
  if (drift >= CFG.driftNone) {
    const viral = drift > CFG.driftViral;
    const maxPicks = viral ? CFG.maxViral : CFG.maxQuiet;
    const bar = viral ? CFG.viralBar : CFG.breakoutBar;
    const scored = [];
    for (const g of games) {
      if (g.visits >= CFG.eligibleBelow) continue;
      const s = projectedScore(g);
      if (Number.isFinite(s) && s >= bar) scored.push({ id: String(g.id), score: s });
    }
    scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    ranked = scored.slice(0, maxPicks).map((x) => x.id);
  }

  const out = JSON.stringify({ ranked }) + '\n';
  const outPath = argOut || join(outputDir, `${id}.out`);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, out, 'utf8');

  // Post-write integrity check: re-read the answer and fail loudly if any
  // ranked id is ineligible, duplicated, missing from the snapshot, or the
  // list is over 10 — an invalid answer fails the whole test.
  const parsed = JSON.parse(readFileSync(outPath, 'utf8'));
  if (!Array.isArray(parsed.ranked)) throw new Error('answer has no ranked list');
  if (parsed.ranked.length > 10) throw new Error('ranked list exceeds 10');
  if (new Set(parsed.ranked).size !== parsed.ranked.length)
    throw new Error('ranked list has duplicate ids');
  const byId = new Map(games.map((g) => [String(g.id), g]));
  for (const rid of parsed.ranked) {
    const g = byId.get(String(rid));
    if (!g) throw new Error(`ranked id ${rid} not in snapshot`);
    if (g.visits >= CFG.eligibleBelow) throw new Error(`ranked id ${rid} is not eligible`);
  }
}

main();
