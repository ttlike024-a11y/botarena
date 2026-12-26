// BotArena's browser UI: five screens driven by the deterministic engine in core.js.
// All data shown here comes from simulateDuel(), runLeague() or compareVersions();
// the "shot" query parameters only choose a deterministic state for screenshots.

import {
  LEAGUE_SEEDS,
  RULES,
  compareVersions,
  normalizeSeed,
  runLeague,
  simulateDuel,
  validateDuelLog,
} from './core.js';
import {
  BOT_FAMILIES,
  BOT_BY_ID,
  BOT_VERSIONS,
  DEFAULT_DUEL,
  DEFAULT_LEAGUE_BOTS,
  getBot,
  latestForFamily,
} from './bots.js';

const SCREENS = ['arena', 'replay', 'leaderboard', 'compare', 'developer'];
const BOT_IDS = new Set(BOT_VERSIONS.map((bot) => bot.id));
const main = document.getElementById('main');
const toastEl = document.getElementById('toast');
let toastTimer = 0;

const state = {
  screen: 'arena',
  arena: {
    aId: DEFAULT_DUEL.a,
    bId: DEFAULT_DUEL.b,
    seed: DEFAULT_DUEL.seed,
    log: null,
    step: 0,
    playing: false,
    timer: 0,
  },
  replay: {
    log: null,
    step: 0,
    imported: false,
    loaderA: DEFAULT_DUEL.a,
    loaderB: DEFAULT_DUEL.b,
    seed: DEFAULT_DUEL.seed,
  },
  league: {
    seeds: [...LEAGUE_SEEDS],
    result: null,
  },
  compare: {
    xId: 'sprint@1',
    yId: 'sprint@2',
    opponentIds: ['marge', 'taktik', 'zufall'],
    result: null,
    error: '',
  },
  dev: {
    text: '',
    status: null,
  },
  importedLog: null,
};

// ---------------------------------------------------------------------------
// Small display helpers
// ---------------------------------------------------------------------------

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ESCAPES[char]);
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const pad2 = (value) => String(value).padStart(2, '0');
const number1 = (value) => (Number.isFinite(value) ? Number(value).toFixed(1) : '0.0');
const signed = (value, digits = 0) => `${value > 0 ? '+' : value < 0 ? '-' : ''}${Math.abs(value).toFixed(digits)}`;

function familyBlurb(bot) {
  return BOT_FAMILIES.find((family) => family.name === bot.family)?.blurb ?? bot.strategy ?? '';
}

function familyColor(name) {
  return BOT_FAMILIES.find((family) => family.name === name)?.color ?? '#65747f';
}

function descriptorFor(log, id) {
  if (log.bots.a.id === id) return log.bots.a;
  if (log.bots.b.id === id) return log.bots.b;
  return { id, name: id, family: id, version: '', strategy: '' };
}

function botColor(log, id) {
  return familyColor(descriptorFor(log, id).family);
}

function shortMark(bot) {
  const mark = String(bot.family ?? bot.name ?? '?').trim().charAt(0).toUpperCase();
  return `${mark}${String(bot.version ?? '').replace(/^v/i, '')}`;
}

function bidDisplay(bid) {
  if (bid.valid) return String(bid.bid);
  return bid.submitted === null ? 'PASS' : String(bid.submitted);
}

function optionList(selectedId) {
  return BOT_VERSIONS.map((bot) => `<option value="${esc(bot.id)}"${bot.id === selectedId ? ' selected' : ''}>${esc(bot.name)}</option>`).join('');
}

function versionSelect(id, selectedId) {
  return `<select id="${esc(id)}">${BOT_FAMILIES.map((family) => {
    const versions = BOT_VERSIONS.filter((bot) => bot.familyId === family.id);
    return `<optgroup label="${esc(family.name)}">${versions.map((bot) => `<option value="${esc(bot.id)}"${bot.id === selectedId ? ' selected' : ''}>${esc(bot.name)}</option>`).join('')}</optgroup>`;
  }).join('')}</select>`;
}

function notify(message, kind = 'ok') {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.className = `toast is-visible is-${kind}`;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.className = 'toast';
  }, 2600);
}

function fingerprint(log) {
  const hash = esc(log.hash.toUpperCase());
  return `<section class="fingerprint" aria-label="Seed ${esc(log.seed)}, log hash ${hash}">
    <div class="fp-block fp-seed"><span class="fp-label">SEED</span><strong id="fp-seed">${esc(log.seed)}</strong></div>
    <span class="fp-rule" aria-hidden="true"></span>
    <div class="fp-block fp-hash"><span class="fp-label">DUEL LOG HASH <i>FNV-1a-64</i></span><strong id="fp-hash">${hash}</strong></div>
    <div class="fp-seal"><span class="fp-check" aria-hidden="true">✓</span><div><b>REPLAYABLE</b><small>same seed + bots = same log</small></div></div>
  </section>`;
}

function screenHead(kicker, title, note) {
  return `<header class="screen-head">
    <div><span class="kicker">${esc(kicker)}</span><h1>${title}</h1></div>
    <p class="screen-note">${esc(note)}</p>
  </header>`;
}

function locateStep(log, step) {
  const bounded = clamp(step, 0, RULES.halves * RULES.orderCount - 1);
  const halfIndex = Math.floor(bounded / RULES.orderCount);
  const eventIndex = bounded - halfIndex * RULES.orderCount;
  const half = log.halves[halfIndex];
  return { step: bounded, halfIndex, eventIndex, half, event: half.events[eventIndex] };
}

function totalAfter(log, halfIndex, event) {
  const aId = log.bots.a.id;
  const bId = log.bots.b.id;
  const prior = halfIndex === 0 ? { [aId]: 0, [bId]: 0 } : log.halves[0].final.scores;
  return {
    [aId]: (prior[aId] ?? 0) + (event.scores[aId] ?? 0),
    [bId]: (prior[bId] ?? 0) + (event.scores[bId] ?? 0),
  };
}

function unitsTo(log, halfIndex, eventIndex, botId) {
  const events = log.halves[halfIndex].events.slice(0, eventIndex + 1);
  return {
    orders: events.filter((event) => event.winnerId === botId).length,
    units: events.filter((event) => event.winnerId === botId).reduce((sum, event) => sum + event.size, 0),
  };
}

function distinctPair(aId, bId) {
  let a = BOT_IDS.has(aId) ? aId : DEFAULT_DUEL.a;
  let b = BOT_IDS.has(bId) ? bId : DEFAULT_DUEL.b;
  if (a === b) {
    b = BOT_VERSIONS.find((bot) => bot.id !== a)?.id ?? b;
  }
  return [a, b];
}

// ---------------------------------------------------------------------------
// Arena
// ---------------------------------------------------------------------------

