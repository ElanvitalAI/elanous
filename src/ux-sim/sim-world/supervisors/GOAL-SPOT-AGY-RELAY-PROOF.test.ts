import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'bun:test';
import { parse } from 'yaml';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live';
import type { LLMProvider } from '../../../llm/types';
import { RelayAdmission } from '../../../llm/brain-relay/admission';
import { loadRelayPolicy, parseRelayPolicy } from '../../../llm/brain-relay/policy';
import { writeRelayUrl } from '../../../llm/brain-relay/serve-facts';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server';
import { releaseReturnedSpots, spotKeyOf } from '../../../llm/brain-relay/spot-key';
import { emptyFleet, loadSpotPolicy, offerArg, runSpotNode, saveFleet, transportArgs, type SpotFleet, type SpotWorker } from '../../../res-graphs/spot-workers';
import { issueStaticLease, readStaticLeaseRecords, renewStaticLease, revokeStaticLeases, staticLeaseStatus, type StaticLeaseDeps } from '../../../secret/static-lease';
import { spotWorld } from '../fleet/guardian-spot-workers';

const ROOT = join(import.meta.dir, '../../../..'), MIX = join(ROOT, 'graphs/policies/llm/mix.yaml'), IP = '100.64.0.1';
const dirs: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'spot-agy-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const on = (enabled = true) => { const doc = parse(readFileSync(MIX, 'utf8')); doc.hq_relay.spot_key.enabled = enabled; return parseRelayPolicy(doc).policy; };

function world() {
  const configDir = temp(), sent: { op: string; value?: string }[] = [], ran: string[] = [], codes: (string | undefined)[] = [];
  let policy = on(), clock = Date.now(), hold: Promise<void> | null = null, moved = 0;
  const row = { host: 'rented', market: 'spot', state: 'ready', tailnetIp: IP } as SpotWorker;
  const fleet = { workers: [row] } as unknown as SpotFleet;
  const deps: StaticLeaseDeps = { configDir: () => configDir, policy: () => ({ allowedHosts: [] }), log() {}, now: () => clock, readSourceValue: async () => 'the-shared-hq-key',
    spotHost: () => true, spotKey: () => policy.spotKey ?? null,
    tailnetStatus: () => ({ BackendState: 'Running', Peer: { rented: { HostName: 'rented', DNSName: 'rented.sim.invalid.', TailscaleIPs: [IP], Online: true } } }),
    ssh: (_d, _s, stdin) => { sent.push(JSON.parse(stdin)); return { status: 0 }; } };
  const provider = { name: 'fake', defaultModel: 'fake', available: () => true, async *chat() {}, async *streamChat() { ran.push('turn'); await hold; yield { type: 'text', delta: 'ok' }; } } as unknown as LLMProvider;
  let peer = IP;
  const admission = new RelayAdmission(policy);
  const handler = makeBrainRelayHandler({ policy: () => policy, admission, token: () => 'the-shared-hq-key',
    spotKey: (bearer, from) => spotKeyOf(bearer, from, policy, readStaticLeaseRecords(configDir), fleet, clock),
    tailnetPeer: () => peer, refOf: id => ({ ref: id, provider: id }), provider: () => provider, next: () => { moved++; return { id: 'codex', why: 'free' }; }, endSession: () => 0,
    record: r => { codes.push(r.code); }, shipMission: async () => ({ ok: true, head: 'x', url: 'x' }), spotNotice: async () => ({ ok: true }),
    pullPregateEnvelope: async () => ({ ok: true, envelope: null }), uploadPregateReceipt: async () => ({ ok: true, already: false, collected: true }) });
  const call = async (key: string, path = '', body: Record<string, unknown> | null = {}) => {
    const r = await handler.handle(new Request(`http://${IP}/v1/brain/relay${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}` },
      ...(body ? { body: JSON.stringify({ capsule: 'c', backend: 'agy', messages: [{ role: 'user', content: 'x' }], ...body }) } : {}) }));
    return { status: r.status, text: await r.text() };
  };
  return { deps, sent, ran, codes, row, fleet, configDir, call, admission, moved: () => moved, key: () => sent.filter(s => s.op === 'install').at(-1)!.value!,
    set: (p: typeof policy) => { policy = p; }, from: (p: string) => { peer = p; }, later: (ms: number) => { clock += ms; }, block: (p: Promise<void> | null) => { hold = p; } };
}
const issue = async (w: ReturnType<typeof world>) => { expect(await issueStaticLease({ id: 'brain-relay', to: 'rented' }, w.deps)).toMatchObject({ ok: true }); return w.key(); };

