# BotArena

A replayable sealed-bid delivery arena for autonomous bots: 30 orders, two seat-swapped halves, five deterministic bot families, a round-robin league and an order-level version diff. The app is plain static files, runs offline in desktop Chrome, and ships its engine source beside the UI.

[![make.fun bounty](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)

[![make.fun rank](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/ttlike024-a11y/botarena/rank.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b) [![make.fun reward](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/ttlike024-a11y/botarena/reward.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)

## Open the app

No build step and no install. Chrome does not load ES modules from a `file://` page, so serve the static `game/` folder with any local HTTP server:

```sh
node tools/serve.mjs
# open http://127.0.0.1:8080/
```

The same command works with `python -m http.server 8080 --directory game`. The app makes no runtime network request: HTML, CSS, JavaScript and the inline SVG favicon are all inside `game/`.

The five screens are:

- **Arena** — pick two bots and a seed, then play, pause, step forward and back, or click any order tile. Both sealed bids, the winner, the reason, remaining capacity and running scores stay visible.
- **Replay** — open any finished duel by seed and bots, or use the Arena tape, and step through all 60 order receipts. The seed and the FNV-1a log hash sit in the large fingerprint strip on Arena and Replay.
- **Leaderboard** — every pair of the five current bots meets on three seeds; each duel already contains both seat orders. Wins pay 3 points, draws 1, losses 0, with average score and average margin per duel.
- **Version compare** — run version X and version Y against the same three opponents on the same seeds, then inspect the league-point delta and every half-order whose winner or profit changed.
- **Developer** — the bot contract and state reference, plus a full-duel JSON workbench. Import is accepted only after schema and hash validation.

## The game

| Rule | Value |
| --- | --- |
| Orders per duel | 30, in two halves |
| Order size | 1–5 capacity units |
| Price ceiling | 8–28 points; the seeded generator keeps `ceiling > 3 × size` so every order has a legal bid |
| Bot capacity | 24 units at the start of each half |
| Cost | 3 points per capacity unit |
| Bid | one sealed integer, or pass |
| Valid bid | integer, `cost < bid ≤ ceiling`, and enough capacity for the order's size |
| Winner | lowest valid bid; seat 1 wins an exact tie |
| Winner's result | capacity −= order size; score += bid − cost |
| Duel | the same 30 orders are played in two halves; seats swap for half 2; capacity and half-score reset; the two half-scores add |
| Match result | higher total score wins; equal totals are a draw |

Every bid is revealed at the same time. An invalid bid is logged with its reason and treated as a pass. A round with no valid bid leaves both capacities untouched.

## Built-in bots

Each family has two deterministic versions. The leaderboard uses the latest version of each family; Version compare can select any of the ten registered versions.

| Family | Versions | Behaviour |
| --- | --- | --- |
| **Sprint** | v1, v2 | Buys volume: `cost + 1` at every legal opportunity. v2 overcuts the floor by one from seat 2 when the ceiling allows it. |
| **Marge** | v1, v2 | Hunts margin. v1 takes 7+ point ceilings at the full ceiling; v2 widens the net to 4+ points and shaves a little off the ceiling. |
| **Taktik** | v1, v2 | Reads capacity pressure, orders left and endgame urgency, preferring rich orders per capacity unit. v2 also reacts to the opponent's remaining buying power. |
| **Zufall-fix** | v1, v2 | Seeded pseudo-random legal bids; v1 is a uniform draw with an 18% pass rate, v2 is a lower-biased draw with a 10% pass rate. |
| **Echo** | v1, v2 | Infers the opponent's revealed bid from history and overcuts it. v1 averages all valid opponent bids; v2 weights the last five and attacks harder from seat 2. |

The five families are distinct strategies, not cosmetic names. Zufall-fix derives every random number from `view.seed`, the half, the order position and a fixed salt, so it repeats exactly.

## Bot interface

A bot is a plain object with one required method:

```js
const MyBot = {
  id: 'mine@1',
  name: 'Mine v1',
  family: 'Mine',
  version: 'v1',
  strategy: 'One sentence about the policy.',
  chooseBid(view) {
    if (view.me.capacity < view.order.size) return null;
    if (view.order.ceiling < view.order.cost + 1) return null;
    return view.order.cost + 2; // an integer, or null to pass
  },
};
```

`chooseBid(view)` is called once for each bot on each order. It returns an integer bid or `null`. It never receives the other bot's current bid. The engine validates the return value, resolves both bids, logs the reason and calls both bots again with the new public state.

`view` has this shape:

```js
{
  seed, half, halfIndex, orderIndex, ordersLeft,
  order: { index, size, ceiling, cost },
  seat,                         // 0 = seat 1 / tie priority, 1 = seat 2
  me: {
    id, name, family, version,
    capacity,                   // units available now
    score,                      // score in this half
    totalScore,                 // this half plus completed halves
  },
  opponent: { /* same shape as me */ },
  history: [
    {
      orderIndex, size, ceiling, cost, winnerId,
      myBid, mySubmitted, myValid,
      opponentBid, opponentSubmitted, opponentValid,
      myProfit, myCapacity, opponentCapacity,
    },
  ],
}
```

`orderIndex` is zero-based; `order.index` is one-based. `history` contains only earlier orders already revealed in the current half. The opponent's current bid is never present.

To add a bot:

1. Add a bot object like the one above to `BOT_VERSIONS` in [`game/src/bots.js`](game/src/bots.js).
2. Add a family entry with a color and blurb to `BOT_FAMILIES` there if you want it in the compare controls and league table.
3. Keep `chooseBid` pure: no `Math.random()`, clock, DOM, network or module-level mutable state. Use `view.seed` and a local PRNG when you need randomness.
4. Run `npm test`.

The arena calls `simulateDuel()` from [`game/src/core.js`](game/src/core.js); the UI never invents a bid, order or result.

## Determinism and the duel log

- Orders come from `mulberry32(seed)`: size is drawn from 1–5, then the ceiling from the legal `max(8, cost + 1)..28` band.
- A duel log stores the seed, bot descriptors, the 30 orders, both 30-order halves, every sealed submission, validity notes, winner, profit, per-order scores/capacities, final half totals and the duel result.
- The hash is 64-bit FNV-1a over the canonical JSON of the log (sorted object keys, no whitespace), excluding the `hash` field. The algorithm identifier is included in the hashed payload. FNV-1a-64 test vectors: `fnv1a64("") = cbf29ce484222325`, `fnv1a64("hello") = a430d84680aabd0b`.
- Same seed + same two bots always produces the same log and hash. Different seeds produce different order sequences and, in practice, different hashes.
- The Arena's seed controls the order docket only; bot versions are part of the log identity.

A log's shape is:

```json
{
  "format": "botarena.duel/v1",
  "hashAlgorithm": "FNV-1a-64",
  "seed": 20261226,
  "rule": { "orders": 30, "startCapacity": 24, "unitCost": 3, "halves": 2, "seatPriority": 0 },
  "bots": { "a": { "id": "...", "name": "...", "family": "...", "version": "..." }, "b": { } },
  "orders": [{ "index": 1, "size": 5, "ceiling": 19, "cost": 15 }],
  "halves": [
    {
      "half": 1,
      "seats": ["bot-a-id", "bot-b-id"],
      "startCapacity": 24,
      "events": [
        {
          "orderIndex": 1,
          "size": 5,
          "ceiling": 19,
          "cost": 15,
          "bids": [
            { "botId": "bot-a-id", "seat": 0, "submitted": 17, "bid": 17, "valid": true, "note": "Valid sealed bid." },
            { "botId": "bot-b-id", "seat": 1, "submitted": null, "bid": null, "valid": false, "note": "Passed." }
          ],
          "winnerId": "bot-a-id",
          "winnerSeat": 0,
          "winningBid": 17,
          "profit": 2,
          "reason": "Sprint v2 bid 17; Taktik v2 passed. Lowest valid bid wins; profit 2 after the 15-point cost.",
          "scores": { "bot-a-id": 2, "bot-b-id": 0 },
          "capacities": { "bot-a-id": 19, "bot-b-id": 24 }
        }
      ],
      "final": { "scores": {}, "capacities": {}, "ordersWon": {}, "unitsWon": {} }
    }
  ],
  "totals": { "bot-a-id": 32, "bot-b-id": 16 },
  "winnerId": "bot-a-id",
  "result": "A",
  "hash": "16 lowercase hex characters"
}
```

Import validation checks more than the hash. It re-simulates every order from the recorded submissions and recomputes winners, capacity, score, half totals and the duel result, so a re-hashed log with an altered total still fails. Reordering JSON keys remains valid because hashing is canonical.

## Project layout

```text
main.ts                     Node 22 entrypoint: writes game/, screenshots/ and dossier.json
vendor/makefun-game.ts      unchanged make.fun dossier library required by the kit
game/index.html             static shell, inline SVG favicon
game/styles.css             visual system
game/src/core.js            seeded orders, bids, resolution, hash, validation, league, version diff
game/src/bots.js            the five bot families and ten registered versions
game/src/app.js             five screens, controls, JSON workbench, screenshot presets
screenshots/                real browser renders of the game engine state
tests/core.test.mjs         deterministic engine, import, league and version tests
tools/serve.mjs             tiny local static server
tools/browser-cdp.mjs       dependency-free headless Chrome/Edge driver
tools/capture-screenshots.mjs  renders the four screenshots from real game URLs
tools/browser-tests.mjs     browser interaction checks using the same driver
```

## Build the output folder

Node 22.18+ runs the TypeScript entrypoint directly:

```sh
node main.ts out
# or: MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` copies `game/` and `screenshots/` into the selected output folder, removes stale copies of those folders there, and writes `dossier.json` with `buildDossier` from the vendored make.fun library. The grader's default output path is `/output`; the first argument overrides the environment variable.

## Tests and screenshots

```sh
npm test
# or: node --test tests/*.test.mjs
```

The engine suite covers:

- 30 orders with sizes 1–5 and ceilings 8–28 for 300 seeds, with cost = 3 × size and a legal bid on every order;
- bid boundaries (cost floor, ceiling, integer, capacity) and lowest-bid / seat-priority resolution;
- the same seed twice giving an equal full log and FNV-1a hash;
- both 30-order halves, seat swap, capacity reset, winner accounting, total winner and log validation;
- all five families and both versions finishing every order for several seeds;
- bad hash, edited totals and missing fields being rejected, while canonical key reordering passes;
- round-robin pair coverage, 3/1/0 scoring, averages and both seat orders per duel;
- version comparison against exactly three opponents, same seeds, changed-order rows and identical-version zero diff.

The screenshots are rendered from real engine state by a headless Chrome/Edge session, not mock data:

```sh
npm run shots
```

That starts a local server, opens these deterministic states and writes 1280×800 PNGs under `screenshots/`:

- `1-arena.png` — seed 424242, Zufall-fix v2 vs Sprint v2, half 1, order 17: both bots bid 14; seat priority decides.
- `2-replay.png` — the same seed and bots, half 2, order 6: seats are swapped and the tie is awarded the other way.
- `3-leaderboard.png` — the five current bots over the three league seeds.
- `4-compare.png` — Sprint v1 vs Sprint v2 against Marge v2, Taktik v2 and Zufall-fix v2.

Seed and hash are set at 48 px monospace in the fingerprint strip, so they stay readable in the cover and replay thumbnails. Capture requires a local Chrome, Edge, Chromium or `CHROME_PATH`; it is not needed to play the game.

Browser interaction checks can be run the same way:

```sh
npm run test:browser
# or: node tools/browser-tests.mjs
```

They verify play/pause/step, order jumping, hash identity between Arena and Replay, seeded reload, league row counts, opponent-count validation, X/Y changes, JSON import success/failure and opening an imported log in Replay.

## Licence

MIT. See [LICENSE](LICENSE).
