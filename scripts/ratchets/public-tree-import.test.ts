import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { runPublicExportImportGate } from '../ci-public-export-import-gate.js';

const GATE = resolve(import.meta.dir, '../ci-public-export-import-gate.ts');

test('landing ratchet checks the public tree and the imports a change adds', async () => {
  const cwd = process.cwd();
  const base = process.env.ELANOUS_GATE_BASE_SHA || 'origin/main';
  const errors: string[] = [];
  const io = { cwd, log: (line: string) => console.log(line), error: (line: string) => errors.push(line) };
  const cut = await runPublicExportImportGate({ ...io, args: ['--pre-cut'] });
  // Only an import this change adds: many public files already name a private module for its types, and touching one is no fault.
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith('GIT_')) delete env[name];   // a hook's repository is not the base tree
  const added = spawnSync(process.execPath, [GATE, '--new-since', base], { cwd, env, encoding: 'utf8' });
  if (added.status !== 0) errors.push(added.stderr.trim());
  expect({ cut, added: added.status, errors }).toEqual({ cut: 0, added: 0, errors: [] });
}, 180_000);
