import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const repo = resolve(import.meta.dir, '../../../..');

/** origin/main has no paired-surgery entry. A stopped workbench cell stays put, and an unpaired row is not a distinct refusal. */
const probe = `
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from './src/elanous-config-dir.ts';
import { addItem, listChecklist } from './src/release-loop/checklist.ts';

const root = mkdtempSync(join(tmpdir(), 'heal-ladder-baseline-'));
setElanousConfigDir(root);
const version = '0.4.10';
const stopped = 'SYNTH-WORKBENCH-STOP';
const pair = 'SYNTH-WORKBENCH-PAIR';
const other = 'SYNTH-UNAFFECTED';
addItem(version, { id: stopped, title: 'Stopped workbench cell', owner: 'HAND-1' });
addItem(version, { id: pair, title: 'Paired cell', owner: 'HAND-2' });
addItem(version, { id: other, title: 'Unaffected input', owner: 'HAND-3', status: 'yellow' });
const before = listChecklist(version).items;
const row = (id) => before.find((item) => item.id === id);
const surgery = { layer: 'workbench', pair, cell: stopped };
const promoted = row(pair)?.status === 'green';
const refused = false;
const unaffected = row(other)?.status === 'yellow' && row(other)?.owner === 'HAND-3';
resetElanousConfigDir();
console.log(JSON.stringify({
  observed: 'no-paired-surgery-entrypoint',
  surgery,
  stopped: row(stopped)?.status ?? null,
  pair: row(pair)?.status ?? null,
  promoted,
  unpairedRefused: refused,
  unaffected,
}));
`;

export function observeBaseline(): {
  observed: string;
  promoted: boolean;
  unpairedRefused: boolean;
  unaffected: boolean;
  stopped: string | null;
  pair: string | null;
} {
  const config = mkdtempSync(join(tmpdir(), 'heal-ladder-config-'));
  const run = spawnSync(process.execPath, ['-e', probe], {
    cwd: repo,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, ELANOUS_CONFIG_DIR: config },
  });
  if (run.status !== 0) throw new Error(run.stderr || 'baseline probe failed');
  return JSON.parse(run.stdout);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-LADDER-SURGERY-QUICKWIN',
  title: 'Real-entrypoint baseline for workbench stoppage and paired surgery',
  async run(ctx) {
    const observed = observeBaseline();
    ctx.recorder.event('heal-ladder.baseline', observed);
    const contract = observed.promoted && observed.unpairedRefused && observed.unaffected && observed.stopped === 'yellow';
    if (contract) return { ok: true };
    return {
      ok: false,
      reason: 'baseline-red',
      diff: `origin/main has no paired-surgery entry: stopped=${observed.stopped} pair=${observed.pair} promoted=${observed.promoted} unpairedRefused=${observed.unpairedRefused}`,
    };
  },
}];
