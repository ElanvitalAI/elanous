import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

// Run Commander in a separate universe so neither the clock nor the writer key leaks into the host.
const script = `
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerPhaseCommands } from './src/cli/op-phase-cli.ts';
import { registerOpsValueCommands } from './src/cli/ops-value-cli.ts';
import { elanousStateRoot } from './src/autopilot/state-paths.ts';
import { issueWriterKey, verifyDesiredWriter } from './src/nexus/world/guard.ts';
import { liveHandPoolScalePolicy } from './src/kit/hand-pool-scale/live.ts';
import { readRows } from './src/kit/op-phase/live.ts';
import { Database } from 'bun:sqlite';
import { opsLedgerPath } from './src/kit/ops-values/store.ts';
import { invalidateOpsValues } from './src/kit/ops-values/live.ts';
const root = process.argv[1];
assert.equal(elanousStateRoot(), root);
const key = 'burst-actuators.yaml#hand_pool.budget_usd_per_day';
const budget = () => liveHandPoolScalePolicy().budgetUsdPerDay;
const yaml = budget(), asked = yaml / 2;
async function cli(...args) {
  const program = new Command();
  registerPhaseCommands(program);
  registerOpsValueCommands(program);
  const log = console.log;
  let output;
  console.log = line => { output = JSON.parse(line); };
  try { await program.parseAsync([...args, '--json'], { from: 'user' }); }
  finally { console.log = log; }
  return output;
}
const set = ['phase','set','ACCEL','--budget-hands',String(asked),'--why','synthetic phase'];
issueWriterKey(root, 'OP');
const phase = await cli(...set);
assert.equal(phase.ok, true);
const show = async () => (await cli('ops-value','show')).rows.find(r => r.key === key);
const row = await show();
assert.equal(row.effective, asked);
assert.equal(row.source, 'ledger');
assert.equal(budget(), asked);
assert.ok(phase.row.until);
assert.equal(row.ledger.until, phase.row.until);
const {signature, ...payload} = row.ledger;
verifyDesiredWriter(root, {by: 'OP', signature}, payload);
const RealDate = Date;
const boundary = Date.parse(phase.row.until);
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [boundary])); }
  static now() { return boundary; }
};
const expired = await show();
assert.equal(budget(), yaml);
globalThis.Date = RealDate;
assert.equal(expired.source, 'expired');
assert.equal(expired.effective, yaml);
const before = readRows().length;
const refused = await cli(...set, '--by', 'KING');
assert.equal(refused.ok, false);
assert.match(refused.error, /no-key/);
assert.equal(process.exitCode, 3);
process.exitCode = 0;
assert.equal(readRows().length, before);
assert.deepEqual(await show(), row);
const db = new Database(opsLedgerPath(root));
db.query('UPDATE ops_values SET value = ? WHERE key = ?').run(JSON.stringify(asked / 2), key);
db.close();
invalidateOpsValues();
assert.equal((await show()).effective, yaml);
assert.equal(budget(), yaml);
console.log(JSON.stringify({yaml, asked, until: phase.row.until, expired: expired.effective, refusal: refused.error}));
`;

export function exercisePhaseBudget(root: string) {
  return spawnSync(process.execPath, ['-e', script, root], {
    cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8',
    env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: root },
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PHASE-BUDGET-HANDS-WIRE',
  title: 'Signed phase hand budget reaches the pool and expires to YAML',
  async run(ctx) {
    const run = exercisePhaseBudget(ctx.universeRoot);
    if (run.status !== 0) return { ok: false, reason: 'phase-budget', diff: run.stderr };
    ctx.recorder.event('phase.budget', JSON.parse(run.stdout));
    return { ok: true };
  },
}];
