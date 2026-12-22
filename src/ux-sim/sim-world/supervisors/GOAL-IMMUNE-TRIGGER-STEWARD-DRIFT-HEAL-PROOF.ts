import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadStewardPolicy, runStewardCycle, stewardHome } from '../../../kit/trigger-steward/live.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { loopCronLogPath } from '../../../loops/loop-log.js';
import { TRIGGER_DECLARATION_DRIFT_LOG } from '../../../loops/trigger-cli.js';
import type { SimWorldScenario } from '../types.js';

export async function driftHealProof(root: string, repair = true, variant = 'drift') {
  const stateRoot = join(root, 'state'), packageRoot = join(root, 'package');
  const file = 'graphs/triggers/sim-steward.yaml', graphId = 'sim-steward';
  const now = new Date('2026-12-21T12:00:00Z');
  mkdirSync(join(packageRoot, 'graphs/triggers'), { recursive: true });
  const declaration = (cron: string, owner = 'SIM-OWNER') => `graph_id: ${graphId}\nloop:\n  owner: ${owner}\n  trigger: { cron: '${cron}' }\n  goal: { kind: file-mtime, path: proof.txt, max_age_min: 60 }\n`;
  writeFileSync(join(packageRoot, file), declaration('0 * * * *'));
  const db = openTriggerRegistry(stateRoot);
  let before;
  try { before = registerTrigger(db, readTriggerDecl(file, packageRoot), { packageRoot, now: new Date(+now - 4 * 3_600_000) }).row; }
  finally { db.close(); }
  writeFileSync(join(packageRoot, file), declaration('*/30 * * * *', variant === 'owner' ? 'SIM-OTHER' : 'SIM-OWNER'));
  if (variant === 'invalid') writeFileSync(join(packageRoot, file), 'graph_id: sim-steward\nloop: {}');
  const driftPath = loopCronLogPath(TRIGGER_DECLARATION_DRIFT_LOG, stateRoot);
  mkdirSync(join(driftPath, '..'), { recursive: true });
  writeFileSync(driftPath, JSON.stringify({ at: now.toISOString(), graphId, file: join(packageRoot, file), registrySha: before.declSha,
    why: 'Registered declaration differs' }) + '\n');
  const shipped = loadStewardPolicy();
  const policy = { ...shipped, repairMaxPerCycle: repair ? shipped.repairMaxPerCycle : 0 };
  const options = { stateRoot, packageRoot, now, policy, read: { actors: new Set(['SIM-OWNER', 'SIM-OTHER']), capacity: null } };
  const first = await runStewardCycle(options);
  const second = await runStewardCycle(options);
  const registry = openTriggerRegistry(stateRoot);
  let after;
  try { after = listTriggers(registry).find(r => r.graphId === graphId)!; } finally { registry.close(); }
  let treatments: { outcome: string }[] = [];
  try { treatments = readFileSync(join(stewardHome(stateRoot), 'treatments.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s)); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  return { drift: first.cycle.totals.driftStale, lag: first.cycle.totals.lagging,
    prescribed: first.cycle.prescriptions.some(p => p.kind === 'reregister'),
    causeCard: first.cycle.prescriptions.some(p => p.kind === 'cause-card'),
    updated: after.declSha !== before.declSha, cron: after.cron, owner: after.owner, stage: after.stage,
    resolved: second.cycle.totals.driftResolved, repeat: second.written, treatments: treatments.map(t => t.outcome) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-TRIGGER-STEWARD-DRIFT-HEAL-PROOF',
  title: 'Synthetic declaration drift and fire lag produce a prescription and one registry treatment',
  async run(ctx) {
    const r = await driftHealProof(ctx.universeRoot);
    ctx.recorder.event('trigger-steward:drift-heal', r);
    return r.drift === 1 && r.lag === 1 && r.prescribed && r.causeCard && r.updated && r.resolved === 1
      && r.repeat === 0 && r.treatments.join() === 'updated'
      ? { ok: true } : { ok: false, reason: 'drift-not-treated', diff: JSON.stringify(r) };
  },
}];
