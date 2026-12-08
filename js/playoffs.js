// Playoff machine + clinching scenarios.
// Simulates the rest of the regular season many times and files each run under which way this week's
// games went (one bit per game). Any set of picks is then just a filter over those buckets, and clinching
// scenarios fall out of checking which combinations of results lock a team in (or out).
import { gamesForWeek, teamOutcome, sampleOutcome, winProb, seedOrder } from './sim.js';

const SURE = 0.995;     // "in" / "out" means at least this sure once the picked results are known
const MIN_RUNS = 30;    // combinations that almost never happen in the sims are treated as impossible

export function playoffScenarios(m, projections, sd, N = 200000) {
  const T = m.teams.length;
  const idx = Object.fromEntries(m.teams.map((t, i) => [t.rid, i]));
  const weeks = m.futureWeeks.map(w => ({
    games: gamesForWeek(m, w).map(g => [idx[g.a.rid], idx[g.b.rid]]),
    outcomes: m.teams.map(t => teamOutcome(projections, w, t.rid, sd)),
  }));
  const week = m.futureWeeks[0];
  const games = week ? gamesForWeek(m, week).map(g => {
    const oa = teamOutcome(projections, week, g.a.rid, sd), ob = teamOutcome(projections, week, g.b.rid, sd);
    const final = oa.sd < 1e-6 && ob.sd < 1e-6;
    return { a: g.a.rid, b: g.b.rid, pA: winProb(oa, ob), final,
      projA: oa.base + oa.mean, projB: ob.base + ob.mean };
  }) : [];
  const G = games.length, C = 1 << G;
  const P = Math.min(m.playoffTeams || 0, T);
  const byes = P > 2 ? 2 ** Math.ceil(Math.log2(P)) - P : 0;

  const runs = new Float64Array(C);
  const seedCt = new Float64Array(C * T * T); // [combo][team][seed]
  const pfSum = new Float64Array(C * T);
  const winSum = new Float64Array(C * T);
  const wins = new Float64Array(T), pf = new Float64Array(T), sc = new Float64Array(T);
  const order = [...Array(T).keys()];
  if (!G) N = 1;

  for (let s = 0; s < N; s++) {
    m.teams.forEach((t, i) => { wins[i] = t.wins + t.ties / 2; pf[i] = t.pf; });
    let mask = 0;
    weeks.forEach((wk, wi) => {
      for (let i = 0; i < T; i++) { sc[i] = sampleOutcome(wk.outcomes[i]); pf[i] += sc[i]; }
      wk.games.forEach(([a, b], gi) => {
        const aWon = sc[a] > sc[b];
        wins[aWon ? a : b] += 1;
        if (wi === 0 && aWon) mask |= 1 << gi;
      });
      if (m.medianGame) {
        const cut = Array.from(sc).sort((x, y) => y - x)[Math.floor(T / 2) - 1];
        for (let i = 0; i < T; i++) if (sc[i] >= cut) wins[i] += 1;
      }
    });
    runs[mask]++;
    seedOrder(m, order, wins, pf).forEach((ti, seed) => { seedCt[(mask * T + ti) * T + seed]++; });
    for (let i = 0; i < T; i++) { pfSum[mask * T + i] += pf[i]; winSum[mask * T + i] += wins[i]; }
  }
  return { T, G, C, N, P, byes, week, games, runs, seedCt, pfSum, winSum, rids: m.teams.map(t => t.rid) };
}

// picks[g]: 'a' | 'b' | null (let it play out). Returns per-team odds given those results.
export function applyPicks(sc, picks) {
  let care = 0, val = 0;
  picks.forEach((p, g) => { if (p) { care |= 1 << g; if (p === 'a') val |= 1 << g; } });
  const { T, C, P, byes } = sc;
  let n = 0;
  const seed = sc.rids.map(() => new Float64Array(T)), pf = new Float64Array(T), w = new Float64Array(T);
  for (let c = 0; c < C; c++) {
    if ((c & care) !== val || !sc.runs[c]) continue;
    n += sc.runs[c];
    for (let i = 0; i < T; i++) {
      for (let k = 0; k < T; k++) seed[i][k] += sc.seedCt[(c * T + i) * T + k];
      pf[i] += sc.pfSum[c * T + i]; w[i] += sc.winSum[c * T + i];
    }
  }
  const teams = sc.rids.map((rid, i) => {
    const dist = Array.from(seed[i], x => n ? x / n : 0);
    return {
      rid, dist,
      playoffPct: dist.slice(0, P).reduce((a, b) => a + b, 0),
      byePct: dist.slice(0, byes).reduce((a, b) => a + b, 0),
      topPct: dist[0],
      avgSeed: dist.reduce((s, p, k) => s + p * (k + 1), 0),
      projWins: n ? w[i] / n : 0, projPF: n ? pf[i] / n : 0,
    };
  });
  return { chance: n / sc.N, runs: n, teams };
}

