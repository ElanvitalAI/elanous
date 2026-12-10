import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { patrolBodies, type BodyKind, type BodyPolicy, type BodyRow } from '../../../kit/immune/body-patrol.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const policy = parse(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/immune-body.yaml'), 'utf8')) as BodyPolicy;
const kinds: BodyKind[] = ['capsule', 'ta-pod', 'hand-tab', 'harness-child', 'subagent'];
const expected = ['fleet:body.capsule.stuck:no-progress', 'fleet:body.ta-pod.orphan:owner-absent', 'fleet:body.hand-tab.dead:process-dead', 'fleet:body.harness-child.orphan:owner-absent', 'fleet:body.subagent.zombie:process-zombie'];
async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: BodyRow[] = kinds.map((kind, i) => ({ id: `${kind}-${ctx.seed}`, kind, host: 'fixture-host', pid: 100 + i, lastProgressAt: '2026-12-09T00:00:00Z', ownerActor: 'actor', lease: { id: 'fixture-lease' }, processState: kind === 'hand-tab' ? 'dead' : kind === 'subagent' ? 'zombie' : 'alive' }));
  const base = { policy, actors: [], workers: rows, now: '2026-12-09T02:00:00Z', zone: 'fleet' };
  let ok: boolean;
  if (ctx.scenarioId.endsWith('-EDGE')) {
    const result = patrolBodies({ ...base, workers: [{ ...rows[0]!, lastProgressAt: null }] });
    ok = result.findings.length === 0 && JSON.stringify(result.incomplete) === JSON.stringify([`Observation incomplete for capsule capsule-${ctx.seed}.`]);
  } else if (ctx.scenarioId.endsWith('-EVENT')) {
    const ledger = join(ctx.universeRoot, 'body-actor-ledger.json');
    writeFileSync(ledger, JSON.stringify([rows[0]]));
    const result = patrolBodies({ ...base, workers: JSON.parse(readFileSync(ledger, 'utf8')) as BodyRow[] });
    ok = result.findings.length === 1 && result.findings[0]?.signature === 'fleet:body.capsule.stuck:no-progress';
  } else {
    const result = patrolBodies(base);
    const owned = patrolBodies({ ...base, actors: [{ id: 'actor', alive: true }] });
    ok = JSON.stringify(result.findings.map(f => f.signature)) === JSON.stringify(expected) && result.findings.every(f => !!f.candidate && !!f.evidence) && owned.findings.length === 0 && owned.incomplete.length === 0;
  }
  ctx.recorder.event('immune.body-patrol', { ok, llmCalls: 0 });
  return ok ? { ok: true } : { ok: false, reason: 'immune-body-patrol', diff: 'Body patrol did not match literal expectations.' };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'IMMUNE-BODY-ZONES', title: 'Five body kinds', engines: ['graph'], run },
  { id: 'IMMUNE-BODY-ZONES-EDGE', title: 'Missing progress', engines: ['graph'], run },
  { id: 'IMMUNE-BODY-ZONES-EVENT', title: 'Actor ledger capsule', engines: ['graph'], run },
];
