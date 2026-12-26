// BotArena's deterministic rules engine. It has no DOM or network dependencies:
// the browser and the Node tests run this exact file.

export const RULES = Object.freeze({
  orderCount: 30,
  minSize: 1,
  maxSize: 5,
  minCeiling: 8,
  maxCeiling: 28,
  startCapacity: 24,
  unitCost: 3,
  halves: 2,
  seatPriority: 0,
  hashAlgorithm: 'FNV-1a-64',
  format: 'botarena.duel/v1',
});

export const LEAGUE_SEEDS = Object.freeze([20261226, 424242, 8675309]);

// ---------------------------------------------------------------------------
// Seeded randomness and order generation
// ---------------------------------------------------------------------------

export function normalizeSeed(value) {
  const number = typeof value === 'number' ? value : Number.parseInt(String(value), 10);
  if (!Number.isFinite(number)) return 20261226;
  return Math.trunc(number) >>> 0;
}

export function mulberry32(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The 30-order docket. Every ceiling is at least cost + 1 while staying inside
 * the published 8..28 band, so every order has at least one legal integer bid.
 */
export function generateOrders(seed) {
  const rng = mulberry32(normalizeSeed(seed));
  const orders = [];
  for (let index = 1; index <= RULES.orderCount; index += 1) {
    const size = RULES.minSize + Math.floor(rng() * (RULES.maxSize - RULES.minSize + 1));
    const cost = size * RULES.unitCost;
    const low = Math.max(RULES.minCeiling, cost + 1);
    const span = RULES.maxCeiling - low + 1;
    const ceiling = low + Math.floor(rng() * span);
    orders.push(Object.freeze({ index, size, ceiling, cost }));
  }
  return orders;
}

// ---------------------------------------------------------------------------
// Bids and the sealed-bid outcome
// ---------------------------------------------------------------------------

export function normalizeSubmitted(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  return null;
}

/**
 * Validate one submitted value against the order, the cost floor, the ceiling
 * and the bidder's remaining capacity. A pass (null) is legal but not a bid.
 */
export function inspectBid(raw, order, capacity) {
  const cost = order.size * RULES.unitCost;
  if (raw === null || raw === undefined) {
    return { bid: null, valid: false, note: 'Passed.' };
  }
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    return { bid: null, valid: false, note: 'Rejected: a bid must be one whole number.' };
  }
  if (raw <= cost) {
    return { bid: null, valid: false, note: `Rejected: ${raw} does not clear the ${cost}-point cost floor.` };
  }
  if (raw > order.ceiling) {
    return { bid: null, valid: false, note: `Rejected: ${raw} is above the ${order.ceiling}-point ceiling.` };
  }
  if (capacity < order.size) {
    return { bid: null, valid: false, note: `Rejected: ${capacity} capacity remains; this order needs ${order.size}.` };
  }
  return { bid: raw, valid: true, note: 'Valid sealed bid.' };
}

/**
 * Resolve simultaneous bids. `entries` is [{botId, seat, submitted, capacity}].
 * Lowest valid bid wins; seat 0 wins an exact tie. An invalid bid is a pass.
 */
