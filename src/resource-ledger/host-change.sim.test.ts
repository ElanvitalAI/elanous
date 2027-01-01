// HOST-CHANGE-RECORD (대표 12-06 18:0x · 18:1x · 18:2x) — sim + edge scenes, test universe only (a temp lease ledger, a temp
// meter, an injected census / audit / fetch — no live ledger, no cloud call, no network). No shadow mode: the same functions run live.
//   ① record stopped → GUARDIAN cognition row ⊕ registry health down ⊕ meter row → the host leaves the placement route · same record = noop
//   ② record started → back in the route · ③ record enrolled → onboarding (no route) → GUARDIAN ready → candidate
//   ④ console stop → reconcile records one out-of-band row (audit principal) → second run 0 · ⑤ cloud-vm.sh meter row → a door row, no meter dup
//   ⑥ remote record → HQ ledger one row (machine writer) · ⑦ HQ unreachable → queue → reconnect → delivered once
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHostTagSchema } from '../kit/resource-facts/host-tags.js';
import { resetResourceFactsCache, resourceFacts } from '../kit/resource-facts/facts.js';
import { hostsByTag, hostsFor } from '../kit/resource-facts/route.js';
import {
  changeLog, detectPowerDrift, lastPower, loadChangePolicy, meterLast, parseAwsAudit, parseChangePolicy, parseGcpAudit, pendingChanges,
  planHostChange, portableChange, powerOfState, powerSubjects, reactToHostChanges, recordAndReact, readChangeQueue, reconcilePower, recordHostChange,
  sendHostChangeRemote, type MeterRow,
} from './host-change.js';
import { writeHost } from './host-registry.js';
import { parseResourceLedgerEvents, readResourceLedger, recordWorldEvents } from './resource-ledger.js';
import { handleHostChangePost } from '../nexus/world/hosts-api.js';
import { reactStep, verifyStep } from './host-change-graph.js';

const schema = loadHostTagSchema();
const policy = loadChangePolicy();
let dir: string; let ledger: string; let pol: string; let meter: string;
const t0 = new Date('2026-12-06T08:50:00Z');
const at = (min: number) => new Date(t0.getTime() + min * 60_000);
const facts = (now = t0) => { resetResourceFactsCache(); return resourceFacts({ ledgerPath: ledger, policyFile: pol, now }); };
const deps = (now = t0) => ({ ledgerPath: ledger, now, policy, meterPath: meter });
const meterRows = (): MeterRow[] => readFileSync(meter, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as MeterRow);

/** A placement-ready owned machine (legacy role hand → route ta-launch) registered by GUARDIAN. */
function seedHost(host: string, extraTags: string[] = []): void {
  writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'seed', kind: 'host', addTags: ['cloud:local', ...extraTags] }, { ledgerPath: ledger, now: at(-60), schema });
  writeHost({ op: 'set', host, by: 'GUARDIAN', reason: 'seed', health: 'ready' }, { ledgerPath: ledger, now: at(-60), schema });
  recordWorldEvents([{ event: 'world-actor', at: at(-60).toISOString(), by: 'GUARDIAN', actor: { id: `host:${host}`, kind: 'host', mode: 'owner', host, meta: { roles: ['hand'] } } }], ledger);
}
/** A cloud VM row (aws · cloud-name elanous-<host>) the policy approves for placement. */
function seedVm(host: string): void {
  writeFileSync(pol, JSON.stringify({ hosts: { [host]: { paid: true, paidApproved: true } } }));
  writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'seed', kind: 'vm', addTags: ['cloud:aws', `cloud-name:elanous-${host}`] }, { ledgerPath: ledger, now: at(-60), schema });
  writeHost({ op: 'set', host, by: 'GUARDIAN', reason: 'seed', health: 'ready' }, { ledgerPath: ledger, now: at(-60), schema });
  recordWorldEvents([{ event: 'world-actor', at: at(-60).toISOString(), by: 'GUARDIAN', actor: { id: `vm:${host}`, kind: 'vm', mode: 'owner', host, meta: { roles: ['hand'] } } }], ledger);
}
const meterStart = (host: string, iid: string, ts: string) => appendFileSync(meter, `${JSON.stringify({ ts, host, provider: 'aws', instanceId: iid, instanceType: 'r7i.4xlarge', action: 'start', result: 'confirmed', hourlyUsd: 1.2768, reason: 'res lease', source: 'res-graph' })}\n`);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'host-change-'));
  ledger = join(dir, 'events.jsonl'); pol = join(dir, 'policy.json'); meter = join(dir, 'cloud-meter.jsonl');
  writeFileSync(ledger, ''); writeFileSync(pol, JSON.stringify({ hosts: {} })); writeFileSync(meter, '');
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); resetResourceFactsCache(); });