function renderArena() {
  const arena = state.arena;
  const log = arena.log;
  const info = locateStep(log, arena.step);
  const { halfIndex, eventIndex, event, half } = info;
  const totals = totalAfter(log, halfIndex, event);
  const winner = event.winnerId === null ? null : descriptorFor(log, event.winnerId);
  const maxStep = RULES.halves * RULES.orderCount - 1;

  const seatCards = half.seats.map((botId, seat) => {
    const bot = descriptorFor(log, botId);
    const bid = event.bids.find((entry) => entry.botId === botId) ?? event.bids[seat];
    const won = event.winnerSeat === seat;
    const outcome = event.winnerId === null ? 'NO SALE' : won ? 'TAKES IT' : 'OUTBID';
    const status = bid.valid ? (won ? 'WINNING BID' : 'VALID BID') : bid.submitted === null ? 'PASSED' : 'INVALID';
    const tally = unitsTo(log, halfIndex, eventIndex, botId);
    const capacity = event.capacities[botId] ?? 0;
    const capacityPct = clamp((capacity / RULES.startCapacity) * 100, 0, 100);
    return `<article class="seat-card ${won ? 'is-winner' : event.winnerId ? 'is-outbid' : ''}" style="--bot:${esc(botColor(log, botId))}">
      <header class="seat-top"><span class="seat-id">SEAT ${seat + 1}${seat === RULES.seatPriority ? '<i>PRIORITY</i>' : ''}</span><span class="seat-outcome">${outcome}</span></header>
      <div class="bot-title"><span class="bot-dot" aria-hidden="true"></span><div><h3>${esc(bot.name)}</h3><p>${esc(bot.strategy || familyBlurb(bot) || 'Imported strategy')}</p></div></div>
      <div class="seat-main">
        <div class="bid-box"><span class="micro">SEALED BID</span><strong class="bid-value">${esc(bidDisplay(bid))}</strong><small class="bid-flag">${status}</small></div>
        <div class="seat-numbers">
          <div><span class="micro">RUNNING TOTAL</span><b>${totals[botId] ?? 0}</b></div>
          <div><span class="micro">CAPACITY LEFT</span><b>${capacity}<em>/${RULES.startCapacity}</em></b></div>
        </div>
      </div>
      <div class="cap-track" aria-hidden="true"><span style="width:${capacityPct}%"></span></div>
      <footer class="seat-foot"><span>HALF SCORE ${event.scores[botId] ?? 0}</span><span>${tally.orders} ORDERS · ${tally.units} UNITS</span></footer>
    </article>`;
  });

  const core = `<div class="order-core">
    <span class="core-kicker">ORDER</span>
    <div class="core-no">#${pad2(event.orderIndex)}</div>
    <div class="core-specs">
      <div><span>UNITS</span><b>${event.size}</b></div>
      <div><span>CEILING</span><b>${event.ceiling}</b></div>
      <div><span>COST</span><b>${event.cost}</b></div>
    </div>
    <div class="core-winner">${winner ? `<small>TAKES THE ORDER</small><strong>${esc(winner.name)}</strong>` : '<small>NO VALID BID</small><strong>NO SALE</strong>'}</div>
    <div class="core-profit"><span>PROFIT</span><b>${event.winnerId ? `+${event.profit}` : '0'}</b></div>
  </div>`;

  const halfButtons = log.halves.map((entry, index) => {
    const left = descriptorFor(log, entry.seats[0]);
    const right = descriptorFor(log, entry.seats[1]);
    return `<button type="button" class="half-pill${index === halfIndex ? ' is-active' : ''}" data-action="arena-half" data-half="${index}">
      <b>HALF ${index + 1}</b><span>${esc(left.name)} → ${esc(right.name)}</span>
    </button>`;
  }).join('');

  const orderCells = half.events.map((entry, index) => {
    const revealed = index <= eventIndex;
    const won = entry.winnerId !== null && revealed;
    const winnerHere = won ? descriptorFor(log, entry.winnerId) : null;
    const title = `Order ${entry.orderIndex}: ${entry.size} units, ceiling ${entry.ceiling}; ${revealed ? (winnerHere ? `${winnerHere.name} wins +${entry.profit}` : 'no sale') : 'not reached yet'}`;
    return `<button type="button" class="order-tile${index === eventIndex ? ' is-current' : ''}${revealed ? ' is-revealed' : ' is-future'}${won ? '' : revealed ? ' is-empty' : ''}" data-action="arena-order" data-step="${halfIndex * RULES.orderCount + index}" title="${esc(title)}">
      <span class="tile-no">${pad2(index + 1)}</span>
      <span class="tile-spec">${entry.size}×${entry.ceiling}</span>
      <i class="tile-dot" style="--dot:${winnerHere ? esc(botColor(log, entry.winnerId)) : 'transparent'}"></i>
    </button>`;
  }).join('');

  const progress = ((arena.step + 1) / (maxStep + 1)) * 100;
  const controlDisabled = (value) => (value ? ' disabled' : '');
  const transport = `<div class="transport">
    <div class="transport-buttons">
      <button type="button" class="step-btn" data-action="arena-first"${controlDisabled(arena.step === 0)}>Start</button>
      <button type="button" class="step-btn" data-action="arena-prev"${controlDisabled(arena.step === 0)}>Prev</button>
      <button type="button" class="play-btn" data-action="arena-toggle">${arena.playing ? 'Pause' : arena.step === maxStep ? 'Replay' : 'Play'}</button>
      <button type="button" class="step-btn" data-action="arena-next"${controlDisabled(arena.step === maxStep)}>Next</button>
      <button type="button" class="step-btn" data-action="arena-last"${controlDisabled(arena.step === maxStep)}>End</button>
    </div>
    <div class="progress-wrap">
      <div class="progress-meta"><span>HALF ${halfIndex + 1} · ORDER ${pad2(event.orderIndex)}</span><span>${arena.step + 1} / ${maxStep + 1}</span></div>
      <div class="progress-track" role="progressbar" aria-valuemin="1" aria-valuemax="${maxStep + 1}" aria-valuenow="${arena.step + 1}"><span style="width:${progress}%"></span></div>
    </div>
    <div class="seat-pill"><span>SEATS</span><b>${esc(descriptorFor(log, half.seats[0]).name)}</b><i>vs</i><b>${esc(descriptorFor(log, half.seats[1]).name)}</b></div>
  </div>`;

  const verdict = `<article class="verdict-card">
    <div class="verdict-mark" aria-hidden="true">!</div>
    <div class="verdict-copy"><span class="micro">WHY THIS ORDER TURNED</span><p>${esc(event.reason)}</p></div>
    <div class="verdict-tags"><span>SEAT 1 WINS TIES</span><span>COST &lt; BID ≤ CEILING</span></div>
  </article>`;

  return `${screenHead('LIVE DUEL', 'The floor clears, bid by bid.', '30 orders · two seat-swapped halves · sealed integer bids')}
    ${fingerprint(log)}
    <form class="control-bar panel" data-form="arena" autocomplete="off">
      <label class="field"><span>BOT A</span><select id="arena-a">${optionList(arena.aId)}</select></label>
      <label class="field"><span>BOT B</span><select id="arena-b">${optionList(arena.bId)}</select></label>
      <label class="field seed-field"><span>SEED</span><input id="arena-seed" type="number" inputmode="numeric" min="0" max="4294967295" step="1" value="${arena.seed}"></label>
      <button class="btn btn-primary" type="submit">Run new duel</button>
      <span class="control-rule">Winner spends capacity and banks its bid − 3 × units.</span>
    </form>
    <div class="arena-grid">
      <aside class="panel docket">
        <div class="panel-head"><div><span class="kicker">ORDER TAPE</span><h2>Half ${halfIndex + 1}</h2></div><span class="panel-meta">click to jump</span></div>
        <div class="half-switch">${halfButtons}</div>
        <div class="order-grid">${orderCells}</div>
        <p class="docket-note">Number, units × ceiling, winning family dot. Hollow dot means no sale.</p>
      </aside>
      <section class="live-side">
        ${transport}
        <div class="seat-strip">${seatCards[0]}${core}${seatCards[1]}</div>
        ${verdict}
      </section>
    </div>`;
}

