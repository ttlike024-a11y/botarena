// Minimal Chrome DevTools Protocol client for headless screenshots and browser checks.
// Node 22+ and a locally installed Chrome/Chromium; no npm dependencies.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

export function findChrome() {
  const found = CANDIDATES.find((candidate) => existsSync(candidate));
  if (!found) throw new Error('No Chrome or Edge executable was found. Set CHROME_PATH to a Chromium-based browser.');
  return found;
}

class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
    this.errors = [];
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const slot = this.pending.get(message.id);
        if (!slot) return;
        this.pending.delete(message.id);
        if (message.error) slot.reject(new Error(`${message.error.message} (${message.error.code})`));
        else slot.resolve(message.result);
        return;
      }
      if (message.method === 'Runtime.exceptionThrown') {
        const details = message.params.exceptionDetails;
        this.errors.push(`exception: ${details.exception?.description ?? details.text}`);
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        this.errors.push(`console.error: ${message.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' ')}`);
      }
      if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
        this.errors.push(`log: ${message.params.entry.text}`);
      }
      for (const listener of [...this.listeners]) listener(message);
    });
    socket.addEventListener('close', () => {
      for (const slot of this.pending.values()) slot.reject(new Error('CDP socket closed'));
      this.pending.clear();
    });
  }

  send(method, params = {}) {
    const id = this.nextId += 1;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 20000).unref?.();
    });
  }

  waitFor(method, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const listener = (message) => {
        if (message.method !== method) return;
        this.listeners.delete(listener);
        clearTimeout(timer);
        resolve(message.params);
      };
      const timer = setTimeout(() => {
        this.listeners.delete(listener);
        reject(new Error(`CDP event timeout: ${method}`));
      }, timeoutMs);
      this.listeners.add(listener);
    });
  }
}

export async function launchBrowser({ width = 1280, height = 800 } = {}) {
  const chromePath = findChrome();
  const profile = mkdtempSync(join(tmpdir(), 'botarena-browser-'));
  const child = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    'about:blank',
  ], { stdio: 'ignore', windowsHide: true });

  const activePortFile = join(profile, 'DevToolsActivePort');
  let port = 0;
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (existsSync(activePortFile)) {
      const firstLine = readFileSync(activePortFile, 'utf8').split(/\r?\n/)[0];
      port = Number.parseInt(firstLine, 10);
      if (Number.isFinite(port) && port > 0) break;
    }
    await delay(100);
  }
  if (!port) {
    child.kill();
    rmSync(profile, { recursive: true, force: true });
    throw new Error('Chrome did not open a DevTools port.');
  }

  const target = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' }).then((response) => response.json());
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('Could not connect to the Chrome DevTools socket.')), { once: true });
  });
  const cdp = new Cdp(socket);

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

  async function navigate(url) {
    const loaded = cdp.waitFor('Page.loadEventFired');
    await cdp.send('Page.navigate', { url });
    await loaded;
    await delay(180);
  }

  async function evaluate(expression) {
    const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    return result.result.value;
  }

  async function screenshot(file) {
    const result = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
    const { writeFileSync } = await import('node:fs');
    writeFileSync(file, Buffer.from(result.data, 'base64'));
  }

  async function close() {
    try {
      await cdp.send('Browser.close');
    } catch {
      // The browser may close before answering.
    }
    await delay(150);
    child.kill();
    await delay(100);
    rmSync(profile, { recursive: true, force: true });
  }

  return { cdp, navigate, evaluate, screenshot, close, profile, chromePath, width, height };
}
