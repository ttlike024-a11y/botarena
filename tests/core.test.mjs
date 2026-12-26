import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LEAGUE_SEEDS,
  RULES,
  canonicalJson,
  compareVersions,
  fnv1a64,
  generateOrders,
  inspectBid,
  resolveBids,
  runLeague,
  simulateDuel,
  validateDuelLog,
  verifyDuelHash,
  withDuelHash,
} from '../game/src/core.js';
import { BOT_VERSIONS, DEFAULT_LEAGUE_BOTS, getBot, latestForFamily } from '../game/src/bots.js';

const A = getBot('sprint@2');
const B = getBot('taktik@2');

function eventFor(duel, step) {
  const half = Math.floor(step / RULES.orderCount);
  const index = step % RULES.orderCount;
  return duel.halves[half].events[index];
}

test('order generator: 30 orders, size 1..5, ceiling 8..28, cost = 3 x size, seeded', () => {
  for (let seed = 0; seed < 300; seed += 1) {
    const orders = generateOrders(seed);
    assert.equal(orders.length, 30);
    for (const order of orders) {
      assert.ok(Number.isInteger(order.size) && order.size >= 1 && order.size <= 5, `size ${order.size}`);
      assert.ok(Number.isInteger(order.ceiling) && order.ceiling >= 8 && order.ceiling <= 28, `ceiling ${order.ceiling}`);
      assert.equal(order.cost, order.size * 3);
      assert.ok(order.ceiling > order.cost, 'every order has a legal integer bid');
    }
    assert.deepEqual(generateOrders(seed), orders);
  }
  const orders = generateOrders(20261226);
  assert.deepEqual(new Set(orders.map((order) => order.size)), new Set([1, 2, 3, 4, 5]));
  assert.ok(new Set(orders.map((order) => order.ceiling)).size > 10);
  assert.notDeepEqual(generateOrders(20261226), generateOrders(424242));
});

test('bid validation enforces floor, ceiling, integer and capacity', () => {
  const order = { index: 1, size: 3, ceiling: 14, cost: 9 };
  assert.deepEqual(inspectBid(null, order, 24), { bid: null, valid: false, note: 'Passed.' });
  assert.equal(inspectBid(9, order, 24).valid, false, 'equal to cost is invalid');
  assert.equal(inspectBid(10, order, 24).valid, true);
  assert.equal(inspectBid(14, order, 24).valid, true);
  assert.equal(inspectBid(15, order, 24).valid, false, 'above ceiling');
  assert.equal(inspectBid(10.5, order, 24).valid, false, 'non-integer');
  assert.equal(inspectBid(10, order, 2).valid, false, 'not enough capacity');
  assert.equal(inspectBid(10, order, 3).valid, true, 'exactly enough capacity');
  assert.equal(inspectBid('10', order, 24).valid, false, 'string is not an integer bid');
});

test('lowest valid bid wins; seat priority breaks an exact tie; invalid bids are passes', () => {
  const order = { index: 8, size: 2, ceiling: 18, cost: 6 };
  const low = resolveBids(order, [
    { botId: 'a', seat: 0, submitted: 9, capacity: 24 },
    { botId: 'b', seat: 1, submitted: 12, capacity: 24 },
  ], { a: 'Alpha', b: 'Beta' });
  assert.equal(low.winnerId, 'a');
  assert.equal(low.profit, 3);
  assert.equal(low.tieBreak, false);

  const tie = resolveBids(order, [
    { botId: 'a', seat: 0, submitted: 10, capacity: 24 },
    { botId: 'b', seat: 1, submitted: 10, capacity: 24 },
  ], { a: 'Alpha', b: 'Beta' });
  assert.equal(tie.winnerId, 'a');
  assert.equal(tie.tieBreak, true);
  assert.match(tie.reason, /Tie at 10/);

  const seatTwoTie = resolveBids(order, [
    { botId: 'a', seat: 1, submitted: 10, capacity: 24 },
    { botId: 'b', seat: 0, submitted: 10, capacity: 24 },
  ]);
  assert.equal(seatTwoTie.winnerId, 'b', 'seat 0 wins the tie wherever it is listed');

  const invalidCheap = resolveBids(order, [
    { botId: 'a', seat: 0, submitted: 6, capacity: 24 },
    { botId: 'b', seat: 1, submitted: 13, capacity: 24 },
  ]);
  assert.equal(invalidCheap.winnerId, 'b');
  assert.equal(invalidCheap.profit, 7);

  const noSale = resolveBids(order, [
    { botId: 'a', seat: 0, submitted: null, capacity: 24 },
    { botId: 'b', seat: 1, submitted: 99, capacity: 24 },
  ]);
  assert.equal(noSale.winnerId, null);
  assert.equal(noSale.profit, 0);
  assert.equal(noSale.bids.every((entry) => entry.valid === false && entry.bid === null), true);
});