// ---------------------------------------------------------------------------
// Replay
// ---------------------------------------------------------------------------

function renderReplay() {
  const replay = state.replay;
  const log = replay.log;
  const info = locateStep(log, replay.step);
  const { halfIndex, eventIndex, event, half } = info;
  const totals = totalAfter(log, halfIndex, event);
  const maxStep = RULES.halves * RULES.orderCount - 1;
  const aBot = log.bots.a;
  const bBot = log.bots.b;
  const aScore = log.totals[aBot.id];
  const bScore = log.totals[bBot.id];
  const margin = Math.abs(aScore - bScore);
  const resultText = log.result === 'draw' ? 'DRAW' : `${log.winnerId === aBot.id ? aBot.name : bBot.name} WINS`;
  const resultSub = log.result === 'draw' ? 'level on points' : `by ${margin} points`;

  const bidPlates = half.seats.map((botId, seat) => {
    const bot = descriptorFor(log, botId);
    const bid = event.bids.find((entry) => entry.botId === botId) ?? event.bids[seat];
    const won = event.winnerSeat === seat;
    const flag = bid.valid ? (won ? 'VALID · WINNING' : 'VALID · OUTBID') : bid.submitted === null ? 'PASSED' : 'REJECTED';
    return `<div class="bid-plate${won ? ' is-winner' : ''}" style="--bot:${esc(botColor(log, botId))}">
      <div class="bid-plate-head"><span class="bidbot"><i class="bot-dot" aria-hidden="true"></i>${esc(bot.name)}</span><small>SEAT ${seat + 1}${seat === RULES.seatPriority ? ' · PRIORITY' : ''}</small></div>
      <div class="bid-plate-main"><strong>${esc(bidDisplay(bid))}</strong><span>${flag}</span></div>
    </div>`;
  }).join('');

  const afterCards = half.seats.map((botId) => {
    const bot = descriptorFor(log, botId);
    return `<div class="after-card" style="--bot:${esc(botColor(log, botId))}">
      <span class="micro">${esc(bot.name)} AFTER THE ORDER</span>
      <div class="after-grid">
        <div><span>CAPACITY</span><b>${event.capacities[botId] ?? 0}<em>/${RULES.startCapacity}</em></b></div>
        <div><span>HALF SCORE</span><b>${event.scores[botId] ?? 0}</b></div>
        <div><span>DUEL TOTAL</span><b>${totals[botId] ?? 0}</b></div>
      </div>
    </div>`;
  }).join('');

  const halfDossierButtons = log.halves.map((entry, index) => `<button type="button" class="dossier-half${index === halfIndex ? ' is-active' : ''}" data-action="replay-half" data-half="${index}"><b>HALF ${index + 1}</b><span>${esc(descriptorFor(log, entry.seats[0]).name)} → ${esc(descriptorFor(log, entry.seats[1]).name)}</span></button>`).join('');

  const dossierRows = half.events.map((entry, index) => {
    const winnerHere = entry.winnerId === null ? null : descriptorFor(log, entry.winnerId);
    const label = winnerHere ? `${shortMark(winnerHere)} +${entry.profit}` : '— 0';
    const title = `Order ${entry.orderIndex}: ${entry.size} units, ceiling ${entry.ceiling}; ${winnerHere ? `${winnerHere.name} wins +${entry.profit}` : 'no sale'}`;
    return `<button type="button" class="dossier-row${index === eventIndex ? ' is-current' : ''}${entry.winnerId === null ? ' is-empty' : ''}" data-action="replay-order" data-step="${halfIndex * RULES.orderCount + index}" title="${esc(title)}">
      <span class="row-no">${pad2(index + 1)}</span>
      <i class="row-dot" style="--dot:${winnerHere ? esc(botColor(log, entry.winnerId)) : 'transparent'}"></i>
      <span class="row-spec">${entry.size}×${entry.ceiling}</span>
      <span class="row-winner">${esc(label)}</span>
    </button>`;
  }).join('');

  return `${screenHead('REPLAY', 'Every order leaves a paper trail.', 'open any finished duel by seed and bots · step through all 60 order receipts')}
    ${fingerprint(log)}
    <form class="control-bar panel replay-controls" data-form="replay" autocomplete="off">
      <label class="field"><span>BOT A</span><select id="replay-a">${optionList(replay.loaderA)}</select></label>
      <label class="field"><span>BOT B</span><select id="replay-b">${optionList(replay.loaderB)}</select></label>
      <label class="field seed-field"><span>SEED</span><input id="replay-seed" type="number" inputmode="numeric" min="0" max="4294967295" step="1" value="${esc(replay.seed)}"></label>
      <button class="btn btn-primary" type="submit">Open duel</button>
      <button class="btn btn-ghost" type="button" data-action="replay-use-arena">Use Arena tape</button>
      ${replay.imported ? '<span class="imported-flag">IMPORTED LOG</span>' : ''}
    </form>
    <div class="replay-grid">
      <article class="receipt-card">
        <header class="receipt-top"><span class="kicker">SEALED RECEIPT</span><span class="mono">HALF ${halfIndex + 1} · ${pad2(eventIndex + 1)} OF ${RULES.orderCount}</span></header>
        <div class="receipt-headline">
          <div><span class="micro">ORDER</span><h2>#${pad2(event.orderIndex)}</h2></div>
          <dl class="receipt-specs">
            <div><dt>UNITS</dt><dd>${event.size}</dd></div>
            <div><dt>CEILING</dt><dd>${event.ceiling}</dd></div>
            <div><dt>COST</dt><dd>${event.cost}</dd></div>
            <div><dt>PROFIT</dt><dd class="profit-value">${event.winnerId ? `+${event.profit}` : '0'}</dd></div>
          </dl>
        </div>
        <div class="receipt-bids">${bidPlates}</div>
        <div class="reason-block"><span class="micro">WHY IT WENT THIS WAY</span><p>${esc(event.reason)}</p></div>
        <div class="receipt-after">${afterCards}</div>
        <footer class="receipt-nav">
          <div class="receipt-nav-buttons">
            <button type="button" class="step-btn" data-action="replay-first"${replay.step === 0 ? ' disabled' : ''}>First</button>
            <button type="button" class="step-btn" data-action="replay-prev"${replay.step === 0 ? ' disabled' : ''}>Prev</button>
            <button type="button" class="step-btn" data-action="replay-next"${replay.step === maxStep ? ' disabled' : ''}>Next</button>
            <button type="button" class="step-btn" data-action="replay-last"${replay.step === maxStep ? ' disabled' : ''}>Last</button>
          </div>
          <span class="mono">STEP ${replay.step + 1} / ${maxStep + 1}</span>
        </footer>
      </article>
      <aside class="panel dossier-card">
        <header class="dossier-head">
          <div><span class="kicker">DUEL DOSSIER</span><h2>${esc(aBot.name)} <em>vs</em> ${esc(bBot.name)}</h2></div>
          <div class="result-stamp"><b>${esc(resultText)}</b><small>${esc(resultSub)}</small></div>
        </header>
        <div class="scoreline">
          <div class="score-side" style="--bot:${esc(botColor(log, aBot.id))}"><span class="bot-dot" aria-hidden="true"></span><small>${esc(aBot.name)}</small><b>${aScore}</b></div>
          <span class="score-dash">:</span>
          <div class="score-side score-side-right" style="--bot:${esc(botColor(log, bBot.id))}"><b>${bScore}</b><small>${esc(bBot.name)}</small><span class="bot-dot" aria-hidden="true"></span></div>
        </div>
        <div class="dossier-halves">${halfDossierButtons}</div>
        <div class="dossier-legend"><span>ORDER</span><span>WINNER · PROFIT</span></div>
        <div class="dossier-list">${dossierRows}</div>
        <footer class="dossier-note">Seat order swaps at half time; capacity resets to ${RULES.startCapacity} for half 2. Click any receipt above.</footer>
      </aside>
    </div>`;
}