describe('policy · pure judgement', () => {
  test('the changes: block is the one source (provider states · reactions) — a missing block refuses', () => {
    expect(powerOfState(policy, 'gcp', 'TERMINATED')).toBe('stopped');   // a GCP TERMINATED VM keeps its disk
    expect(powerOfState(policy, 'aws', 'terminated')).toBe('deleted');   // an AWS terminated instance is gone
    expect(powerOfState(policy, 'aws', 'running')).toBe('started');
    expect(powerOfState(policy, 'aws', 'weird')).toBeNull();
    expect(() => parseChangePolicy('version: 1\n')).toThrow(/changes: block missing/);
  });
  test('a record needs a known change · a reason · a sane time; the same report inside the window is one change', () => {
    const base = { host: 'aws2', change: 'stopped' as const, reason: 'r', by: 'OP' };
    expect(planHostChange([], { ...base, change: 'paused' as never }, t0, policy).result).toBe('refused');
    expect(planHostChange([], { ...base, reason: ' ' }, t0, policy).result).toBe('refused');
    expect(planHostChange([], { ...base, observedAt: at(60).toISOString() }, t0, policy).result).toBe('refused');
    const first = planHostChange([], base, t0, policy);
    expect(first.result).toBe('recorded');
    expect(planHostChange([first.event!], { ...base, by: 'TC' }, at(3), policy).result).toBe('noop');
    expect(planHostChange([first.event!], base, at(60), policy).result).toBe('recorded');
  });
  test('the ledger parser takes the two new rows and refuses a malformed one', () => {
    const ok = planHostChange([], { host: 'aws2', change: 'stopped', reason: 'r', by: 'OP' }, t0, policy).event!;
    expect(parseResourceLedgerEvents(`${JSON.stringify(ok)}\n`)).toHaveLength(1);
    expect(() => parseResourceLedgerEvents(`${JSON.stringify({ ...ok, change: 'paused' })}\n`)).toThrow(/invalid world event/);
  });
  test('cloud audit principal: CloudTrail StopInstances · GCP compute.instances.stop (newest wins)', () => {
    const aws = JSON.stringify({ Events: [
      { EventName: 'StartInstances', EventTime: '2026-12-06T06:00:00Z', Username: 'res' },
      { EventName: 'StopInstances', EventTime: '2026-12-06T08:52:00Z', Username: 'joosung' },
    ] });
    expect(parseAwsAudit(aws, 'stopped')).toEqual({ actor: 'joosung', at: '2026-12-06T08:52:00.000Z' });
    expect(parseAwsAudit(aws, 'deleted')).toBeNull();
    const gcp = JSON.stringify([{ timestamp: '2026-12-06T05:00:00Z', protoPayload: { methodName: 'v1.compute.instances.stop', authenticationInfo: { principalEmail: 'joosung@elanvital.ai' } } }]);
    expect(parseGcpAudit(gcp, 'stopped')).toEqual({ actor: 'joosung@elanvital.ai', at: '2026-12-06T05:00:00.000Z' });
    expect(parseGcpAudit('not json', 'stopped')).toBeNull();
  });
});

