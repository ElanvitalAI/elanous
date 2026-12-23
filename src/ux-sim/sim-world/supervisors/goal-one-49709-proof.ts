// GOAL-ONE-49709-PROOF — trigger steward recovery through the real cycle and registry.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseStewardPolicy } from '../../../kit/trigger-steward/index.js';
import { runStewardCycle, stewardHome, STEWARD_POLICY_PATH } from '../../../kit/trigger-steward/live.js';
import { repairDeclarationDrift } from '../../../kit/trigger-steward/repair.js';
import { changeTrigger, listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { loopCronLogPath } from '../../../loops/loop-log.js';
import { TRIGGER_DECLARATION_DRIFT_LOG } from '../../../loops/trigger-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-49709-PROOF', title: 'Trigger steward repairs remain bounded and recoverable',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state'), packageRoot = join(ctx.universeRoot, 'package');
    const now = new Date('2026-12-22T12:00:00Z');
    mkdirSync(join(packageRoot, 'graphs/triggers'), { recursive: true });
    const declaration = (id: string, cron: string) => `graph_id: ${id}\nloop:\n  owner: OP\n  trigger: { cron: '${cron}' }\n  goal: { kind: file-mtime, path: proof.txt, max_age_min: 60 }\n`;
    const ids = ['a-bad', 'b-good', 'c-good'];
    const files = ids.map(id => `graphs/triggers/${id}.yaml`);
    const db = openTriggerRegistry(stateRoot);
    const shas: string[] = [];
    try {
      for (let i = 0; i < ids.length; i++) {
        writeFileSync(join(packageRoot, files[i]!), declaration(ids[i]!, '0 * * * *'));
        shas.push(registerTrigger(db, readTriggerDecl(files[i]!, packageRoot), { packageRoot, now }).row.declSha);
        writeFileSync(join(packageRoot, files[i]!), i === 0 ? 'invalid: true\n' : declaration(ids[i]!, '*/30 * * * *'));
      }
    } finally { db.close(); }
    const log = loopCronLogPath(TRIGGER_DECLARATION_DRIFT_LOG, stateRoot);
    mkdirSync(join(log, '..'), { recursive: true });
    writeFileSync(log, ids.map((graphId, i) => JSON.stringify({ at: now.toISOString(), graphId, file: join(packageRoot, files[i]!), registrySha: shas[i], why: 'Registered declaration differs' })).join('\n') + '\n');
    const policyText = readFileSync(STEWARD_POLICY_PATH, 'utf8').replace(/repair_max_per_cycle:\s*\d+/, 'repair_max_per_cycle: 2');
    const policy = parseStewardPolicy(policyText);
    const options = { stateRoot, packageRoot, now, policy, read: { actors: new Set(['OP', 'TC']), capacity: null } };
    await runStewardCycle(options);
    const check = () => { const d = openTriggerRegistry(stateRoot); try { return listTriggers(d); } finally { d.close(); } };
    const first = check();
    await runStewardCycle(options);
    const second = check();
    const firstUpdates = first.filter((r, i) => r.declSha !== shas[i]).length;
    const secondUpdates = second.filter((r, i) => r.declSha !== shas[i]).length;
    // A committed treatment whose JSONL projection did not run survives the next cycle.
    writeFileSync(join(packageRoot, files[0]!), declaration(ids[0]!, '*/15 * * * *'));
    const drift = [{ graphId: ids[0]!, file: join(packageRoot, files[0]!), registrySha: shas[0]!, why: 'Registered declaration differs', owner: 'OP' }];
    const prescription = { key: 'OP|reregister', lane: 'OP', kind: 'reregister' as const, to: 'GUARDIAN', graphIds: [ids[0]!], count: 1, why: 'drift' };
    const repaired = repairDeclarationDrift({ stateRoot, packageRoot, now: new Date(+now + 24 * 3600_000), drift, prescriptions: [prescription], limit: 1 });
    await runStewardCycle(options);
    const receipts = readFileSync(join(stewardHome(stateRoot), 'treatments.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s) as { graphId: string; outcome: string });
    const d = openTriggerRegistry(stateRoot);
    let rejected = false;
    try {
      const row = listTriggers(d).find(r => r.graphId === ids[0])!;
      const decl = readTriggerDecl(files[0]!, packageRoot);
      changeTrigger(d, ids[0]!, 'owner', 'TC', 'OP', 'Synthetic ownership change', now);
      try { registerTrigger(d, decl, { update: true, packageRoot, expectedLiveSha: row.declSha, expectedOwner: row.owner }); }
      catch (e) { rejected = e instanceof Error && e.message.includes('owner changed'); }
    } finally { d.close(); }
    const missing = await runStewardCycle({ stateRoot: join(ctx.universeRoot, 'missing'), now, policy, read: { actors: null, capacity: null } });
    const brokenRoot = join(ctx.universeRoot, 'broken');
    const brokenDb = openTriggerRegistry(brokenRoot); brokenDb.close();
    mkdirSync(join(stewardHome(brokenRoot), 'treatments.jsonl'), { recursive: true });
    let readFailed = false;
    try { await runStewardCycle({ stateRoot: brokenRoot, now, policy, read: { actors: null, capacity: null } }); }
    catch { readFailed = true; }
    const observed = { policy: policy.repairMaxPerCycle, firstUpdates, secondUpdates, repaired: repaired[0]?.outcome,
      recovered: receipts.filter(r => r.graphId === ids[0] && r.outcome === 'updated').length, rejected,
      unmeasured: missing.unmeasured, readFailed };
    ctx.recorder.event('trigger-steward:bounded-recovery', observed);
    return observed.policy === 1 && firstUpdates === 1 && secondUpdates === 2 && observed.repaired === 'updated' && observed.recovered === 1 && rejected && observed.unmeasured === 'registry-missing' && readFailed
      ? { ok: true } : simWorldFailure('bounded-recovery-failed', JSON.stringify(observed));
  },
}];
