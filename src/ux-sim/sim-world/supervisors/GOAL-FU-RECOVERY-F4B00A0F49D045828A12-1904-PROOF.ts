import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { capacityLedgerPath, deskRoot } from '../../../kit/gate-desk/live.js';
import { liveFleetRoom } from '../../../kit/review-loop/fleet.js';
import { runSimWorlds } from '../kernel.js';

// Reproduce the reported stale-snapshot collapse using real registry, readiness and room readers.
async function incidentProof(): Promise<string | null> {
  const root = mkdtempSync('/tmp/fu-1904-incident-');
  const keys = ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY'];
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  try {
    const ledger = resourceLedgerPath(root), now = Date.now(), at = new Date(now).toISOString();
    const host = 'incident-judge';
    Object.assign(process.env, { ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', RESOURCE_FACTS_LEDGER: ledger, RESOURCE_FACTS_POLICY: join(root, 'policy.json') });
    writeFileSync(join(root, 'policy.json'), JSON.stringify({ hosts: {} }));
    recordWorldEvents([{ event: 'world-actor', by: 'GUARDIAN', at, actor: { id: 'vm:' + host, host, mode: 'owner', kind: 'vm', registered: true,
      meta: { paid: false, ncpu: 32, load1: 0, memAvailGb: 128, factsAt: at, registryHealth: 'ready', health: 'healthy', registryState: 'active', tags: ['role:hand', 'role:judge-body', 'capability:userns'] } } }], ledger);
    liveWriteRows([{ host, row: { at, passed: ['base', 'root_disk', 'data_disk', 'unheld', 'tailnet_name', 'eln_version', 'work_tree', 'git_identity', 'worker_identity', 'impl_role', 'pty_spawn', 'gh', 'codex', 'gh_auth', 'userns', 'brain_login'], verdict: 'ready', failed: [] } }], ledger, new Date(now));
    mkdirSync(deskRoot(root), { recursive: true });
    writeFileSync(capacityLedgerPath(root), JSON.stringify({ v: 1, id: 'room', type: 'room', at, by: 'GUARDIAN', why: 'incident fixture', lanes: { 'test-run': [{ host, slots: 1, freeSlots: 1, leaseId: 'lease', grantedAt: at, expiresAt: null }] } }) + '\n');
    const dir = join(root, 'loop-agents/guardian');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'stage-slots.json'), JSON.stringify({ at: new Date(now - 3 * 60 * 60_000).toISOString(), stages: { judge: { cap: 0 } } }));
    resetResourceFactsCache();
    const room = liveFleetRoom(root, now);
    if (!room.judge.includes(host)) return `Stale snapshot clipped the healthy judge: expected ${host} in judge room, observed ${JSON.stringify(room.judge)}.`;
    writeFileSync(join(dir, 'stage-slots.json'), JSON.stringify({ at, stages: { judge: { cap: 0 } } }));
    const fresh = liveFleetRoom(root, now);
    if (fresh.judge.length !== 0) return `Fresh zero-cap snapshot did not clip the judge room: expected [], observed ${JSON.stringify(fresh.judge)}.`;
    return null;
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
}
import type { SimWorldScenario } from '../types.js';
import { conductorProof } from './fu-recovery-1904-conductor.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-F4B00A0F49D045828A12-1904-PROOF',
  title: 'Review escalates a judge shortage only for outstanding eligible fleet evidence',
  async run(ctx) {
    const incident = await incidentProof();
    if (incident) return { ok: false, diff: incident };
    const result = await runSimWorlds({
      worldId: 'ops',
      only: 'FU-RECOVERY-F4B00A0F49D045828A12-21',
      seed: ctx.seed,
      engine: ctx.engine,
      stateRoot: ctx.universeRoot,
      runId: 'goal-fu-recovery-f4b00a0f49d045828a12-1904-proof',
      expectBaseFile: null,
      isolate: 'inline',
    });
    const row = result.scenarios[0];
    ctx.recorder.event('fu-recovery-f4b00a0f49d045828a12-1904', {
      ok: result.ok,
      verdict: row?.verdict ?? null,
      diff: row?.diffFirstLine ?? null,
    });
    if (!result.ok || result.scenarios.length !== 1 || row?.verdict !== 'pass')
      return { ok: false, diff: row?.diffFirstLine ?? 'Expected one passing review scene, observed a missing or failing scene' };
    const failure = await conductorProof(ctx.universeRoot);
    return failure ? { ok: false, diff: failure } : { ok: true };
  },
}];
