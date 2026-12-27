import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

// Changes: tests only — compare the existing import gate with main without changing product code.
const GATE = resolve(import.meta.dir, '../ci-public-export-import-gate.ts');

test('landing ratchet checks the public tree and the imports a change adds', () => {
  const cwd = process.cwd();
  const base = process.env.ELANOUS_GATE_BASE_SHA || 'origin/main';
  const errors: string[] = [];
  // Compare both the public PWA tree (--pre-cut) and changed files against main: pre-existing private imports on main must not block unrelated PRs.
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith('GIT_')) delete env[name];   // a hook's repository is not the base tree
  const added = spawnSync(process.execPath, [GATE, '--new-since', base], { cwd, env, encoding: 'utf8' });
  if (added.status !== 0) errors.push(added.stderr.trim() || `exit ${added.status}`);
  expect({ added: added.status, errors }).toEqual({ added: 0, errors: [] });
}, 180_000);
