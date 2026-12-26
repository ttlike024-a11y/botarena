// Five reference strategies, each shipped in two deterministic versions.
// A bot is a plain object with one required method: chooseBid(view) -> number | null.

import { mulberry32, RULES } from './core.js';

export const BOT_FAMILIES = Object.freeze([
  { id: 'sprint', name: 'Sprint', color: '#df4b26', blurb: 'Buys volume at the floor: the cheapest legal bid, order after order.' },
  { id: 'marge', name: 'Marge', color: '#bd8614', blurb: 'Hunts fat ceilings and asks for almost all of them.' },
  { id: 'taktik', name: 'Taktik', color: '#0b7b72', blurb: 'Reads capacity pressure and orders left, preferring rich, compact work.' },
  { id: 'zufall', name: 'Zufall-fix', color: '#7551a5', blurb: 'Seeded chaos inside the legal range: repeatable, never predictable.' },
  { id: 'echo', name: 'Echo', color: '#2e63b0', blurb: "Shadows the opponent's revealed bids and overcuts the likely number." },
]);

export const BOT_FAMILY_BY_ID = Object.freeze(Object.fromEntries(BOT_FAMILIES.map((family) => [family.id, family])));

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function canServe(view) {
  return view.me.capacity >= view.order.size && view.order.ceiling >= view.order.cost + 1;
}

function lowestBid(view) {
  return view.order.cost + 1;
}

function mix32(numbers) {
  let hash = 2166136261 >>> 0;
  for (const number of numbers) {
    hash ^= Number(number) >>> 0;
    hash = Math.imul(hash, 16777619) >>> 0;
    hash ^= hash >>> 13;
  }
  return hash >>> 0;
}

// ---------------------------------------------------------------------------
// Sprint: the minimum legal bid
// ---------------------------------------------------------------------------

function sprintV1(view) {
  if (!canServe(view)) return null;
  return lowestBid(view);
}

function sprintV2(view) {
  if (!canServe(view)) return null;
  if (view.me.seat === RULES.seatPriority) return lowestBid(view);
  const overcut = lowestBid(view) + 1;
  return overcut <= view.order.ceiling ? overcut : lowestBid(view);
}

// ---------------------------------------------------------------------------
// Marge: high-margin bids, fewer orders
// ---------------------------------------------------------------------------

function margeV1(view) {
  if (!canServe(view)) return null;
  const margin = view.order.ceiling - view.order.cost;
  if (margin < 7) return null;
  return view.order.ceiling;
}

function margeV2(view) {
  if (!canServe(view)) return null;
  const margin = view.order.ceiling - view.order.cost;
  if (margin < 4) return null;
  const shave = Math.max(1, Math.floor(margin * 0.15));
  return Math.max(view.order.cost + 1, view.order.ceiling - shave);
}

// ---------------------------------------------------------------------------
// Taktik: capacity pressure, order density, and the endgame
// ---------------------------------------------------------------------------

function taktikV1(view) {
  if (!canServe(view)) return null;
  const margin = view.order.ceiling - view.order.cost;
  if (margin < 1) return null;
  const pressure = view.me.capacity / Math.max(1, view.ordersLeft);
  const scarcity = clamp((1 - pressure) / 0.55, 0, 1);
  const density = margin / view.order.size;
  let threshold = 0.9 + 2.2 * scarcity;
  if (view.ordersLeft <= 5) threshold *= 0.45;
  if (density < threshold) return null;
  const factor = 0.18 + 0.32 * (1 - scarcity) + (view.ordersLeft <= 5 ? 0.12 : 0);
  const bid = view.order.cost + Math.max(1, Math.ceil(margin * factor));
  return clamp(bid, view.order.cost + 1, view.order.ceiling);
}

function taktikV2(view) {
  if (!canServe(view)) return null;
  const margin = view.order.ceiling - view.order.cost;
  if (margin < 1) return null;
  if (view.opponent.capacity < view.order.size) return lowestBid(view);
  const pressure = view.me.capacity / Math.max(1, view.ordersLeft);
  const scarcity = clamp((1 - pressure) / 0.55, 0, 1);
  const density = margin / view.order.size;
  let threshold = 0.7 + 1.8 * scarcity;
  if (view.ordersLeft <= 5) threshold *= 0.45;
  if (density < threshold) return null;
  const opponentPressure = clamp(view.opponent.capacity / Math.max(1, view.ordersLeft), 0, 1);
  const factor = 0.14 + 0.22 * (1 - scarcity) + 0.1 * opponentPressure + (view.ordersLeft <= 5 ? 0.14 : 0);
  const bid = view.order.cost + Math.max(1, Math.ceil(margin * factor));
  return clamp(bid, view.order.cost + 1, view.order.ceiling);
}

// ---------------------------------------------------------------------------
// Zufall-fix: seeded pseudo-random legal bids
// ---------------------------------------------------------------------------

function zufallV1(view) {
  if (!canServe(view)) return null;
  const rng = mulberry32(mix32([view.seed, view.halfIndex + 1, view.orderIndex + 1, 0x51ed270b]));
  if (rng() < 0.18) return null;
  const low = view.order.cost + 1;
  return low + Math.floor(rng() * (view.order.ceiling - low + 1));
}