test('same seed and same bots produce the same full log and FNV-1a hash', () => {
  const first = simulateDuel(20261226, A, B);
  const second = simulateDuel(20261226, A, B);
  assert.equal(first.hash, second.hash);
  assert.deepEqual(first, second);
  assert.equal(first.hash.length, 16);
  assert.match(first.hash, /^[0-9a-f]{16}$/);
  assert.equal(verifyDuelHash(first), true);
  assert.equal(fnv1a64(''), 'cbf29ce484222325');
  assert.equal(fnv1a64('hello'), 'a430d84680aabd0b');
  assert.equal(fnv1a64('foobar'), '85944171f73967e8');
  const differentSeed = simulateDuel(424242, A, B);
  assert.notEqual(first.hash, differentSeed.hash);
});

test('a duel has two 30-order halves, swapped seats, resets, valid accounting and a total winner', () => {
  const duel = simulateDuel(20261226, A, B);
  assert.equal(duel.format, RULES.format);
  assert.equal(duel.orders.length, 30);
  assert.equal(duel.halves.length, 2);
  assert.deepEqual(duel.halves[0].seats, [A.id, B.id]);
  assert.deepEqual(duel.halves[1].seats, [B.id, A.id]);
  let sumA = 0;
  let sumB = 0;
  for (const half of duel.halves) {
    assert.equal(half.startCapacity, 24);
    const state = Object.fromEntries(half.seats.map((id) => [id, { score: 0, capacity: 24, ordersWon: 0, unitsWon: 0 }]));
    for (const [eventIndex, event] of half.events.entries()) {
      assert.equal(event.orderIndex, eventIndex + 1);
      const order = duel.orders[eventIndex];
      assert.equal(event.size, order.size);
      assert.equal(event.ceiling, order.ceiling);
      assert.equal(event.cost, order.cost);
      assert.equal(event.bids.length, 2);
      for (const [bidIndex, bid] of event.bids.entries()) {
        assert.equal(bid.seat, bidIndex);
        assert.equal(bid.botId, half.seats[bidIndex]);
        if (bid.valid) {
          assert.ok(Number.isInteger(bid.bid));
          assert.ok(bid.bid > order.cost && bid.bid <= order.ceiling);
        } else {
          assert.equal(bid.bid, null);
        }
      }
      if (event.winnerId !== null) {
        assert.equal(event.winnerSeat, half.seats.indexOf(event.winnerId));
        assert.ok(event.winnerSeat === 0 || event.winnerSeat === 1);
        assert.ok(event.profit === event.winningBid - order.cost && event.profit > 0);
        const winner = state[event.winnerId];
        winner.capacity -= order.size;
        winner.score += event.profit;
        winner.ordersWon += 1;
        winner.unitsWon += order.size;
        assert.ok(winner.capacity >= 0);
      } else {
        assert.equal(event.winnerSeat, null);
        assert.equal(event.profit, 0);
      }
      for (const id of [A.id, B.id]) {
        assert.equal(event.scores[id], state[id].score);
        assert.equal(event.capacities[id], state[id].capacity);
      }
      assert.equal(typeof event.reason, 'string');
      assert.ok(event.reason.length > 10);
    }
    for (const id of [A.id, B.id]) {
      assert.equal(half.final.scores[id], state[id].score);
      assert.equal(half.final.capacities[id], state[id].capacity);
      assert.equal(half.final.ordersWon[id], state[id].ordersWon);
      assert.equal(half.final.unitsWon[id], state[id].unitsWon);
    }
    sumA += state[A.id].score;
    sumB += state[B.id].score;
  }
  assert.deepEqual(duel.totals, { [A.id]: sumA, [B.id]: sumB });
  assert.equal(duel.winnerId, sumA === sumB ? null : sumA > sumB ? A.id : B.id);
  assert.equal(duel.result, sumA === sumB ? 'draw' : sumA > sumB ? 'A' : 'B');
  assert.equal(validateDuelLog(duel).ok, true);
});

test('all five bot families (and both versions of each) finish every order of a duel', () => {
  const seeds = [0, 7, 20261226, 424242, 8675309];
  for (const bot of BOT_VERSIONS) {
    for (const seed of seeds) {
      const opponent = bot.familyId === 'sprint' ? A : getBot('sprint@2');
      const duel = simulateDuel(seed, bot, opponent.id === bot.id ? getBot('taktik@2') : opponent);
      assert.equal(duel.halves[0].events.length, 30, `${bot.id} half 1`);
      assert.equal(duel.halves[1].events.length, 30, `${bot.id} half 2`);
      assert.equal(validateDuelLog(duel).ok, true, `${bot.id} seed ${seed}`);
      assert.equal(verifyDuelHash(duel), true);
    }
  }
  for (let i = 0; i < DEFAULT_LEAGUE_BOTS.length; i += 1) {
    for (let j = i + 1; j < DEFAULT_LEAGUE_BOTS.length; j += 1) {
      for (const seed of LEAGUE_SEEDS) {
        const duel = simulateDuel(seed, DEFAULT_LEAGUE_BOTS[i], DEFAULT_LEAGUE_BOTS[j]);
        assert.equal(duel.halves[0].events.length, 30);
        assert.equal(duel.halves[1].events.length, 30);
        assert.equal(duel.orders.length, 30);
        assert.equal(validateDuelLog(duel).ok, true);
      }
    }
  }
});

