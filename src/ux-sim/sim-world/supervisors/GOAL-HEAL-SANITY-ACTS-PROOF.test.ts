import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchOnce, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness } from '../../../kit/host-readiness/live.js';
import { capabilityView } from '../../../kit/host-readiness/capability.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents, readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';

test('HEAL sweep repairs userns supply and a waiting sim dispatches. Explicit billing beats a spot name and relay.', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heal-'));
  try {
    const ledger = resourceLedgerPath(root), host = 'spot-synthetic', now = new Date(), ms = +now;
    const desk = liveDeskStore(root), kinds = loadJobKinds();
    recordWorldEvents([{ event: 'world-actor', at: now.toISOString(), by: 'GUARDIAN',
      actor: { id: 'vm:' + host, kind: 'vm', mode: 'owner', registered: true, host,
        meta: { tags: ['role:test', 'billing:ondemand'], preemptible: true, registryHealth: 'ready' } } }], ledger);
    const facts = () => resolveFacts({ actors: foldWorld(readResourceLedger(ledger), now).actors, ledger: null, policy: null, now }).hosts[0]!;
    submit(desk, kinds, { kind: 'sim-scene', by: 'SIM', params: { world: 'guardian', scene: 'fixture', pr: '1', head: 'a'.repeat(40) } }, ms);
    const dispatch = () => dispatchOnce(desk, kinds, { nowMs: ms, runnerHost: host, alive: () => true, kill() {},
      launch: () => process.pid, room: () => [{ host, free: 1, tags: [...facts().tags ?? []] }] });
    expect(dispatch().capabilityWaiting).toHaveLength(1);
    const sweep = (userns: string) => sweepReadiness({ now: () => now, policy: loadReadinessPolicy(), hosts: [facts()], done: null,
      tipEpoch: null, ssh: async (_, script) => {
        expect(script).toContain('unshare -rn true');
        return { stdout: 'gate_mirror=ok\nbuild_smoke=ok\ntsc_slot=ok\nuserns=' + userns, status: 0, stderr: '', startMs: ms, endMs: ms };
      }, writeRows: rows => liveWriteRows(rows, ledger, now) });
    expect((await sweep('ok')).written).toBe(1);
    expect(capabilityView(facts(), ms).tier).toBe('fixed');
    expect(capabilityView(facts(), ms).capabilities).toContain('userns');
    expect(facts().tags).toContain('capability:tsc-slot');
    expect(dispatch().launched).toHaveLength(1);
    await sweep('failed');
    expect(facts().tags).not.toContain('capability:userns');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import { hygiene } from '../../../guardian/heal-body.js';
import { mkdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

test('a server without an owner list is measured, and nothing is ended there', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heal-no-owners-'));
  try {
    mkdirSync(join(root, 'host-registry'));
    const policy = { pinned_cpu: 90, pinned_hours: 1, interval_min: 30, pane_timeout_ms: 5000 }, ended: string[] = [];
    const run = (now: number, last?: Awaited<ReturnType<typeof hygiene>>) => hygiene('synthetic', root, now, policy, last, () => false, async (_, script) => {
      const fake = `import os, subprocess
os.kill=lambda pid,sig: print(pid, sig, file=__import__('sys').stderr)
subprocess.check_output=lambda *a,**kw: '1 Mon Dec 21 10:00:00 2026 /bin/bun test' if '-p' in a[0] else f"{os.getuid()} 123 1 123 99 Mon Dec 21 10:00:00 2026 /bin/bun test"
`;
      const r = spawnSync('sh', ['-c', script.replace("<<'PY'\n", "<<'PY'\n" + fake)], { encoding: 'utf8', env: { ...process.env, ELANOUS_STATE_DIR: root } });
      ended.push(r.stderr.trim());
      return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: now, endMs: now };
    });
    const later = await run(3600000, await run(0));
    expect([Object.values(later.pins), ended.join('')]).toEqual([[0], '']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('HEAL rechecks the orphan identity and lease before exact PID TERM', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heal-body-'));
  try {
    mkdirSync(join(root, 'host-registry'));
    mkdirSync(join(root, 'res/reaper'), { recursive: true });
    // Since #53221 a worker without an owner registry is «unknown» and nothing is ended there. This one has a registry, and nobody owns PID 123.
    writeFileSync(join(root, 'res/reaper/registry.jsonl'), '');
    const policy = { pinned_cpu: 90, pinned_hours: 1, interval_min: 30, pane_timeout_ms: 5000 };
    let pinned = '10:00:00', busy = false;
    const run = (now: number, last?: Awaited<ReturnType<typeof hygiene>>) =>
      hygiene('synthetic', root, now, policy, last, () => busy, async (_, script) => {
        const fake = `import os, subprocess, signal
os.kill=lambda pid,sig: print(pid, sig, file=__import__('sys').stderr)
subprocess.check_output=lambda *a,**kw: '1 Mon Dec 21 ${pinned} 2026 /bin/bun test' if '-p' in a[0] else f"""{os.getuid()} 123 1 123 99 Mon Dec 21 ${pinned} 2026 /bin/bun test
{os.getuid()} 125 12 125 95 Mon Dec 21 10:00:00 2026 chrome --type=renderer"""
`;
        const r = spawnSync('sh', ['-c', script.replace("<<'PY'\n", "<<'PY'\n" + fake)],
          { encoding: 'utf8', env: { ...process.env, ELANOUS_STATE_DIR: root } });
        expect(r.stderr.trim()).toBe(now === 7200000 && !script.includes('"reap":[]') ? '123 15' : '');
        return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: now, endMs: now };
      });
    const first = await run(0);
    busy = true;
    const held = await run(3600000, first);
    busy = false;
    pinned = '11:00:00';
    const reused = await run(3600000, held);
    expect(Object.values(reused.pins)).toEqual([3600000]);
    expect((await run(7200000, reused)).idleCpuShare).toBeGreaterThan(0);
    expect(readFileSync(join(root, 'host-registry/heal.jsonl'), 'utf8')).toContain('term-sent');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import { writeFileSync } from 'node:fs';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { routeElsHttp } from '../../../els/http.js';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { readDeclaration } from '../../../cli/federation-command-inputs.js';

test('scheduled HEAL protects duplicates with unknown activity and leaves every duplicate open whose work is not known, reconciles cloud declarations, and WATCH sees persistent findings', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heal-sanity-'));
  try {
    const ledger = resourceLedgerPath(root), host = 'synthetic-peer', cwd = '/seats/HAND-X';
    const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
    let ms = Date.now(), serial = 0;
    const core = createElsCore({ now: () => ms, load: emptyJournal, save() {},
      spawn: () => ({ id: 'pty' + ++serial, isAlive: () => true, write() {}, renderScreen: async () => '', onExit() {}, kill() {} }) });
    core.start();
    const add = () => JSON.parse(core.newPane({ ws: 'SIM', cwd, contractEnv: {}, command: ['eln'] }).message);
    const keep = add(), idle = add(), attached = add(), recent = add();
    const seats = join(root, 'seat-registry.json'), path = join(root, 'federation.yaml');
    writeFileSync(seats, JSON.stringify({ version: 1, seats: [{ address: 'HAND-X', host, target: 'els:' + keep.address,
      wake: 'els', replyBody: 'agent', optIn: true }] }));
    writeFileSync(path, 'version: 1\nhosts: { newvm: { ssh: newvm } }\n');
    const measured = [...loadHostTagSchema().reconcile.providers], provider = measured[0]!;
    for (const kind of ['vm', 'host'] as const) recordWorldEvents([{ event: 'world-actor', by: 'GUARDIAN', at: new Date(ms++).toISOString(),
      actor: { id: kind + ':' + host, kind, host, registered: true, mode: 'owner', declaredState: 'live',
        meta: kind === 'vm' ? { tags: ['cloud:' + provider], instanceId: 'gone' } : { tags: ['billing:owned'], registryState: 'active' } } }], ledger);
    let blind = true, running = false;
    const attempted: string[] = [];
    const answers: { status: number }[] = [];
    const tick = () => sanityTick({ root, ledger, now: new Date(ms), io, apply: true, scheduled: true,
      federation: () => ({ path, hosts: Object.keys(readDeclaration(path).config!.hosts), seats: {} }),
      panes: () => [keep, idle, attached, recent].filter(p => core.paneExists(p.pane)).map(p => ({ host, cwd, address: host + ':' + p.address, state: 'idle' })),
      repair: { seats, census: async () => ({ measured, unavailable: blind ? [provider] : [],
        instances: [{ provider, name: 'newvm', id: 'live', state: 'running' },
          ...(running ? [{ provider, name: host, id: 'gone', state: 'running' }] : [])] }),
        close: async (_, guard) => {
          attempted.push(guard.target);
          if (guard.target === attached.pane) core.trackView(guard.target, {});
          const result = await routeElsHttp(core, host, 'POST', '/els/close-idle-duplicate', {
            source: 'sim', policy: { allows: () => true, audit() {} }, body: JSON.stringify({ ...guard, from: 'HEAL', address: guard.target }) });
          answers.push(result);
          return result.status === 200;
        } } });
    ms += 3600000;
    core.personInput(recent.pane, 'x');
    const first = await tick();
    expect(first.errors).toEqual([]);
    // Since #53221 a quiet screen does not prove that no work runs: the tab server refuses every such close, and HEAL writes «protected».
    expect(attempted).toContain(idle.pane);
    expect(answers.length).toBeGreaterThan(0);
    for (const a of answers) expect(a.status).toBe(409);
    expect(core.closeDuplicate(idle.pane, { keep: keep.pane, seat: 'HAND-X', idleMs: 1 }).message).toContain('automatic close deferred');
    for (const p of [keep, idle, attached, recent]) expect(core.paneExists(p.pane)).toBeTruthy();
    const actors = () => foldWorld(readResourceLedger(ledger), new Date(ms)).actors.map(a => a.id);
    expect(actors()).toContain('vm:' + host);
    expect(actors()).not.toContain('vm:newvm');
    blind = false;
    running = true;
    ms += 300000;
    await tick();
    expect(actors()).toContain('vm:' + host);
    expect(readFileSync(join(root, 'host-registry/heal.jsonl'), 'utf8')).toContain('retire-review');
    running = false;
    ms += 300000;
    await tick();
    expect(readDeclaration(path).config?.hosts[host]).toEqual({ ssh: host });
    const ids = foldWorld(readResourceLedger(ledger), new Date(ms)).actors.map(a => a.id);
    expect(ids).toContain('vm:newvm');
    expect(ids).not.toContain('vm:' + host);
    ms += 1200000;
    await tick();
    expect(readIncidents(io).some(i => i.key === 'heal:sanity-overdue' && i.owner === 'HEAL')).toBe(true);
    const healLog = readFileSync(join(root, 'host-registry/heal.jsonl'), 'utf8'); expect(healLog).toContain('"action":"protected"');
    expect(readFileSync(join(root, 'host-registry/heal.jsonl'), 'utf8')).not.toContain('closed ' + idle.pane);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import { machinePlan } from '../../../res-graphs/machine-lifecycle.js';
test('base ready cannot undo a sanity hold while every granted role is blocked', () => {
  const root = mkdtempSync(join(tmpdir(), 'heal-recovery-'));
  try {
    const fact = { host: 'synthetic', roles: ['hand'], registryHealth: 'degraded', paid: true,
      paidApproved: false, hq: false, priority: 1, ncpu: null, note: null, health: 'healthy', source: 'ledger' } as const;
    const event = { measuredAt: new Date().toISOString(), outcome: 'ready', passed: ['base'] };
    expect(machinePlan(root, fact, event)?.reason).toBe('keep');
    expect(machinePlan(root, fact, { ...event, passed: loadReadinessPolicy().roleChecks!.hand })?.reason).toBe('recover');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
