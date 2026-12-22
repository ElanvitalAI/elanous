// Scenes of SCENE-TOOL-MISSING's temporary pack (in no built-in pack).
import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from './types.js';

const ABSENT = 'elanous-absent-tool';
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'DECLARED', title: 'declares a tool this host lacks and fails without naming it', async run() { return { ok: false, diff: 'render start' }; } },
  { id: 'THROWS', title: 'runs an absent tool it did not declare', async run() { Bun.spawnSync([ABSENT]); return { ok: true }; } },
  { id: 'REPORTS', title: 'reports the spawn error as its failure', async run() { return { ok: false, diff: spawnSync(ABSENT).error?.message ?? 'no error' }; } },
  { id: 'REAL-RED', title: 'has its tool and still fails', async run() { return { ok: false, diff: 'wrong total' }; } },
  { id: 'TALKS', title: 'fails with not-found words about a tool that is here', async run() { return { ok: false, diff: 'sh: command not found' }; } },
  { id: 'QUOTES', title: 'a real mismatch whose diff quotes the error', async run() { return { ok: false, diff: `expected [] got ["spawn ${ABSENT} ENOENT"]` }; } },
];