// Most likely bracket: fill seeds in order with the team most likely to hold each one.
export function likelySeeds(sc, result) {
  const taken = new Set(), out = [];
  for (let k = 0; k < sc.P; k++) {
    const best = result.teams.filter(t => !taken.has(t.rid)).sort((a, b) => b.dist[k] - a.dist[k] || a.avgSeed - b.avgSeed)[0];
    if (!best) break;
    taken.add(best.rid);
    out.push({ seed: k + 1, rid: best.rid, p: best.dist[k] });
  }
  return out;
}

// First-round pairings for a bracket of P teams with byes for the top seeds: best vs worst, and so on.
export function firstRound(P, byes) {
  const rest = Array.from({ length: P - byes }, (_, i) => byes + i + 1);
  const pairs = [];
  while (rest.length > 1) pairs.push([rest.shift(), rest.pop()]);
  return pairs;
}

// Plain-English clinching scenarios for each team and goal (playoffs, bye, #1 seed).
// For each goal, every combination of this week's results is "in", "out", or "comes down to points".
// We then find the shortest sets of results that guarantee "in" (and "out"), covering every combination.
export function clinchScenarios(sc) {
  const { T, G, C, P, byes } = sc;
  const goals = [{ key: 'playoffs', top: P }, { key: 'bye', top: byes }, { key: 'top', top: 1 }].filter(g => g.top > 0);
  const possible = [...Array(C).keys()].filter(c => sc.runs[c] >= MIN_RUNS);
  // All partial sets of results ("care" = which games are fixed, "val" = who won them), fewest games first.
  const partials = [];
  for (let care = 0; care < C; care++) {
    for (let val = care; ; val = (val - 1) & care) {
      partials.push({ care, val, size: popcount(care) });
      if (!val) break;
    }
  }
  partials.sort((a, b) => a.size - b.size);

  return sc.rids.map((rid, i) => {
    const out = { rid, goals: {} };
    for (const goal of goals) {
      const pOf = (c) => { let s = 0; for (let k = 0; k < goal.top; k++) s += sc.seedCt[(c * T + i) * T + k]; return s / sc.runs[c]; };
      const status = {};
      for (const c of possible) { const p = pOf(c); status[c] = p >= SURE ? 'in' : p <= 1 - SURE ? 'out' : 'pts'; }
      const vals = Object.values(status);
      const overall = possible.reduce((s, c) => s + pOf(c) * sc.runs[c], 0) / sc.N;
      if (vals.every(v => v === 'in')) { out.goals[goal.key] = { state: 'clinched', p: overall }; continue; }
      if (vals.every(v => v === 'out')) { out.goals[goal.key] = { state: 'eliminated', p: overall }; continue; }
      const cover = (want) => {
        const targets = possible.filter(c => status[c] === want), left = new Set(targets), chosen = [];
        for (const pt of partials) {
          if (!left.size) break;
          const covered = possible.filter(c => (c & pt.care) === pt.val);
          if (!covered.length || covered.some(c => status[c] !== want) || !covered.some(c => left.has(c))) continue;
          chosen.push(conditions(sc, pt, rid));
          covered.forEach(c => left.delete(c));
        }
        return chosen;
      };
      const ptsCombos = possible.filter(c => status[c] === 'pts');
      const ptsRuns = ptsCombos.reduce((s, c) => s + sc.runs[c], 0);
      out.goals[goal.key] = {
        state: 'alive', p: overall,
        inIf: cover('in'), outIf: cover('out'),
        points: ptsCombos.length ? { chance: ptsRuns / sc.N, p: ptsCombos.reduce((s, c) => s + pOf(c) * sc.runs[c], 0) / ptsRuns } : null,
      };
    }
    return out;
  });
}

// A partial set of results as a list of conditions, this team's own game first.
function conditions(sc, pt, rid) {
  const list = [];
  sc.games.forEach((g, gi) => {
    if (!(pt.care & (1 << gi))) return;
    const aWon = !!(pt.val & (1 << gi));
    const winner = aWon ? g.a : g.b, loser = aWon ? g.b : g.a;
    list.push({ gi, winner, loser, own: g.a === rid || g.b === rid, ownWin: winner === rid });
  });
  return list.sort((a, b) => b.own - a.own);
}

const popcount = (x) => { let n = 0; while (x) { n += x & 1; x >>= 1; } return n; };
