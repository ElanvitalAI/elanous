import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';
import { parseWorldPolicy } from './policy.js';
import { StepLedger } from './receipts.js';

// Seeds vary the actor/run identifiers while each universe uses the shipped CLI and ledger.
for (const seed of [1, 2, 3, 4, 5]) test(`post-completion hint via browser world, seed ${seed}`, async () => {
  const dir = mkdtempSync(join(tmpdir(), `browser-kpi-repair-${seed}-`));
  const actor = `actor-${seed}`;
  const run = `run-${seed}`;
  const ledger = new StepLedger(dir, parseWorldPolicy());
  const step = () => ledger.record({ actorId: actor, run, surface: 'desktop', kind: 'act', action: 'click', url: '', title: '', input: '', status: 'ok', result: '', ms: 0 });
  const cli = async (...args: string[]) => {
    const result = await simCli(['work', 'browser', 'world', ...args], { mode: 'spawn', stateRoot: dir, configRoot: dir, injectTestFlag: false, allowPaths: [['work', 'browser', 'world']] });
    expect({ status: result.exitCode, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
    return result.stdout.trim();
  };
  const day = new Date().toISOString().slice(0, 10);
  const row = async () => JSON.parse(await cli('kpi', '--day', day, '--json'));
  try {
    step(); ledger.completeRun(run, actor, '');
    expect(await row()).toEqual({ day, tasks: 1, completed: 1, completedWithoutHint: 1, assisted: 0, uncorrelatedSteps: 0, rate: 1 });
    await cli('hint', actor, run);
    expect(ledger.list({ run })[0]).toMatchObject({ actorId: actor, run, surface: 'cli', action: 'human-hint' });
    expect(await row()).toEqual({ day, tasks: 1, completed: 1, completedWithoutHint: 0, assisted: 1, uncorrelatedSteps: 0, rate: 0 });
    step();
    expect(await row()).toEqual({ day, tasks: 1, completed: 0, completedWithoutHint: 0, assisted: 1, uncorrelatedSteps: 0, rate: 0 });
    ledger.completeRun(run, actor, '');
    expect(await row()).toEqual({ day, tasks: 1, completed: 1, completedWithoutHint: 0, assisted: 1, uncorrelatedSteps: 0, rate: 0 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 120_000);
