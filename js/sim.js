// Past results + Monte Carlo simulation of the rest of the regular season.
import { range } from './data.js';

// Pair up matchup rows by matchup_id: [{week, a:{rid,pts}, b:{rid,pts}}]
export function gamesForWeek(m, w) {
  const groups = {};
  for (const row of m.matchups[w] || []) {
    if (row.matchup_id == null) continue;
    (groups[row.matchup_id] ||= []).push({ rid: row.roster_id, pts: row.points || 0, row });
  }
  return Object.values(groups).filter(g => g.length === 2).map(([a, b]) => ({ week: w, a, b }));
}

// Weekly scores for completed weeks: week -> rid -> points
export function pastScores(m) {
  const out = {};
  for (const w of range(m.startWeek, m.lastScored)) {
    out[w] = {};
    for (const row of m.matchups[w] || []) out[w][row.roster_id] = row.points || 0;
  }
  return out;
}

// How much does a team's weekly score bounce around? Pooled within-team SD, shrunk toward ~22% of mean.
export function weeklySD(m, scores) {
  const weeks = Object.keys(scores);
  let ss = 0, n = 0, total = 0, cnt = 0;
  for (const t of m.teams) {
    const xs = weeks.map(w => scores[w][t.rid]).filter(x => x > 0);
    if (xs.length < 2) continue;
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    xs.forEach(x => { ss += (x - mean) ** 2; total += x; cnt++; });
    n += xs.length - 1;
  }
  const prior = cnt ? 0.22 * (total / cnt) : 25;
  if (!n) return prior;
  const k = 20; // prior weight in "observations"
  return Math.sqrt((ss + k * prior * prior) / (n + k));
}

// A team's score for a week = points already locked in + points still to play.
// The part still to play is lopsided: players can have huge games, but each one can only lose a couple
// of points (a lost fumble, a pick). So it's modeled as a gamma distribution (right-skewed, with a floor)
// with the projected mean and the usual spread, rather than a bell curve that dips far below zero.
const FLOOR_PER_PLAYER = 2; // worst realistic score for a player who hasn't finished yet

export function teamOutcome(projections, w, rid, sd) {
  const lu = projections.byWeek[w]?.[rid];
  if (!lu) return { base: 0, mean: 0, sd: 0, floor: 0 };
  const toPlay = lu.lineup.reduce((s, x) => s + (x.toPlay || 0), 0);
  const left = lu.lineup.filter(x => x.toPlay > 0).length;
  return {
    base: lu.total - toPlay,                       // locked in (or the expected value of live defenses' locked part)
    mean: toPlay,                                  // expected points still to come
    sd: sd * Math.sqrt(lu.uncertainty ?? 1),       // full weekly SD before kickoff, shrinking as players finish
    floor: -FLOOR_PER_PLAYER * left,
  };
}

// Shape/scale of the shifted gamma: (remaining - floor) ~ Gamma(k, theta).
function gammaParams(o) {
  const span = o.mean - o.floor;
  if (o.sd < 1e-6 || span <= 0) return null; // nothing uncertain left
  return { k: (span / o.sd) ** 2, theta: o.sd ** 2 / span };
}

// One random final score for a team.
export function sampleOutcome(o) {
  const g = gammaParams(o);
  return g ? o.base + o.floor + g.theta * randGamma(g.k) : o.base + o.mean;
}

// P(team A outscores team B), integrating over B's distribution.
export function winProb(a, b) {
  const ga = gammaParams(a), gb = gammaParams(b);
  const fixedA = a.base + a.mean, fixedB = b.base + b.mean;
  // P(A > y)
  const survA = (y) => {
    if (!ga) return y < fixedA ? 1 : y > fixedA ? 0 : 0.5;
    const x = (y - a.base - a.floor) / ga.theta;
    return x <= 0 ? 1 : 1 - gammaP(ga.k, x);
  };
  if (!gb) return survA(fixedB);
  const n = 800, hi = gb.k + 12 * Math.sqrt(gb.k) + 12;
  let p = 0, prev = 0;
  for (let i = 1; i <= n; i++) {
    const x = hi * i / n, cdf = gammaP(gb.k, x);
    const mid = b.base + b.floor + gb.theta * hi * (i - 0.5) / n;
    p += (cdf - prev) * survA(mid);
    prev = cdf;
  }
  return Math.min(1, Math.max(0, p + (1 - prev) * survA(b.base + b.floor + gb.theta * hi)));
}