// ---------------------------------------------------------------------------
// Leaderboard
// ---------------------------------------------------------------------------

function headToHead(league) {
  const table = league.table;
  const matrix = table.map(() => table.map(() => ({ points: 0, duels: 0 })));
  const index = new Map(table.map((record, i) => [record.bot.id, i]));
  for (const log of league.duels) {
    const aId = log.bots.a.id;
    const bId = log.bots.b.id;
    const ia = index.get(aId);
    const ib = index.get(bId);
    if (ia === undefined || ib === undefined) continue;
    const aScore = log.totals[aId];
    const bScore = log.totals[bId];
    matrix[ia][ib].duels += 1;
    matrix[ib][ia].duels += 1;
    if (aScore > bScore) {
      matrix[ia][ib].points += 3;
      matrix[ib][ia].points += 0;
    } else if (aScore < bScore) {
      matrix[ia][ib].points += 0;
      matrix[ib][ia].points += 3;
    } else {
      matrix[ia][ib].points += 1;
      matrix[ib][ia].points += 1;
    }
  }
  return matrix;
}

function renderLeaderboard() {
  const league = state.league.result;
  const table = league.table;
  const matrix = headToHead(league);
  const top = table[0];
  const totalDuels = league.duels.length;
  const maxPairPoints = league.seeds.length * 3;

  const rows = table.map((record, index) => {
    const bot = record.bot;
    const blurb = bot.strategy.split(':').slice(0, 2).join(':');
    return `<tr class="${index === 0 ? 'is-leader' : ''}">
      <td class="rank-cell"><span>${pad2(index + 1)}</span></td>
      <td><div class="bot-cell"><span class="bot-badge" style="--bot:${esc(familyColor(bot.family))}">${esc(shortMark(bot))}</span><div><b>${esc(bot.name)}</b><small>${esc(blurb || bot.family)}</small></div></div></td>
      <td class="num">${record.wins}</td>
      <td class="num">${record.draws}</td>
      <td class="num">${record.losses}</td>
      <td class="num points-cell"><b>${record.points}</b></td>
      <td class="num"><b>${number1(record.averageScore)}</b></td>
      <td class="num ${record.averageMargin > 0 ? 'pos' : record.averageMargin < 0 ? 'neg' : ''}">${signed(record.averageMargin, 1)}</td>
    </tr>`;
  }).join('');

  const matrixHead = table.map((record) => `<th scope="col" title="${esc(record.bot.name)}">${esc(shortMark(record.bot))}</th>`).join('');
  const matrixRows = table.map((record, rowIndex) => {
    const cells = table.map((other, colIndex) => {
      if (rowIndex === colIndex) return '<td class="matrix-diag" aria-hidden="true">·</td>';
      const cell = matrix[rowIndex][colIndex];
      const heat = cell.points / maxPairPoints;
      const alpha = 0.05 + heat * 0.62;
      const dark = alpha > 0.43;
      const title = `${record.bot.name} vs ${other.bot.name}: ${cell.points} of ${maxPairPoints} league points in ${cell.duels} duels`;
      return `<td class="matrix-cell" title="${esc(title)}" style="background:rgba(23,34,43,${alpha.toFixed(3)});color:${dark ? '#fffdf8' : '#17222b'}">${cell.points}</td>`;
    }).join('');
    return `<tr><th scope="row" title="${esc(record.bot.name)}">${esc(shortMark(record.bot))}</th>${cells}</tr>`;
  }).join('');

  return `${screenHead('LEADERBOARD', 'Five strategies, one round-robin.', 'every pair meets on three seeds · each duel contains both seat orders')}
    <div class="seed-ribbon">
      <div><span class="micro">LEAGUE SEEDS</span><b>${league.seeds.join(' · ')}</b></div>
      <div class="ribbon-tags"><span>LATEST BUILD PER FAMILY</span><span>ROUND ROBIN</span><span>BOTH SEAT ORDERS PER DUEL</span><span>3 / 1 / 0 POINTS</span><span>${totalDuels} DUELS</span></div>
    </div>
    <div class="league-grid">
      <section class="panel league-panel">
        <header class="panel-head"><div><span class="kicker">STANDINGS</span><h2>${table.length} bots · ${totalDuels} duels</h2></div><span class="panel-meta">averages are per duel</span></header>
        <table class="league-table">
          <thead><tr><th>#</th><th>BOT / VERSION</th><th class="num">W</th><th class="num">D</th><th class="num">L</th><th class="num">PTS</th><th class="num">AVG</th><th class="num">MARGIN</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <footer class="table-note"><span><i class="legend-dot" style="--bot:#17222b"></i>Wins pay 3 · draws pay 1 · losses pay 0.</span><span>${top.bot.name} leads at ${top.points} points.</span></footer>
      </section>
      <aside class="league-side">
        <section class="panel matrix-panel">
          <header class="panel-head"><div><span class="kicker">HEAD TO HEAD</span><h2>Points taken</h2></div><span class="panel-meta">max ${maxPairPoints}</span></header>
          <table class="matrix-table">
            <thead><tr><th></th>${matrixHead}</tr></thead>
            <tbody>${matrixRows}</tbody>
          </table>
          <p class="matrix-note">Rows take points from columns across ${league.seeds.length} duels (${maxPairPoints} available per pair). Darker means more of the haul.</p>
        </section>
        <section class="league-leader">
          <span class="micro">TABLE LEADER</span>
          <div><strong>${esc(top.bot.name)}</strong><b>${top.points} pts</b></div>
          <p>${top.wins}W · ${top.draws}D · ${top.losses}L across ${top.duels} duels. Average score ${number1(top.averageScore)}; average margin ${signed(top.averageMargin, 1)}.</p>
          <small>Each pairing plays every seed in both seat orders; no seat has the last word.</small>
        </section>
      </aside>
    </div>
    <section class="league-method">
      <div class="method-card">
        <span class="micro">THE FORMAT</span>
        <b>30 orders, twice</b>
        <p>The same order docket is played in two halves. Capacity resets to ${RULES.startCapacity} at half time, the seats swap, and seat 1 takes equal-bid ties.</p>
      </div>
      <div class="method-card">
        <span class="micro">THE SCHEDULE</span>
        <b>${(table.length * (table.length - 1)) / 2} pairs × ${league.seeds.length} seeds = ${totalDuels} duels</b>
        <p>Every pair meets once per seed. Each duel already contains both seat orders, so nobody keeps tie priority for both halves.</p>
      </div>
      <div class="method-card method-card-dark">
        <span class="micro">THE TAKEAWAY</span>
        <b>${esc(top.bot.name)} sets the pace</b>
        <p>${top.points} points from ${top.wins} wins and ${top.draws} draws, with an average score of ${number1(top.averageScore)} and margin of ${signed(top.averageMargin, 1)}.</p>
      </div>
    </section>`;
}