function zufallV2(view) {
  if (!canServe(view)) return null;
  const rng = mulberry32(mix32([view.seed, view.halfIndex + 1, view.orderIndex + 1, 0x9e3779b9]));
  if (rng() < 0.1) return null;
  const low = view.order.cost + 1;
  const first = rng();
  const second = rng();
  const skewed = Math.min(first, second);
  return low + Math.floor(skewed * (view.order.ceiling - low + 1));
}

// ---------------------------------------------------------------------------
// Echo: infer the opponent's bid from the public history
// ---------------------------------------------------------------------------

function opponentRatio(view, recentCount) {
  const valid = view.history.filter((item) => item.opponentValid && item.opponentSubmitted !== null);
  if (valid.length === 0) return { ratio: 0.58, samples: 0 };
  const windowed = recentCount === null ? valid : valid.slice(-recentCount);
  if (recentCount === null || windowed.length <= 1) {
    return {
      ratio: windowed.reduce((sum, item) => sum + item.opponentSubmitted / item.ceiling, 0) / windowed.length,
      samples: windowed.length,
    };
  }
  let weighted = 0;
  let weights = 0;
  windowed.forEach((item, index) => {
    const weight = index + 1;
    weighted += (item.opponentSubmitted / item.ceiling) * weight;
    weights += weight;
  });
  return { ratio: weighted / weights, samples: windowed.length };
}

function echoPrediction(view, recentCount) {
  const estimate = opponentRatio(view, recentCount);
  const predicted = Math.round(estimate.ratio * view.order.ceiling);
  return {
    predicted: clamp(predicted, view.order.cost + 1, view.order.ceiling),
    samples: estimate.samples,
  };
}

function echoV1(view) {
  if (!canServe(view)) return null;
  const margin = view.order.ceiling - view.order.cost;
  if (margin < 2) return null;
  if (view.opponent.capacity < view.order.size) return lowestBid(view);
  const { predicted, samples } = echoPrediction(view, null);
  if (samples === 0) return view.order.cost + Math.max(1, Math.ceil(margin * 0.4));
  if (predicted >= view.order.ceiling) {
    return view.me.seat === RULES.seatPriority ? view.order.ceiling : null;
  }
  return clamp(predicted + 1, view.order.cost + 1, view.order.ceiling);
}

function echoV2(view) {
  if (!canServe(view)) return null;
  const margin = view.order.ceiling - view.order.cost;
  if (margin < 2) return null;
  if (view.opponent.capacity < view.order.size) return lowestBid(view);
  const { predicted, samples } = echoPrediction(view, 5);
  if (samples === 0) return view.order.cost + Math.max(1, Math.ceil(margin * 0.35));
  if (predicted >= view.order.ceiling) {
    return view.me.seat === RULES.seatPriority ? view.order.ceiling : null;
  }
  const overcut = view.me.seat === RULES.seatPriority ? 1 : 2;
  return clamp(predicted + overcut, view.order.cost + 1, view.order.ceiling);
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

function makeBot(familyId, version, strategy, chooseBid) {
  const family = BOT_FAMILY_BY_ID[familyId];
  return Object.freeze({
    id: `${familyId}@${version.slice(1)}`,
    familyId,
    family: family.name,
    name: `${family.name} ${version}`,
    version,
    strategy,
    color: family.color,
    chooseBid,
  });
}

export const BOT_VERSIONS = Object.freeze([
  makeBot('sprint', 'v1', 'Full throttle: always the lowest legal bid.', sprintV1),
  makeBot('sprint', 'v2', 'Seat-smart: in seat 2, overcut the floor by one when possible.', sprintV2),
  makeBot('marge', 'v1', 'Top of ceiling: only orders worth 7+ points of margin, at the full ceiling.', margeV1),
  makeBot('marge', 'v2', 'Wider net: 4+ points of margin, with a small shave off the ceiling.', margeV2),
  makeBot('taktik', 'v1', 'Capacity pressure: rich, compact orders first; lower bids when capacity is scarce.', taktikV1),
  makeBot('taktik', 'v2', 'Opponent-aware pressure: also reacts to the opponent buying power and the endgame.', taktikV2),
  makeBot('zufall', 'v1', 'Uniform seeded draw: pass 18% of the time, otherwise bid anywhere legal.', zufallV1),
  makeBot('zufall', 'v2', 'Low-biased seeded draw: pass 10% of the time, then take the lower of two draws.', zufallV2),
  makeBot('echo', 'v1', 'Long memory: average every valid opponent bid, then overcut it.', echoV1),
  makeBot('echo', 'v2', 'Recent overcut: weight the last five opponent bids and attack from seat 2.', echoV2),
]);

export const BOT_BY_ID = Object.freeze(Object.fromEntries(BOT_VERSIONS.map((bot) => [bot.id, bot])));

export const DEFAULT_LEAGUE_BOTS = Object.freeze(
  BOT_FAMILIES.map((family) => BOT_VERSIONS.find((bot) => bot.familyId === family.id && bot.version === 'v2')),
);

export const DEFAULT_DUEL = Object.freeze({ seed: 20261226, a: 'sprint@2', b: 'taktik@2' });

export function getBot(id) {
  return BOT_BY_ID[id] ?? null;
}

export function versionsForFamily(familyId) {
  return BOT_VERSIONS.filter((bot) => bot.familyId === familyId);
}

export function latestForFamily(familyId) {
  const versions = versionsForFamily(familyId);
  return versions[versions.length - 1] ?? null;
}

export function familyColor(familyName) {
  const family = BOT_FAMILIES.find((item) => item.name === familyName);
  return family?.color ?? '#51616e';
}
