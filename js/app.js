import { loadLeague, range, SLOT_LABEL } from './data.js';
import { buildProjections } from './projections.js';
import { pastScores, weeklySD, simulate, gamesForWeek, winProb, teamOutcome } from './sim.js';
import { powerRankings, blurb, rankHistory, POWER_WEIGHTS } from './power.js';
import { gradeTrades } from './trades.js';
import { weeklyAwards, awardTotals, awardOdds, TOP_JERRY_PRIZE } from './awards.js';
import { loadDraft, gradeDraft, DRAFT_SCALE } from './draft.js';
import { playoffScenarios, applyPicks, likelySeeds, firstRound, clinchScenarios } from './playoffs.js';

// This site is just for one league.
const LEAGUE_ID = '1392995163156004864'; // Sandusky's Two Hand Touch League

const $app = document.getElementById('app');
const $tabs = document.getElementById('tabs');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x) => x >= 0.995 ? '>99%' : x > 0 && x < 0.005 ? '<1%' : `${Math.round(x * 100)}%`;
const f1 = (x) => (x ?? 0).toFixed(1);
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

let M = null;     // league model
let ctx = null;   // computed analytics
let matchupWeek = null;
let draftMode = 'now'; // color the draft board by 'day' or 'now' value
let playoffPicks = null; // playoff machine: per game 'a' | 'b' | null

window.addEventListener('hashchange', render);
start(LEAGUE_ID);

// ---------- Load + compute ----------
async function start(leagueId) {
  $tabs.hidden = true;
  const progress = (msg) => { $app.innerHTML = `<div class="loading"><div class="spinner"></div>${esc(msg)}</div>`; };
  try {
    M = await loadLeague(leagueId, progress);
  } catch (err) {
    $app.innerHTML = `<div class="loading">
      <p class="error">Couldn't load the league from Sleeper: ${esc(err.message)}</p>
      <button class="primary" id="retry">Try again</button></div>`;
    document.getElementById('retry').onclick = () => start(leagueId);
    return;
  }
  progress('Simulating the rest of the season 10,000 times…');
  await new Promise(r => setTimeout(r, 30)); // let the message paint

  const projections = buildProjections(M);
  const scores = pastScores(M);
  const sd = weeklySD(M, scores);
  const sim = simulate(M, projections, sd);
  const power = powerRankings(M, scores, sim);
  const prevPower = M.lastScored - 1 >= M.startWeek ? powerRankings(M, scores, sim, M.lastScored - 1, { withOutlook: false }) : [];
  const history = rankHistory(M, scores, sim);
  const trades = gradeTrades(M, projections);
  const awards = weeklyAwards(M, scores);
  const awardWeek = M.futureWeeks[0];
  ctx = { projections, scores, sd, sim, power, prevPower, history, trades, awards, awardWeek,
    awardTotals: awardTotals(M, awards),
    awardOdds: awardWeek ? awardOdds(M, projections, sd, awardWeek) : [] };
  matchupWeek = M.futureWeeks[0] ?? M.lastScored;

  document.getElementById('league-name').textContent = M.league.name;
  document.getElementById('league-sub').textContent =
    `${M.season} · ${M.teams.length} teams · ${M.futureWeeks.length ? `Week ${M.futureWeeks[0]}` : 'Regular season complete'}`;
  renderTopbar();
  $tabs.hidden = false;
  render();
}

