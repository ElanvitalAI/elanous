import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadHomeostasisPolicy, runHomeostasisCycle, type CyclePorts } from '../../../kit/coord-homeostasis/live.js';
import { kitPorts } from '../../../kit/homeostasis/live.js';
import { runPlaybook } from '../../../kit/homeostasis/playbook.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-RX-RETIRED-HOST-PROOF',
  title: 'A registered retired spot host closes its placement hold while an unobserved host still escalates',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'sim-guardian-retired-host-'));
    try {
      const policy = loadHomeostasisPolicy();
      const start = new Date('2026-12-05T00:00:00Z');
      const overdue = new Date('2026-12-05T02:00:00Z');
      const retired = 'spot-retired';
      const missing = 'spot-missing';
      const resourceLedger = resourceLedgerPath(root);
      mkdirSync(dirname(resourceLedger), { recursive: true });
      const appendActor = (host: string, state: string, mode: 'owner' | 'discover', off: boolean) => {
        appendFileSync(resourceLedger, JSON.stringify({
          event: 'world-actor', at: overdue.toISOString(), by: 'GUARDIAN',
          actor: { id: `vm:${host}`, kind: 'vm', mode, host, registered: true, declaredState: off ? 'off' : 'live', meta: { registryState: state } },
        }) + '\n');
      };
      const mail: string[] = [];
      const cycle = (now: Date, hosts: string[]) => {
        const ports: Partial<CyclePorts> = {
          dump: async () => ({ at: now.toISOString(), dir: null, sinceMin: 60, hosts: [], hostErrors: [], loops: [], seats: [], read: { bytes: 0, full: 0, incremental: 0, ms: 0 } }),
          fleet: () => null,
          drill: async () => null,
          infra: () => ({ ok: true, at: now.toISOString(), rows: hosts.map(id => ({ kind: 'host', id, status: 'unreachable' })) }),
          post: key => { mail.push(key); return mail.length; },
        };
        return runHomeostasisCycle({ stateRoot: root, now, policy, ports });
      };
      const opened = await cycle(start, [retired, missing]);
      appendActor(retired, 'retired', 'owner', true);
      appendActor(missing, 'active', 'owner', true);
      appendActor(missing, 'retired', 'discover', true);

      const kit = kitPorts(root);
      const consumed: Array<{ host: unknown; executed: boolean }> = [];
      const guardianRows: Array<Record<string, unknown>> = [];
      const acting = runPlaybook('graphs/loop-agents/guardian/homeostasis/consume-prescriptions.yaml', 'K-GUARDIAN-DUTY-RX', {
        ...kit, now: () => overdue, hosts: () => [],
        reachable: () => { throw new Error('unexpected host probe'); },
        setHealth: () => { throw new Error('unexpected placement write'); },
        card: () => {}, brief: () => {}, row: row => guardianRows.push(row),
        consume: (row, result) => consumed.push({ host: row.host, executed: result.executed }),
      }, { by: 'GUARDIAN', owner: 'guardian', duty: 'consume-prescriptions', degraded: false, forbidArgv: [] });

      // Keep a stale reach failure for the retired host and omit the other host entirely.
      const result = await cycle(overdue, [retired]);
      const settled = result.diagnosis.prescriptions.map(r => [r.host, r.state, r.verifyWhy]);
      const desired = JSON.parse(readFileSync(join(root, dirname(policy.ledger), 'desired.json'), 'utf8')).rows.map((r: { host: string }) => r.host);
      const repeat = await cycle(overdue, [retired]);
      const observed = { opened: opened.diagnosis.prescriptions.length, settled, desired, consumed, actingFailed: acting.failed, escalationKeys: mail.filter(k => k.startsWith('homeostasis:escalate:')), repeatedTransitions: repeat.diagnosis.prescriptions.length };
      ctx.recorder.event('guardian.rx.retired-host', observed);
      const ok = observed.opened === 2
        && settled.length === 2
        && settled.some(([host, state, why]) => host === retired && state === 'resolved' && why === 'retired: host registry')
        && settled.some(([host, state]) => host === missing && state === 'escalated')
        && JSON.stringify(desired) === JSON.stringify([missing])
        && JSON.stringify(consumed) === JSON.stringify([{ host: missing, executed: false }])
        && acting.failed.length === 1
        && guardianRows.some(r => typeof r.detail === 'string' && r.detail.includes('skipped(retired: host registry)'))
        && observed.escalationKeys.length === 1 && observed.escalationKeys[0]?.includes(missing)
        && observed.repeatedTransitions === 0;
      return ok ? { ok: true } : { ok: false, reason: 'retired host prescription mismatch', diff: JSON.stringify(observed) };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
