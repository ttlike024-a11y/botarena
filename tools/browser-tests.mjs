// Browser-level checks for BotArena. Starts a local server, drives headless Chrome/Edge
// through the same UI a person uses, and compares engine-visible values with Node results.
// Usage: node tools/browser-tests.mjs

import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

import { launchBrowser } from './browser-cdp.mjs';
import { LEAGUE_SEEDS, compareVersions, runLeague, simulateDuel } from '../game/src/core.js';
import { DEFAULT_LEAGUE_BOTS, getBot, latestForFamily } from '../game/src/bots.js';

const REPO = resolve(fileURLToPath(new URL('..', import.meta.url)));
const checks = [];
function check(name, condition, detail = '') {
  checks.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function openServer() {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [join(REPO, 'tools', 'serve.mjs'), '0'], {
      cwd: REPO,
      stdio: ['ignore', 'pipe', 'inherit'],
      windowsHide: true,
    });
    let output = '';
    const timer = setTimeout(() => reject(new Error('The local server did not start.')), 10000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (match) {
        clearTimeout(timer);
        resolvePromise({ child, url: match[0] });
      }
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

const server = await openServer();
const browser = await launchBrowser({ width: 1280, height: 800 });
const evaluate = (expression) => browser.evaluate(expression);
const click = (selector) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('Missing ${selector.replace(/'/g, "\\'")}'); el.click(); })()`);
const changeValue = (selector, value) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('Missing control'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);

try {
  const defaultA = getBot('sprint@2');
  const defaultB = getBot('taktik@2');
  const defaultDuel = simulateDuel(20261226, defaultA, defaultB);
  const seededDuel = simulateDuel(424242, getBot('zufall@2'), getBot('sprint@2'));
  const league = runLeague(DEFAULT_LEAGUE_BOTS, LEAGUE_SEEDS);
  const defaultCompare = compareVersions({
    xBot: getBot('sprint@1'),
    yBot: getBot('sprint@2'),
    opponents: ['marge', 'taktik', 'zufall'].map((family) => latestForFamily(family)),
    seeds: LEAGUE_SEEDS,
  });
  const xMarge = compareVersions({
    xBot: getBot('marge@1'),
    yBot: getBot('sprint@2'),
    opponents: ['taktik', 'zufall', 'echo'].map((family) => latestForFamily(family)),
    seeds: LEAGUE_SEEDS,
  });

  await browser.navigate(server.url);
  const initial = await evaluate(`({
    h1: document.querySelector('h1')?.textContent,
    seed: document.querySelector('#fp-seed')?.textContent,
    hash: document.querySelector('#fp-hash')?.textContent,
    progress: document.querySelector('.progress-meta')?.innerText,
    title: document.title,
    externalResources: performance.getEntriesByType('resource').map((entry) => entry.name).filter((url) => !url.startsWith(${JSON.stringify(server.url)})),
  })`);
  check('Arena boots with the live duel', initial.h1 === 'The floor clears, bid by bid.' && initial.progress.includes('1 / 60'));
  check('Arena fingerprint matches Node engine', initial.seed === '20261226' && initial.hash === defaultDuel.hash.toUpperCase(), `${initial.seed} / ${initial.hash}`);
  check('App runtime resources are local only', initial.externalResources.length === 0, initial.externalResources.join(', '));

  await click('[data-action="arena-next"]');
  check('Arena step forward reveals the next order', (await text('.progress-meta')).includes('2 / 60'));
  await click('[data-action="arena-toggle"]');
  await delay(700);
  const playingText = await text('.progress-meta');
  const playingLabel = await text('[data-action="arena-toggle"]');
  await click('[data-action="arena-toggle"]');
  const pausedAt = await text('.progress-meta');
  await delay(650);
  const pausedAfter = await text('.progress-meta');
  check('Arena play advances and pause holds', !playingText.includes('2 / 60') && playingLabel === 'Pause' && pausedAt === pausedAfter, pausedAfter.split('\n').pop());

  await click('[data-action="arena-first"]');
  await click('.half-pill[data-half="1"]');
  check('Half switch jumps to order 31 of 60', (await text('.progress-meta')).includes('31 / 60'));
  await click('.order-tile[data-step="35"]');
  check('Order tile jumps to the chosen receipt', (await text('.progress-meta')).includes('36 / 60'));
  const swappedSeats = await evaluate(`[...document.querySelectorAll('.seat-card h3')].map((el) => el.textContent).join(' vs ')`);
  check('Half two swaps the seats', swappedSeats === 'Taktik v2 vs Sprint v2', swappedSeats);
  await click('[data-action="arena-last"]');
  check('Arena reaches the last order', (await text('.progress-meta')).includes('60 / 60') && (await text('[data-action="arena-toggle"]')) === 'Replay');

  await click('.main-nav [data-nav="replay"]');
  const replayInitial = await evaluate(`({ hash: document.querySelector('#fp-hash')?.textContent, step: document.querySelector('.receipt-nav .mono')?.textContent })`);
  check('Replay opens the same seed and hash', replayInitial.hash === defaultDuel.hash.toUpperCase() && replayInitial.step.includes('STEP 1 / 60'));
  await click('.dossier-row[data-step="16"]');
  const receipt17 = await evaluate(`({ top: document.querySelector('.receipt-top .mono')?.textContent, reason: document.querySelector('.reason-block p')?.textContent?.length ?? 0 })`);
  check('Replay can step to a specific order and shows a reason', receipt17.top.includes('HALF 1 · 17 OF 30') && receipt17.reason > 20);

  await changeValue('#replay-seed', '424242');
  const seedChanged = await evaluate(`({ seed: document.querySelector('#fp-seed')?.textContent, hash: document.querySelector('#fp-hash')?.textContent })`);
  check('Replay loads a seeded finished duel', seedChanged.seed === '424242' && seedChanged.hash === simulateDuel(424242, defaultA, defaultB).hash.toUpperCase());
  await changeValue('#replay-a', 'zufall@2');
  await changeValue('#replay-b', 'sprint@2');
  const customReplay = await evaluate(`({ seed: document.querySelector('#fp-seed')?.textContent, hash: document.querySelector('#fp-hash')?.textContent })`);
  check('Replay bot changes reproduce the Node hash', customReplay.seed === '424242' && customReplay.hash === seededDuel.hash.toUpperCase(), customReplay.hash);
  await click('.dossier-half[data-half="1"]');
  await click('.dossier-row[data-step="35"]');
  const halfTwoReceipt = await evaluate(`({
    top: document.querySelector('.receipt-top .mono')?.textContent,
    bids: [...document.querySelectorAll('.bid-plate-main strong')].map((el) => el.textContent),
    reason: document.querySelector('.reason-block p')?.textContent,
  })`);
  check('Swapped half-two tie is explained in Replay', halfTwoReceipt.top.includes('HALF 2 · 06 OF 30') && halfTwoReceipt.bids.every((bid) => bid === '14') && halfTwoReceipt.reason.includes('Tie at 14') && halfTwoReceipt.reason.includes('Sprint v2'), halfTwoReceipt.reason);

  await click('.main-nav [data-nav="leaderboard"]');
  const board = await evaluate(`({
    rows: document.querySelectorAll('.league-table tbody tr').length,
    first: document.querySelector('.league-table tbody tr')?.innerText ?? '',
    method: Boolean(document.querySelector('.league-method')),
    matrixCells: document.querySelectorAll('.matrix-cell').length,
  })`);
  check('Leaderboard shows the five-bot round-robin', board.rows === 5 && board.method && board.matrixCells === 20);
  check('Leaderboard matches the engine leader', board.first.includes(league.table[0].bot.name) && board.first.includes(String(league.table[0].points)), league.table[0].bot.name);

  await click('.main-nav [data-nav="compare"]');
  const compareInitial = await evaluate(`({
    rows: document.querySelectorAll('.changed-table tbody tr').length,
    cards: [...document.querySelectorAll('.version-top h2')].map((el) => el.textContent),
  })`);
  check('Version comparison lists engine changed orders', compareInitial.rows === defaultCompare.changedOrders.length && compareInitial.cards.join('|') === 'Sprint v1|Sprint v2', `${compareInitial.rows} rows`);
  await click('input[name="compare-opponent"][value="zufall"]');
  const twoOpponents = await evaluate(`({ disabled: document.querySelector('.compare-controls button[type="submit"]')?.disabled, empty: Boolean(document.querySelector('.compare-empty')) })`);
  check('Comparison demands exactly three opponents', twoOpponents.disabled && twoOpponents.empty);
  await click('input[name="compare-opponent"][value="echo"]');
  const threeOpponents = await evaluate(`({ disabled: document.querySelector('.compare-controls button[type="submit"]')?.disabled, rows: document.querySelectorAll('.changed-table tbody tr').length })`);
  check('Comparison reruns after a third opponent is chosen', !threeOpponents.disabled && threeOpponents.rows > 0);
  await changeValue('#compare-x', 'marge@1');
  const changedX = await evaluate(`({
    cards: [...document.querySelectorAll('.version-top h2')].map((el) => el.textContent).join('|'),
    checked: [...document.querySelectorAll('input[name="compare-opponent"]:checked')].map((el) => el.value).join(','),
    rows: document.querySelectorAll('.changed-table tbody tr').length,
  })`);
  check('Changing X auto-selects the three allowed opponents', changedX.cards === 'Marge v1|Sprint v2' && changedX.checked === 'taktik,zufall,echo' && changedX.rows === xMarge.changedOrders.length, `${changedX.rows} rows`);

  await click('.main-nav [data-nav="developer"]');
  const devStart = await evaluate(`({
    parsed: (() => { try { JSON.parse(document.querySelector('#log-io').value); return true; } catch { return false; } })(),
    openDisabled: document.querySelector('[data-action="dev-open-replay"]').disabled,
  })`);
  check('Developer workbench starts with a parseable Arena log', devStart.parsed && devStart.openDisabled);
  await click('[data-action="dev-import"]');
  const devValid = await evaluate(`({ cls: document.querySelector('#dev-status .dev-status')?.className, openDisabled: document.querySelector('[data-action="dev-open-replay"]').disabled })`);
  check('Valid JSON import passes hash and schema checks', devValid.cls.includes('is-ok') && !devValid.openDisabled);
  await evaluate(`(() => {
    const ta = document.querySelector('#log-io');
    const log = JSON.parse(ta.value);
    log.totals[log.bots.a.id] += 1;
    ta.value = JSON.stringify(log);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await click('[data-action="dev-import"]');
  const devInvalid = await evaluate(`({ cls: document.querySelector('#dev-status .dev-status')?.className, text: document.querySelector('#dev-status')?.innerText ?? '', openDisabled: document.querySelector('[data-action="dev-open-replay"]').disabled })`);
  check('Edited total is rejected (hash and arithmetic)', devInvalid.cls.includes('is-error') && devInvalid.text.includes('hash') && devInvalid.text.includes('totals') && devInvalid.openDisabled);
  await click('[data-action="dev-refresh"]');
  await click('[data-action="dev-import"]');
  await click('[data-action="dev-open-replay"]');
  const imported = await evaluate(`({ h1: document.querySelector('h1')?.textContent, imported: Boolean(document.querySelector('.imported-flag')), hash: document.querySelector('#fp-hash')?.textContent })`);
  check('Validated imported duel opens in Replay', imported.h1 === 'Every order leaves a paper trail.' && imported.imported && imported.hash === defaultDuel.hash.toUpperCase());

  check('Browser console and runtime are clean', browser.cdp.errors.length === 0, browser.cdp.errors.join(' | '));
} catch (error) {
  checks.push({ name: 'browser test harness', ok: false, detail: error.message });
  console.error(`FAIL browser test harness — ${error.message}`);
} finally {
  await browser.close();
  server.child.kill();
}

const failed = checks.filter((entry) => !entry.ok);
console.log(`\nbrowser checks: ${checks.length - failed.length} passed, ${failed.length} failed`);
if (failed.length > 0) process.exitCode = 1;