test('it ships off: no key is issued and a key from before opens nothing', async () => {
  expect(loadRelayPolicy(MIX).policy.spotKey).toBeUndefined();
  const w = world(); const key = await issue(w);
  expect((await w.call(key)).status).toBe(200);
  w.set(on(false));
  expect((await w.call(key)).status).toBe(401);
  expect(await issueStaticLease({ id: 'brain-relay', to: 'rented' }, w.deps)).toMatchObject({ ok: false, reason: 'spot-host' });
});

test('the key is the spot\'s own and opens agy turns only', async () => {
  const w = world(); const key = await issue(w);
  expect(key).toMatch(/^esk_/);
  expect(JSON.stringify(readStaticLeaseRecords(w.configDir))).not.toContain(key);
  expect(await issueStaticLease({ id: 'openrouter', to: 'rented' }, w.deps)).toMatchObject({ ok: false, reason: 'spot-host' });
  expect((await w.call(key)).status).toBe(200);
  for (const backend of ['codex', 'claude', 'grok']) expect((await w.call(key, '', { backend })).text).toContain('spot-scope');
  for (const path of ['/ship-mission', '/spot', '/pregate/pull', '/pregate/receipt']) expect((await w.call(key, path)).status).toBe(403);
  const status = JSON.parse((await w.call(key, '/status', null)).text);
  expect([status.order, status.slots.map((s: { backend: string }) => s.backend)]).toEqual([['agy'], ['agy']]);
  expect(w.ran).toHaveLength(1);
});

test('a full agy makes the next spot turn wait; it never moves to another brain', async () => {
  const w = world(); const key = await issue(w);
  const max = on().backends.agy!.maxSessions;
  let open!: () => void; w.block(new Promise<void>(r => { open = r; }));
  const turns = Array.from({ length: max + 1 }, (_, i) => w.call(key, '', { capsule: `c${i}` }));
  while (!w.admission.snapshot().find(s => s.backend === 'agy')!.queued) await Bun.sleep(1);
  expect(w.ran).toHaveLength(max);
  open();
  expect((await Promise.all(turns)).map(t => t.status)).toEqual(turns.map(() => 200));
  expect(w.moved()).toBe(0);
});

test('a notice, a return, a revocation, the end of the lease or another machine ends the key at once', async () => {
  for (const end of [
    (w: ReturnType<typeof world>) => { w.row.notice = {} as never; }, (w: ReturnType<typeof world>) => { w.row.endedAt = 'x'; }, (w: ReturnType<typeof world>) => { w.row.state = 'failed'; },
    (w: ReturnType<typeof world>) => revokeStaticLeases({ to: 'rented' }, w.deps), (w: ReturnType<typeof world>) => w.later(on().spotKey!.ttlMs), (w: ReturnType<typeof world>) => w.from('100.64.0.2')]) {
    const w = world(); const key = await issue(w);
    w.row.state = 'draining'; expect((await w.call(key)).status).toBe(200); // its running work still ends
    w.row.state = 'ready';
    await end(w);
    expect((await w.call(key)).status).toBe(401);
  }
});

test('a turn that waited for its slot is refused when the notice came meanwhile', async () => {
  const w = world(); const key = await issue(w);
  let open!: () => void; w.block(new Promise<void>(r => { open = r; }));
  const max = on().backends.agy!.maxSessions;
  const turns = Array.from({ length: max + 1 }, (_, i) => w.call(key, '', { capsule: `c${i}` }));
  while (!w.admission.snapshot().find(s => s.backend === 'agy')!.queued) await Bun.sleep(1);
  w.row.notice = {} as never; open();
  expect((await Promise.all(turns)).at(-1)!.status).toBe(401);
  expect(w.ran).toHaveLength(max);
  expect(w.admission.snapshot().find(s => s.backend === 'agy')!.running).toBe(0);
});

