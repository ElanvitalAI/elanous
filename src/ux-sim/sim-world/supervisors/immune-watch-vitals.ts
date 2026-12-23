import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentDump } from '../../../loop-agent/v3/loop-dump.js';
import { loadHomeostasisPolicy, runHomeostasisCycle, type CyclePorts } from '../../../kit/coord-homeostasis/live.js';
import type { Prescription } from '../../../kit/coord-homeostasis/index.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'GOAL-IMMUNE-WATCH-VITALS-7-LIVE-PROOF';
// Synthetic facts enter the same observe/commit door used by WATCH and `loop probe`.
export async function proveWatchVitals(root: string): Promise<void> {
  const policy = loadHomeostasisPolicy();
  let now = new Date('2026-12-21T00:00:00Z');
  let overdue = 1;
  let unknown = false;
  let rejectEscalation = false;
  const dump = (): AgentDump => ({
    v: 1, kind: 'loop', at: now.toISOString(), sinceMin: policy.windowMin,
    identity: { id: 'fixture-coordinator', address: 'FIXTURE-COORDINATOR', name: 'Fixture coordinator', host: 'fixture-host',
      space: 'fixture', l0: policy.escalateTo, rank: null, level: 'live', levelBy: 'yaml', liveness: 'alive',
      lastTickAt: now.toISOString(), lastTickAgeMin: 0, cadenceMin: policy.windowMin, staleAfterMin: policy.windowMin,
      refused: null, rightsProfile: null, llm: { voiceModel: null, turnsPerHour: null, modelsUsed: [] } },
    triggers: [{ graphId: ID, stage: 'active', lastStatus: 'ok', lastAt: now.toISOString(),
      lastWindow: null, schedule: 'synthetic', fires: [] }], timeline: [],
    counts: { acted: 1, refused: 0, denied: 0, failed: 0, deferred: 0, execs: 0, execFailed: 0 },
    lastAction: null, lastTick: null, childRuns: null, scale: null,
    inbox: { unread: 0, ledgerUnread: 0, oldestUnreadMin: null, answered: 0, escalated: 0, unreadRows: [], sent: [], bus: [] },
    kpi: { lines: [{ line: 'Synthetic outcome', ok: true }], breached: false, trend: { first: null, last: null, n: 0, dir: '?' } },
    incidents: [], voice: { turns: 0, windowMin: policy.windowMin, perHourMax: null, judgeTurns: null, judgeBudgetPerHour: null,
      failures: 0, tokens: null, latency: null },
    logs: null, blocker: { code: 'ok', line: 'Synthetic healthy input' }, stallSuspect: null, unreadable: [],
  });
  const sent: string[] = [];
  const ports: CyclePorts = {
    dump: async () => ({ at: now.toISOString(), dir: null, sinceMin: policy.windowMin, hosts: [], hostErrors: [],
      loops: [dump()], seats: [], read: { bytes: 0, full: 0, incremental: 0, ms: 0 } }),
    liaison: () => ({ owner: policy.restorer, slaMin: policy.windowMin }),
    fleet: () => ({ landsPerH: 1, target: 1 }),
    overduePromises: () => unknown ? null : overdue,
    infra: () => ({ ok: true, at: now.toISOString(), rows: [] }),
    retiredHosts: () => new Set(), hasDeputy: () => true, consumed: () => ({ rows: [], complete: true }),
    post: (key, to) => { if (rejectEscalation && key.startsWith('homeostasis:escalate:')) return false; sent.push(to); return sent.length; }, drill: async () => null,
  };
  const cycle = () => runHomeostasisCycle({ stateRoot: root, now, policy, ports });
  const section = (page: string, title: string): string[] => {
    const body = page.split(`## ${title}\n`)[1]?.split('\n## ')[0] ?? '';
    return body.split('\n').filter(line => line.startsWith('| ') && !line.startsWith('| Address |') && !line.startsWith('| Finding |'));
  };
  const readRx = (): Prescription[] => readFileSync(join(root, policy.ledger), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const first = await cycle();
  assert.deepEqual(first.view.vitals.map(r => r.sign), ['alive', 'wired', 'responsive', 'acting', 'honest_kpi', 'promises', 'brain']);
  assert.deepEqual(first.view.prescriptionRows, readRx());
  const page = readFileSync(first.page, 'utf8');
  const signs = section(page, 'Coordinator vital signs');
  assert.deepEqual(signs.map(line => line.split(' | ')[1]), ['alive', 'wired', 'responsive', 'acting', 'honest_kpi', 'promises', 'brain']);
  assert.deepEqual(signs.map(line => line.split(' | ')[2]), ['ok', 'ok', 'ok', 'ok', 'ok', 'fail', 'ok']);
  assert.ok(signs.every(line => line.split(' | ')[3]?.trim()));
  assert.equal(section(page, 'Escalation route').length, 1);
  assert.equal(section(page, 'Prescriptions').length, 1);
  const [rx] = readRx();
  assert.equal(readRx().length, 1);
  assert.equal(rx!.sign, 'promises');
  assert.equal(rx!.action, policy.signs.promises.prescribe);
  assert.equal(rx!.restorer, policy.restorer);
  assert.equal(rx!.deputy, policy.deputy);
  assert.ok(page.includes(rx!.finding) && page.includes(rx!.deadline));
  const repeated = await cycle();
  assert.match(readFileSync(repeated.page, 'utf8'), /Prescription rows 1 · verified 0 · self-healed 0$/m);
  assert.deepEqual(repeated.view.prescriptionRows, readRx());
  assert.equal(repeated.diagnosis.prescriptions.length, 0);
  assert.deepEqual(section(readFileSync(repeated.page, 'utf8'), 'Prescriptions'), section(page, 'Prescriptions'));
  assert.equal(readRx().length, 1); // Re-observation does not duplicate the recovery episode.
  unknown = true;
  const missing = await cycle();
  assert.ok(section(readFileSync(missing.page, 'utf8'), 'Coordinator vital signs').some(line => line.includes('| promises | unknown |')));
  assert.equal(readRx().length, 1); // Unreadable evidence never closes an episode.
  unknown = false; overdue = 0;
  now = new Date(now.getTime() + policy.signs.promises.deadlineMin * 60_000);
  const healed = await cycle();
  assert.deepEqual(readRx().map(row => row.state), ['open', 'self-healed']);
  assert.ok(section(readFileSync(healed.page, 'utf8'), 'Prescriptions')[0]?.includes('| self-healed |'));
  assert.ok(!sent.some(to => policy.neverCard.includes(to)));
  overdue = 1;
  await cycle();
  rejectEscalation = true;
  now = new Date(now.getTime() + policy.signs.promises.deadlineMin * 60_000);
  const retry = await cycle();
  assert.deepEqual(retry.diagnosis.prescriptions, []);
  assert.equal(retry.mail.digest, 'none');
  assert.deepEqual(retry.view.prescriptionRows, [readRx().at(-1)]);
  const retryRows = section(readFileSync(retry.page, 'utf8'), 'Prescriptions');
  assert.equal(retryRows.length, 1);
  assert.ok(retryRows[0]?.includes('| open |')); // Failed handoff cannot appear committed in the view.
  assert.equal(readRx().at(-1)?.state, 'open');
  rejectEscalation = false;
  const delivered = await cycle();
  assert.equal(delivered.mail.escalations, 1);
  assert.deepEqual(delivered.view.prescriptionRows.map(p => p.state), ['escalated']);
  assert.deepEqual(delivered.diagnosis.prescriptions, [readRx().at(-1)]);
  // proc-lifecycle: setsid/double-fork/sync-busy/reaper/windows/inherited-fd are n/a:
  // this view neither creates nor signals processes; existing recovery doors retain ownership.
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID, title: 'WATCH publishes seven live evidence rows and one canonical recovery episode',
  async run(ctx) {
    await proveWatchVitals(ctx.universeRoot);
    ctx.recorder.event('watch:vitals-proof', { signs: 7, recoveryVerified: true, failedEscalationStaysOpen: true });
    return { ok: true };
  },
}];