export function resolveBids(order, entries, names = {}) {
  const cost = order.size * RULES.unitCost;
  const bids = entries.map((entry) => {
    const checked = inspectBid(entry.submitted, order, entry.capacity);
    return {
      botId: entry.botId,
      seat: entry.seat,
      submitted: normalizeSubmitted(entry.submitted),
      bid: checked.valid ? checked.bid : null,
      valid: checked.valid,
      note: checked.note,
    };
  });
  const valid = bids.filter((entry) => entry.valid).sort((a, b) => a.bid - b.bid || a.seat - b.seat);
  const winner = valid.length > 0 ? valid[0] : null;
  const tied = winner ? valid.filter((entry) => entry.bid === winner.bid).length > 1 : false;
  const profit = winner ? winner.bid - cost : 0;
  const nameOf = (botId) => names[botId] ?? botId;

  let reason;
  if (winner === null) {
    reason = 'No valid bid. Both bots pass or miss the floor, so nobody spends capacity.';
  } else if (tied) {
    const other = valid.find((entry) => entry.bid === winner.bid && entry.seat !== winner.seat);
    reason = `Tie at ${winner.bid}: seat ${RULES.seatPriority + 1} has priority, so ${nameOf(winner.botId)} wins over ${nameOf(other.botId)}. Profit ${profit}.`;
  } else {
    const other = bids.find((entry) => entry.botId !== winner.botId);
    const otherText = other.valid ? `bid ${other.bid}` : other.note.replace(/\.$/, '').toLowerCase();
    reason = `${nameOf(winner.botId)} bid ${winner.bid}; ${nameOf(other.botId)} ${otherText}. Lowest valid bid wins; profit ${profit} after the ${cost}-point cost.`;
  }

  return {
    bids,
    winnerId: winner ? winner.botId : null,
    winnerSeat: winner ? winner.seat : null,
    winningBid: winner ? winner.bid : null,
    profit,
    tieBreak: tied,
    reason,
  };
}

// ---------------------------------------------------------------------------
// Canonical JSON, FNV-1a hash and log validation
// ---------------------------------------------------------------------------

export function canonicalJson(value) {
  if (value === null) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    const parts = [];
    for (const key of keys) {
      const item = value[key];
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') continue;
      parts.push(`${JSON.stringify(key)}:${canonicalJson(item)}`);
    }
    return `{${parts.join(',')}}`;
  }
  return 'null';
}