// ---------------------------------------------------------------------------
// Version comparison
// ---------------------------------------------------------------------------

function ensureOpponents(xId, yId, current) {
  const x = getBot(xId);
  const y = getBot(yId);
  const excluded = new Set([x?.familyId, y?.familyId].filter(Boolean));
  const allowed = BOT_FAMILIES.map((family) => family.id).filter((id) => !excluded.has(id));
  if (allowed.length <= 3) return allowed;
  const picked = (current ?? []).filter((id) => allowed.includes(id));
  for (const id of allowed) {
    if (picked.length >= 3) break;
    if (!picked.includes(id)) picked.push(id);
  }
  return picked.slice(0, 3);
}

function runCompare() {
  const compare = state.compare;
  const x = getBot(compare.xId);
  const y = getBot(compare.yId);
  const opponents = compare.opponentIds.map((id) => latestForFamily(id)).filter(Boolean);
  if (!x || !y) {
    compare.result = null;
    compare.error = 'Choose two known bot versions.';
    return;
  }
  if (opponents.length !== 3) {
    compare.result = null;
    compare.error = `Pick exactly three opponents (${opponents.length}/3 selected).`;
    return;
  }
  compare.error = '';
  compare.result = compareVersions({ xBot: x, yBot: y, opponents, seeds: LEAGUE_SEEDS });
}

function renderCompare() {
  const compare = state.compare;
  const result = compare.result;
  const checkedIds = compare.opponentIds;
  const xBot = getBot(compare.xId);
  const yBot = getBot(compare.yId);
  const excluded = new Set([xBot?.familyId, yBot?.familyId].filter(Boolean));
  const enabled = checkedIds.length === 3;

  const opponentChips = BOT_FAMILIES.map((family) => {
    const disabled = excluded.has(family.id);
    const checked = checkedIds.includes(family.id);
    const opponent = latestForFamily(family.id);
    return `<label class="op-chip${disabled ? ' is-disabled' : ''}${checked ? ' is-checked' : ''}">
      <input type="checkbox" name="compare-opponent" value="${esc(family.id)}"${checked ? ' checked' : ''}${disabled ? ' disabled' : ''}>
      <span class="op-box" aria-hidden="true"></span><span class="op-name">${esc(family.name)}</span><small>${esc(opponent?.version ?? '')}</small>
    </label>`;
  }).join('');

  const controls = `<form class="compare-controls panel" data-form="compare" autocomplete="off">
    <label class="field field-wide"><span>VERSION X</span>${versionSelect('compare-x', compare.xId)}</label>
    <span class="vs-mark" aria-hidden="true">VS</span>
    <label class="field field-wide"><span>VERSION Y</span>${versionSelect('compare-y', compare.yId)}</label>
    <fieldset class="opponent-set"><legend>THREE OPPONENTS <small>${checkedIds.length}/3</small></legend><div class="opponent-list">${opponentChips}</div></fieldset>
    <button class="btn btn-primary" type="submit"${enabled ? '' : ' disabled'}>Run comparison</button>
  </form>`;

  let summary = '';
  if (!result) {
    summary = `<div class="panel compare-empty"><span class="kicker">WAITING FOR THREE OPPONENTS</span><h2>${esc(compare.error || 'Pick exactly three opponents to compare X and Y.')}</h2><p>The same seeds and the same opponents will be used for both versions.</p></div>`;
  } else {
    const x = result.x.record;
    const y = result.y.record;
    const delta = result.delta;
    const leader = delta.points > 0 ? 'Y AHEAD' : delta.points < 0 ? 'X AHEAD' : Math.abs(delta.averageScore) < 0.05 ? 'DEAD HEAT' : delta.averageScore > 0 ? 'Y EDGES AHEAD' : 'X EDGES AHEAD';
    const leaderClass = delta.points > 0 ? 'good' : delta.points < 0 ? 'bad' : 'flat';
    const card = (tag, record, color) => `<article class="version-card" style="--bot:${esc(color)}">
      <div class="version-top"><span class="version-tag">${tag}</span><div><h2>${esc(record.bot.name)}</h2><p>${esc(record.bot.strategy)}</p></div></div>
      <div class="version-stats">
        <div><span class="micro">LEAGUE PTS</span><b>${record.points}</b></div>
        <div><span class="micro">W · D · L</span><b>${record.wins} · ${record.draws} · ${record.losses}</b></div>
        <div><span class="micro">AVG SCORE</span><b>${number1(record.averageScore)}</b></div>
      </div>
    </article>`;
    const uniqueOrders = [...new Set(result.changedOrders.map((row) => row.orderIndex))].sort((a, b) => a - b);
    const orderChips = uniqueOrders.slice(0, 30).map((order) => `<span class="order-chip">#${pad2(order)}</span>`).join('');
    const changedRows = result.changedOrders.map((row) => {
      const col = familyColor(result.opponents.find((opponent) => opponent.id === row.opponentId)?.family ?? '');
      const xAgo = `${row.xBid === null ? 'PASS' : row.xBid} → ${row.xWinner}`;
      const yAgo = `${row.yBid === null ? 'PASS' : row.yBid} → ${row.yWinner}`;
      return `<tr>
        <td class="mono">${row.seed}</td>
        <td><span class="table-dot" style="--dot:${esc(col)}"></span>${esc(row.opponentName)}</td>
        <td class="mono">H${row.half} · #${pad2(row.orderIndex)}</td>
        <td class="mono">${row.size}×${row.ceiling}</td>
        <td class="diff-cell"><span>${esc(xAgo)}</span></td>
        <td class="diff-cell"><span>${esc(yAgo)}</span></td>
        <td class="num ${row.deltaProfit > 0 ? 'pos' : row.deltaProfit < 0 ? 'neg' : ''}">${signed(row.deltaProfit)}</td>
      </tr>`;
    }).join('');
    const totalHalfOrders = result.opponents.length * result.seeds.length * RULES.halves * RULES.orderCount;
    const changedCount = result.changedOrders.length;
    summary = `<div class="compare-hero">
        ${card('X', x, familyColor(x.bot.family))}
        <div class="delta-card ${leaderClass}">
          <span class="micro">Y MINUS X</span>
          <strong>${signed(delta.points)} <small>pts</small></strong>
          <div class="delta-lines"><span>avg score ${signed(delta.averageScore, 1)}</span><span>total score ${signed(delta.scoreFor)}</span></div>
          <b class="delta-leader">${leader}</b>
        </div>
        ${card('Y', y, familyColor(y.bot.family))}
      </div>
      <section class="panel changed-panel">
        <header class="changed-head">
          <div><span class="kicker">ORDER-LEVEL DIFF</span><h2>Orders where the result changed</h2></div>
          <div class="changed-count"><b>${changedCount}</b><span>of ${totalHalfOrders} half-orders</span></div>
        </header>
        <div class="order-chips"><span class="chips-label">ORDER NUMBERS TOUCHED</span>${orderChips || '<span class="muted">none</span>'}${uniqueOrders.length > 30 ? `<span class="chips-more">+${uniqueOrders.length - 30}</span>` : ''}</div>
        ${changedRows ? `<div class="changed-scroll"><table class="changed-table">
          <thead><tr><th>SEED</th><th>OPPONENT</th><th>HALF · ORDER</th><th>SIZE×CEIL</th><th>X BID → WINNER</th><th>Y BID → WINNER</th><th class="num">Δ PTS</th></tr></thead>
          <tbody>${changedRows}</tbody>
        </table></div>` : `<div class="no-changes"><b>No order outcome changed.</b><span>Both versions spent the same capacity and banked the same profit on every half-order.</span></div>`}
      </section>`;
  }

  return `${screenHead('VERSION COMPARISON', 'Only the bot changes.', 'two versions · the same three opponents · the same seeds · one order-level diff')}
    ${controls}
    ${summary}`;
}

