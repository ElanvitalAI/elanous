import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentDump } from '../../../loop-agent/v3/loop-dump.js';
import { loadHomeostasisPolicy, runHomeostasisCycle, type CyclePorts } from '../../../kit/coord-homeostasis/live.js';
import { prescriptionLatency, readPrescriptionLatency } from '../../../kit/liaison/flow-measures.js';
import { kitPorts, runDutyPlaybook } from '../../../kit/homeostasis/live.js';
import { existsSync } from 'node:fs';
import type { ConsumedRow } from '../../../kit/coord-homeostasis/index.js';
import type { SimWorldScenario } from '../types.js';
const ID = 'RX-VERIFIED-REQUIRES-EXECUTION';
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'Execution receipt required', async run(ctx) {
  const failures: string[] = [];
  const check: Pick<typeof assert, 'equal' | 'deepEqual' | 'match' | 'ok'> = Object.fromEntries(['equal', 'deepEqual', 'match', 'ok'].map(name => [name, (...args: unknown[]) => { try { (assert as any)[name](...args); } catch (error) { failures.push(`existing regression: ${String(error).replace(/\n/g, ' ')}`); } }])) as Pick<typeof assert, 'equal' | 'deepEqual' | 'match' | 'ok'>;
  const policy = loadHomeostasisPolicy();
  let now = new Date('2026-12-21T00:00:00Z');
  let overdue = 1;
  const dump = (id: string): AgentDump => ({
    v: 1, kind: 'loop', at: now.toISOString(), sinceMin: policy.windowMin,
    identity: { id: id, address: id.toUpperCase(), name: 'Fixture coordinator', host: 'fixture-host',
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
  let consumed: ConsumedRow[] = [];
  const ports: CyclePorts = {
    dump: async () => ({ at: now.toISOString(), dir: null, sinceMin: policy.windowMin, hosts: [], hostErrors: [],
      loops: [dump('alpha'), dump('beta')], seats: [], read: { bytes: 0, full: 0, incremental: 0, ms: 0 } }),
    liaison: () => ({ owner: 'OP', slaMin: 30 }), fleet: () => ({ landsPerH: 1, target: 1 }),
    overduePromises: () => overdue, infra: () => ({ ok: true, at: now.toISOString(), rows: [] }),
    retiredHosts: () => new Set(), hasDeputy: () => true, consumed: () => ({ rows: consumed, complete: true }),
    post: () => 1, drill: async () => null,
  };
  const cycle = () => runHomeostasisCycle({ stateRoot: ctx.universeRoot, now, policy, ports });
  const first = await cycle();
  const rows = first.diagnosis.prescriptions;
  check.deepEqual(rows.map(r => r.key), ['alpha:promises', 'beta:promises']);
  now = new Date('2026-12-21T00:05:00Z');
  consumed = rows.map((r, i) => ({ finding: r.finding, executed: i === 0, by: 'GUARDIAN', trail: [i === 0 ? 'executed' : 'unsupported'], at: now.toISOString() }));
  overdue = 0;
  const healed = await cycle();
  const executedState = healed.diagnosis.prescriptions.find(r => r.finding === consumed[0]?.finding)?.state;
  check.equal(executedState, 'verified', `Executed consumption recovered incorrectly: expected verified, observed ${JSON.stringify(executedState)}.`);
  const unsupportedState = healed.diagnosis.prescriptions.find(r => r.finding === consumed[1]?.finding)?.state;
  check.equal(unsupportedState, 'self-healed', `Unsupported consumption recovered incorrectly: expected self-healed, observed ${JSON.stringify(unsupportedState)}.`);
  check.deepEqual(healed.diagnosis.prescriptions.map(r => r.state), ['verified', 'self-healed']);
  const page = readFileSync(healed.page, 'utf8');
  check.match(page, /verified 1 · self-healed 1/);
  check.match(page, /\| self-healed \|/);
  check.equal(prescriptionLatency(rows, consumed, now.getTime()), 5);
  check.equal(prescriptionLatency(rows, [consumed[1]!], now.getTime()), null);
  const again = await cycle();
  check.equal(again.diagnosis.prescriptions.length, 0);
  const ledger = readFileSync(join(ctx.universeRoot, policy.ledger), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  check.deepEqual(ledger.map(row => row.state), ['open', 'open', 'verified', 'self-healed']);
  // C2: unequal totals prevent the page from reusing the verified count for self-healed.
  const countRoot = join(ctx.universeRoot, 'unequal-counts');
  overdue = 1;
  consumed = [];
  const countPorts: CyclePorts = { ...ports, dump: async () => ({ at: now.toISOString(), dir: null, sinceMin: policy.windowMin, hosts: [], hostErrors: [],
    loops: [dump('alpha'), dump('beta'), dump('gamma')], seats: [], read: { bytes: 0, full: 0, incremental: 0, ms: 0 } }) };
  const countCycle = () => runHomeostasisCycle({ stateRoot: countRoot, now, policy, ports: countPorts });
  const opened = await countCycle();
  consumed = opened.diagnosis.prescriptions.slice(0, 1).map(r => ({ finding: r.finding, executed: true, by: 'GUARDIAN', trail: ['executed'], at: now.toISOString() }));
  writeFileSync(join(countRoot, policy.consumed), consumed.map(row => JSON.stringify(row)).join('\n') + '\n');
  overdue = 0;
  const counted = await countCycle();
  const countsPage = readFileSync(counted.page, 'utf8');
  const counts = countsPage.match(/verified (\d+) · self-healed (\d+)/u);
  check.deepEqual(counts?.slice(1), ['1', '2'], `Latest page counts are wrong: expected verified 1 and self-healed 2, observed ${counts?.slice(1).join(' and ') ?? 'no counts'}.`);

  // U1: the auditor writes an unsupported action, GUARDIAN consumes the real queue,
  // then the auditor reads that receipt after the symptom clears.
  const guardianRoot = join(ctx.universeRoot, 'guardian-unsupported');
  const unsupportedPolicy = { ...policy, signs: { ...policy.signs, promises: { ...policy.signs.promises, prescribe: 'wake-with-outcome' } } };
  overdue = 1;
  const guardianPorts: CyclePorts = { ...ports, dump: async () => ({ at: now.toISOString(), dir: null, sinceMin: policy.windowMin, hosts: [], hostErrors: [], loops: [dump('alpha')], seats: [], read: { bytes: 0, full: 0, incremental: 0, ms: 0 } }), consumed: () => {
    const file = join(guardianRoot, policy.consumed);
    return { rows: existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [], complete: true };
  } };
  const guardianCycle = () => runHomeostasisCycle({ stateRoot: guardianRoot, now, policy: unsupportedPolicy, ports: guardianPorts });
  const prescribed = await guardianCycle();
  const dispatch = runDutyPlaybook('guardian', 'consume-prescriptions', 'GUARDIAN', false, guardianRoot, { ...kitPorts(guardianRoot), card: () => {} });
  const dutyResult = dispatch.result && { playbook: dispatch.result.playbook, usedDefault: dispatch.result.usedDefault, done: dispatch.result.done, failed: dispatch.result.failed };
  check.deepEqual(dutyResult, { playbook: 'guardian-consume-prescriptions', usedDefault: false, done: true, failed: [] }, `GUARDIAN did not run its registered consumption duty successfully: expected guardian-consume-prescriptions, no default, done and no failures; observed ${JSON.stringify(dutyResult)}.`);
  const receiptPath = join(guardianRoot, policy.consumed);
  const receipts: ConsumedRow[] = existsSync(receiptPath) ? readFileSync(receiptPath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  const receipt = receipts.find(r => r.finding === prescribed.diagnosis.prescriptions[0]?.finding);
  check.equal(receipt?.executed, false, `GUARDIAN did not consume the unsupported prescription: expected executed false, observed ${JSON.stringify(receipt ?? null)}. Duty: ${JSON.stringify(dispatch.result)}.`);
  check.equal(receipt?.by, 'GUARDIAN', `The unsupported receipt has the wrong consumer: expected GUARDIAN, observed ${JSON.stringify(receipt?.by)}.`);
  check.ok(receipt?.trail.some(t => t.includes('unsupported')), `The unsupported receipt has the wrong trail: expected unsupported, observed ${JSON.stringify(receipt?.trail)}.`);
  overdue = 0;
  now = new Date(now.getTime() + 60_000);
  const guardianHealed = await guardianCycle();
  const outcome = guardianHealed.diagnosis.prescriptions.find(r => r.finding === receipt?.finding)?.state;
  check.equal(outcome, 'self-healed', `Unsupported consumption recovered incorrectly: expected self-healed, observed ${JSON.stringify(outcome)}.`);
  const pageCounts = (text: string) => text.match(/verified (\d+) · self-healed (\d+)/u)?.slice(1).map(Number) ?? null;
  const states = (rs: typeof healed.diagnosis.prescriptions) => ({ verified: rs.filter(r => r.state === 'verified').length, selfHealed: rs.filter(r => r.state === 'self-healed').length });
  const countByKey = (key: string) => counted.diagnosis.prescriptions.find(r => r.key === key)?.state ?? null;
  const kpiCounts = (root: string) => { const kpi = readPrescriptionLatency(root, now.getTime()); return kpi && { verified: kpi.verified, selfHealed: kpi.selfHealed }; };
  const cases = [
    { part: 'C1.1 execution receipt', event: () => [executedState, unsupportedState], expect: ['verified', 'self-healed'] },
    { part: 'C2.1 recovery without execution', event: () => countByKey('gamma:promises'), expect: 'self-healed' },
    { part: 'C2.2 latest counts', event: () => pageCounts(countsPage), expect: [1, 2] },
    { part: 'C2.3 KPI outcome counts', event: () => kpiCounts(countRoot), expect: { verified: 1, selfHealed: 2 } },
    { part: 'E1.1 unsupported recovery', event: () => ({ state: unsupportedState, ...states(healed.diagnosis.prescriptions.filter(r => r.finding === rows[1]?.finding)) }), expect: { state: 'self-healed', verified: 0, selfHealed: 1 } },
    { part: 'U1.1 guardian unsupported recovery', event: () => ({ dispatch: dutyResult, receipt: receipt ? { executed: receipt.executed, by: receipt.by, unsupported: receipt.trail.some(t => t.includes('unsupported')) } : null, ...states(guardianHealed.diagnosis.prescriptions), page: pageCounts(readFileSync(guardianHealed.page, 'utf8')), kpi: kpiCounts(guardianRoot) }), expect: { dispatch: { playbook: 'guardian-consume-prescriptions', usedDefault: false, done: true, failed: [] }, receipt: { executed: false, by: 'GUARDIAN', unsupported: true }, verified: 0, selfHealed: 1, page: [0, 1], kpi: { verified: 0, selfHealed: 1 } } },
  ];
  const partFailures: string[] = [];
  for (const row of cases) {
    try { const observed = row.event(); if (JSON.stringify(observed) !== JSON.stringify(row.expect)) partFailures.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed ${JSON.stringify(observed)}`); }
    catch (error) { partFailures.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed error ${String(error)}`); }
  }
  if (partFailures.length || failures.length) throw new Error([...partFailures, ...failures].join('\u2028'));
  ctx.recorder.event('rx.execution', { verified: 1, selfHealed: 1 });
  return { ok: true };
}}];
