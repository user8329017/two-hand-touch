// Team defense scoring. Most defense stats only go up during a game, but the points-allowed and
// yards-allowed brackets only get worse: every defense starts a game at "0 points allowed" (+10 in many
// leagues). So brackets are scored as an expectation over where the game is likely to end up.

const YA_SD = 60;     // full-game uncertainty in yards allowed
const TD_SHARE = 0.7; // share of points allowed that come from touchdowns (the rest from field goals)
const BUCKET_KEY = /^(pts|yds)_allow_(\d+)(?:_(\d+)|(p))?$/;

// Parse a league's bracket settings, e.g. pts_allow_1_6 -> { lo: 1, hi: 6, w }.
function buckets(scoring, prefix) {
  const out = [];
  for (const [k, w] of Object.entries(scoring)) {
    const mt = k.match(BUCKET_KEY);
    if (!mt || mt[1] !== prefix || !w) continue;
    const lo = +mt[2];
    out.push({ lo, hi: mt[4] ? Infinity : mt[3] != null ? +mt[3] : lo, w });
  }
  return out;
}

const isBucket = (k) => BUCKET_KEY.test(k);

// Points from everything except the brackets.
function linearPoints(stats, scoring) {
  let pts = 0;
  for (const [k, v] of Object.entries(stats)) {
    if (isBucket(k) || typeof v !== 'number') continue;
    pts += (scoring[k] || 0) * v;
  }
  return pts;
}

const normCdf = (z) => 0.5 * (1 + erf(z / Math.SQRT2));
function erf(x) {
  const s = Math.sign(x); x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x));
}

// Expected bracket score when the final total ~ Normal(mean, sd), known to be at least `floor`.
function expectedBucket(bks, mean, sd, floor = 0) {
  if (!bks.length) return 0;
  if (sd < 0.5) {
    const x = Math.max(floor, Math.round(mean));
    return bks.find(b => x >= b.lo && x <= b.hi)?.w ?? 0;
  }
  const cdf = (x) => normCdf((x - mean) / sd);
  const below = cdf(floor - 0.5); // impossible region: can't finish below what's already allowed
  const mass = 1 - below;
  if (mass < 1e-9) return expectedBucket(bks, floor, 0, floor);
  let ev = 0;
  for (const b of bks) {
    const lo = Math.max(b.lo, floor);
    if (b.hi < lo) continue;
    const p = cdf(b.hi + 0.5) - Math.max(cdf(lo - 0.5), below);
    ev += b.w * Math.max(0, p) / mass;
  }
  return ev;
}

// Points come in chunks, so model the rest of the game as a number of touchdowns (7) and field goals (3),
// each a Poisson count sized to the projected points still to come. Returns P(extra points = k).
function extraPointsDist(meanExtra) {
  const maxK = 120;
  const dist = new Array(maxK + 1).fill(0);
  if (meanExtra <= 0) { dist[0] = 1; return dist; }
  const pois = (lam, n) => { const out = []; let p = Math.exp(-lam); for (let i = 0; i <= n; i++) { out.push(p); p *= lam / (i + 1); } return out; };
  const tds = pois(meanExtra * TD_SHARE / 7, 17), fgs = pois(meanExtra * (1 - TD_SHARE) / 3, 40);
  tds.forEach((pt, t) => fgs.forEach((pf, f) => { const k = 7 * t + 3 * f; if (k <= maxK) dist[k] += pt * pf; }));
  return dist;
}

function expectedPointsAllowedBucket(bks, now, meanExtra) {
  if (!bks.length) return 0;
  return extraPointsDist(meanExtra).reduce((ev, p, k) => {
    const x = now + k;
    return ev + p * (bks.find(b => x >= b.lo && x <= b.hi)?.w ?? 0);
  }, 0);
}

// Pregame projection for a defense.
export function defenseProjection(proj, scoring) {
  return round2(linearPoints(proj, scoring)
    + expectedPointsAllowedBucket(buckets(scoring, 'pts'), 0, proj.pts_allow ?? 21)
    + expectedBucket(buckets(scoring, 'yds'), proj.yds_allow ?? 330, YA_SD));
}

// In-game estimate: stats so far + the remaining share of projected stats, with brackets based on
// points/yards allowed so far plus the projected amount still to come.
export function defenseLive(live, proj, scoring, remaining) {
  const r = Math.min(1, Math.max(0, remaining));
  const paNow = live.pts_allow ?? 0, yaNow = live.yds_allow ?? 0;
  return round2(linearPoints(live, scoring) + r * linearPoints(proj, scoring)
    + expectedPointsAllowedBucket(buckets(scoring, 'pts'), paNow, r * (proj.pts_allow ?? 21))
    + expectedBucket(buckets(scoring, 'yds'), yaNow + r * (proj.yds_allow ?? 330), YA_SD * Math.sqrt(r), yaNow));
}

const round2 = (x) => Math.round(x * 100) / 100;
