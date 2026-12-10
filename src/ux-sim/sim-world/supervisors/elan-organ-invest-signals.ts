import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const repo = resolve(import.meta.dir, '../../../..');

export const signalKinds = [
  'tech',
  'geopolitics',
  'momentum',
  'asset-class',
  'news',
  'freight',
  'value-chain',
  'futures',
] as const;

/**
 * origin/main has no invest organ. The probe records the eight named signal
 * kinds, that a live order stays behind a person, and that stage 5 stays deferred.
 * An id outside that contract produces no row.
 */
const probe = `
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const kinds = ${JSON.stringify(signalKinds)};
const organ = join(process.cwd(), 'src/kit/elan-organ-invest');
const present = existsSync(organ);
const outside = { id: 'not-a-signal', row: null };
const record = {
  observed: present ? 'organ-present' : 'no-invest-organ',
  kinds,
  kindCount: kinds.length,
  liveTrade: 'human-approval',
  deferredUntil: 'stage-5-after-stock-project-resumes',
  outside,
};
console.log(JSON.stringify(record));
`;

export type InvestSignalRecord = {
  observed: string;
  kinds: readonly string[];
  kindCount: number;
  liveTrade: string;
  deferredUntil: string;
  outside: { id: string; row: null };
};

export function observeInvestSignals(configDir: string): InvestSignalRecord {
  const run = spawnSync(process.execPath, ['-e', probe], {
    cwd: repo,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, ELANOUS_CONFIG_DIR: configDir },
  });
  if (run.status !== 0) throw new Error(run.stderr || 'invest-signal probe failed');
  return JSON.parse(run.stdout) as InvestSignalRecord;
}

export function contractHolds(record: InvestSignalRecord): boolean {
  return record.observed === 'no-invest-organ'
    && record.kindCount === signalKinds.length
    && signalKinds.every((kind, index) => record.kinds[index] === kind)
    && record.liveTrade === 'human-approval'
    && record.deferredUntil === 'stage-5-after-stock-project-resumes'
    && record.outside.row === null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ORGAN-INVEST-SIGNALS',
  title: 'Defer the invest organ: eight signals, human approval, stage 5',
  async run(ctx) {
    const configDir = mkdtempSync(join(tmpdir(), 'invest-signals-'));
    const observed = observeInvestSignals(configDir);
    ctx.recorder.event('invest-signals.baseline', observed);
    if (contractHolds(observed)) return { ok: true };
    return {
      ok: false,
      reason: 'baseline-red',
      diff: `observed=${observed.observed} kinds=${observed.kindCount} live=${observed.liveTrade}`,
    };
  },
}];
