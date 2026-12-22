import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../ux-sim/simkit/run.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/fleet/host-self-heal-act.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import { loadHostHealPolicy, planHostHeal } from './host-heal-act.js';

for (const scene of simWorldScenarios) test(scene.id + (scene.id.endsWith('EDGES') ? ' S6 reconnect does not restore · route re-apply does' : ''), async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'host-heal-'));
  try {
    const result = await scene.run({ universeRoot, recorder: { event() {}, step() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('SimKit supervisors/GOAL-LAND-REPAIR-49032-PROOF checks RES ownership and same-head admission on both engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-land-repair-49032-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-49032-PROOF', seeds: [1], engine: 'both',
      isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true },
      parent, publish: () => null, sourceHead: null,
    });
    expect(receipt.why).toEqual([]);
    expect(receipt.verdict).toBe('green');
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-49032-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 300_000);

test('S6 policy selects only the utun owning the tailnet address and skips an intact route', () => {
  const run = (via: string, os = 'Darwin', ip = '100.70.1.9') => spawnSync('/bin/sh', ['-c', `
    uname() { echo "$OS"; }
    tailscale() { echo "$IP"; }
    ifconfig() { printf 'utun3: flags\n inet 100.70.1.8\nutun17: flags\n inet 100.70.1.9\n'; }
    route() { [ "$*" = "-n get 100.64.0.1" ] && echo "interface: $VIA"; }
    sudo() { echo "$*"; }
    ${loadHostHealPolicy().route}`], { encoding: 'utf8', env: { OS: os, VIA: via, IP: ip, PATH: '/usr/bin:/bin' } }).stdout.trim();
  expect(run('en0')).toBe('-n route add -net 100.64.0.0/10 -interface utun17');
  expect(run('utun17')).toBe('');
  expect(run('en0', 'Linux')).toBe('');
  expect(run('en0', 'Darwin', '100.70.1.7')).toBe('');
});

import { readFileSync, writeFileSync, mkdirSync, rmdirSync } from 'node:fs';
import { hostDownAging, loadHostObservationPolicy } from './observations.js';
import { liveHostHealAct, healHistory, tcpAfterOf } from './host-heal-act.js';
import { readResourceLedger } from '../../resource-ledger/resource-ledger.js';
import { rxPath, loadElanLedgerPolicy } from '../elan-ledger/index.js';
import { runResidentPulse } from '../../guardian-agent/pulse.js';
import { fileMemory } from '../../judge-butler/memory.js';
import { GUARDIAN_ID, GUARDIAN_SUPERVISOR, GUARDIAN_DEMOTERS } from '../../guardian-agent/body.js';

const now = new Date('2026-12-18T00:00:00Z');
const policy = loadHostObservationPolicy();
const failure = (host: string) => ({ event: 'world-host-observation', signal: 'ssh', by: 'GUARDIAN', source: 'guardian:self-probe', host, ok: false,
  at: now.toISOString(), detail: 'class=tailnet-tcp-blocked alt=lan-ok(192.168.1.9)' });
const aging = (host: string, events = [failure(host)]) => hostDownAging([{ host, health: policy.downHealth, hq: false, reason: null }], events, [], policy, now)[0]!;
const fixture = (events: ReturnType<typeof failure>[] = []) => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'heal-live-'));
  const ledgerPath = join(stateRoot, 'events.jsonl');
  writeFileSync(ledgerPath, events.map(event => JSON.stringify(event) + '\n').join(''));
  return { stateRoot, ledgerPath, probes: [], now, post: () => null };
};