test('the same bot id cannot face itself', () => {
  assert.throws(() => simulateDuel(1, A, A), /different bot ids/);
});

test('import validation catches a bad hash, edited totals and a missing field; canonical reordering still passes', () => {
  const duel = simulateDuel(8675309, A, B);
  assert.equal(validateDuelLog(duel).ok, true);

  const badHash = { ...duel, hash: '0'.repeat(16) };
  const badHashResult = validateDuelLog(badHash);
  assert.equal(badHashResult.ok, false);
  assert.ok(badHashResult.errors.some((error) => /hash|contents/i.test(error)));

  const edited = structuredClone(duel);
  edited.totals[A.id] += 1;
  const editedResult = validateDuelLog(edited);
  assert.equal(editedResult.ok, false);
  assert.ok(editedResult.errors.some((error) => /hash/i.test(error)));

  const rehashedCheat = withDuelHash({ ...edited, hash: undefined });
  const cheatResult = validateDuelLog(rehashedCheat);
  assert.equal(cheatResult.ok, false, 'recomputing the hash does not hide an inconsistent total');
  assert.ok(cheatResult.errors.some((error) => /totals|inconsistent/i.test(error)));

  const missing = structuredClone(duel);
  delete missing.halves;
  assert.equal(validateDuelLog(missing).ok, false);

  const reordered = Object.fromEntries(Object.entries(duel).reverse());
  reordered.orders = duel.orders.map((order) => ({ cost: order.cost, ceiling: order.ceiling, size: order.size, index: order.index }));
  assert.equal(validateDuelLog(reordered).ok, true, 'canonical hashing ignores JSON key order');
  assert.notEqual(canonicalJson(reordered), JSON.stringify(reordered));
  assert.equal(verifyDuelHash(reordered), true);
});

test('round-robin league: every pair meets on every seed, both seats in every duel, 3/1/0 scoring, averages', () => {
  const league = runLeague(DEFAULT_LEAGUE_BOTS, LEAGUE_SEEDS);
  assert.equal(league.table.length, 5);
  assert.equal(league.duels.length, 30);
  assert.equal(league.seeds.length, 3);
  const pairCounts = new Map();
  for (const duel of league.duels) {
    assert.equal(duel.orders.length, 30);
    assert.deepEqual(duel.halves[1].seats, [...duel.halves[0].seats].reverse());
    const key = [duel.bots.a.id, duel.bots.b.id].sort().join('|');
    pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
  }
  assert.equal(pairCounts.size, 10);
  assert.ok([...pairCounts.values()].every((count) => count === 3));
  for (const record of league.table) {
    assert.equal(record.duels, 12);
    assert.equal(record.wins + record.draws + record.losses, 12);
    assert.equal(record.points, record.wins * 3 + record.draws);
    assert.ok(Math.abs(record.averageScore - record.scoreFor / record.duels) < 1e-12);
    assert.equal(record.ordersWon + record.unitsWon > 0, true);
  }
  const totalWins = league.table.reduce((sum, record) => sum + record.wins, 0);
  const totalDraws = league.table.reduce((sum, record) => sum + record.draws, 0);
  const totalLosses = league.table.reduce((sum, record) => sum + record.losses, 0);
  assert.equal(totalWins, totalLosses);
  assert.equal(totalWins + totalDraws + totalLosses, 60);
});

test('version comparison uses the same three opponents and seeds, reports deltas and changed orders', () => {
  const opponents = ['marge', 'taktik', 'zufall'].map((id) => latestForFamily(id));
  const result = compareVersions({ xBot: getBot('sprint@1'), yBot: getBot('sprint@2'), opponents, seeds: LEAGUE_SEEDS });
  assert.equal(result.x.record.duels, 9);
  assert.equal(result.y.record.duels, 9);
  assert.equal(result.x.record.wins + result.x.record.draws + result.x.record.losses, 9);
  assert.equal(result.y.record.points - result.x.record.points, result.delta.points);
  assert.ok(result.changedOrders.length > 0);
  for (const row of result.changedOrders) {
    assert.ok(result.seeds.includes(row.seed));
    assert.ok(row.half === 1 || row.half === 2);
    assert.ok(row.orderIndex >= 1 && row.orderIndex <= 30);
    assert.ok(result.opponents.some((opponent) => opponent.id === row.opponentId));
    assert.ok(row.xProfit >= 0 && row.yProfit >= 0);
    assert.equal(row.deltaProfit, row.yProfit - row.xProfit);
  }
  assert.throws(() => compareVersions({ xBot: A, yBot: B, opponents: opponents.slice(0, 2), seeds: LEAGUE_SEEDS }), /exactly three/);

  const same = compareVersions({ xBot: getBot('sprint@2'), yBot: getBot('sprint@2'), opponents, seeds: LEAGUE_SEEDS });
  assert.equal(same.changedOrders.length, 0);
  assert.deepEqual(same.delta, { wins: 0, draws: 0, losses: 0, points: 0, scoreFor: 0, averageScore: 0 });
});