// ---------------------------------------------------------------------------
// Developer
// ---------------------------------------------------------------------------

function devStatusMarkup() {
  const status = state.dev.status;
  if (!status) {
    return `<div class="dev-status is-idle"><b>Ready</b><span>Paste or edit a log, then validate. The hash is checked before the content is trusted.</span></div>`;
  }
  if (status.kind === 'ok') {
    return `<div class="dev-status is-ok"><b>✓ Valid log</b><span>${esc(status.message)}</span></div>`;
  }
  if (status.kind === 'error') {
    return `<div class="dev-status is-error"><b>Import rejected</b><ul>${status.errors.slice(0, 5).map((error) => `<li>${esc(error)}</li>`).join('')}</ul></div>`;
  }
  return `<div class="dev-status is-idle"><b>${esc(status.title || 'Ready')}</b><span>${esc(status.message || '')}</span></div>`;
}

function renderDeveloper() {
  const hasImport = Boolean(state.importedLog);
  return `${screenHead('DEVELOPER BAY', 'One function. Any strategy.', 'the engine is plain ES modules · no build step · import a duel log only after its hash checks out')}
    <div class="dev-grid">
      <div class="dev-docs">
        <article class="panel doc-panel contract-panel">
          <span class="kicker">THE CONTRACT</span>
          <h2>Return a legal integer, or pass.</h2>
          <pre class="code-block"><code>export function chooseBid(view) {
  // view is read-only; never see the other bid
  if (view.me.capacity &lt; view.order.size) return null;
  if (view.order.ceiling &lt;= view.order.cost + 1) return null;
  return view.order.cost + 2;   // integer, or null to pass
}</code></pre>
          <p>Every turn the engine calls both functions with their own views, then resolves the two bids together. Valid means <b>cost &lt; bid ≤ ceiling</b> and <b>capacity ≥ units</b>, where cost is <b>3 × units</b>. Lowest valid bid wins; seat 1 has tie priority. The winner spends capacity and banks <b>bid − cost</b>.</p>
        </article>
        <article class="panel doc-panel state-panel">
          <span class="kicker">VISIBLE STATE</span>
          <table class="state-table">
            <tbody>
              <tr><th>seed, half, halfIndex</th><td>the public seed and which of the two halves is running</td></tr>
              <tr><th>orderIndex, ordersLeft</th><td>zero-based order position and orders still to play, including this one</td></tr>
              <tr><th>order</th><td><code>{ index, size, ceiling, cost }</code> for the current delivery order</td></tr>
              <tr><th>seat</th><td><code>0</code> for the tie-priority seat, <code>1</code> for the other</td></tr>
              <tr><th>me, opponent</th><td><code>{ id, name, family, version, capacity, score, totalScore }</code>; score is this half, totalScore includes prior halves</td></tr>
              <tr><th>history</th><td>revealed orders: both bids, validity, winner, profit, and both capacities after each order</td></tr>
            </tbody>
          </table>
          <p class="doc-foot">A bot is deterministic by construction: the same view must return the same bid. Use a seeded PRNG from <code>view.seed</code>, never <code>Math.random()</code> or the clock.</p>
        </article>
        <article class="panel doc-panel add-panel">
          <span class="kicker">ADD A BOT</span>
          <p>Add a plain bot object to <code>BOT_VERSIONS</code> in <code>game/src/bots.js</code>; the engine accepts any object with <code>chooseBid(view)</code>. Give it a new <code>id</code>, name, family, version and strategy sentence.</p>
          <pre class="code-block code-small"><code>{ id: 'mine@1', name: 'Mine v1', family: 'Mine', version: 'v1',
  strategy: 'What it does in one sentence.',
  chooseBid(view) { return view.order.cost + 1; } }</code></pre>
          <p class="doc-foot">Then add the family color in <code>BOT_FAMILIES</code> if you want it on the leaderboard. No build, no dependency, no network.</p>
        </article>
      </div>
      <section class="panel workbench-panel">
        <header class="workbench-head"><div><span class="kicker">DUEL LOG WORKBENCH</span><h2>Export, inspect, import.</h2></div><span class="hash-pill">FNV-1a-64</span></header>
        <p class="workbench-hint">This is a full <code>${RULES.format}</code> log: seed, bots, 30 orders, both halves, every bid, every score. Export uses the current Arena duel; import accepts a log only when its schema and hash agree.</p>
        <textarea id="log-io" class="log-io" spellcheck="false" aria-label="Duel log JSON" wrap="soft"></textarea>
        <div class="workbench-actions">
          <button type="button" class="btn btn-primary" data-action="dev-import">Validate + import</button>
          <button type="button" class="btn btn-ghost" data-action="dev-refresh">Refresh from Arena</button>
          <button type="button" class="btn btn-ghost" data-action="dev-copy">Copy JSON</button>
          <button type="button" class="btn btn-ghost" data-action="dev-download">Download .json</button>
          <label class="btn btn-ghost file-btn">Choose file<input id="dev-file" type="file" accept="application/json,.json"></label>
        </div>
        <div id="dev-status">${devStatusMarkup()}</div>
        <button type="button" class="btn btn-wide btn-ghost" data-action="dev-open-replay"${hasImport ? '' : ' disabled'}>Open imported duel in Replay →</button>
      </section>
    </div>`;
}

// ---------------------------------------------------------------------------
// Main render + dynamic behavior
// ---------------------------------------------------------------------------

