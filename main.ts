// BotArena entrypoint for make.fun's program/v1 game kit.
// Node 22.18+ runs this file directly; no dependencies beyond the vendored,
// unchanged makefun-game.ts library that buildDossier requires.
//
// Usage: node main.ts [output-directory]
// Without an argument, MAKEFUN_OUTPUT_DIR or /output is used.

import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DossierError, buildDossier } from './vendor/makefun-game.ts';
import type { DossierCaps } from './vendor/makefun-game.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = resolve(process.argv[2] ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
const sources = {
  game: join(here, 'game'),
  screenshots: join(here, 'screenshots'),
};

if (out === sources.game || out === sources.screenshots) {
  console.error('main.ts: the output directory must not be game/ or screenshots/.');
  process.exit(1);
}

mkdirSync(out, { recursive: true });
for (const [name, source] of Object.entries(sources)) {
  const destination = join(out, name);
  rmSync(destination, { recursive: true, force: true });
  if (!existsSync(source)) {
    console.error(`main.ts: ${name}/ is missing beside main.ts.`);
    process.exit(1);
  }
  cpSync(source, destination, { recursive: true });
}

const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

try {
  const dossier = buildDossier(out, caps);
  const dossierPath = join(out, 'dossier.json');
  writeFileSync(dossierPath, dossier);
  console.log(`BotArena output: ${out}`);
  console.log(`  game/        ${existsSync(join(out, 'game', 'index.html')) ? 'index.html present' : 'missing'}`);
  console.log(`  screenshots/ ${existsSync(join(out, 'screenshots')) ? 'copied' : 'missing'}`);
  console.log(`  dossier.json ${dossier.byteLength} bytes`);
} catch (error) {
  if (error instanceof DossierError) {
    console.error(`main.ts: dossier.json was not written: ${error.message}`);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