test('an unread fleet ledger gives a host neither the shared key nor one of its own', async () => {
  const w = world();
  for (const spotHost of [() => { throw new Error('no ledger'); }]) for (const run of [issueStaticLease, renewStaticLease]) {
    expect(await run({ id: 'brain-relay', to: 'rented' }, { ...w.deps, policy: () => ({ allowedHosts: ['rented'] }), spotHost })).toMatchObject({ ok: false, reason: 'spot-host' });
  }
  expect(w.sent).toEqual([]);
});

test('a shared lease from before becomes the spot\'s own at the first renewal, with the short life', async () => {
  const w = world(), shared = { ...w.deps, policy: () => ({ allowedHosts: ['rented'] }), spotHost: () => false };
  const day = 24 * 60 * 60_000;
  expect(await issueStaticLease({ id: 'brain-relay', to: 'rented', ttlMs: day }, shared)).toMatchObject({ ok: true });
  expect(w.key()).toBe('the-shared-hq-key');
  expect(await renewStaticLease({ id: 'brain-relay', to: 'rented' }, shared)).toMatchObject({ action: 'fresh' });
  const before = Date.now();
  expect(await renewStaticLease({ id: 'brain-relay', to: 'rented' }, w.deps)).toMatchObject({ ok: true, action: 'renewed', record: { ttlMs: on().spotKey!.ttlMs, spotKey: { backend: 'agy' } } });
  expect(w.key()).toMatch(/^esk_/);
  expect(Date.parse(readStaticLeaseRecords(w.configDir).at(-1)!.expiresAt) - before).toBeLessThan(day / 2);
  expect((await w.call(w.key())).status).toBe(200);
  expect(await renewStaticLease({ id: 'brain-relay', to: 'rented' }, w.deps)).toMatchObject({ action: 'fresh' });
});

test('a drain longer than the key keeps its turns: the guardian\'s facts node renews until the work ends, and not after a notice', async () => {
  const w = world(), root = temp(); await issue(w);
  const fleet = spotWorld(root, { relay: { hqUrl: () => ({ url: 'http://100.64.0.9:7841', why: 'serving' }), writeUrl: async () => ({ ok: true, detail: '' }), status: async () => ({ ok: true, detail: '' }), notice: async () => ({ ok: true, detail: '' }),
    renew: async host => { const r = await renewStaticLease({ id: 'brain-relay', to: host }, w.deps); return { ok: r.ok, detail: '' }; } }, keyRefusal: () => null, placedBatches: () => ({}), deskRunning: () => ({}) });
  try {
    const offer = loadSpotPolicy().offers.find(o => o.provider === 'aws' && o.market === 'spot')!, at = fleet.now.toISOString();
    const life = on().spotKey!.ttlMs;
    const tick = async (ms: number) => {
      w.later(ms); fleet.tick(ms / 60_000); const d = fleet.deps();
      saveFleet(d, { ...emptyFleet(), workers: [{ ...offer, ...w.row, offerId: offer.id, roles: [d.policy.onboard.hand!.role], instanceId: 'i-1', hourlyUsd: 0, launchedAt: at, stateAt: at } as SpotWorker] });
      expect((await runSpotNode('facts', d)).outcome).toBe('ok');
    };
    w.row.state = 'draining';
    // three lives of the key, looked at four times in each
    for (let i = 0; i < 12; i++) { await tick(life / 4); expect((await w.call(w.key())).status).toBe(200); }
    expect(w.ran).toHaveLength(12);
    const n = w.sent.length;
    w.row.notice = { at, kind: 'instance-action' } as never; await tick(life * 0.6);
    expect(w.sent).toHaveLength(n);
    expect((await w.call(w.key())).status).toBe(401);
  } finally { fleet.restoreEnv(); }
}, 60_000);