function afterRender() {
  if (state.screen === 'developer') {
    const textarea = document.getElementById('log-io');
    if (textarea) textarea.value = state.dev.text;
  }
  document.querySelectorAll('.main-nav [data-nav], .brand[data-nav]').forEach((button) => {
    if (button.dataset.nav === state.screen) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
}

function render() {
  let html = '';
  if (state.screen === 'arena') html = renderArena();
  else if (state.screen === 'replay') html = renderReplay();
  else if (state.screen === 'leaderboard') html = renderLeaderboard();
  else if (state.screen === 'compare') html = renderCompare();
  else html = renderDeveloper();
  main.innerHTML = html;
  afterRender();
}

function stopArenaClock() {
  if (state.arena.timer) {
    window.clearInterval(state.arena.timer);
    state.arena.timer = 0;
  }
  state.arena.playing = false;
}

function loadArena(aId, bId, seed) {
  stopArenaClock();
  const [a, b] = distinctPair(aId, bId);
  state.arena.aId = a;
  state.arena.bId = b;
  state.arena.seed = normalizeSeed(seed);
  state.arena.log = simulateDuel(state.arena.seed, getBot(a), getBot(b));
  state.arena.step = 0;
  state.arena.playing = false;
}

function loadArenaFromControls() {
  const a = document.getElementById('arena-a')?.value ?? state.arena.aId;
  const b = document.getElementById('arena-b')?.value ?? state.arena.bId;
  const seed = document.getElementById('arena-seed')?.value ?? state.arena.seed;
  loadArena(a, b, seed);
  render();
}

function toggleArenaPlay() {
  if (state.arena.playing) {
    stopArenaClock();
    render();
    return;
  }
  const maxStep = RULES.halves * RULES.orderCount - 1;
  if (state.arena.step >= maxStep) state.arena.step = 0;
  state.arena.playing = true;
  state.arena.timer = window.setInterval(() => {
    if (state.arena.step < maxStep) state.arena.step += 1;
    if (state.arena.step >= maxStep) stopArenaClock();
    if (state.screen === 'arena') render();
    else stopArenaClock();
  }, 520);
  render();
}

function loadReplay(aId, bId, seed) {
  const [a, b] = distinctPair(aId, bId);
  state.replay.loaderA = a;
  state.replay.loaderB = b;
  state.replay.seed = normalizeSeed(seed);
  state.replay.log = simulateDuel(state.replay.seed, getBot(a), getBot(b));
  state.replay.step = 0;
  state.replay.imported = false;
}

function loadReplayFromControls() {
  const a = document.getElementById('replay-a')?.value ?? state.replay.loaderA;
  const b = document.getElementById('replay-b')?.value ?? state.replay.loaderB;
  const seed = document.getElementById('replay-seed')?.value ?? state.replay.seed;
  loadReplay(a, b, seed);
  render();
}

function loadReplayLog(log, imported) {
  state.replay.log = log;
  state.replay.step = 0;
  state.replay.imported = Boolean(imported);
  state.replay.seed = log.seed;
}

function showScreen(name) {
  if (!SCREENS.includes(name)) return;
  if (name === state.screen) {
    render();
    return;
  }
  if (state.screen === 'arena') stopArenaClock();
  state.screen = name;
  if (name === 'arena') state.arena.playing = false;
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${name}`);
  render();
  window.scrollTo({ top: 0, behavior: 'auto' });
}

function importDevText() {
  let parsed;
  try {
    parsed = JSON.parse(state.dev.text);
  } catch (error) {
    state.importedLog = null;
    state.dev.status = { kind: 'error', errors: [`Not valid JSON: ${error.message}`] };
    render();
    return;
  }
  const validation = validateDuelLog(parsed);
  if (!validation.ok) {
    state.importedLog = null;
    state.dev.status = { kind: 'error', errors: validation.errors };
    render();
    return;
  }
  state.importedLog = validation.log;
  state.dev.status = {
    kind: 'ok',
    message: `seed ${validation.log.seed} · hash ${validation.log.hash.toUpperCase()} · ${validation.log.bots.a.name} vs ${validation.log.bots.b.name}. Open it in Replay or keep editing.`,
  };
  render();
  notify('Duel log imported and hash verified.', 'ok');
}

function updateDevStatusOnly() {
  const holder = document.getElementById('dev-status');
  if (holder) holder.innerHTML = devStatusMarkup();
}

async function copyDevText() {
  const text = state.dev.text;
  try {
    await navigator.clipboard.writeText(text);
    notify('Duel log JSON copied.', 'ok');
  } catch {
    const textarea = document.getElementById('log-io');
    if (textarea) {
      textarea.focus();
      textarea.select();
      try {
        document.execCommand('copy');
        notify('Duel log JSON copied.', 'ok');
      } catch {
        notify('Select the JSON in the editor and copy it manually.', 'warn');
      }
    }
  }
}

function downloadDevText() {
  const blob = new Blob([state.dev.text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'botarena-duel.json';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  notify('Duel log download started.', 'ok');
}

function handleAction(action, element) {
  const maxStep = RULES.halves * RULES.orderCount - 1;
  switch (action) {
    case 'arena-first':
      stopArenaClock();
      state.arena.step = 0;
      render();
      break;
    case 'arena-prev':
      stopArenaClock();
      state.arena.step = Math.max(0, state.arena.step - 1);
      render();
      break;
    case 'arena-next':
      stopArenaClock();
      state.arena.step = Math.min(maxStep, state.arena.step + 1);
      render();
      break;
    case 'arena-last':
      stopArenaClock();
      state.arena.step = maxStep;
      render();
      break;
    case 'arena-toggle':
      toggleArenaPlay();
      break;
    case 'arena-half':
      stopArenaClock();
      state.arena.step = clamp(Number(element.dataset.half) * RULES.orderCount, 0, maxStep);
      render();
      break;
    case 'arena-order':
      stopArenaClock();
      state.arena.step = clamp(Number(element.dataset.step), 0, maxStep);
      render();
      break;
    case 'replay-first':
      state.replay.step = 0;
      render();
      break;
    case 'replay-prev':
      state.replay.step = Math.max(0, state.replay.step - 1);
      render();
      break;
    case 'replay-next':
      state.replay.step = Math.min(maxStep, state.replay.step + 1);
      render();
      break;
    case 'replay-last':
      state.replay.step = maxStep;
      render();
      break;
    case 'replay-half':
      state.replay.step = clamp(Number(element.dataset.half) * RULES.orderCount, 0, maxStep);
      render();
      break;
    case 'replay-order':
      state.replay.step = clamp(Number(element.dataset.step), 0, maxStep);
      render();
      break;
    case 'replay-use-arena':
      state.replay.loaderA = state.arena.aId;
      state.replay.loaderB = state.arena.bId;
      state.replay.log = state.arena.log;
      state.replay.step = state.arena.step;
      state.replay.imported = false;
      state.replay.seed = state.arena.seed;
      state.screen = 'replay';
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#replay`);
      render();
      break;
    case 'dev-refresh':
      state.dev.text = JSON.stringify(state.arena.log, null, 2);
      state.dev.status = null;
      state.importedLog = null;
      render();
      notify('Loaded the current Arena duel log.', 'ok');
      break;
    case 'dev-import':
      importDevText();
      break;
    case 'dev-copy':
      void copyDevText();
      break;
    case 'dev-download':
      downloadDevText();
      break;
    case 'dev-open-replay':
      if (state.importedLog) {
        loadReplayLog(state.importedLog, true);
        state.screen = 'replay';
        if (state.arena.playing) stopArenaClock();
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#replay`);
        render();
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
      break;
    default:
      break;
  }
}

function handleCompareSelection() {
  const x = document.getElementById('compare-x')?.value ?? state.compare.xId;
  const y = document.getElementById('compare-y')?.value ?? state.compare.yId;
  state.compare.xId = x;
  state.compare.yId = y;
  state.compare.opponentIds = ensureOpponents(x, y, state.compare.opponentIds);
  runCompare();
  render();
}

function handleCompareOpponentChange() {
  const checked = [...document.querySelectorAll('input[name="compare-opponent"]:checked')].map((input) => input.value);
  state.compare.opponentIds = checked;
  if (checked.length === 3) runCompare();
  else {
    state.compare.result = null;
    state.compare.error = `Pick exactly three opponents (${checked.length}/3 selected).`;
  }
  render();
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------

document.addEventListener('click', (event) => {
  const nav = event.target.closest('[data-nav]');
  if (nav) {
    event.preventDefault();
    showScreen(nav.dataset.nav);
    return;
  }
  const actionEl = event.target.closest('[data-action]');
  if (!actionEl || actionEl.disabled || !main.contains(actionEl)) return;
  handleAction(actionEl.dataset.action, actionEl);
});

main.addEventListener('change', async (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  if (target.id === 'arena-a' || target.id === 'arena-b' || target.id === 'arena-seed') {
    loadArenaFromControls();
    return;
  }
  if (target.id === 'replay-a' || target.id === 'replay-b' || target.id === 'replay-seed') {
    loadReplayFromControls();
    return;
  }
  if (target.id === 'compare-x' || target.id === 'compare-y') {
    handleCompareSelection();
    return;
  }
  if (target instanceof HTMLInputElement && target.name === 'compare-opponent') {
    handleCompareOpponentChange();
    return;
  }
  if (target.id === 'dev-file' && target instanceof HTMLInputElement) {
    const file = target.files && target.files[0];
    if (!file) return;
    try {
      state.dev.text = await file.text();
      state.dev.status = null;
      state.importedLog = null;
      render();
      importDevText();
    } catch (error) {
      state.dev.status = { kind: 'error', errors: [`Could not read that file: ${error.message}`] };
      render();
    }
  }
});

main.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.target.closest('form[data-form]');
  if (!form) return;
  if (form.dataset.form === 'arena') {
    loadArenaFromControls();
  } else if (form.dataset.form === 'replay') {
    loadReplayFromControls();
  } else if (form.dataset.form === 'compare') {
    runCompare();
    render();
  }
});