export function fnv1a64(text) {
  const bytes = new TextEncoder().encode(text);
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (const byte of bytes) {
    hash = ((hash ^ BigInt(byte)) * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/** Hash everything in the log except the hash field itself. */
export function hashDuelLog(log) {
  if (log === null || typeof log !== 'object' || Array.isArray(log)) {
    throw new TypeError('A duel log must be an object.');
  }
  const payload = { ...log };
  delete payload.hash;
  return fnv1a64(canonicalJson(payload));
}

export function withDuelHash(log) {
  const payload = { ...log, hashAlgorithm: RULES.hashAlgorithm };
  delete payload.hash;
  return { ...payload, hash: hashDuelLog(payload) };
}

export function verifyDuelHash(log) {
  if (log === null || typeof log !== 'object' || log.hashAlgorithm !== RULES.hashAlgorithm) return false;
  if (typeof log.hash !== 'string' || !/^[0-9a-f]{16}$/.test(log.hash)) return false;
  try {
    return hashDuelLog(log) === log.hash;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Duel simulation
// ---------------------------------------------------------------------------

function botDescriptor(bot) {
  return {
    id: String(bot.id),
    name: String(bot.name),
    family: String(bot.family ?? bot.name),
    version: String(bot.version ?? 'v1'),
    strategy: String(bot.strategy ?? ''),
  };
}

function historyFor(events, meId) {
  return events.map((event) => {
    const mine = event.bids.find((entry) => entry.botId === meId);
    const theirs = event.bids.find((entry) => entry.botId !== meId);
    return {
      orderIndex: event.orderIndex,
      size: event.size,
      ceiling: event.ceiling,
      cost: event.cost,
      winnerId: event.winnerId,
      myBid: mine?.bid ?? null,
      mySubmitted: mine?.submitted ?? null,
      myValid: Boolean(mine?.valid),
      opponentBid: theirs?.bid ?? null,
      opponentSubmitted: theirs?.submitted ?? null,
      opponentValid: Boolean(theirs?.valid),
      myProfit: event.winnerId === meId ? event.profit : 0,
      myCapacity: event.capacities[meId],
      opponentCapacity: theirs ? event.capacities[theirs.botId] : 0,
    };
  });
}

function makeView({ seed, halfIndex, order, eventHistory, states, seat, meIndex }) {
  const me = states[meIndex];
  const opponent = states[1 - meIndex];
  return {
    seed,
    half: halfIndex + 1,
    halfIndex,
    orderIndex: order.index - 1,
    ordersLeft: RULES.orderCount - order.index + 1,
    order: { index: order.index, size: order.size, ceiling: order.ceiling, cost: order.cost },
    seat,
    me: {
      id: me.bot.id,
      name: me.bot.name,
      family: me.bot.family ?? me.bot.name,
      version: me.bot.version ?? 'v1',
      capacity: me.capacity,
      score: me.score,
      totalScore: me.totalScore,
    },
    opponent: {
      id: opponent.bot.id,
      name: opponent.bot.name,
      family: opponent.bot.family ?? opponent.bot.name,
      version: opponent.bot.version ?? 'v1',
      capacity: opponent.capacity,
      score: opponent.score,
      totalScore: opponent.totalScore,
    },
    history: historyFor(eventHistory, me.bot.id),
  };
}

function askBot(bot, view) {
  if (typeof bot.chooseBid !== 'function') return null;
  return bot.chooseBid(view);
}

/**
 * Play one duel: 30 orders, two halves, seats swapped in half two. Capacity and
 * half-score reset between halves; the two half-scores add to the duel score.
 */
export function simulateDuel(seed, botA, botB) {
  const normalizedSeed = normalizeSeed(seed);
  if (String(botA.id) === String(botB.id)) {
    throw new Error('A duel needs two different bot ids.');
  }
  const orders = generateOrders(normalizedSeed);
  const a = botDescriptor(botA);
  const b = botDescriptor(botB);
  const names = { [a.id]: a.name, [b.id]: b.name };
  const overall = { [a.id]: 0, [b.id]: 0 };
  const halves = [];

  for (let halfIndex = 0; halfIndex < RULES.halves; halfIndex += 1) {
    const seats = halfIndex === 0 ? [botA, botB] : [botB, botA];
    const states = seats.map((bot, seat) => ({
      bot,
      seat,
      capacity: RULES.startCapacity,
      score: 0,
      totalScore: overall[String(bot.id)],
      ordersWon: 0,
      unitsWon: 0,
    }));
    const events = [];

    for (const order of orders) {
      const bids = seats.map((bot, index) => {
        const view = makeView({
          seed: normalizedSeed,
          halfIndex,
          order,
          eventHistory: events,
          states,
          seat: index,
          meIndex: index,
        });
        return askBot(bot, view);
      });
      const resolved = resolveBids(
        order,
        states.map((state, seat) => ({
          botId: String(state.bot.id),
          seat,
          submitted: bids[seat],
          capacity: state.capacity,
        })),
        names,
      );

      const event = {
        orderIndex: order.index,
        size: order.size,
        ceiling: order.ceiling,
        cost: order.cost,
        bids: resolved.bids,
        winnerId: resolved.winnerId,
        winnerSeat: resolved.winnerSeat,
        winningBid: resolved.winningBid,
        profit: resolved.profit,
        reason: resolved.reason,
        scores: Object.fromEntries(states.map((state) => [String(state.bot.id), state.score])),
        capacities: Object.fromEntries(states.map((state) => [String(state.bot.id), state.capacity])),
      };

      if (resolved.winnerId !== null) {
        const winner = states[resolved.winnerSeat];
        winner.capacity -= order.size;
        winner.score += resolved.profit;
        winner.totalScore += resolved.profit;
        winner.ordersWon += 1;
        winner.unitsWon += order.size;
        overall[resolved.winnerId] = winner.totalScore;
      }
      event.scores = Object.fromEntries(states.map((state) => [String(state.bot.id), state.score]));
      event.capacities = Object.fromEntries(states.map((state) => [String(state.bot.id), state.capacity]));
      events.push(event);
    }

    halves.push({
      half: halfIndex + 1,
      seats: seats.map((bot) => String(bot.id)),
      startCapacity: RULES.startCapacity,
      events,
      final: {
        scores: Object.fromEntries(states.map((state) => [String(state.bot.id), state.score])),
        capacities: Object.fromEntries(states.map((state) => [String(state.bot.id), state.capacity])),
        ordersWon: Object.fromEntries(states.map((state) => [String(state.bot.id), state.ordersWon])),
        unitsWon: Object.fromEntries(states.map((state) => [String(state.bot.id), state.unitsWon])),
      },
    });
  }

  const totalA = overall[a.id];
  const totalB = overall[b.id];
  const winnerId = totalA === totalB ? null : totalA > totalB ? a.id : b.id;
  const result = winnerId === null ? 'draw' : winnerId === a.id ? 'A' : 'B';

  return withDuelHash({
    format: RULES.format,
    seed: normalizedSeed,
    rule: {
      orders: RULES.orderCount,
      startCapacity: RULES.startCapacity,
      unitCost: RULES.unitCost,
      halves: RULES.halves,
      seatPriority: RULES.seatPriority,
    },
    bots: { a, b },
    orders: orders.map((order) => ({ index: order.index, size: order.size, ceiling: order.ceiling, cost: order.cost })),
    halves,
    totals: { [a.id]: totalA, [b.id]: totalB },
    winnerId,
    result,
  });
}

export function summarizeDuel(log) {
  const { a, b } = log.bots;
  const aScore = log.totals[a.id];
  const bScore = log.totals[b.id];
  return {
    seed: log.seed,
    hash: log.hash,
    a,
    b,
    aScore,
    bScore,
    margin: Math.abs(aScore - bScore),
    winnerId: log.winnerId,
    winnerName: log.winnerId === null ? null : log.winnerId === a.id ? a.name : b.name,
    result: log.result,
    aWins: aScore > bScore,
    bWins: bScore > aScore,
    draw: aScore === bScore,
    halves: log.halves.map((half) => ({
      half: half.half,
      seats: half.seats.slice(),
      scores: { ...half.final.scores },
      winnerId: half.final.scores[a.id] === half.final.scores[b.id] ? null : half.final.scores[a.id] > half.final.scores[b.id] ? a.id : b.id,
    })),
  };
}

// ---------------------------------------------------------------------------
// Structural + arithmetic validation for imported logs
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0;
}

/**
 * Validate an imported full duel log against the rules and its own hash.
 * The function recomputes every order from the recorded submissions, so an
 * edited score, capacity, winner or hash cannot pass.
 */
export function validateDuelLog(input) {
  const errors = [];
  const fail = (message) => {
    if (errors.length < 12) errors.push(message);
  };
  if (!isPlainObject(input)) return { ok: false, errors: ['The imported value must be a JSON object.'] };
  if (input.format !== RULES.format) fail(`format must be "${RULES.format}".`);
  if (input.hashAlgorithm !== RULES.hashAlgorithm) fail(`hashAlgorithm must be "${RULES.hashAlgorithm}".`);
  if (typeof input.hash !== 'string' || !/^[0-9a-f]{16}$/.test(input.hash)) fail('hash must be 16 lowercase hex characters.');
  if (!verifyDuelHash(input)) fail('The FNV-1a hash does not match the log contents.');
  if (!Number.isInteger(input.seed) || input.seed < 0 || input.seed > 0xffffffff) fail('seed must be an unsigned 32-bit integer.');
  if (!isPlainObject(input.bots) || !isPlainObject(input.bots.a) || !isPlainObject(input.bots.b)) {
    fail('bots.a and bots.b are required.');
    return { ok: false, errors };
  }
  const a = input.bots.a;
  const b = input.bots.b;
  for (const [label, bot] of [['a', a], ['b', b]]) {
    if (typeof bot.id !== 'string' || bot.id.length < 1 || bot.id.length > 80) fail(`bots.${label}.id must be a short string.`);
    if (typeof bot.name !== 'string' || bot.name.length < 1 || bot.name.length > 80) fail(`bots.${label}.name must be a short string.`);
    if (bot.family !== undefined && (typeof bot.family !== 'string' || bot.family.length > 80)) fail(`bots.${label}.family must be a short string.`);
    if (bot.version !== undefined && (typeof bot.version !== 'string' || bot.version.length > 40)) fail(`bots.${label}.version must be a short string.`);
  }
  if (a.id === b.id) fail('The two bots must have different ids.');
  const ids = [a.id, b.id];
  const nameOf = { [a.id]: a.name, [b.id]: b.name };

  if (!Array.isArray(input.orders) || input.orders.length !== RULES.orderCount) {
    fail(`orders must contain exactly ${RULES.orderCount} entries.`);
    return { ok: false, errors };
  }
  for (let index = 0; index < input.orders.length; index += 1) {
    const order = input.orders[index];
    if (!isPlainObject(order)) {
      fail(`orders[${index}] is not an object.`);
      continue;
    }
    if (order.index !== index + 1) fail(`orders[${index}].index must be ${index + 1}.`);
    if (!Number.isInteger(order.size) || order.size < RULES.minSize || order.size > RULES.maxSize) {
      fail(`orders[${index}].size is outside ${RULES.minSize}..${RULES.maxSize}.`);
    }
    if (!Number.isInteger(order.ceiling) || order.ceiling < RULES.minCeiling || order.ceiling > RULES.maxCeiling) {
      fail(`orders[${index}].ceiling is outside ${RULES.minCeiling}..${RULES.maxCeiling}.`);
    }
    if (!Number.isInteger(order.size) || order.cost !== order.size * RULES.unitCost) {
      fail(`orders[${index}].cost must be ${RULES.unitCost} times its size.`);
    }
  }
  if (input.orders[0] && canonicalJson(input.orders) !== canonicalJson(generateOrders(input.seed))) {
    fail('orders do not match the deterministic order sequence for this seed.');
  }

  if (!Array.isArray(input.halves) || input.halves.length !== RULES.halves) {
    fail(`halves must contain exactly ${RULES.halves} entries.`);
    return { ok: false, errors };
  }

  const recomputedTotals = { [a.id]: 0, [b.id]: 0 };
  for (let halfIndex = 0; halfIndex < RULES.halves; halfIndex += 1) {
    const half = input.halves[halfIndex];
    if (!isPlainObject(half)) {
      fail(`halves[${halfIndex}] is not an object.`);
      continue;
    }
    const expectedSeats = halfIndex === 0 ? ids : [b.id, a.id];
    if (!Array.isArray(half.seats) || half.seats[0] !== expectedSeats[0] || half.seats[1] !== expectedSeats[1]) {
      fail(`halves[${halfIndex}].seats must be [${expectedSeats.join(', ')}].`);
    }
    if (half.half !== halfIndex + 1) fail(`halves[${halfIndex}].half must be ${halfIndex + 1}.`);
    if (half.startCapacity !== RULES.startCapacity) fail(`halves[${halfIndex}].startCapacity must be ${RULES.startCapacity}.`);
    if (!Array.isArray(half.events) || half.events.length !== RULES.orderCount) {
      fail(`halves[${halfIndex}].events must contain ${RULES.orderCount} entries.`);
      continue;
    }
    const state = {
      [expectedSeats[0]]: { capacity: RULES.startCapacity, score: 0, ordersWon: 0, unitsWon: 0 },
      [expectedSeats[1]]: { capacity: RULES.startCapacity, score: 0, ordersWon: 0, unitsWon: 0 },
    };
    for (let orderIndex = 0; orderIndex < RULES.orderCount; orderIndex += 1) {
      const event = half.events[orderIndex];
      const order = input.orders[orderIndex];
      if (!isPlainObject(event)) {
        fail(`halves[${halfIndex}].events[${orderIndex}] is not an object.`);
        continue;
      }
      if (event.orderIndex !== order.index) fail(`halves[${halfIndex}].events[${orderIndex}].orderIndex must be ${order.index}.`);
      if (event.size !== order.size || event.ceiling !== order.ceiling || event.cost !== order.cost) {
        fail(`halves[${halfIndex}].events[${orderIndex}] does not match its order.`);
      }
      if (!Array.isArray(event.bids) || event.bids.length !== 2) {
        fail(`halves[${halfIndex}].events[${orderIndex}].bids must have two entries.`);
        continue;
      }
      const entries = [];
      let bidsShapeOk = true;
      for (let i = 0; i < 2; i += 1) {
        const recorded = event.bids[i];
        const expectedId = expectedSeats[i];
        if (!isPlainObject(recorded) || recorded.botId !== expectedId || recorded.seat !== i) {
          fail(`halves[${halfIndex}].events[${orderIndex}].bids[${i}] is not ${expectedId} in seat ${i}.`);
          bidsShapeOk = false;
          continue;
        }
        if (!('submitted' in recorded)) {
          fail(`halves[${halfIndex}].events[${orderIndex}].bids[${i}].submitted is required.`);
          bidsShapeOk = false;
          continue;
        }
        entries.push({ botId: expectedId, seat: i, submitted: recorded.submitted, capacity: state[expectedId].capacity });
      }
      if (!bidsShapeOk || entries.length !== 2) continue;
      const resolved = resolveBids(order, entries, nameOf);
      for (let i = 0; i < 2; i += 1) {
        const recorded = event.bids[i];
        const truth = resolved.bids[i];
        if (recorded.valid !== truth.valid || recorded.bid !== truth.bid) {
          fail(`halves[${halfIndex}].events[${orderIndex}].bids[${i}] has an inconsistent validity or bid.`);
        }
      }
      if (event.winnerId !== resolved.winnerId || event.winnerSeat !== resolved.winnerSeat) {
        fail(`halves[${halfIndex}].events[${orderIndex}] names the wrong winner.`);
      }
      if (event.winningBid !== resolved.winningBid || event.profit !== resolved.profit) {
        fail(`halves[${halfIndex}].events[${orderIndex}] has the wrong winning bid or profit.`);
      }
      if (resolved.winnerId !== null) {
        const winner = state[resolved.winnerId];
        winner.capacity -= order.size;
        winner.score += resolved.profit;
        winner.ordersWon += 1;
        winner.unitsWon += order.size;
        if (winner.capacity < 0) fail(`halves[${halfIndex}].events[${orderIndex}] spends capacity twice.`);
      }
      for (const id of ids) {
        if (!isPlainObject(event.scores) || event.scores[id] !== state[id].score) {
          fail(`halves[${halfIndex}].events[${orderIndex}].scores[${id}] is inconsistent.`);
        }
        if (!isPlainObject(event.capacities) || event.capacities[id] !== state[id].capacity) {
          fail(`halves[${halfIndex}].events[${orderIndex}].capacities[${id}] is inconsistent.`);
        }
      }
    }
    if (!isPlainObject(half.final)) {
      fail(`halves[${halfIndex}].final is required.`);
    } else {
      for (const id of ids) {
        if (half.final.scores?.[id] !== state[id].score) fail(`halves[${halfIndex}].final.scores[${id}] is inconsistent.`);
        if (half.final.capacities?.[id] !== state[id].capacity) fail(`halves[${halfIndex}].final.capacities[${id}] is inconsistent.`);
        if (half.final.ordersWon !== undefined && half.final.ordersWon[id] !== state[id].ordersWon) {
          fail(`halves[${halfIndex}].final.ordersWon[${id}] is inconsistent.`);
        }
        if (half.final.unitsWon !== undefined && half.final.unitsWon[id] !== state[id].unitsWon) {
          fail(`halves[${halfIndex}].final.unitsWon[${id}] is inconsistent.`);
        }
      }
    }
    recomputedTotals[a.id] += state[a.id].score;
    recomputedTotals[b.id] += state[b.id].score;
  }

  if (!isPlainObject(input.totals) || input.totals[a.id] !== recomputedTotals[a.id] || input.totals[b.id] !== recomputedTotals[b.id]) {
    fail('totals do not equal the sum of the two half-scores.');
  }
  const expectedWinner = recomputedTotals[a.id] === recomputedTotals[b.id] ? null : recomputedTotals[a.id] > recomputedTotals[b.id] ? a.id : b.id;
  const expectedResult = expectedWinner === null ? 'draw' : expectedWinner === a.id ? 'A' : 'B';
  if (input.winnerId !== expectedWinner) fail('winnerId does not match the total score.');
  if (input.result !== expectedResult) fail('result does not match the total score.');

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, errors: [], log: input };
}

// ---------------------------------------------------------------------------
// Round-robin league and version comparison
// ---------------------------------------------------------------------------

function emptyRecord(bot) {
  return {
    bot: botDescriptor(bot),
    wins: 0,
    draws: 0,
    losses: 0,
    points: 0,
    duels: 0,
    scoreFor: 0,
    scoreAgainst: 0,
    ordersWon: 0,
    unitsWon: 0,
    averageScore: 0,
    averageMargin: 0,
  };
}

function applyDuel(records, log) {
  const { a, b } = log.bots;
  const scoreA = log.totals[a.id];
  const scoreB = log.totals[b.id];
  for (const [bot, own, other, ownScore, otherScore] of [
    [a, a.id, b.id, scoreA, scoreB],
    [b, b.id, a.id, scoreB, scoreA],
  ]) {
    const record = records.get(bot.id);
    if (!record) continue;
    record.duels += 1;
    record.scoreFor += ownScore;
    record.scoreAgainst += otherScore;
    if (ownScore > otherScore) {
      record.wins += 1;
      record.points += 3;
    } else if (ownScore === otherScore) {
      record.draws += 1;
      record.points += 1;
    } else {
      record.losses += 1;
    }
    for (const half of log.halves) {
      const id = log.bots.a.id === bot.id ? log.bots.a.id : log.bots.b.id;
      record.ordersWon += half.final.ordersWon[id] ?? 0;
      record.unitsWon += half.final.unitsWon[id] ?? 0;
    }
  }
}

/**
 * Round-robin: every unordered pair meets once per seed; every duel itself
 * contains both seat orders. League points are 3 / 1 / 0.
 */
export function runLeague(bots, seeds = LEAGUE_SEEDS) {
  if (!Array.isArray(bots) || bots.length < 2) throw new Error('A league needs at least two bots.');
  const records = new Map(bots.map((bot) => [String(bot.id), emptyRecord(bot)]));
  const duels = [];
  for (let i = 0; i < bots.length; i += 1) {
    for (let j = i + 1; j < bots.length; j += 1) {
      for (const seed of seeds) {
        const log = simulateDuel(seed, bots[i], bots[j]);
        duels.push(log);
        applyDuel(records, log);
      }
    }
  }
  const table = [...records.values()].map((record) => ({
    ...record,
    averageScore: record.duels === 0 ? 0 : record.scoreFor / record.duels,
    averageMargin: record.duels === 0 ? 0 : (record.scoreFor - record.scoreAgainst) / record.duels,
  }));
  table.sort((x, y) => y.points - x.points
    || y.wins - x.wins
    || y.averageScore - x.averageScore
    || x.losses - y.losses
    || x.bot.name.localeCompare(y.bot.name));
  return {
    seeds: seeds.map(normalizeSeed),
    table,
    duels,
    format: 'botarena.league/v1',
  };
}

function aggregateVersion(bot, opponents, seeds, createLog) {
  const record = emptyRecord(bot);
  const logs = [];
  for (const opponent of opponents) {
    for (const seed of seeds) {
      const log = createLog(seed, opponent);
      logs.push(log);
      applyDuel(new Map([[String(bot.id), record]]), log);
    }
  }
  record.averageScore = record.duels === 0 ? 0 : record.scoreFor / record.duels;
  record.averageMargin = record.duels === 0 ? 0 : (record.scoreFor - record.scoreAgainst) / record.duels;
  return { record, logs };
}

function targetEvent(log, botId, halfIndex, orderIndex) {
  const half = log.halves[halfIndex];
  const event = half.events[orderIndex];
  const bid = event.bids.find((entry) => entry.botId === botId);
  const won = event.winnerId === botId;
  return { event, bid, won, profit: won ? event.profit : 0 };
}

/**
 * Run version X and version Y against the same opponents on the same seeds,
 * then list every half-order whose winner or X/Y profit changed between runs.
 */
export function compareVersions({ xBot, yBot, opponents, seeds }) {
  if (!xBot || !yBot) throw new Error('Both versions are required.');
  if (!Array.isArray(opponents) || opponents.length !== 3) throw new Error('Pick exactly three opponents.');
  const normalizedSeeds = (seeds ?? LEAGUE_SEEDS).map(normalizeSeed);
  const x = aggregateVersion(xBot, opponents, normalizedSeeds, (seed, opponent) => simulateDuel(seed, xBot, opponent));
  const y = aggregateVersion(yBot, opponents, normalizedSeeds, (seed, opponent) => simulateDuel(seed, yBot, opponent));

  const changedOrders = [];
  for (let opponentIndex = 0; opponentIndex < opponents.length; opponentIndex += 1) {
    const opponent = opponents[opponentIndex];
    for (let seedIndex = 0; seedIndex < normalizedSeeds.length; seedIndex += 1) {
      const seed = normalizedSeeds[seedIndex];
      const xLog = x.logs[opponentIndex * normalizedSeeds.length + seedIndex];
      const yLog = y.logs[opponentIndex * normalizedSeeds.length + seedIndex];
      for (let halfIndex = 0; halfIndex < RULES.halves; halfIndex += 1) {
        for (let orderIndex = 0; orderIndex < RULES.orderCount; orderIndex += 1) {
          const xRun = targetEvent(xLog, xBot.id, halfIndex, orderIndex);
          const yRun = targetEvent(yLog, yBot.id, halfIndex, orderIndex);
          const winnerChanged = xRun.event.winnerId !== yRun.event.winnerId;
          const profitChanged = xRun.profit !== yRun.profit;
          if (!winnerChanged && !profitChanged) continue;
          const name = (id) => (id === null ? 'No winner' : id === xBot.id ? `X · ${xBot.name}` : id === yBot.id ? `Y · ${yBot.name}` : id === opponent.id ? opponent.name : id);
          changedOrders.push({
            seed,
            opponentId: opponent.id,
            opponentName: opponent.name,
            half: halfIndex + 1,
            orderIndex: orderIndex + 1,
            size: xRun.event.size,
            ceiling: xRun.event.ceiling,
            xBid: xRun.bid.bid,
            yBid: yRun.bid.bid,
            xBidValid: xRun.bid.valid,
            yBidValid: yRun.bid.valid,
            xWinner: name(xRun.event.winnerId),
            yWinner: name(yRun.event.winnerId),
            xProfit: xRun.profit,
            yProfit: yRun.profit,
            deltaProfit: yRun.profit - xRun.profit,
          });
        }
      }
    }
  }

  const delta = {
    wins: y.record.wins - x.record.wins,
    draws: y.record.draws - x.record.draws,
    losses: y.record.losses - x.record.losses,
    points: y.record.points - x.record.points,
    scoreFor: y.record.scoreFor - x.record.scoreFor,
    averageScore: y.record.averageScore - x.record.averageScore,
  };
  return {
    seeds: normalizedSeeds,
    opponents: opponents.map(botDescriptor),
    x: { bot: botDescriptor(xBot), record: x.record, logs: x.logs },
    y: { bot: botDescriptor(yBot), record: y.record, logs: y.logs },
    delta,
    changedOrders,
  };
}