test('1 multiple SSH timeouts do not delay standby, maintenance or heartbeat', async () => {
  const f = fixture(['a', 'b', 'c'].map(failure));
  const old = process.env.PATH;
  try {
    writeFileSync(join(f.stateRoot, 'ssh'), '#!/bin/sh\nsleep 0.5\necho timeout >&2\nexit 255\n', { mode: 0o755 });
    process.env.PATH = f.stateRoot + ':' + old;
    const memory = fileMemory(f.stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const seen = new Set<string>();
    let pending!: ReturnType<typeof liveHostHealAct>;
    let start = 0;
    const mark = (name: string) => { if (performance.now() - start < 900) seen.add(name); };
    runResidentPulse({ ...f, memory, probes: () => [], credentials: () => [], scanSecrets: () => [], refreshFuel: () => {},
      supervisors: () => [], fuelSnapshot: () => ({ ts: now.getTime(), accounts: [] }),
      hostHealth: () => {
        start = performance.now();
        pending = liveHostHealAct({ ...f, downAging: ['a','b','c'].map(h => aging(h)) });
        return 0;
      },
      standbyBaseline: () => { mark('standby'); return null; }, maintWindow: () => { mark('maint'); },
      beat: () => mark('beat'), heavy: () => ({ view: { now, probes: [], procs: new Map(), registry: new Map(), ready: null, hands: null },
        ports: { memory, post: f.post, kill: () => ({ killed: [], skipped: [] }), writeRoute() {}, audit() {} }, close() {} }) });
    const result = await pending;
    expect(result.filter(r => r.why.includes('timeout'))).toHaveLength(3);
    expect([...seen]).toEqual(['standby','maint','beat']);
  } finally { process.env.PATH = old; rmSync(f.stateRoot, { recursive: true, force: true }); }
});

for (const retry of [true, false]) test(retry ? '2 failed Rx write retries with a new due' : '6 RES mail includes policy limits', async () => {
  const f = fixture([{ ...failure('a'), detail: 'class=tailnet-tcp-blocked' }]);
  try {
    const path = rxPath(f.stateRoot, 'guardian', {}, loadElanLedgerPolicy());
    const mail: string[] = [];
    const tick = (time: Date) => liveHostHealAct({ ...f, now: time, downAging: [{ ...aging('a'), alt: null }],
      post: (_, __, body) => mail.push(body) });
    if (retry) {
      mkdirSync(path, { recursive: true });
      expect((await tick(now))[0]?.ok).toBe(false);
      rmdirSync(path);
    }
    const later = new Date(now.getTime() + 60000);
    expect((await tick(later))[0]?.ok).toBe(true);
    expect(healHistory(readResourceLedger(f.ledgerPath), 'a').map(h => h.ok)).toEqual(retry ? [false,true] : [true]);
    expect(mail).toHaveLength(1);
    if (!retry) expect(mail[0]).toContain(loadHostHealPolicy().cannot);
    else expect(mail[0]).toContain(new Date(later.getTime() + loadHostHealPolicy().delegateDueMin * 60000).toISOString());
  } finally { rmSync(f.stateRoot, { recursive: true, force: true }); }
});

test('5 later SSH success invalidates classified failure even in reverse ledger order', async () => {
  const f = fixture();
  try {
    const failed = { ...failure('a'), at: new Date(now.getTime() - 1000).toISOString() };
    const success = { ...failure('a'), ok: true, detail: '' };
    const a = aging('a', [success, failed]);
    expect(a.class).toBeNull();
    expect((await liveHostHealAct({ ...f, downAging: [a] }))[0]?.step).toBeNull();
    expect(aging('a', [failed, success, { ...failure('a'), at: new Date(now.getTime()+1).toISOString() }]).class).toBe('tailnet-tcp-blocked');
  } finally { rmSync(f.stateRoot, { recursive: true, force: true }); }
});

test('SSH success after batch start clears the failure even when read first', () => {
  const success = { ...failure('b'), ok: true, detail: '', at: new Date(now.getTime() + 1000).toISOString() };
  for (const events of [[success, failure('b')], [failure('b'), success]]) {
    expect(aging('b', events)).toMatchObject({ class: null, classAt: null, alt: null });
  }
});

test('worker skips a queued host whose SSH recovers during the first reconnect', async () => {
  const expiring = { ...failure('c'), at: new Date(now.getTime() - loadHostHealPolicy().evidenceMaxAgeMin * 60_000).toISOString() };
  const f = fixture([failure('a'), failure('b'), expiring]);
  const calls = join(f.stateRoot, 'calls');
  const old = process.env.PATH;
  try {
    const success = { ...failure('b'), ok: true, detail: '', at: new Date(now.getTime() + 1000).toISOString() };
    writeFileSync(join(f.stateRoot, 'ssh'), `#!/bin/sh
echo called >> "${calls}"
sleep 0.05
echo '${JSON.stringify(success)}' >> "${f.ledgerPath}"
exit 0
`, { mode: 0o755 });
    process.env.PATH = f.stateRoot + ':' + old;
    const results = await liveHostHealAct({ ...f, downAging: [aging('a'), aging('b'), aging('c', [expiring])] });
    expect(results[0]?.ok, JSON.stringify(results)).toBe(true);
    expect(results.map(r => r.step)).toEqual(['reup', null, null]);
    expect(readFileSync(calls, 'utf8')).toBe('called\n');
    const events = readResourceLedger(f.ledgerPath);
    expect(tcpAfterOf(events, 'b')(now)).toBe(true);
    expect(healHistory(events, 'a').map(row => row.step)).toEqual(['reup']);
    expect(healHistory(events, 'b')).toEqual([]);
  } finally { process.env.PATH = old; rmSync(f.stateRoot, { recursive: true, force: true }); }
});

test('a LAN path discovered during RES delegation stays with super-cover', () => {
  const history = [{ step: 'delegate' as const, ok: true, darwin: false, at: now.toISOString(), due: '2026-12-18T00:30:00.000Z' }];
  const plans = ['2026-12-18T00:29:59Z', '2026-12-18T00:30:00Z'].map(at => planHostHeal({
    host: 'host-a', health: 'down', downSince: now.toISOString(), lanAddress: '192.168.1.9',
    evidence: { class: 'tailnet-tcp-blocked', alt: null, at },
  }, history, loadHostHealPolicy(), 'down', new Date(at)));
  expect(plans.map(p => p.step)).toEqual([null, null]);
  expect(plans[0]!.why).toContain('RES owns it until 2026-12-18T00:30:00.000Z');
  expect(plans[1]!.why).toContain('super-cover');
});