main.addEventListener('input', (event) => {
  const target = event.target;
  if (target instanceof HTMLTextAreaElement && target.id === 'log-io') {
    state.dev.text = target.value;
    state.importedLog = null;
    state.dev.status = { kind: 'idle', title: 'Edited', message: 'Validate + import to check the schema and the FNV-1a hash.' };
    updateDevStatusOnly();
    const openButton = document.querySelector('[data-action="dev-open-replay"]');
    if (openButton) openButton.disabled = true;
  }
});

window.addEventListener('hashchange', () => {
  const name = window.location.hash.replace(/^#/, '');
  if (!SCREENS.includes(name) || name === state.screen) return;
  if (state.screen === 'arena') stopArenaClock();
  state.screen = name;
  render();
  window.scrollTo({ top: 0 });
});

document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const active = document.activeElement;
  if (active && ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'A'].includes(active.tagName)) return;
  const maxStep = RULES.halves * RULES.orderCount - 1;
  if (state.screen === 'arena') {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      stopArenaClock();
      state.arena.step = Math.max(0, state.arena.step - 1);
      render();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      stopArenaClock();
      state.arena.step = Math.min(maxStep, state.arena.step + 1);
      render();
    } else if (event.key === ' ') {
      event.preventDefault();
      toggleArenaPlay();
    }
  } else if (state.screen === 'replay') {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      state.replay.step = Math.max(0, state.replay.step - 1);
      render();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      state.replay.step = Math.min(maxStep, state.replay.step + 1);
      render();
    }
  }
});

// ---------------------------------------------------------------------------
// Deterministic screenshot states (same engine, no mock data)
// ---------------------------------------------------------------------------

function validBotId(value, fallback) {
  return value && BOT_BY_ID[value] ? value : fallback;
}

function queryStep(params, fallback) {
  if (params.has('step')) return clamp(Number(params.get('step')) || 0, 0, RULES.halves * RULES.orderCount - 1);
  if (params.has('half') || params.has('order')) {
    const half = clamp(Number(params.get('half')) || 1, 1, RULES.halves);
    const order = clamp(Number(params.get('order')) || 1, 1, RULES.orderCount);
    return (half - 1) * RULES.orderCount + order - 1;
  }
  return fallback;
}

function applyShotQuery() {
  const params = new URLSearchParams(window.location.search);
  const shot = params.get('shot');
  if (!shot) return;
  if (shot === 'arena') {
    const a = validBotId(params.get('a'), DEFAULT_DUEL.a);
    const b = validBotId(params.get('b'), DEFAULT_DUEL.b);
    const seed = params.has('seed') ? normalizeSeed(params.get('seed')) : DEFAULT_DUEL.seed;
    loadArena(a, b, seed);
    state.arena.step = queryStep(params, 16);
    state.arena.playing = false;
    state.screen = 'arena';
  } else if (shot === 'replay') {
    const a = validBotId(params.get('a'), DEFAULT_DUEL.a);
    const b = validBotId(params.get('b'), DEFAULT_DUEL.b);
    const seed = params.has('seed') ? normalizeSeed(params.get('seed')) : DEFAULT_DUEL.seed;
    const [pa, pb] = distinctPair(a, b);
    state.replay.loaderA = pa;
    state.replay.loaderB = pb;
    state.replay.seed = seed;
    state.replay.log = simulateDuel(seed, getBot(pa), getBot(pb));
    state.replay.step = queryStep(params, 16);
    state.replay.imported = false;
    state.screen = 'replay';
  } else if (shot === 'leaderboard') {
    state.screen = 'leaderboard';
  } else if (shot === 'compare') {
    state.compare.xId = validBotId(params.get('x'), state.compare.xId);
    state.compare.yId = validBotId(params.get('y'), state.compare.yId);
    const requested = (params.get('opponents') ?? '').split(',').map((item) => item.trim()).filter(Boolean);
    const xBot = getBot(state.compare.xId);
    const yBot = getBot(state.compare.yId);
    const allowed = new Set(BOT_FAMILIES.map((family) => family.id).filter((id) => id !== xBot?.familyId && id !== yBot?.familyId));
    const validRequested = requested.filter((id) => allowed.has(id));
    state.compare.opponentIds = validRequested.length === 3 ? validRequested : ensureOpponents(state.compare.xId, state.compare.yId, state.compare.opponentIds);
    runCompare();
    state.screen = 'compare';
  } else if (shot === 'developer') {
    state.screen = 'developer';
  }
  state.dev.text = JSON.stringify(state.arena.log, null, 2);
  state.dev.status = null;
  state.importedLog = null;
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

function boot() {
  loadArena(DEFAULT_DUEL.a, DEFAULT_DUEL.b, DEFAULT_DUEL.seed);
  state.replay.log = state.arena.log;
  state.replay.loaderA = state.arena.aId;
  state.replay.loaderB = state.arena.bId;
  state.replay.seed = state.arena.seed;
  state.replay.step = 0;
  state.replay.imported = false;
  state.league.result = runLeague(DEFAULT_LEAGUE_BOTS, LEAGUE_SEEDS);
  state.compare.opponentIds = ensureOpponents(state.compare.xId, state.compare.yId, state.compare.opponentIds);
  runCompare();
  state.dev.text = JSON.stringify(state.arena.log, null, 2);

  const initialHash = window.location.hash.replace(/^#/, '');
  if (SCREENS.includes(initialHash)) state.screen = initialHash;
  applyShotQuery();
  state.dev.text = JSON.stringify(state.arena.log, null, 2);
  state.dev.status = null;
  state.importedLog = null;
  render();
}

boot();