test('when the renewal command keeps failing, the guardian\'s kit re-issues and one key stays alive', async () => {
  const home = temp(), state = join(home, 'state'), seat = join(home, 'seat-state'), config = join(home, 'config');
  const fake = (name: string, body: string) => writeFileSync(join(home, name), '#!/bin/bash\n' + body + '\n', { mode: 0o700 });
  const tailnet = { BackendState: 'Running', Peer: { rented: { HostName: 'rented', DNSName: 'rented.sim.invalid.', TailscaleIPs: [IP], Online: true } } };
  fake('eln', 'echo x >> "$FAKES/renewals"; exit 1'); fake('ssh', 'cat >> "$FAKES/sent"; echo >> "$FAKES/sent"'); fake('tailscale', `echo '${JSON.stringify(tailnet)}'`);
  for (const d of [state, config, join(home, '.ssh')]) mkdirSync(d, { recursive: true });
  expect(spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(home, 'hostkey')]).status).toBe(0);
  writeFileSync(join(home, '.ssh', 'known_hosts'), `${IP} ${readFileSync(join(home, 'hostkey.pub'), 'utf8')}`);
  const was = process.env.ELANOUS_STATE_DIR; process.env.ELANOUS_STATE_DIR = state; resetOpsValuesMemo();
  try { expect(await setOpsValue({ key: 'llm/mix.yaml#hq_relay.spot_key.enabled', value: 'true', by: 'OP', why: 'scene: spot key on' }, { stateRoot: state })).toMatchObject({ ok: true }); }
  finally { if (was === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = was; resetOpsValuesMemo(); }
  saveFleet({ root: join(seat, 'RES', 'graph-state') } as never, { ...emptyFleet(), workers: [{ host: 'rented', market: 'spot', state: 'ready', tailnetIp: IP } as SpotWorker] });
  const script = `const { liveRelayKit, loadSpotPolicy } = await import(${JSON.stringify(join(ROOT, 'src/res-graphs/spot-workers.ts'))});
    const kit = liveRelayKit(${JSON.stringify(join(seat, 'RES', 'graph-state'))}, ${JSON.stringify(state)}, loadSpotPolicy()); const out = [];
    for (let i = 0; i < 3; i++) out.push(await kit.renew('rented')); console.log('OUT' + JSON.stringify(out));`;
  const r = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}`, FAKES: home,
    ELANOUS_STATE_DIR: state, ELANOUS_CONFIG_DIR: config, ELANOUS_SEAT_STATE: seat } });
  const out = JSON.parse(/^OUT(.*)$/m.exec(r.stdout)?.[1] ?? '[]') as { ok: boolean; detail: string }[];
  expect([out.map(o => o.ok), out.find(o => !o.ok)?.detail]).toEqual([[true, true, true], undefined]);
  expect(readFileSync(join(home, 'renewals'), 'utf8').trim().split('\n')).toHaveLength(3);
  const keys = readFileSync(join(home, 'sent'), 'utf8').split('\n').filter(l => l.startsWith('{')).map(l => (JSON.parse(l) as { value: string }).value);
  expect(new Set(keys).size).toBe(3);
  const leases = readStaticLeaseRecords(state);
  expect(leases.filter(l => staticLeaseStatus(l, Date.now()) === 'active')).toHaveLength(1);
  const fleet = { workers: [{ host: 'rented', market: 'spot', state: 'ready', tailnetIp: IP } as SpotWorker] };
  expect(keys.map(k => spotKeyOf(k, IP, on(), leases, fleet, Date.now())?.backend)).toEqual([undefined, undefined, 'agy']);
}, 60_000);

test('a renewal replaces the key, and a returned spot leaves no active lease', async () => {
  const w = world(); const old = await issue(w);
  w.later(on().spotKey!.ttlMs * 0.6);
  expect(await renewStaticLease({ id: 'brain-relay', to: 'rented' }, w.deps)).toMatchObject({ ok: true, action: 'renewed' });
  expect([(await w.call(old)).status, (await w.call(w.key())).status]).toEqual([401, 200]);
  expect(await releaseReturnedSpots(w.fleet, w.deps)).toEqual([]);
  w.row.endedAt = 'x';
  expect(await releaseReturnedSpots(w.fleet, w.deps)).toEqual(['rented']);
  expect(readStaticLeaseRecords(w.configDir).filter(r => !r.revokedAt)).toEqual([]);
});

test('with the switch on, both ways to launch a spot still work, and only the tailnet boot names the HQ address', async () => {
  const state = temp(), home = temp(), was = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = state; resetOpsValuesMemo();
  try {
    // the switch and the serving relay as they are on HQ: an operating value and the relay's own url file
    expect(await setOpsValue({ key: 'llm/mix.yaml#hq_relay.spot_key.enabled', value: 'true', by: 'OP', why: 'scene: spot key on' }, { stateRoot: state })).toMatchObject({ ok: true });
    writeRelayUrl('http://100.64.0.9:7841');
    const policy = loadSpotPolicy(), offer = policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
    const prefixes = { relay: 'pl-a', github: 'pl-b', npm: 'pl-c', bun: 'pl-d', gcs: 'pl-e' };
    Object.assign(policy.gateway!, { prefixes, admin: 'relay-admin', group: 'sg-abcdef', family: 'sim-clean' });
    const fake = (name: string, body: string) => writeFileSync(join(home, name), '#!/bin/bash\n' + body + '\n', { mode: 0o700 });
    writeFileSync(join(home, 'group'), JSON.stringify({ SecurityGroups: [{ IpPermissions: [], IpPermissionsEgress: [{ IpProtocol: 'tcp', FromPort: 443, ToPort: 443, IpRanges: [], Ipv6Ranges: [], UserIdGroupPairs: [],
      PrefixListIds: Object.values(prefixes).map(PrefixListId => ({ PrefixListId })) }] }] }));
    fake('aws', `case "$1 $2" in 's3 cp') cat >/dev/null ;; 's3 presign') echo https://example.invalid/join ;; *get-caller-identity) echo 111111111111 ;; *describe-security-groups) cat "$HOME/group" ;;
      *describe-images) echo ami-1234 ;; *run-instances) while [[ $1 != --user-data ]]; do shift; done; cp "\${2#file://}" "$HOME/boot"; echo i-12345678 ;; *describe-instances) echo 192.0.2.1 ;; esac`);
    fake('ssh', 'cat >/dev/null 2>&1 </dev/stdin; exit 0'); fake('tailscale', 'exit 0'); fake('curl', 'exit 22'); fake('eln', `echo "export ${policy.providers.joinKeySecret}='synthetic'"`);
    writeFileSync(join(home, 'key'), 'synthetic'); writeFileSync(join(home, 'key.pub'), 'ssh-ed25519 synthetic');
    for (const transport of ['tailnet', 'gateway'] as const) {
      const row = { ...offer, offerId: offer.id, host: 'spot-sim-worker', market: 'spot', state: 'launching', stage: 'test', roles: ['test'], transport, instanceId: 'i-12345678' } as unknown as SpotWorker;
      const args = { ...offerArg(offer, policy, 1), ...transportArgs(policy, row), sshKey: join(home, 'key'), meshPeers: [] };
      rmSync(join(home, 'boot'), { force: true });
      const r = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'launch', 'spot-sim-worker', JSON.stringify(args)], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, HOME: home, ELANOUS_CLOUD_CLI_DIR: home } });
      expect([transport, r.status, r.status ? r.stderr : '']).toEqual([transport, 0, '']);
      expect([transport, readFileSync(join(home, 'boot'), 'utf8').includes("hq='100.64.0.9:7841'")]).toEqual([transport, transport === 'tailnet']);
    }
  } finally { if (was === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = was; resetOpsValuesMemo(); }
}, 60_000);

test('the spot firewall opens the one relay address before it closes the private ranges', () => {
  const render = (hqRelay?: string) => spawnSync('bash', ['-c', `die() { echo "$2" >&2; exit "$1"; }; transport=tailnet; offer=$OFFER; source scripts/res/spot-egress.sh; spot_egress`], { cwd: ROOT, encoding: 'utf8',
    env: { ...process.env, OFFER: JSON.stringify({ transport: 'tailnet', relay: 'https://relay.sim.invalid', egress: { github: ['git.sim.invalid'], packages: ['pkg.sim.invalid'], derp: ['derp.sim.invalid'], gcs: [] }, ...(hqRelay ? { hqRelay } : {}) }) } });
  const rules = (hq?: string) => { const r = render(hq); expect(r.status).toBe(0); return r.stdout; };
  const line = "hq='100.64.0.9:7841'", rule = 'ip daddr ${hq%:*} tcp dport ${hq#*:} accept';
  expect(rules('100.64.0.9:7841')).toContain(line);
  expect(rules()).toContain("hq=''");
  expect(rules().indexOf(rule)).toBeLessThan(rules().indexOf('100.64.0.0/10'));
  for (const bad of ['10.0.0.1:7841', "100.64.0.9:7841'; id", '0.0.0.0:1']) expect(render(bad).status).not.toBe(0);
});