// Regularized lower incomplete gamma P(k, x) (Numerical Recipes series / continued fraction).
function gammaP(k, x) {
  if (x <= 0) return 0;
  const lg = lgamma(k);
  if (x < k + 1) {
    let sum = 1 / k, term = sum;
    for (let n = 1; n < 500; n++) { term *= x / (k + n); sum += term; if (Math.abs(term) < Math.abs(sum) * 1e-12) break; }
    return sum * Math.exp(-x + k * Math.log(x) - lg);
  }
  let b = x + 1 - k, c = 1e300, d = 1 / b, h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - k);
    b += 2;
    d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d; const del = d * c; h *= del;
    if (Math.abs(del - 1) < 1e-12) break;
  }
  return 1 - Math.exp(-x + k * Math.log(x) - lg) * h;
}

function lgamma(z) {
  const g = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let x = z, y = z, tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (const c of g) ser += c / ++y;
  return -tmp + Math.log(2.5066282746310005 * ser / x);
}

function randn() {
  let u = 0; while (!u) u = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random());
}

// Marsaglia-Tsang gamma sampler.
function randGamma(k) {
  if (k < 1) return randGamma(k + 1) * Math.random() ** (1 / k);
  const d = k - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x, v;
    do { x = randn(); v = 1 + c * x; } while (v <= 0);
    v = v ** 3;
    const u = Math.random();
    if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

export function simulate(m, projections, sd, N = 10000) {
  const T = m.teams.length;
  const idx = Object.fromEntries(m.teams.map((t, i) => [t.rid, i]));
  const weeks = m.futureWeeks.map(w => ({
    games: gamesForWeek(m, w).map(g => [idx[g.a.rid], idx[g.b.rid]]),
    means: m.teams.map(t => projections.byWeek[w]?.[t.rid]?.total ?? 0),
    outcomes: m.teams.map(t => teamOutcome(projections, w, t.rid, sd)),
  }));
  const P = Math.min(m.playoffTeams || 0, T);
  const byes = P > 2 ? 2 ** Math.ceil(Math.log2(P)) - P : 0;

  const seedCounts = m.teams.map(() => new Array(T).fill(0));
  const winSum = new Array(T).fill(0);
  const pfSum = new Array(T).fill(0);
  const wins = new Float64Array(T), pf = new Float64Array(T), sc = new Float64Array(T);
  const order = [...Array(T).keys()];

  for (let s = 0; s < N; s++) {
    m.teams.forEach((t, i) => { wins[i] = t.wins + t.ties / 2; pf[i] = t.pf; });
    for (const wk of weeks) {
      for (let i = 0; i < T; i++) { sc[i] = sampleOutcome(wk.outcomes[i]); pf[i] += sc[i]; }
      for (const [a, b] of wk.games) wins[sc[a] > sc[b] ? a : b] += 1;
      if (m.medianGame) {
        const sorted = Array.from(sc).sort((x, y) => y - x);
        const cut = sorted[Math.floor(T / 2) - 1];
        for (let i = 0; i < T; i++) if (sc[i] >= cut) wins[i] += 1;
      }
    }
    const seeds = seedOrder(m, order, wins, pf);
    seeds.forEach((ti, seed) => { seedCounts[ti][seed]++; });
    for (let i = 0; i < T; i++) { winSum[i] += wins[i]; pfSum[i] += pf[i]; }
  }

  const gamesLeft = weeks.length * (m.medianGame ? 2 : 1);
  return m.teams.map((t, i) => {
    const dist = seedCounts[i].map(c => c / N);
    const projWins = winSum[i] / N;
    const totalGames = t.wins + t.losses + t.ties + gamesLeft;
    return {
      rid: t.rid,
      projWins,
      projLosses: totalGames - projWins,
      projPF: pfSum[i] / N,
      seedDist: dist,
      avgSeed: dist.reduce((s, p, k) => s + p * (k + 1), 0),
      playoffPct: dist.slice(0, P).reduce((a, b) => a + b, 0),
      byePct: dist.slice(0, byes).reduce((a, b) => a + b, 0),
      topSeedPct: dist[0],
      lastPct: dist[T - 1],
      rosAvg: weeks.length ? weeks.reduce((s, wk) => s + wk.means[i], 0) / weeks.length : 0,
    };
  });
}

// Sleeper default seeding: record, then points for. Division winners seeded first if divisions exist.
export function seedOrder(m, order, wins, pf) {
  const cmp = (a, b) => (wins[b] - wins[a]) || (pf[b] - pf[a]);
  const sorted = [...order].sort(cmp);
  if (!m.hasDivisions) return sorted;
  const seen = new Set(), leaders = [];
  for (const i of sorted) {
    const d = m.teams[i].division;
    if (!seen.has(d)) { seen.add(d); leaders.push(i); }
  }
  return [...leaders, ...sorted.filter(i => !leaders.includes(i))];
}
