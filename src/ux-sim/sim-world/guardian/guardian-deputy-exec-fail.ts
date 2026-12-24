// Exercise the real prescription consumer and deputy playbook with isolated state.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dutyFactPath, kitPorts, runDutyPlaybook } from '../../../kit/homeostasis/live.js';
import { acquireLease, leaseDir, leaseHolder, releaseLease } from '../../../kit/homeostasis/lease.js';
import { runPlaybook } from '../../../kit/homeostasis/playbook.js';
import { loadAgentHomeostasis } from '../../../kit/homeostasis/spec.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const PLAYBOOK = 'graphs/loop-agents/guardian/homeostasis/agent-deputy.yaml';
const HOST = 'sim-host-a';
const OWNER = 'GUARDIAN';

type Check = readonly [string, unknown, unknown];

function universe(root: string, opts: { lateDuty?: string; staleMin?: number; rxPastDeadline: boolean }): void {
  const now = new Date();
  const at = now.toISOString();
  const staleAt = new Date(now.getTime() - (opts.staleMin ?? 0) * 60_000).toISOString();
  const write = (p: string, text: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
  // GUARDIAN's own pulse and duty facts are fresh — the deputy only sees the duties this universe makes late
  write(join(root, 'loop-agents', 'guardian', 'last-pulse.json'), JSON.stringify({ at }));
  for (const duty of ['disk-pressure', 'credential-expiry'])
    write(dutyFactPath(root, 'guardian', duty, OWNER), JSON.stringify({ at: duty === opts.lateDuty ? staleAt : at, by: OWNER, duty, owner: 'guardian' }));
  write(resourceLedgerPath(root), `${JSON.stringify({ event: 'world-actor', at, by: 'loop:guardian/lease', actor: { id: `host:${HOST}`, kind: 'host', host: HOST, meta: {} } })}\n`);
  // the auditor's queue: an open prescription past its deadline makes consume-prescriptions late (queue fact = deadline)
  const deadline = new Date(now.getTime() + (opts.rxPastDeadline ? -60_000 : 3_600_000)).toISOString();
  write(join(root, 'coord-homeostasis', 'prescriptions.jsonl'), `${JSON.stringify({ v: 1, finding: 'coord:guardian:acting@sim', agent: 'guardian', host: HOST, sign: 'acting', action: 'hand-duty-to-deputy', deadline, state: 'open' })}\n`);
}

function snapshot(root: string): string {
  const dir = leaseDir(root);
  const leases = existsSync(dir) ? readdirSync(dir).sort().map(f => `${f}=${readFileSync(join(dir, f), 'utf8')}`) : [];
  const facts = join(root, 'homeostasis', 'duty-facts');
  const factFiles = existsSync(facts) ? readdirSync(facts).sort().map(f => `${f}=${readFileSync(join(facts, f), 'utf8')}`) : [];
  return JSON.stringify({ leases, factFiles });
}

function runDeputy(root: string, agent: string) {
  const live = kitPorts(root);
  const ports = { ...live, card: () => {} };
  const r = runPlaybook(PLAYBOOK, null, ports, { owner: 'guardian', duty: 'hand-duty-to-deputy', by: OWNER, degraded: false, forbidArgv: [], onlyHost: HOST,
    rx: { finding: `coord:${agent}:acting@sim`, agent, host: HOST, action: 'hand-duty-to-deputy' } });
  const rows = existsSync(join(root, 'homeostasis', 'emergency.jsonl'))
    ? readFileSync(join(root, 'homeostasis', 'emergency.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>) : [];
  const deputyRow = [...rows].reverse().find(row => row.kind === 'playbook-node' && row.node === 'deputy');
  const subRuns = rows.filter(row => row.kind === 'playbook-node' && row.node !== 'deputy' && row.playbook !== 'guardian-agent-deputy').length;
  return { trail: r.trail, failed: r.failed, detail: String(deputyRow?.detail ?? ''), subRuns };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-DEPUTY-EXEC-FAIL',
  title: 'Guardian skips its dispatching duty and reports lease contention as a failed prescription',
  async run(ctx) {
    const spec = loadAgentHomeostasis('guardian').spec;
    if (!spec?.deputy) return { ok: false, reason: 'guardian declares no deputy', diff: 'graphs/loop-agents/guardian/agent.yaml homeostasis.deputy missing' };
    const deputyBy = (loadAgentHomeostasis(spec.deputy).spec?.address ?? spec.deputy).toUpperCase();
    const ttl = spec.ladder.leaseMin;   // graphs/policies/homeostasis.yaml ladder.lease_min
    const disk = spec.duties.find(d => d.id === 'disk-pressure');
    if (!disk) return { ok: false, reason: 'guardian disk-pressure duty missing', diff: 'graphs/loop-agents/guardian/agent.yaml duties' };
    const staleMin = disk.maxLagMin * 3;   // past the duty's own max_lag_min (agent.yaml) — late, not unmeasured
    const checks: Check[] = [];

    // C1 ① the dispatching duty: GUARDIAN's consume-prescriptions run holds its lease while it executes this prescription
    const a = join(ctx.universeRoot, 'dispatching');
    universe(a, { rxPastDeadline: true });
    const live = kitPorts(a);
    const dispatch = runDutyPlaybook('guardian', 'consume-prescriptions', OWNER, false, a, { ...live, card: () => {} });
    const receipts = readFileSync(join(a, 'coord-homeostasis', 'prescriptions-consumed.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    checks.push(['dispatching: deputy step executed', dispatch.result?.failed, []]);
    checks.push(['dispatching: successful consumption', receipts.map(r => [r.executed, r.trail]), [[true, ['sim-host-a:deputy=done', 'sim-host-a:done']]]]);
    const dispatchRows = readFileSync(join(a, 'homeostasis', 'emergency.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    checks.push(['dispatching: no eligible duty is reported', dispatchRows.find(row => row.kind === 'playbook-node' && row.node === 'deputy')?.detail,
      'guardian: no late duty for the deputy · consume-prescriptions:dispatching']);
    checks.push(['dispatching: owner lease released', leaseHolder(leaseDir(a), 'guardian.consume-prescriptions', new Date()), null]);

    const skips: Array<[string, readonly string[] | undefined]> = [];
    const cross = join(ctx.universeRoot, 'cross-agent');
    runDutyPlaybook('guardian', 'consume-prescriptions', OWNER, false, cross, {
      ...kitPorts(cross),
      prescriptions: () => [{ finding: 'cross-agent', agent: 'run-doctor', host: HOST, action: 'hand-duty-to-deputy' }],
      deputy: (agent, opts) => { skips.push([agent, opts?.skip]); return { ok: false, line: 'Deferred' }; },
      consume: () => {},
      card: () => {},
    });
    checks.push(['cross-agent: dispatcher skip is not forwarded', skips, [['run-doctor', []]]]);

    const b = join(ctx.universeRoot, 'deputy-held');
    universe(b, { lateDuty: 'disk-pressure', staleMin, rxPastDeadline: false });
    acquireLease(leaseDir(b), 'guardian.disk-pressure', deputyBy, ttl, new Date());
    const before = snapshot(b);
    const rb = runDeputy(b, 'guardian');
    ctx.recorder.event('guardian:deputy-held', rb);
    checks.push(['deputy-held: deferred', [rb.trail, rb.failed], [['sim-host-a:deputy=fail', 'sim-host-a:done'], ['sim-host-a:deputy']]]);
    checks.push(['deputy-held: no second run or lease mutation', [rb.subRuns, snapshot(b)], [0, before]]);

    const doorFailure = join(ctx.universeRoot, 'door-failure');
    universe(doorFailure, { lateDuty: 'disk-pressure', staleMin, rxPastDeadline: true });
    let doorCalls = 0;
    const doorPorts = {
      ...kitPorts(doorFailure),
      card: () => {},
      hosts: () => [{ host: HOST, hq: false, health: 'healthy', note: '' }],
      diskSpace: () => ({ totalGb: 1000, freeGb: 50 }),
      runDoor: () => { doorCalls++; return { ok: false, line: 'Injected door failure' }; },
    };
    const doorRun = runDutyPlaybook('guardian', 'consume-prescriptions', OWNER, false, doorFailure, doorPorts);
    const failedReceipt = JSON.parse(readFileSync(join(doorFailure, 'coord-homeostasis', 'prescriptions-consumed.jsonl'), 'utf8'));
    checks.push(['door failure: real consumer records failure', [doorCalls, doorRun.result?.failed, failedReceipt.executed], [2, ['-:consume'], false]]);
    checks.push(['door failure: deputy duty can be retried', leaseHolder(leaseDir(doorFailure), 'guardian.disk-pressure', new Date()), null]);

    // r1 core: a deputy playbook whose doors carry a safety.forbid_argv word runs nothing — a failed receipt and a free lease
    const forbidden = join(ctx.universeRoot, 'forbidden-door');
    universe(forbidden, { lateDuty: 'disk-pressure', staleMin, rxPastDeadline: true });
    const forbiddenLive = kitPorts(forbidden);
    const forbiddenWord = spec.forbidArgv[0];   // graphs/policies/homeostasis.yaml safety.forbid_argv
    let forbiddenDoors = 0;
    const forbiddenPorts = {
      ...forbiddenLive,
      card: () => {},
      hosts: doorPorts.hosts,
      diskSpace: doorPorts.diskSpace,
      readText: (rel: string) => {
        const text = forbiddenLive.readText(rel);
        return rel === disk.playbook && text !== null ? text.replace(/\['hand', /gu, `['${forbiddenWord}', `) : text;
      },
      runDoor: () => { forbiddenDoors++; return { ok: true, line: 'A forbidden door ran' }; },
    };
    const forbiddenRun = runDutyPlaybook('guardian', 'consume-prescriptions', OWNER, false, forbidden, forbiddenPorts);
    const forbiddenReceipt = JSON.parse(readFileSync(join(forbidden, 'coord-homeostasis', 'prescriptions-consumed.jsonl'), 'utf8'));
    checks.push(['forbidden door: refused, not executed', [forbiddenWord !== undefined, forbiddenDoors, forbiddenRun.result?.failed, forbiddenReceipt.executed], [true, 0, ['-:consume'], false]]);
    checks.push(['forbidden door: deputy duty can be retried', leaseHolder(leaseDir(forbidden), 'guardian.disk-pressure', new Date()), null]);

    const repeat = join(ctx.universeRoot, 'repeat-after-success');
    universe(repeat, { lateDuty: 'disk-pressure', staleMin, rxPastDeadline: true });
    const repeatQueue = join(repeat, 'coord-homeostasis', 'prescriptions.jsonl');
    const initial = JSON.parse(readFileSync(repeatQueue, 'utf8'));
    let successfulDoors = 0;
    const repeatPorts = {
      ...kitPorts(repeat),
      card: () => {},
      hosts: doorPorts.hosts,
      diskSpace: doorPorts.diskSpace,
      runDoor: () => { successfulDoors++; return { ok: true, line: 'Relief attempted' }; },
    };
    runDutyPlaybook('guardian', 'consume-prescriptions', OWNER, false, repeat, repeatPorts);
    appendFileSync(repeatQueue, JSON.stringify({ ...initial, finding: 'coord:guardian:acting@sim-repeat' }) + '\n');
    runDutyPlaybook('guardian', 'consume-prescriptions', OWNER, false, repeat, repeatPorts);
    const repeatReceipts = readFileSync(join(repeat, 'coord-homeostasis', 'prescriptions-consumed.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    checks.push(['repeat: duty runs once under a completed lease', [successfulDoors, repeatReceipts.map(r => r.executed)], [2, [true, true]]]);

    const completedGrant = leaseHolder(leaseDir(repeat), 'guardian.disk-pressure', new Date());
    if (completedGrant) releaseLease(leaseDir(repeat), 'guardian.disk-pressure', deputyBy, completedGrant.gen);
    const nextGrant = acquireLease(leaseDir(repeat), 'guardian.disk-pressure', deputyBy, ttl, new Date());
    const staleCoverage = runDeputy(repeat, 'guardian');
    checks.push(['repeat: an old completion cannot cover a fresh grant', [nextGrant.ok, staleCoverage.failed], [true, ['sim-host-a:deputy']]]);

    const retry = join(ctx.universeRoot, 'retry');
    const retryPorts = kitPorts(retry);
    const failedRun = runDutyPlaybook('guardian', 'disk-pressure', deputyBy, true, retry, { ...retryPorts, hosts: () => [] });
    checks.push(['failed result: releases the lease for retry', [failedRun.result?.failed, leaseHolder(leaseDir(retry), 'guardian.disk-pressure', new Date())], [['no-target:fleet'], null]]);
    const failingPorts = { ...retryPorts, hosts: () => { throw new Error('Injected observer failure'); } };
    let failed = false;
    try { runDutyPlaybook('guardian', 'disk-pressure', deputyBy, true, retry, failingPorts); }
    catch (e) { failed = e instanceof Error && e.message === 'Injected observer failure'; }
    checks.push(['exception: releases the lease for retry', [failed, leaseHolder(leaseDir(retry), 'guardian.disk-pressure', new Date())], [true, null]]);

    // E1 edges: refused with one reason line and zero state change
    const e = join(ctx.universeRoot, 'edges');
    universe(e, { lateDuty: 'disk-pressure', staleMin, rxPastDeadline: false });
    acquireLease(leaseDir(e), 'guardian.disk-pressure', 'SIM-OTHER-WRITER', ttl, new Date());
    for (const [name, agent, reason] of [
      ['lease held by another writer', 'guardian', /disk-pressure:held by SIM-OTHER-WRITER/u],
      ['agent without a deputy', 'memory-steward', /no deputy declared/u],
      ['unknown agent id', 'sim-no-such-agent', /no deputy declared/u],
    ] as const) {
      const before = snapshot(e);
      const r = runDeputy(e, agent);
      ctx.recorder.event('guardian:deputy-edge', { name, ...r });
      checks.push([`edge ${name}: refused`, [r.trail, r.failed], [[`${HOST}:deputy=fail`, `${HOST}:done`], [`${HOST}:deputy`]]]);
      checks.push([`edge ${name}: reason line`, reason.test(r.detail) && !r.detail.includes('\n'), true]);
      checks.push([`edge ${name}: state unchanged`, snapshot(e), before]);
    }

    for (const [name, actual, expected] of checks) {
      ctx.recorder.event('guardian:deputy-check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, reason: name, diff: `${name}: expected ${JSON.stringify(expected)}; observed ${JSON.stringify(actual)}` };
    }
    return { ok: true };
  },
}];