describe('scenes', () => {
  test('① record stopped (no provider named — the meter knows it) → cognition ⊕ health down ⊕ meter stop → no placement on it · the same record again = noop', () => {
    seedVm('aws2');
    meterStart('aws2', 'i-0f2a', at(-120).toISOString());
    expect(hostsFor('ta-launch', { facts: facts(), hqSeen: () => 1, hqOwn: () => 1 })).toContain('aws2');
    const p = recordHostChange({ host: 'aws2', change: 'stopped', reason: 'CEO 18:5x spot + local are enough', source: 'claude-op', by: 'OP', observedAt: '2026-12-06T08:52:00Z' }, deps());
    expect(p.result).toBe('recorded');
    const rs = reactToHostChanges(deps());
    expect(rs).toHaveLength(1);
    expect(rs[0]).toMatchObject({ host: 'aws2', change: 'stopped', result: 'acted' });
    expect(rs[0]!.cognition).toContain('out of every placement route');
    expect(rs[0]!.cognition).toContain('−$1.2768/h');
    expect(hostsFor('ta-launch', { facts: facts(), hqSeen: () => 1, hqOwn: () => 1 })).not.toContain('aws2');
    expect(meterRows().at(-1)).toMatchObject({ host: 'aws2', action: 'stop', result: 'confirmed', source: 'claude-op' });
    // the cognition row is in the ledger next to the change (shared state · `eln world host changes`)
    expect(changeLog(readResourceLedger(ledger), 'aws2')[0]!.cognition[0]).toMatchObject({ by: 'loop:guardian', result: 'acted' });
    expect(recordHostChange({ host: 'aws2', change: 'stopped', reason: 'again', by: 'TC', observedAt: '2026-12-06T08:55:00Z' }, deps()).result).toBe('noop');
    expect(reactToHostChanges(deps())).toEqual([]);
    expect(meterRows()).toHaveLength(2);
  });

  test('② record started → the exclusion is lifted · ③ enrolled → onboarding (no candidate) → GUARDIAN ready → candidate', () => {
    seedHost('msb1');
    recordHostChange({ host: 'msb1', change: 'stopped', reason: 'power off', by: 'OP' }, deps());
    reactToHostChanges(deps());
    expect(hostsFor('ta-launch', { facts: facts(), hqSeen: () => 1, hqOwn: () => 1 })).not.toContain('msb1');
    recordHostChange({ host: 'msb1', change: 'started', reason: 'power on', by: 'OP' }, deps(at(30)));
    expect(reactToHostChanges(deps(at(30)))[0]!.action).toContain('down → ready');
    expect(hostsFor('ta-launch', { facts: facts(at(30)), hqSeen: () => 1, hqOwn: () => 1 })).toContain('msb1');
    // a reboot touches no registry field: GUARDIAN checks what is placed there
    recordHostChange({ host: 'msb1', change: 'rebooted', reason: 'os update', by: 'OP' }, deps(at(40)));
    expect(reactToHostChanges(deps(at(40)))[0]!.action).toMatch(/^checked/);

    recordHostChange({ host: 'minih2', change: 'enrolled', reason: 'new office mac', source: 'crown', by: 'OP' }, deps(at(50)));
    const r = reactToHostChanges(deps(at(50)));
    expect(r[0]).toMatchObject({ host: 'minih2', result: 'acted', action: 'registry add (onboarding)' });
    expect(facts(at(50)).hosts.find(h => h.host === 'minih2')!.registryHealth).toBe('onboarding');
    expect(hostsByTag('cloud:local', { facts: facts(at(50)), schema })).not.toContain('minih2');
    // the onboard door proved one real job → GUARDIAN sets ready → the host is a candidate
    writeHost({ op: 'tag', host: 'minih2', by: 'GUARDIAN', reason: 'onboard PASS', addTags: ['cloud:local'] }, { ledgerPath: ledger, now: at(60), schema });
    writeHost({ op: 'set', host: 'minih2', by: 'loop:guardian', reason: 'onboard PASS', health: 'ready' }, { ledgerPath: ledger, now: at(60), schema });
    expect(hostsByTag('cloud:local', { facts: facts(at(60)), schema })).toContain('minih2');
  });

  test('④ a console stop nobody recorded → reconcile writes ONE out-of-band row with the audit principal → second run writes nothing', async () => {
    seedVm('aws2');
    meterStart('aws2', 'i-0f2a', at(-120).toISOString());
    const census = { instances: [{ provider: 'aws', id: 'i-0f2a', name: 'elanous-aws2', state: 'stopped' }], measured: ['aws', 'gcp'] };
    const audit = async () => ({ actor: 'arn:aws:iam::1:user/joosung', at: '2026-12-06T08:40:00.000Z' });
    const first = await reconcilePower(census, schema, { ...deps(), apply: true, audit });
    expect(first.drift).toEqual([expect.objectContaining({ host: 'aws2', origin: 'out-of-band', observed: 'stopped', actor: 'arn:aws:iam::1:user/joosung' })]);
    expect(first.recorded).toEqual([{ host: 'aws2', change: 'stopped', origin: 'out-of-band', result: 'recorded' }]);
    expect(first.reactions[0]).toMatchObject({ host: 'aws2', result: 'acted' });
    expect(lastPower(readResourceLedger(ledger), 'aws2')).toMatchObject({ origin: 'out-of-band', actor: 'arn:aws:iam::1:user/joosung', observedAt: '2026-12-06T08:40:00.000Z' });
    expect(hostsFor('ta-launch', { facts: facts(), hqSeen: () => 1, hqOwn: () => 1 })).not.toContain('aws2');
    const second = await reconcilePower(census, schema, { ...deps(at(30)), apply: true, audit });
    expect(second.drift).toEqual([]);
    expect(readResourceLedger(ledger).filter(e => e.event === 'world-host-change')).toHaveLength(1);
    expect(meterRows().filter(m => m.action === 'stop')).toHaveLength(1);
  });

  test('⑤ a cloud-vm.sh stop (meter row) → a door row, no second meter row · an unmeasured provider is never judged', async () => {
    seedVm('aws2');
    meterStart('aws2', 'i-0f2a', at(-120).toISOString());
    appendFileSync(meter, `${JSON.stringify({ ts: '2026-12-06T17:36:19+09:00', host: 'aws2', provider: 'aws', instanceId: 'i-0f2a', action: 'stop', result: 'confirmed', hourlyUsd: 1.2768, reason: 'CEO 18:5x', source: 'claude-op' })}\n`);
    const census = { instances: [{ provider: 'aws', id: 'i-0f2a', name: 'elanous-aws2', state: 'stopped' }], measured: ['aws'] };
    const rep = await reconcilePower(census, schema, { ...deps(), apply: true, audit: async () => { throw new Error('no audit for a door row'); } });
    expect(rep.drift).toEqual([expect.objectContaining({ origin: 'door', observed: 'stopped' })]);
    expect(lastPower(readResourceLedger(ledger), 'aws2')).toMatchObject({ source: 'claude-op', origin: 'door' });
    expect(meterRows()).toHaveLength(2);
    expect(hostsFor('ta-launch', { facts: facts(), hqSeen: () => 1, hqOwn: () => 1 })).not.toContain('aws2');
    expect((await reconcilePower({ instances: [], measured: [] }, schema, { ...deps(), apply: true })).drift).toEqual([]);
  });

  test('subjects: meter-only hosts (gcp3 · retired spot) are judged · a spot stop means deleted · ignore_names never', () => {
    const m = meterLast([
      JSON.stringify({ ts: '2026-12-06T15:48:33+09:00', host: 'gcp3', provider: 'gcp', instanceId: 'gcp3', action: 'stop', result: 'confirmed' }),
      JSON.stringify({ ts: '2026-12-06T08:56:54Z', host: 'spot-aws-x', provider: 'aws', instanceId: 'i-9', action: 'stop', result: 'confirmed', market: 'spot' }),
      JSON.stringify({ ts: '2026-11-01T00:00:00Z', host: 'old', provider: 'aws', instanceId: 'i-1', action: 'stop', result: 'confirmed' }),
    ].join('\n'), t0, policy.meterLookbackDays);
    const subjects = powerSubjects({ rows: [{ host: 'dream', tags: ['cloud:gcp', 'cloud-name:elanous-dream'] }], meter: m, schema });
    expect(subjects.map(s => s.host).sort()).toEqual(['gcp3', 'spot-aws-x']);
    const drift = detectPowerDrift({ subjects, instances: [{ provider: 'gcp', id: '1', name: 'gcp3', state: 'TERMINATED' }], measured: ['aws', 'gcp'], events: [], meter: m, policy });
    expect(drift.map(d => `${d.host}:${d.origin}:${d.observed}`).sort()).toEqual(['gcp3:door:stopped', 'spot-aws-x:door:deleted']);
  });

  // 12-31: fixed-aws-12221118 was found «deleted, but the last record says stopped» at 287 rounds in a row.
  test('A-DELETION-WRITTEN-DOWN-IS-KNOWN: a deletion in the ledger under an older time is still the last word, until a start after it', () => {
    const stoppedAt = at(0).toISOString();
    const m = meterLast(JSON.stringify({ ts: stoppedAt, host: 'fixed-x', provider: 'aws', instanceId: 'i-7', action: 'stop', result: 'confirmed' }), at(1), policy.meterLookbackDays);
    const row = (change: string, written: Date, happened: Date, key: string) => ({ event: 'world-host-change' as const, at: written.toISOString(), by: 'loop:guardian', host: 'fixed-x', change, reason: 'played', source: 'out-of-band (someone)', origin: 'out-of-band', key, observedAt: happened.toISOString(), provider: 'aws', instanceId: 'i-7' });
    const judge = (events: unknown[]) => detectPowerDrift({ subjects: powerSubjects({ rows: [], meter: m, schema }), instances: [], measured: ['aws'], events: events as never, meter: m, policy, now: at(600) }).map(d => `${d.origin}:${d.observed}`);
    // nothing written yet: the deletion is news, once
    expect(judge([])).toEqual(['out-of-band:deleted']);
    // written two minutes after the stop, under the audit's time 17 minutes before it: known, no news
    const gone = row('deleted', at(2), at(-17), `fixed-x|deleted|oob|${stoppedAt}`);
    expect(judge([gone])).toEqual([]);
    // a deletion written BEFORE what is known says nothing about it
    expect(judge([row('deleted', at(-30), at(-40), 'fixed-x|deleted|oob|earlier')])).toEqual(['out-of-band:deleted']);
    // a start that is only written late (it happened before the deletion) does not bring the machine back
    expect(judge([gone, row('started', at(5), at(-20), 'fixed-x|started|reported|late')])).toEqual([]);
    // a start that happened after the deletion and is written after it: the machine is judged again
    expect(judge([gone, row('started', at(5), at(3), 'fixed-x|started|reported|new')])).toEqual(['out-of-band:deleted']);
  });

  // 12-23 17:01: a spot was called deleted 2 min after its launch, for the list of machines was asked for before it was on it.
  test('START-NOT-YET-LISTED: a machine started a moment ago and not on the list is judged later, one listed as gone at once', () => {
    const started = meterLast(JSON.stringify({ ts: t0.toISOString(), host: 'spot-gcp-x', provider: 'gcp', instanceId: '77', action: 'start', result: 'confirmed', market: 'spot' }), at(1), policy.meterLookbackDays);
    const said = (min: number, instances: Array<{ provider: string; id: string; name: string; state: string }> = []) => detectPowerDrift({ subjects: powerSubjects({ rows: [], meter: started, schema }), instances, measured: ['gcp'], events: [], meter: started, policy, now: at(min) }).map(d => d.observed);
    expect([said(2), said(policy.startSettleMin - 1), said(policy.startSettleMin)]).toEqual([[], [], ['deleted']]);
    expect(said(2, [{ provider: 'gcp', id: '77', name: 'spot-gcp-x', state: 'TERMINATED' }])).not.toEqual([]);
  });

  test('⑥ remote record → the HQ ledger gets one row by machine:<m> · GUARDIAN reacts in the same request · a bad change is 422', async () => {
    seedHost('msb1');
    const wakes: unknown[] = [];
    const hq = (req: Request) => handleHostChangePost(req, 'mba', {
      run: (inputs) => recordAndReact(inputs, deps()), wake: (r) => { wakes.push(r); },
    });
    const res = await hq(new Request('http://hq/v1/world/hosts/change', { method: 'POST', body: JSON.stringify({ change: { host: 'msb1', change: 'rebooted', reason: 'kernel panic', source: 'crown' } }) }));
    expect(res.status).toBe(201);
    expect((await res.json() as { reactions: unknown[] }).reactions).toHaveLength(1);
    expect(changeLog(readResourceLedger(ledger), 'msb1')[0]!.change).toMatchObject({ by: 'machine:mba', source: 'crown', change: 'rebooted' });
    expect(wakes).toEqual([expect.objectContaining({ host: 'msb1', change: 'rebooted' })]);
    const bad = await hq(new Request('http://hq/v1/world/hosts/change', { method: 'POST', body: JSON.stringify({ change: { host: 'msb1', change: 'exploded', reason: 'x' } }) }));
    expect(bad.status).toBe(422);
  });

  test('⑦ HQ unreachable → the record waits in the local queue → reconnect delivers it once (a resend is the same key)', async () => {
    const queuePath = join(dir, 'queue.jsonl');
    const entry = portableChange({ host: 'mbp', change: 'updated', reason: 'eln 0.4.7', source: 'TC' }, t0);
    const down: typeof fetch = (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
    const q = await sendHostChangeRemote(entry, { baseUrl: 'http://hq:7777', token: 'mt', queuePath, fetch: down });
    expect(q).toMatchObject({ outcome: 'queued', reason: 'endpoint-unavailable', queued: 1 });
    expect(readChangeQueue(queuePath)).toHaveLength(1);
    expect(readResourceLedger(ledger).filter(e => e.event === 'world-host-change')).toHaveLength(0); // nothing written locally
    const up: typeof fetch = (async (_u: unknown, init?: RequestInit) => handleHostChangePost(new Request('http://hq/x', { method: 'POST', body: init!.body as string }), 'mbp',
      { run: (inputs) => recordAndReact(inputs, deps()), wake: () => {} })) as unknown as typeof fetch;
    const sent = await sendHostChangeRemote(null, { baseUrl: 'http://hq:7777', token: 'mt', queuePath, fetch: up });
    expect(sent).toMatchObject({ outcome: 'sent', drained: { sent: 1, kept: 0 } });
    expect(readChangeQueue(queuePath)).toHaveLength(0);
    const again = await sendHostChangeRemote(entry, { baseUrl: 'http://hq:7777', token: 'mt', queuePath, fetch: up });
    expect(again).toMatchObject({ outcome: 'sent', result: 'noop' });
    expect(readResourceLedger(ledger).filter(e => e.event === 'world-host-change')).toHaveLength(1);
  });

  test('the trigger graph node: react → last.json → verify ok · nothing left pending', () => {
    recordHostChange({ host: 'gcp1', change: 'deleted', reason: 'CEO: deleted with disk', source: 'claude-op', by: 'OP' }, deps());
    expect(pendingChanges(readResourceLedger(ledger))).toHaveLength(1);
    expect(reactStep(dir, deps())).toMatchObject({ outcome: 'ok', reacted: 1 });
    expect(verifyStep(dir, t0.getTime() - 60_000, () => pendingChanges(readResourceLedger(ledger)).length)).toMatchObject({ outcome: 'ok' });
  });
});
