// Render the four submission screenshots from real BotArena engine states.
// Usage: node tools/capture-screenshots.mjs
// Requires a local Chrome/Edge (or CHROME_PATH); the server and browser close on exit.

import { spawn } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchBrowser } from './browser-cdp.mjs';

const REPO = resolve(fileURLToPath(new URL('..', import.meta.url)));
const WIDTH = 1280;
const HEIGHT = 800;
const LIMIT = 262144;
const SHOTS = [
  { name: '1-arena.png', query: '?shot=arena&seed=424242&a=zufall@2&b=sprint@2&step=16' },
  { name: '2-replay.png', query: '?shot=replay&seed=424242&a=zufall@2&b=sprint@2&step=35' },
  { name: '3-leaderboard.png', query: '?shot=leaderboard' },
  { name: '4-compare.png', query: '?shot=compare&x=sprint@1&y=sprint@2&opponents=marge,taktik,zufall' },
];

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(REPO, 'tools', 'serve.mjs'), '0'], {
      cwd: REPO,
      stdio: ['ignore', 'pipe', 'inherit'],
      windowsHide: true,
    });
    let output = '';
    const timer = setTimeout(() => reject(new Error('The local static server did not start in time.')), 10000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (match) {
        clearTimeout(timer);
        resolve({ child, url: match[0] });
      }
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      if (!output.match(/http:\/\/127\.0\.0\.1:\d+\//)) {
        clearTimeout(timer);
        reject(new Error(`The local static server exited with code ${code}.`));
      }
    });
  });
}

function pngInfo(file) {
  const bytes = readFileSync(file);
  const signature = bytes.subarray(0, 8).toString('hex');
  if (signature !== '89504e470d0a1a0a') throw new Error(`${file} is not a PNG.`);
  return { bytes: statSync(file).size, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

const server = await startServer();
const browser = await launchBrowser({ width: WIDTH, height: HEIGHT });
let failed = false;
try {
  for (const shot of SHOTS) {
    await browser.navigate(`${server.url}${shot.query}`);
    const file = join(REPO, 'screenshots', shot.name);
    await browser.screenshot(file);
    const info = pngInfo(file);
    if (info.width !== WIDTH || info.height !== HEIGHT) throw new Error(`${shot.name} is ${info.width}x${info.height}, expected ${WIDTH}x${HEIGHT}.`);
    if (info.bytes > LIMIT) throw new Error(`${shot.name} is ${info.bytes} bytes; the kit limit is ${LIMIT}.`);
    console.log(`${shot.name}: ${info.width}x${info.height}, ${info.bytes} bytes`);
  }
  if (browser.cdp.errors.length > 0) {
    failed = true;
    console.error('Browser errors:');
    for (const error of browser.cdp.errors) console.error(`  ${error}`);
  }
} catch (error) {
  failed = true;
  console.error(`capture-screenshots: ${error.message}`);
} finally {
  await browser.close();
  server.child.kill();
}
if (failed) process.exitCode = 1;