function renderTopbar() {
  const mine = store.get(`myTeam:${M.leagueId}`) || '';
  document.getElementById('topbar-right').innerHTML = `
    <select id="my-team" title="Highlight your team">
      <option value="">Highlight my team…</option>
      ${M.teams.map(t => `<option value="${t.rid}" ${String(t.rid) === mine ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
    </select>`;
  document.getElementById('my-team').onchange = (e) => { store.set(`myTeam:${M.leagueId}`, e.target.value); render(); };
}

const myRid = () => +(store.get(`myTeam:${M.leagueId}`) || 0);

function render() {
  if (!M) return;
  const tab = (location.hash || '#standings').slice(1);
  $tabs.querySelectorAll('a').forEach(a => a.classList.toggle('active', a.dataset.tab === tab));
  const views = { standings: viewStandings, matchups: viewMatchups, power: viewPower, playoffs: viewPlayoffs, trades: viewTrades, draft: viewDraft, awards: viewAwards };
  (views[tab] || viewStandings)();
}

function teamChip(rid, sub = true) {
  const t = M.teamById[rid];
  if (!t) return '';
  const av = t.avatar
    ? `<img class="avatar" src="${esc(t.avatar)}" alt="" loading="lazy">`
    : `<span class="avatar fallback">${esc(t.name.slice(0, 2).toUpperCase())}</span>`;
  return `<div class="team">${av}<div style="min-width:0"><div class="team-name">${esc(t.name)}</div>${sub ? `<div class="team-mgr">${esc(t.manager)}</div>` : ''}</div></div>`;
}

const heat = (p) => `background: color-mix(in srgb, var(--heat) ${Math.round(8 + p * 55)}%, transparent)`;

// ---------- Projected standings ----------
function viewStandings() {
  const P = M.playoffTeams;
  const rows = [...ctx.sim].sort((a, b) => a.avgSeed - b.avgSeed);
  const byes = rows.some(r => r.byePct > 0);
  const remaining = M.futureWeeks.length;
  const mine = myRid();
  $app.innerHTML = `
    <div class="section-head">
      <div>
        <h2>Projected final standings</h2>
        <p>Every remaining regular-season week (${remaining ? `weeks ${M.futureWeeks[0]}–${M.regEnd}` : 'none left'}) simulated 10,000 times
        using each team's best projected lineup, accounting for byes and injuries, with waiver pickups filling any holes.
        ${P ? `Top ${P} make the playoffs.` : ''} ${M.medianGame ? 'Includes the weekly median game.' : ''}</p>
      </div>
    </div>
    <div class="table-wrap"><table>
      <thead><tr>
        <th>Team</th><th>Record</th><th class="hide-sm">PF</th><th>Proj. record</th><th class="hide-sm">Proj. PF</th>
        <th>Playoffs</th>${byes ? '<th>Bye</th>' : ''}<th>#1 seed</th><th class="hide-sm">Last place</th><th>Avg seed</th>
        <th class="hide-sm">Seed odds</th>
      </tr></thead>
      <tbody>${rows.map((r, i) => {
        const t = M.teamById[r.rid];
        return `<tr class="${i === P && P ? 'cutline' : ''} ${r.rid === mine ? 'mine' : ''}">
          <td>${teamChip(r.rid)}</td>
          <td class="num">${t.wins}-${t.losses}${t.ties ? `-${t.ties}` : ''}</td>
          <td class="num hide-sm">${f1(t.pf)}</td>
          <td class="num"><b>${f1(r.projWins)}-${f1(r.projLosses)}</b></td>
          <td class="num hide-sm">${Math.round(r.projPF)}</td>
          <td class="num pct" style="${heat(r.playoffPct)}">${pct(r.playoffPct)}</td>
          ${byes ? `<td class="num" style="${heat(r.byePct)}">${pct(r.byePct)}</td>` : ''}
          <td class="num" style="${heat(r.topSeedPct)}">${pct(r.topSeedPct)}</td>
          <td class="num hide-sm">${pct(r.lastPct)}</td>
          <td class="num">${r.avgSeed.toFixed(1)}</td>
          <td class="hide-sm"><div class="seedbar" title="Chance of finishing 1st … last">
            ${r.seedDist.map((p, k) => `<span title="#${k + 1}: ${pct(p)}" style="opacity:${Math.max(0.06, Math.min(1, p * 2.5)).toFixed(2)}"></span>`).join('')}
          </div></td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>
    <p class="explain" style="margin-top:12px">Weekly score variability: ±${f1(ctx.sd)} pts (one standard deviation), estimated from this season's scores.
    Ties in the standings are broken by points for.${M.hasDivisions ? ' Division winners are seeded first.' : ''}</p>`;
}

// ---------- Matchups ----------
function viewMatchups() {
  const weeks = range(M.startWeek, M.regEnd);
  const w = matchupWeek;
  const isPast = w <= M.lastScored;
  const games = gamesForWeek(M, w);
  const mine = myRid();
  games.sort((g1, g2) => (g2.a.rid === mine || g2.b.rid === mine) - (g1.a.rid === mine || g1.b.rid === mine));

  $app.innerHTML = `
    <div class="section-head"><div>
      <h2>Week ${w} ${isPast ? 'results' : w === M.liveWeek ? 'live projections' : 'projections'}</h2>
      <p>${isPast ? 'Final scores.' : `${w === M.liveWeek ? `Starters whose game has started are locked in: <b>final</b> points once the game ends, or <b>live</b> points
      plus the share of their projection still to play. Everyone else is set to the best possible lineup from players who haven't played yet.
      Win chances tighten as games finish. Refresh for the latest. ` : 'Projected lineups use each team\'s best available starters. '}If a team has nobody to start at a spot
      (bye week, injury, no depth), we plug in the average of the top 3 free agents at that spot that week.`}</p>
    </div></div>
    <div class="week-picker">${weeks.map(x => `<button data-w="${x}" class="${x === w ? 'active' : ''} ${x <= M.lastScored ? 'past' : ''}">Wk ${x}</button>`).join('')}</div>
    <div class="grid">${games.map(g => isPast ? pastCard(g) : futureCard(g)).join('') || '<p class="muted">No matchups this week.</p>'}</div>`;
  $app.querySelectorAll('.week-picker button').forEach(b => b.onclick = () => { matchupWeek = +b.dataset.w; viewMatchups(); });
}

function pastCard(g) {
  const aw = g.a.pts > g.b.pts, bw = g.b.pts > g.a.pts;
  const lineup = (side) => {
    const row = side.row;
    return `<ol>${(row.starters || []).map((pid, i) => {
      const p = M.players[pid];
      return `<li><span class="slot">${esc(slotLabel(M.slots[i]))}</span><span class="nm">${esc(p?.name || pid)}</span><span class="num">${f1(row.starters_points?.[i])}</span></li>`;
    }).join('')}</ol>`;
  };
  return `<div class="card matchup ${g.a.rid === myRid() || g.b.rid === myRid() ? 'mine' : ''}">
    <div class="row ${aw ? 'winner' : ''}">${teamChip(g.a.rid)}<div class="score">${f1(g.a.pts)}</div></div>
    <div class="row ${bw ? 'winner' : ''}">${teamChip(g.b.rid)}<div class="score">${f1(g.b.pts)}</div></div>
    <details><summary>Box score</summary><div class="lineups">${lineup(g.a)}${lineup(g.b)}</div></details>
  </div>`;
}

function futureCard(g) {
  const w = matchupWeek;
  const la = ctx.projections.byWeek[w][g.a.rid], lb = ctx.projections.byWeek[w][g.b.rid];
  const p = winProb(teamOutcome(ctx.projections, w, g.a.rid, ctx.sd), teamOutcome(ctx.projections, w, g.b.rid, ctx.sd));
  const alerts = [g.a.rid, g.b.rid].flatMap((rid, k) => (k ? lb : la).lineup.filter(x => x.waiver).map(x =>
    `<div class="alert"><b>${esc(M.teamById[rid].name)}</b> has no one to start at ${esc(slotLabel(x.slot))} (${esc(x.reason)}).
     Projected with a waiver pickup: avg of ${x.pool.length ? esc(x.pool.join(', ')) : 'nobody available'} → <b>${f1(x.pts)}</b> pts.</div>`));
  const status = (x) => x.status === 'final' ? '<span class="tag final">FINAL</span>'
    : x.status === 'live' ? `<span class="tag live">LIVE ${esc(x.gameLabel)}</span>`
    : x.gameLabel ? `<span class="tag">${esc(x.gameLabel)}</span>` : '';
  const ptsCell = (x) => x.status === 'live'
    ? `<span class="num" title="${x.pos === 'DEF'
      ? `${f1(x.scored)} on Sleeper right now. Estimate uses stats so far, the rest of the projection, and the likely final points-allowed bracket`
      : `${f1(x.scored)} so far + ${f1(x.toPlay)} projected still to play`}">${f1(x.scored)} → ${f1(x.pts)}</span>`
    : `<span class="num ${x.gameLabel && !x.locked ? 'muted-proj' : ''}">${f1(x.pts)}</span>`;
  const lineup = (l) => `<ol>${l.lineup.map(x => `<li class="${x.waiver ? 'waiver' : ''}">
      <span class="slot">${esc(slotLabel(x.slot))}</span>
      <span class="nm">${esc(x.name)}${x.team && !x.waiver ? `<span class="tag">${esc(x.pos)} ${esc(x.team)}</span>` : ''}${status(x)}</span>
      ${ptsCell(x)}</li>`).join('')}
      <li class="bench-h" style="display:block;border:0">Bench</li>
      ${l.bench.filter(x => x.pts > 0 || x.bye || x.locked).slice(0, 10).map(x => `<li><span class="slot">BN</span><span class="nm muted">${esc(x.name)}${x.bye ? '<span class="tag bye">BYE</span>' : ''}${x.locked && !x.bye ? '<span class="tag" title="His game started while he was on the bench">PLAYED</span>' : ''}</span><span class="num muted">${f1(x.pts)}</span></li>`).join('')}
    </ol>`;
  const scoreBox = (l) => `<div class="score">${f1(l.total)}${l.live && l.scored > 0 ? `<small>${f1(l.scored)} scored</small>` : ''}</div>`;
  return `<div class="card matchup ${g.a.rid === myRid() || g.b.rid === myRid() ? 'mine' : ''}">
    <div class="row side-a ${p >= 0.5 ? 'winner' : ''}">${teamChip(g.a.rid)}${scoreBox(la)}</div>
    <div class="row side-b ${p < 0.5 ? 'winner' : ''}">${teamChip(g.b.rid)}${scoreBox(lb)}</div>
    <div class="probbar"><div class="a" style="width:${p * 100}%"></div><div class="b" style="width:${(1 - p) * 100}%"></div></div>
    <div class="problabels"><span class="a">${pct(p)} win chance</span><span class="b">${pct(1 - p)}</span></div>
    ${alerts.join('')}
    <details><summary>${la.live ? 'Lineups (live)' : 'Projected lineups'}</summary><div class="lineups">${lineup(la)}${lineup(lb)}</div></details>
  </div>`;
}

const slotLabel = (s) => SLOT_LABEL[s] || s;

// ---------- Power rankings ----------
function viewPower() {
  const prevRank = Object.fromEntries(ctx.prevPower.map(r => [r.rid, r.rank]));
  const mine = myRid();
  if (!ctx.power.length) {
    $app.innerHTML = '<p class="muted">Power rankings start after week 1 is scored.</p>';
    return;
  }
  const w = POWER_WEIGHTS;
  $app.innerHTML = `
    <div class="section-head"><div>
      <h2>Week ${M.lastScored} power rankings</h2>
      <p>Rating blends all-play record (${w.allPlay * 100}%: your record if you played everyone every week),
      season scoring (${w.avgPts * 100}%), last 3 weeks (${w.recent * 100}%), and rest-of-season projected lineup strength (${w.outlook * 100}%).</p>
    </div></div>
    <div class="power">${ctx.power.map(r => {
      const prev = prevRank[r.rid];
      const d = prev ? prev - r.rank : 0;
      const move = !prev ? '' : d > 0 ? `<div class="move up">▲ ${d}</div>` : d < 0 ? `<div class="move down">▼ ${-d}</div>` : '<div class="move same">–</div>';
      return `<div class="card power-row ${r.rid === mine ? 'mine' : ''}">
        <div><div class="rank-num">${r.rank}</div>${move}</div>
        <div style="min-width:0">
          ${teamChip(r.rid)}
          <p class="blurb">${esc(blurb(M, r, ctx.power))}</p>
          <div class="stats">
            <span>Record <b>${r.record}</b></span>
            <span>All-play <b>${Math.round(r.apW)}-${Math.round(r.apL)}</b></span>
            <span>Avg <b>${f1(r.avgPts)}</b></span>
            <span>Last 3 <b>${f1(r.recent)}</b></span>
            <span>ROS proj <b>${f1(r.outlook)}</b>/wk</span>
            ${r.streak ? `<span>Streak <b>${r.streak}</b></span>` : ''}
            ${awardBadges(r.rid)}
          </div>
        </div>
        <div class="rating">${r.rating}<small>rating</small></div>
      </div>`;
    }).join('')}</div>
    ${shiftSection()}`;
  wireShiftSection();
}

// ---------- How the league has shifted (bump chart) ----------
let shiftMode = 'power'; // 'power' | 'standings'

function shiftSection() {
  const H = ctx.history;
  if (H.weeks.length < 2) return '';
  const ranks = H[shiftMode];
  const last = H.weeks[H.weeks.length - 1];
  const order = [...M.teams].sort((a, b) => ranks[last][a.rid] - ranks[last][b.rid]);
  return `
    <div class="board-head">
      <h3 class="sub-h">How the league has shifted</h3>
      <div class="seg" id="shift-seg">
        <button data-mode="power" class="${shiftMode === 'power' ? 'active' : ''}">Power rank</button>
        <button data-mode="standings" class="${shiftMode === 'standings' ? 'active' : ''}">Standings</button>
      </div>
    </div>
    <p class="explain">${shiftMode === 'power'
      ? `Power rank after each week. Earlier weeks are ranked on performance only (all-play, scoring, last 3 weeks), since only today's projections exist; week ${last} also includes rest-of-season projections.`
      : 'Standings place after each week: record first, then points for.'}
      Hover to see the whole league for any week. Your team (set with “Highlight my team”) stays highlighted.</p>
    <div class="card chart-card">
      <div id="bump" class="bump"></div>
      <div id="bump-tip" class="bump-tip" hidden></div>
    </div>
    <details class="table-view"><summary>Show as a table</summary>
      <div class="table-wrap" style="margin-top:10px"><table>
        <thead><tr><th>Team</th>${H.weeks.map(w => `<th>Wk ${w}</th>`).join('')}</tr></thead>
        <tbody>${order.map(t => `<tr class="${t.rid === myRid() ? 'mine' : ''}"><td>${teamChip(t.rid, false)}</td>
          ${H.weeks.map(w => `<td class="num">${ranks[w][t.rid]}</td>`).join('')}</tr>`).join('')}</tbody>
      </table></div>
    </details>`;
}

function wireShiftSection() {
  const seg = document.getElementById('shift-seg');
  if (!seg) return;
  seg.querySelectorAll('button').forEach(b => b.onclick = () => { shiftMode = b.dataset.mode; viewPower(); });
  drawBump();
}

window.addEventListener('resize', () => { if (document.getElementById('bump')) drawBump(); });

function drawBump() {
  const host = document.getElementById('bump');
  const tip = document.getElementById('bump-tip');
  if (!host) return;
  const H = ctx.history, ranks = H[shiftMode], weeks = H.weeks, N = M.teams.length;
  const W = host.clientWidth;
  const narrow = W < 520;
  const labelW = Math.min(180, Math.round(W * (narrow ? 0.36 : 0.26)));
  const padL = 28, padR = 10, padT = 14, padB = 30, rowH = narrow ? 26 : 32;
  const plotW = W - padL - labelW - padR;
  const height = padT + rowH * (N - 1) + padB;
  const x = (i) => padL + (weeks.length === 1 ? plotW / 2 : (i * plotW) / (weeks.length - 1));
  const y = (r) => padT + (r - 1) * rowH;
  const mine = myRid();
  const maxChars = Math.floor((labelW - 12) / 7);
  const clip = (s) => s.length > maxChars ? s.slice(0, maxChars - 1) + '…' : s;
  const ns = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs, parent) => {
    const e = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    parent.appendChild(e);
    return e;
  };

  host.textContent = '';
  const svg = el('svg', { width: W, height, viewBox: `0 0 ${W} ${height}`, role: 'img',
    'aria-label': `${shiftMode === 'power' ? 'Power rank' : 'Standings place'} by week for each team` }, host);
  // Recessive grid + axes.
  const grid = el('g', { class: 'bump-grid' }, svg);
  for (let r = 1; r <= N; r++) {
    el('line', { x1: padL, x2: padL + plotW, y1: y(r), y2: y(r) }, grid);
    el('text', { x: padL - 10, y: y(r) + 4, 'text-anchor': 'end', class: 'bump-axis' }, grid).textContent = r;
  }
  const every = Math.ceil(weeks.length / Math.max(1, Math.floor(plotW / 44)));
  weeks.forEach((w, i) => {
    if (i % every && i !== weeks.length - 1) return;
    el('text', { x: x(i), y: height - 8, 'text-anchor': 'middle', class: 'bump-axis' }, grid).textContent = `Wk ${w}`;
  });
  const cross = el('line', { x1: 0, x2: 0, y1: padT - 8, y2: y(N) + 8, class: 'bump-cross', visibility: 'hidden' }, svg);

  // One line per team; emphasized teams are drawn last so they sit on top.
  const lines = el('g', {}, svg);
  const nodes = {};
  const teams = [...M.teams].sort((a, b) => (a.rid === mine) - (b.rid === mine));
  for (const t of teams) {
    const g = el('g', { class: `bump-team${t.rid === mine ? ' mine' : ''}`, 'data-rid': t.rid }, lines);
    el('path', { d: weeks.map((w, i) => `${i ? 'L' : 'M'}${x(i)},${y(ranks[w][t.rid])}`).join(' '), class: 'bump-line' }, g);
    weeks.forEach((w, i) => el('circle', { cx: x(i), cy: y(ranks[w][t.rid]), r: 4, class: 'bump-dot' }, g));
    const lastRank = ranks[weeks[weeks.length - 1]][t.rid];
    el('text', { x: x(weeks.length - 1) + 10, y: y(lastRank) + 4, class: 'bump-label' }, g).textContent = clip(t.name);
    nodes[t.rid] = g;
  }

  const setFocus = (rid) => {
    svg.classList.toggle('has-focus', rid != null);
    for (const [r, g] of Object.entries(nodes)) {
      g.classList.toggle('focus', +r === rid);
      if (+r === rid) lines.appendChild(g); // bring to front
    }
  };

  // Pointer layer: snap to the nearest week (crosshair) and the team at the nearest rank.
  const hit = el('rect', { x: 0, y: 0, width: W, height, fill: 'transparent' }, svg);
  const show = (evt) => {
    const box = svg.getBoundingClientRect();
    const px = evt.clientX - box.left, py = evt.clientY - box.top;
    const i = Math.max(0, Math.min(weeks.length - 1, Math.round(((px - padL) / plotW) * (weeks.length - 1))));
    const rank = Math.max(1, Math.min(N, Math.round((py - padT) / rowH) + 1));
    const w = weeks[i];
    const atRank = M.teams.find(t => ranks[w][t.rid] === rank);
    setFocus(atRank?.rid ?? null);
    cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');

    // Tooltip: every team at this week, value first, with movement from the week before.
    tip.textContent = '';
    const head = document.createElement('div'); head.className = 'bump-tip-head';
    head.textContent = `Week ${w} · ${shiftMode === 'power' ? 'power rank' : 'standings'}`;
    tip.appendChild(head);
    const prev = i > 0 ? ranks[weeks[i - 1]] : null;
    for (const t of [...M.teams].sort((a, b) => ranks[w][a.rid] - ranks[w][b.rid])) {
      const row = document.createElement('div');
      row.className = `bump-tip-row${t.rid === atRank?.rid ? ' focus' : ''}${t.rid === mine ? ' mine' : ''}`;
      const r = document.createElement('b'); r.textContent = ranks[w][t.rid];
      const nm = document.createElement('span'); nm.textContent = t.name;
      const mv = document.createElement('span'); mv.className = 'mv';
      const d = prev ? prev[t.rid] - ranks[w][t.rid] : 0;
      mv.textContent = !prev ? '' : d > 0 ? `▲${d}` : d < 0 ? `▼${-d}` : '–';
      mv.classList.add(d > 0 ? 'up' : d < 0 ? 'down' : 'same');
      row.append(r, nm, mv);
      tip.appendChild(row);
    }
    tip.hidden = false;
    // On phones the readout docks under the chart instead of covering it.
    tip.classList.toggle('docked', narrow);
    if (narrow) return;
    const card = host.parentElement.getBoundingClientRect();
    const tx = evt.clientX - card.left, tw = tip.offsetWidth;
    tip.style.left = `${tx + 16 + tw > card.width ? Math.max(8, tx - tw - 16) : tx + 16}px`;
    tip.style.top = `${Math.max(8, Math.min(card.height - tip.offsetHeight - 8, evt.clientY - card.top - tip.offsetHeight / 2))}px`;
  };
  hit.addEventListener('pointermove', show);
  hit.addEventListener('pointerdown', show);
  hit.addEventListener('pointerleave', () => { if (narrow) return; tip.hidden = true; cross.setAttribute('visibility', 'hidden'); setFocus(null); });
}

// ---------- Trades ----------
function viewTrades() {
  const dynasty = M.league.settings.type === 2;
  const mine = myRid();
  $app.innerHTML = `
    <div class="section-head"><div>
      <h2>Trade grades</h2>
      <p>Hindsight grades: what each side has actually gotten (points above a waiver-level replacement, counted only in weeks the player
      was started and actually played) plus what they're projected to get the rest of the regular season if the player is still on the roster.
      ${dynasty ? '<b>Dynasty note:</b> this only grades value for this season, not long-term value.' : ''}</p>
    </div></div>
    <div class="power">${ctx.trades.length ? ctx.trades.map(tr => `
      <div class="card ${tr.sides.some(s => s.rid === mine) ? 'mine' : ''}">
        <div class="section-head" style="margin:0">
          <div class="muted">Week ${tr.week} · ${new Date(tr.created).toLocaleDateString()}</div>
          <div class="verdict">${tr.winner ? `Winner: ${esc(M.teamById[tr.winner]?.name)}` : 'Fair deal so far'}</div>
        </div>
        <div class="trade-sides">${tr.sides.map(s => `
          <div class="side">
            <div class="side-head">${teamChip(s.rid)}<div class="grade g-${s.grade[0]}">${s.grade}</div></div>
            <div class="muted" style="font-size:12px;margin-bottom:4px">Received ${f1(s.received)} · gave up ${f1(s.given)}</div>
            ${s.assets.map(a => `<div class="asset">
              <div class="nm">${esc(a.name)} ${a.pos ? `<span class="tag">${esc(a.pos)} ${esc(a.team || '')}</span>` : ''}</div>
              <div class="det">${a.kind === 'player'
                ? `${a.starts} start${a.starts === 1 ? '' : 's'}${a.dnp ? ` (+${a.dnp} where he didn't play, not counted)` : ''}, ${f1(a.rawPts)} pts (${a.realized >= 0 ? '+' : ''}${f1(a.realized)} vs repl.) · ROS ${a.stillHere ? `+${f1(a.future)}` : 'n/a (no longer on roster)'}`
                : esc(a.note || 'Estimated value')}</div>
            </div>`).join('') || '<div class="asset muted">Nothing</div>'}
          </div>`).join('')}</div>
        ${tradeMath(tr)}
      </div>`).join('') : '<p class="muted">No trades yet this season. Somebody make a move!</p>'}</div>`;
}

const GRADE_SCALE = 'A+ ≥ .70 · A ≥ .64 · A- ≥ .59 · B+ ≥ .555 · B ≥ .52 · B- ≥ .49 · C+ ≥ .46 · C ≥ .43 · C- ≥ .40 · D+ ≥ .36 · D ≥ .32 · F below';

// Full value breakdown for one trade: every asset in and out, and the grade formula.
function tradeMath(tr) {
  const sign = (x) => `${x >= 0 ? '+' : ''}${f1(x)}`;
  const positions = [...new Set(tr.sides.flatMap(s => s.assets.filter(a => a.kind === 'player').map(a => a.pos)))];
  const replNote = positions.map(p => `${esc(p)} ${f1(tr.replPast[p])}`).join(', ');
  const valueCell = (a) => a.value < 0 ? `<span class="muted">${f1(a.value)} → 0</span>` : `<b>${f1(a.value)}</b>`;
  const assetRow = (a, extra = '') => a.kind === 'player'
    ? `<tr><td class="l">${esc(a.name)} <span class="tag">${esc(a.pos)}</span>${extra}</td>
        <td>${a.starts}${a.dnp ? `<span class="muted" title="Started but didn't play (inactive, injured or bye). Not counted."> +${a.dnp} DNP</span>` : ''}</td><td>${f1(a.rawPts)}</td><td>−${f1(a.starts * (tr.replPast[a.pos] ?? 0))}</td>
        <td>${sign(a.realized)}</td><td>${a.stillHere ? sign(a.future) : '<span class="muted" title="No longer on this roster">gone</span>'}</td>
        <td>${valueCell(a)}</td></tr>`
    : `<tr><td class="l">${esc(a.name)}${extra}</td><td colspan="5" class="l muted">${a.kind === 'pick' ? 'Fixed value by round' : 'Fixed value per FAAB $'}</td><td>${valueCell(a)}</td></tr>`;
  const head = (label) => `<thead><tr><th class="l">${label}</th><th>Starts</th><th>Pts</th><th>Repl.</th><th>So far</th><th>ROS</th><th>Value</th></tr></thead>`;

  return `<details class="math"><summary>Show the math</summary>
    <p class="explain">For each player: <b>So far</b> = points scored in weeks his new team started him, minus what a waiver-level
    player would have scored in those starts (per start: ${replNote}). Starts where he didn't play (inactive, injured or bye)
    aren't counted, since that's a lineup decision, not the player's value. <b>ROS</b> = projected points above the top-3 free agents at his position
    for each remaining week (a week can't go below 0), counted only if he's still on the roster. Negative totals count as 0.
    Grade = (received + ${tr.sides[0].pad}) ÷ (received + gave up + ${2 * tr.sides[0].pad}).</p>
    ${tr.sides.map(s => `
      <div class="math-side">
        <div class="math-team">${esc(M.teamById[s.rid]?.name)} <span class="grade-sm g-${s.grade[0]}">${s.grade}</span></div>
        <div class="table-wrap"><table class="math-table">
          ${head('Received')}
          <tbody>${s.assets.map(a => assetRow(a)).join('') || '<tr><td class="l muted" colspan="7">Nothing</td></tr>'}
            <tr class="total"><td class="l" colspan="6">Total received</td><td><b>${f1(s.received)}</b></td></tr></tbody>
        </table></div>
        <div class="table-wrap"><table class="math-table">
          ${head('Gave up')}
          <tbody>${s.sent.map(a => assetRow(a, ` <span class="muted">→ ${esc(M.teamById[a.to]?.name)}</span>`)).join('') || '<tr><td class="l muted" colspan="7">Nothing</td></tr>'}
            <tr class="total"><td class="l" colspan="6">Total gave up</td><td><b>${f1(s.given)}</b></td></tr></tbody>
        </table></div>
        <p class="formula">(${f1(s.received)} + ${s.pad}) ÷ (${f1(s.received)} + ${f1(s.given)} + ${2 * s.pad}) = <b>${s.share.toFixed(3)}</b> → <b>${s.grade}</b></p>
      </div>`).join('')}
    <p class="explain">Grade scale: ${GRADE_SCALE}. The value of what a team gave up is measured by what its new team actually got from it.</p>
  </details>`;
}

// ---------- Top Jerry & Shower King ----------
function awardBadges(rid) {
  const t = ctx.awardTotals.find(x => x.rid === rid);
  if (!t) return '';
  return [
    t.jerry ? `<span title="Top Jerry weeks: ${t.jerryWeeks.join(', ')}">🧀 Top Jerry <b>×${t.jerry}</b></span>` : '',
    t.shower ? `<span title="Shower King weeks: ${t.showerWeeks.join(', ')}">🚿 Shower King <b>×${t.shower}</b></span>` : '',
  ].join('');
}

function viewAwards() {
  const names = (rids) => rids.map(r => esc(M.teamById[r]?.name)).join(' & ');
  const last = ctx.awards[ctx.awards.length - 1];
  const mine = myRid();
  const money = (x) => `$${Number.isInteger(x) ? x : x.toFixed(2)}`;
  const totals = [...ctx.awardTotals].sort((a, b) => (b.cash - a.cash) || (a.shower - b.shower));
  const odds = ctx.awardOdds;
  const oddsList = (key, label) => [...odds].sort((a, b) => b[key] - a[key]).slice(0, 5).map(o => `
    <li class="${o.rid === mine ? 'mine' : ''}">${teamChip(o.rid, false)}
      <span class="muted num">${f1(o.proj)} proj</span><b class="num">${pct(o[key])}</b></li>`).join('');

  $app.innerHTML = `
    <div class="section-head"><div>
      <h2>Top Jerry &amp; Shower King</h2>
      <p>Each week, the highest score is <b>Top Jerry</b> and wins $${TOP_JERRY_PRIZE}.
      The lowest score is the <b>Shower King</b>, who showers in the office bathroom.</p>
    </div></div>

    ${last ? `<div class="award-heroes">
      <div class="card award-hero jerry">
        <div class="award-emoji">🧀</div>
        <div class="award-label">Reigning Top Jerry · Week ${last.week}</div>
        <div class="award-name">${names(last.jerry)}</div>
        <div class="muted">${f1(last.hi)} pts · won by ${f1(last.jerryMargin)} · +${money(TOP_JERRY_PRIZE / last.jerry.length)}</div>
      </div>
      <div class="card award-hero shower">
        <div class="award-emoji">🚿</div>
        <div class="award-label">Reigning Shower King · Week ${last.week}</div>
        <div class="award-name">${names(last.shower)}</div>
        <div class="muted">${f1(last.lo)} pts · ${f1(last.showerMargin)} pts from safety · bring a towel</div>
      </div>
    </div>` : ''}

    ${odds.length ? `<h3 class="sub-h">Week ${ctx.awardWeek} odds</h3>
    <div class="award-heroes">
      <div class="card"><div class="award-label">🧀 Most likely Top Jerry</div><ol class="odds-list">${oddsList('jerryPct')}</ol></div>
      <div class="card"><div class="award-label">🚿 Most likely Shower King</div><ol class="odds-list">${oddsList('showerPct')}</ol></div>
    </div>
    <p class="explain">From 20,000 simulations of week ${ctx.awardWeek} using projected lineups (byes and waiver fill-ins included).</p>` : ''}

    <h3 class="sub-h">Season leaderboard</h3>
    <div class="table-wrap"><table>
      <thead><tr><th>Team</th><th>🧀 Top Jerry</th><th>Winnings</th><th>🚿 Shower King</th><th class="l hide-sm">Weeks</th></tr></thead>
      <tbody>${totals.map(t => `<tr class="${t.rid === mine ? 'mine' : ''}">
        <td>${teamChip(t.rid)}</td>
        <td class="num">${t.jerry || '<span class="muted">0</span>'}</td>
        <td class="num"><b>${t.cash ? money(t.cash) : '<span class="muted">$0</span>'}</b></td>
        <td class="num">${t.shower ? `${t.shower}` : '<span class="muted">0</span>'}</td>
        <td class="l hide-sm muted">${[...t.jerryWeeks.map(w => `🧀${w}`), ...t.showerWeeks.map(w => `🚿${w}`)].join(' ')}</td>
      </tr>`).join('')}</tbody>
    </table></div>

    <h3 class="sub-h">Week by week</h3>
    <div class="table-wrap"><table>
      <thead><tr><th>Week</th><th class="l">🧀 Top Jerry</th><th>Pts</th><th class="hide-sm">Margin</th><th class="l">🚿 Shower King</th><th>Pts</th><th class="hide-sm">Margin</th></tr></thead>
      <tbody>${[...ctx.awards].reverse().map(a => `<tr>
        <td>Wk ${a.week}</td>
        <td class="l">${names(a.jerry)}</td><td class="num">${f1(a.hi)}</td><td class="num hide-sm muted">+${f1(a.jerryMargin)}</td>
        <td class="l">${names(a.shower)}</td><td class="num">${f1(a.lo)}</td><td class="num hide-sm muted">−${f1(a.showerMargin)}</td>
      </tr>`).join('') || '<tr><td colspan="7" class="l muted">No weeks scored yet.</td></tr>'}</tbody>
    </table></div>`;
}

// ---------- Draft ----------
function viewDraft() {
  // The draft data is only fetched the first time someone opens this tab.
  if (!ctx.draftState) {
    ctx.draftState = 'loading';
    loadDraft(M)
      .then(raw => { ctx.draft = raw ? gradeDraft(M, ctx.projections, raw) : null; ctx.draftState = 'ready'; })
      .catch(err => { ctx.draftState = 'error'; ctx.draftError = err.message; })
      .finally(() => { if (location.hash === '#draft') viewDraft(); });
  }
  if (ctx.draftState === 'loading') {
    $app.innerHTML = '<div class="loading"><div class="spinner"></div>Pulling the draft and season stats…</div>';
    return;
  }
  if (ctx.draftState === 'error') {
    $app.innerHTML = `<p class="error">Couldn't load the draft: ${esc(ctx.draftError)}</p>`;
    return;
  }
  const d = ctx.draft;
  if (!d) {
    $app.innerHTML = '<p class="muted">No draft found for this league.</p>';
    return;
  }
  const mine = myRid();
  const gradeChip = (g, ratio) => `<span class="grade-sm g-${g[0]}">${g}</span> <span class="muted num">${ratio.toFixed(2)}</span>`;
  const pickLabel = (r) => `${r.round}.${String(((r.pickNo - 1) % d.slots.length) + 1).padStart(2, '0')}`;
  const shortName = (r) => r.pos === 'DEF' ? r.name : r.name.replace(/^(\S)\S*\s+/, '$1. ');
  const playerRef = (r) => `<b>${esc(shortName(r))}</b> <span class="muted">(${pickLabel(r)})</span>`;
  const teams = [...d.teams].sort((a, b) => b.nowRatio - a.nowRatio);

  const cell = (r) => {
    if (!r) return '<td></td>';
    const rank = draftMode === 'day' ? r.marketRank : r.redraftRank;
    const spots = r.pickNo - rank; // positive = he was worth an earlier pick
    const tint = Math.min(45, Math.round(Math.abs(spots) / d.rows.length * 220));
    const color = spots >= 0 ? 'var(--good)' : 'var(--bad)';
    const tip = `Pick ${r.pickNo} · ADP rank ${r.marketRank} · re-draft rank ${r.redraftRank}`;
    return `<td class="dcell pos-${esc(r.pos)} ${r.rid === mine ? 'mine-cell' : ''}" title="${esc(tip)}"
      style="background: color-mix(in srgb, ${color} ${tint}%, var(--card))">
      <div class="dname">${esc(shortName(r))}</div>
      <div class="dsub"><span>${esc(r.pos)} ${esc(r.team)}</span><span class="dspots">${spots > 0 ? '+' : ''}${spots}</span></div>
    </td>`;
  };
  const byRoundSlot = Object.fromEntries(d.rows.map(r => [`${r.round}-${r.slot}`, r]));

  $app.innerHTML = `
    <div class="section-head"><div>
      <h2>${esc(d.draft.season)} Draft</h2>
      <p>Two grades per team. <b>Draft day</b> compares each pick to where the market valued the player (Sleeper's consensus ADP).
      <b>Hindsight</b> compares each pick to where he'd go in a re-draft today, based on points so far plus rest-of-season projections.
      The number next to each grade is value returned per value spent: 1.00 means a team drafted exactly to slot.</p>
    </div></div>

    <div class="table-wrap"><table>
      <thead><tr><th>Team</th><th>Draft day</th><th>Hindsight</th><th class="l hide-sm">Best pick</th><th class="l hide-sm">Biggest bust</th></tr></thead>
      <tbody>${teams.map(t => `<tr class="${t.rid === mine ? 'mine' : ''}">
        <td>${teamChip(t.rid)}</td>
        <td class="num">${gradeChip(t.dayGrade, t.dayRatio)}</td>
        <td class="num">${gradeChip(t.nowGrade, t.nowRatio)}</td>
        <td class="l hide-sm">${playerRef(t.hit)} <span class="muted">→ re-draft #${t.hit.redraftRank}</span></td>
        <td class="l hide-sm">${playerRef(t.bust)} <span class="muted">→ re-draft #${t.bust.redraftRank}</span></td>
      </tr>`).join('')}</tbody>
    </table></div>

    <div class="board-head">
      <h3 class="sub-h">Draft board</h3>
      <div class="seg">
        <button data-mode="now" class="${draftMode === 'now' ? 'active' : ''}">Hindsight</button>
        <button data-mode="day" class="${draftMode === 'day' ? 'active' : ''}">Draft day</button>
      </div>
    </div>
    <p class="explain">Green = worth an earlier pick than he went, red = went too early. The number is how many spots
      ${draftMode === 'day' ? 'earlier (+) or later (−) his ADP said he should go' : 'earlier (+) or later (−) he\'d go in a re-draft today'}.</p>
    <div class="table-wrap board-wrap"><table class="board">
      <thead><tr><th>Rd</th>${d.slots.map(s => `<th class="l">${teamChip(d.slotTeam[s], false)}</th>`).join('')}</tr></thead>
      <tbody>${Array.from({ length: d.rounds }, (_, i) => i + 1).map(rd => `<tr>
        <td class="rd">${rd}</td>${d.slots.map(s => cell(byRoundSlot[`${rd}-${s}`])).join('')}
      </tr>`).join('')}</tbody>
    </table></div>

    <h3 class="sub-h">Show the math</h3>
    <p class="explain">Each pick spends the value of its slot and returns the value of the slot where the player ranks.
      Slot values fall smoothly from 100 (pick 1) to about 5 (last pick), so early picks matter most.
      Draft day rank = the player's ADP ranked among everyone drafted here.
      Re-draft rank = points so far above a waiver-level player (${Object.entries(d.replPast).map(([p, v]) => `${esc(p)} ${f1(v)}`).join(', ')} per week × ${d.weeksPlayed} weeks),
      plus projected points above the top-3 free agents for the rest of the season.
      Grade = value returned ÷ value spent. Scale: ${DRAFT_SCALE.map(([c, g]) => `${g} ≥ ${c.toFixed(2)}`).join(' · ')}.</p>
    <div class="power">${teams.map(t => `
      <details class="card math-card ${t.rid === mine ? 'mine' : ''}">
        <summary>${teamChip(t.rid, false)}<span class="math-grades">Draft day ${gradeChip(t.dayGrade, t.dayRatio)} · Hindsight ${gradeChip(t.nowGrade, t.nowRatio)}</span></summary>
        <div class="table-wrap" style="margin-top:12px"><table class="draft-math">
          <thead><tr><th class="l">Pick</th><th class="l">Player</th><th>ADP</th><th>ADP rank</th><th>Pts</th><th>So far</th><th>ROS</th>
            <th>Re-draft rank</th><th>Spent</th><th>Day value</th><th>Now value</th></tr></thead>
          <tbody>${t.picks.map(r => `<tr>
            <td class="l">${pickLabel(r)}</td>
            <td class="l">${esc(r.name)} <span class="tag">${esc(r.pos)}</span></td>
            <td>${r.adp >= 999 ? '—' : f1(r.adp)}</td><td>${r.marketRank}</td>
            <td>${f1(r.pts)}</td><td>${r.soFar >= 0 ? '+' : ''}${f1(r.soFar)}</td><td>+${f1(r.ros)}</td><td>${r.redraftRank}</td>
            <td>${f1(r.cost)}</td><td class="${r.daySurplus >= 0 ? 'up' : 'down'}">${f1(r.dayValue)}</td><td class="${r.nowSurplus >= 0 ? 'up' : 'down'}">${f1(r.nowSlotValue)}</td>
          </tr>`).join('')}
          <tr class="total"><td class="l" colspan="8">Totals</td><td><b>${f1(t.cost)}</b></td><td><b>${f1(t.day)}</b></td><td><b>${f1(t.now)}</b></td></tr></tbody>
        </table></div>
        <p class="formula">Draft day: ${f1(t.day)} ÷ ${f1(t.cost)} = <b>${t.dayRatio.toFixed(3)}</b> → <b>${t.dayGrade}</b>
          &nbsp;·&nbsp; Hindsight: ${f1(t.now)} ÷ ${f1(t.cost)} = <b>${t.nowRatio.toFixed(3)}</b> → <b>${t.nowGrade}</b></p>
      </details>`).join('')}</div>`;

  $app.querySelectorAll('.seg button').forEach(b => b.onclick = () => { draftMode = b.dataset.mode; viewDraft(); });
}

// ---------- Playoffs ----------
function viewPlayoffs() {
  // Heavier simulation, so it only runs the first time someone opens this tab.
  if (!ctx.playoff) {
    $app.innerHTML = '<div class="loading"><div class="spinner"></div>Running every playoff scenario…</div>';
    setTimeout(() => {
      ctx.playoff = playoffScenarios(M, ctx.projections, ctx.sd);
      ctx.clinch = clinchScenarios(ctx.playoff);
      if (location.hash === '#playoffs') viewPlayoffs();
    }, 30);
    return;
  }
  const sc = ctx.playoff;
  if (!playoffPicks || playoffPicks.length !== sc.G) playoffPicks = sc.games.map(() => null);
  const res = applyPicks(sc, playoffPicks);
  const mine = myRid();
  const done = !sc.G;
  const lastWeek = M.futureWeeks.length === 1;
  const record = (t) => `${t.wins}-${t.losses}${t.ties ? `-${t.ties}` : ''}`;

  const gameRow = (g, gi) => {
    const pick = playoffPicks[gi];
    const final = g.final;
    const side = (k) => {
      const rid = g[k], p = k === 'a' ? g.pA : 1 - g.pA;
      return `<button class="pm-team ${pick === k ? 'active' : ''} ${final && p > 0.5 ? 'won' : ''}" data-g="${gi}" data-k="${k}" ${final ? 'disabled' : ''}>
        ${teamChip(rid, false)}<span class="pm-odds">${final ? (p > 0.5 ? 'WON' : 'LOST') : `${pct(p)} · ${f1(k === 'a' ? g.projA : g.projB)}`}</span></button>`;
    };
    return `<div class="pm-game ${g.a === mine || g.b === mine ? 'mine' : ''}">
      ${side('a')}
      <button class="pm-sim ${!pick ? 'active' : ''}" data-g="${gi}" data-k="" ${final ? 'disabled' : ''} title="Let the simulation decide">${final ? 'FINAL' : 'sim'}</button>
      ${side('b')}</div>`;
  };

  const rows = [...res.teams].sort((a, b) => a.avgSeed - b.avgSeed || b.playoffPct - a.playoffPct);
  const seeds = likelySeeds(sc, res);
  const seedOf = Object.fromEntries(seeds.map(s => [s.seed, s]));
  const seedChip = (n) => {
    const s = seedOf[n];
    return s ? `<div class="br-team ${s.rid === mine ? 'mine' : ''}"><span class="br-seed">${n}</span>${teamChip(s.rid, false)}${s.p < 0.995 ? `<span class="muted br-p">${pct(s.p)}</span>` : ''}</div>` : '';
  };
  const pairs = firstRound(sc.P, sc.byes);

  $app.innerHTML = `
    <div class="section-head"><div>
      <h2>${done ? 'Playoff field' : 'Playoff picture'}</h2>
      <p>${done ? 'The regular season is over. Here is the final seeding.'
        : `${lastWeek ? `Week ${sc.week} is the last week of the regular season.` : `${M.futureWeeks.length} weeks left in the regular season.`}
        Top ${sc.P} make the playoffs${sc.byes ? `, and the top ${sc.byes} get a first-round bye` : ''}. Ties in the standings are broken by points for.
        Pick winners below to see how the playoff picture changes. Games you leave on <b>sim</b> are played out ${sc.N.toLocaleString()} times using projected lineups${M.liveWeek ? ' and live scores' : ''}.`}</p>
    </div></div>

    ${done ? '' : `<div class="card pm">
      <div class="pm-head"><h3>Playoff machine · Week ${sc.week}</h3>
        <div class="pm-actions"><span class="muted">${playoffPicks.some(Boolean) ? `This scenario: ${res.runs ? pct(res.chance) : '0%'} likely` : 'Pick winners, or leave them to the sim'}</span>
        <button id="pm-reset" ${playoffPicks.some(Boolean) ? '' : 'disabled'}>Reset</button></div></div>
      <div class="pm-games">${sc.games.map(gameRow).join('')}</div>
      <p class="explain">Each button shows that team's chance to win and its projected score.</p>
    </div>`}

    ${res.runs ? `
    <div class="table-wrap" style="margin-top:16px"><table>
      <thead><tr><th>Team</th><th>Record</th><th class="hide-sm">PF</th>${done ? '' : '<th>Proj. wins</th><th class="hide-sm">Proj. PF</th>'}
        <th>Playoffs</th>${sc.byes ? '<th>Bye</th>' : ''}<th>#1 seed</th><th class="hide-sm">Seed odds</th></tr></thead>
      <tbody>${rows.map((r, i) => {
        const t = M.teamById[r.rid];
        return `<tr class="${i === sc.P ? 'cutline' : ''} ${r.rid === mine ? 'mine' : ''}">
          <td>${teamChip(r.rid)}</td><td class="num">${record(t)}</td><td class="num hide-sm">${f1(t.pf)}</td>
          ${done ? '' : `<td class="num"><b>${f1(r.projWins)}</b></td><td class="num hide-sm">${f1(r.projPF)}</td>`}
          <td class="num pct" style="${heat(r.playoffPct)}">${pct(r.playoffPct)}</td>
          ${sc.byes ? `<td class="num" style="${heat(r.byePct)}">${pct(r.byePct)}</td>` : ''}
          <td class="num" style="${heat(r.topPct)}">${pct(r.topPct)}</td>
          <td class="hide-sm"><div class="seedbar">${r.dist.map((p, k) => `<span title="#${k + 1}: ${pct(p)}" style="opacity:${Math.max(0.06, Math.min(1, p * 2.5)).toFixed(2)}"></span>`).join('')}</div></td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>

    <h3 class="sub-h">${done ? 'Bracket' : 'Most likely bracket'}</h3>
    <div class="bracket">
      ${sc.byes ? `<div class="card br-col"><div class="award-label">First-round bye</div>${range(1, sc.byes).map(seedChip).join('')}</div>` : ''}
      ${pairs.map(([x, y]) => `<div class="card br-col"><div class="award-label">${x} vs ${y}</div>${seedChip(x)}${seedChip(y)}</div>`).join('')}
    </div>
    ${done ? '' : '<p class="explain">Each seed goes to the team most likely to hold it in this scenario (percent = chance they land exactly there).</p>'}
    ` : '<p class="alert" style="margin-top:16px">That combination of results never came up in the simulations. Try different picks.</p>'}

    ${done ? '' : `<h3 class="sub-h">Clinching scenarios</h3>
    <p class="explain" style="margin-top:-6px">Based on who wins this week's games${lastWeek ? '' : ' (with later weeks simulated)'}. “In” means at least 99.5% sure once those results are in;
      anything else comes down to points for. Click a scenario to load it into the playoff machine.</p>
    <div class="grid clinch">${clinchCards()}</div>`}`;

  $app.querySelectorAll('.pm-team, .pm-sim').forEach(b => b.onclick = () => {
    const gi = +b.dataset.g, k = b.dataset.k || null;
    playoffPicks[gi] = playoffPicks[gi] === k ? null : k;
    viewPlayoffs();
  });
  document.getElementById('pm-reset')?.addEventListener('click', () => { playoffPicks = sc.games.map(() => null); viewPlayoffs(); });
  $app.querySelectorAll('[data-picks]').forEach(b => b.onclick = () => {
    playoffPicks = JSON.parse(b.dataset.picks);
    viewPlayoffs();
    document.querySelector('.pm')?.scrollIntoView({ behavior: 'smooth' });
  });
}

function clinchCards() {
  const sc = ctx.playoff, mine = myRid();
  const order = [...ctx.sim].sort((a, b) => a.avgSeed - b.avgSeed).map(r => r.rid);
  const byRid = Object.fromEntries(ctx.clinch.map(c => [c.rid, c]));
  const name = (rid) => esc(M.teamById[rid].name);
  const condText = (c) => c.own ? (c.ownWin ? 'they win' : 'they lose') : `<b>${name(c.winner)}</b> beats ${name(c.loser)}`;
  const picksFor = (conds) => JSON.stringify(sc.games.map((g, gi) => { const c = conds.find(x => x.gi === gi); return c ? (c.winner === g.a ? 'a' : 'b') : null; }));
  const line = (cls, mark, conds) => `<li><button class="sc-line ${cls}" data-picks='${picksFor(conds)}'><span class="sc-mark">${mark}</span>
    <span>${conds.map(condText).join(' <i>and</i> ')}</span></button></li>`;
  const LABEL = { playoffs: ['Makes the playoffs', 'Eliminated'], bye: ['Gets a bye', 'No bye'], top: ['Gets the #1 seed', 'Not the #1 seed'] };
  const TITLE = { playoffs: 'Playoff spot', bye: 'First-round bye', top: '#1 seed' };

  return order.map(rid => {
    const g = byRid[rid].goals;
    const pill = g.top?.state === 'clinched' ? ['good', 'Clinched the #1 seed']
      : g.bye?.state === 'clinched' ? ['good', 'Clinched a bye']
      : g.playoffs?.state === 'clinched' ? ['good', 'Clinched a playoff spot']
      : g.playoffs?.state === 'eliminated' ? ['bad', 'Eliminated']
      : ['', `In the hunt · ${pct(g.playoffs.p)}`];
    const sections = ['playoffs', 'bye', 'top'].filter(k => g[k]?.state === 'alive').map(k => {
      const x = g[k];
      return `<div class="sc-goal"><div class="award-label">${TITLE[k]} · ${pct(x.p)}</div><ul>
        ${x.inIf.map(c => line('in', '✓', c)).join('')}
        ${x.outIf.map(c => line('out', '✗', c)).join('')}
        ${x.points ? `<li class="sc-pts"><span class="sc-mark">±</span><span>${x.inIf.length || x.outIf.length ? 'Anything else' : 'Every scenario'}
          comes down to points for (${pct(x.points.p)} chance then)</span></li>` : ''}
      </ul><div class="sc-legend"><span>✓ ${LABEL[k][0]}</span><span>✗ ${LABEL[k][1]}</span></div></div>`;
    }).join('');
    return `<div class="card sc-card ${rid === mine ? 'mine' : ''}">
      <div class="sc-top">${teamChip(rid)}<span class="pill ${pill[0]}">${pill[1]}</span></div>
      ${sections || '<p class="muted" style="margin:8px 0 0">Nothing left to decide here.</p>'}
    </div>`;
  }).join('');
}
