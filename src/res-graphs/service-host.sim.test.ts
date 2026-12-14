// GUARDIAN-SERVICE-HOST sim — the guardian door's service shape against a fake cloud: request → active (every resource written
// back) → stop → 잔재 0, a step that fails resumes without duplicates, caps refuse, and the GCP seam never puts a secret in argv.
// No shadow mode: these scenes, then the class relay host live through the same door.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostRowOf } from '../resource-ledger/host-registry.js';
import { readResourceLedger, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { simCli } from '../ux-sim/in-process-cli.js';
import { emptyFakeState, fakeServiceCloud, type FakeCloudState } from './service-host-fake.js';
import { gcpServiceCloud, type GcloudRunner } from './service-host-gcp.js';
import {
  SERVICE_POLICY_PATH, loadServicePolicy, loadServices, parseServicePolicy, reconcileServices, requestService, requestServiceStop,
  serviceLine, serviceNames, serviceSpendRows, requestServiceRetry, servicesPath, type ServiceCloud,
} from './service-host.js';
import { monthSpend } from './spend.js';
import { parse as parseYaml } from 'yaml';

const policy = loadServicePolicy();
const T0 = new Date('2026-12-21T00:00:00.000Z');
const ZONES = [{ name: 'example-zone', dnsName: 'example.test.' }, { name: 'sub-zone', dnsName: 'class.example.test.' }];

function world(opts: { state?: FakeCloudState; cloud?: (s: FakeCloudState, root: string) => ServiceCloud; key?: string | null; noTailnet?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'svc-host-'));
  const state = opts.state ?? emptyFakeState(ZONES);
  const cloud = opts.cloud ? opts.cloud(state, root) : fakeServiceCloud(state);
  const pol = opts.noTailnet ? { ...policy, gcp: { ...policy.gcp, tailnetAuthkeySecret: null } } : policy;
  const deps = { cloud, policy: pol, now: () => T0, tailnetKey: () => (opts.key === undefined ? 'tskey-SIM-NOT-A-REAL-KEY' : opts.key) };
  const ask = (name = 'grant-relay', dns: string | null = 'relay.class.example.test', secrets = ['OPENROUTER_API_KEY', 'MESHY_CLASS_API_KEY']) =>
    requestService(root, policy, { name, dns, secrets, reason: 'class relay', requester: 'OP' }, T0);
  return { root, state, cloud, deps, ask, tick: () => reconcileServices(root, deps), rows: () => loadServices(root) };
}
const empty = (s: FakeCloudState) =>
  s.identities.length + s.bindings.length + Object.keys(s.addresses).length + s.firewalls.length + s.instances.length + Object.keys(s.records).length + s.tailnet.length;


/** A stateful gcloud stand-in: what a create made, a describe returns (shaped like the real JSON). */
function fakeGcloud(seed: { instance?: string; firewall?: string | null; override?: (args: readonly string[]) => { status: number; stdout: string; stderr: string } | null } = {}) {
  const made = new Map<string, string>();
  const calls: Array<{ args: string[]; input?: string }> = [];
  const val = (args: readonly string[], flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] ?? '' : ''; };
  const run: GcloudRunner = (args, o = {}) => {
    calls.push({ args: [...args], input: o.input });
    if (seed.override) { const o2 = seed.override(args); if (o2) return o2; } // any verb (describe · ssh · …) — review 45088 r2
    const a = args.join(' ');
    const key = `${args[0]} ${args[1]} ${args[3]}`;
    if (args[2] === 'create') {
      if (args[1] === 'addresses') made.set(key, JSON.stringify({ address: '198.51.100.7', description: val(args, '--description'), addressType: 'EXTERNAL' }));
      if (args[1] === 'firewall-rules') {
        const [proto] = val(args, '--allow').split(':');
        made.set(key, JSON.stringify({ network: `global/networks/${val(args, '--network')}`, direction: 'INGRESS',
          allowed: [{ IPProtocol: proto, ports: val(args, '--allow').split(',').map((x) => x.split(':')[1]) }],
          sourceRanges: [val(args, '--source-ranges')], targetTags: [val(args, '--target-tags')] }));
      }
      if (args[1] === 'instances') {
        const labels = Object.fromEntries(val(args, '--labels').split(',').map((kv) => kv.split('=')));
        made.set(key, JSON.stringify({ status: 'RUNNING', labels, machineType: `zones/z/machineTypes/${val(args, '--machine-type')}`, tags: { items: [val(args, '--tags')] },
          networkInterfaces: [{ accessConfigs: [{ natIP: val(args, '--address') }] }], serviceAccounts: [{ email: val(args, '--service-account') }] }));
      }
      if (args[1] === 'record-sets') made.set(key, JSON.stringify({ rrdatas: [val(args, '--rrdatas')] }));
      if (!made.has(key)) made.set(key, '{}');
      return { status: 0, stdout: '', stderr: '' };
    }
    if (args[2] === 'describe' || a.startsWith('iam service-accounts describe')) {
      if (args[1] === 'instances' && seed.instance) return { status: 0, stdout: seed.instance, stderr: '' };
      if (args[1] === 'firewall-rules' && seed.firewall) return { status: 0, stdout: seed.firewall, stderr: '' };
      const hit = made.get(key);
      return hit ? { status: 0, stdout: hit, stderr: '' } : { status: 1, stdout: '', stderr: 'ERROR: NOT_FOUND' };
    }
    if (args[2] === 'delete') { made.delete(key); return { status: 0, stdout: '', stderr: '' }; }
    if (a.startsWith('dns managed-zones list')) return { status: 0, stdout: JSON.stringify([{ name: 'example-zone', dnsName: 'example.test.' }]), stderr: '' };
    if (args[2] === 'list') return { status: 0, stdout: '[]', stderr: '' };
    if (args[1] === 'get-iam-policy') return { status: 0, stdout: '{}', stderr: '' };
    return { status: 0, stdout: 'ready\n', stderr: '' };
  };
  return { run, calls };
}

describe('GUARDIAN-SERVICE-HOST — request → active → stop → 잔재 0', () => {
  test('the packaged policy parses: a small always-on shape in the user-ops project, public 80/443, IAP-only ssh', () => {
    expect(policy.gcp.project).toBe('elanous-user-ops');
    expect(policy.gcp.publicTcpPorts).toEqual([80, 443]); // 출처: graphs/policies/res-service-hosts.yaml public_tcp_ports
    expect(policy.gcp.secretsProject).toBe('elanous-ops');
    expect(() => parseServicePolicy({ ...parseYaml(readFileSync(SERVICE_POLICY_PATH, 'utf8')), version: 2 })).toThrow(/version 1/);
  });

  test('scene: request → one reconcile → active · every resource id, the IP and the DNS name are in the ledger · spend counts it', () => {
    const w = world();
    const r = w.ask();
    expect(r.ok).toBe(true);
    expect(w.tick()!.map((m) => m.to)).toEqual(['active']);
    const l = w.rows()[0]!;
    const n = serviceNames('grant-relay', policy.gcp.project);
    expect(l.state).toBe('active');
    expect(l.resources).toMatchObject({ serviceAccount: n.saEmail, instance: n.instance, address: n.address, firewalls: [n.fwWeb, n.fwIap],
      dnsZone: 'sub-zone', dnsName: 'relay.class.example.test', tailnetNode: n.base, secretBindings: ['OPENROUTER_API_KEY', 'MESHY_CLASS_API_KEY'] });
    expect(w.state.records['sub-zone:relay.class.example.test']).toBe(l.resources.ip!); // the longest covering zone wins
    expect(w.state.bindings).toEqual([`OPENROUTER_API_KEY>${n.saEmail}`, `MESHY_CLASS_API_KEY>${n.saEmail}`]); // only what it asked for
    expect(serviceLine(l)).toContain('dns relay.class.example.test');
    const later = new Date(T0.getTime() + 10 * 3_600_000); // 출처: sim — 10 h of an always-on host
    const s = monthSpend(serviceSpendRows(w.rows()) as never, later, null);
    expect(s.estUsd).toBeCloseTo(policy.gcp.estUsdPerHour * 10, 6); // 출처: sim — 10 h × the policy rate
    expect(w.tick()).toEqual([]); // active and not stopping → nothing to do (no TTL, no idle stop)
  });

  test('an existing active lease backfills its registry row without reprovisioning', () => {
    const w = world();
    expect(w.ask().ok).toBe(true);
    expect(w.tick()?.map(m => m.to)).toEqual(['active']);
    const [lease] = w.rows();
    if (!lease) throw new Error('missing active lease');
    delete lease.hostRegistryActivated;
    writeFileSync(servicesPath(w.root), JSON.stringify([lease]));

    const ledgerPath = resourceLedgerPath(w.root);
    writeFileSync(ledgerPath, '');
    const cloud = { ...w.cloud, preflight: () => { throw new Error('unexpected provisioning'); } };
    expect(reconcileServices(w.root, { ...w.deps, cloud, ledgerPath })?.map(m => m.to)).toEqual(['active']);
    expect(hostRowOf(foldWorld(readResourceLedger(ledgerPath), T0).actors, serviceNames(lease.name, lease.project).instance))
      .toMatchObject({ state: 'active', tags: expect.arrayContaining(['role:service']) });
  });

  test('scene: stop → tear down in reverse → verify finds nothing → stopped, resources cleared, the fake cloud is empty', () => {
    const w = world();
    w.ask(); w.tick();
    expect(requestServiceStop(w.root, 'grant-relay', T0)?.id).toMatch(/^S-grant-relay-/);
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']);
    const l = w.rows()[0]!;
    expect(l.state).toBe('stopped');
    expect(l.resources).toEqual({});
    expect(empty(w.state)).toBe(0);
    expect(w.state.calls.indexOf('tailnet-leave')).toBeLessThan(w.state.calls.indexOf('instance-delete'));
    expect(w.state.calls.indexOf('dns-delete')).toBeLessThan(w.state.calls.indexOf('address-delete'));
    const receipts = readFileSync(join(w.root, 'receipts.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x).event);
    expect(receipts).toEqual(['requested', 'active', 'stop-requested', 'stopped']);
  });

  test('edge: a step fails → the row is failed at that step · the next tick resumes · no duplicate address/IP', () => {
    const w = world();
    w.state.failOnce.push('instance');
    w.ask();
    const first = w.tick()!;
    expect(first[0]).toMatchObject({ to: 'failed', step: 'instance' });
    const ip = w.rows()[0]!.resources.ip;
    expect(w.rows()[0]!.attempts).toBe(1);
    expect(w.tick()!.map((m) => m.to)).toEqual(['active']);
    expect(w.rows()[0]!.resources.ip).toBe(ip);
    expect(Object.keys(w.state.addresses)).toHaveLength(1);
    expect(w.state.instances).toHaveLength(1);
  });

  test('edge: tear-down fails half-way → failed (stop still requested) → next tick finishes → 잔재 0', () => {
    const w = world();
    w.ask(); w.tick();
    w.state.failOnce.push('firewall-delete');
    requestServiceStop(w.root, 'grant-relay', T0);
    expect(w.tick()![0]).toMatchObject({ to: 'failed', step: 'firewall' });
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']);
    expect(empty(w.state)).toBe(0);
  });

  test('edge: a delete that silently leaves a resource → verify refuses to close the row («left behind: …»)', () => {
    const w = world({ cloud: (s) => ({ ...fakeServiceCloud(s), deleteFirewalls: () => {} }) });
    w.ask(); w.tick();
    requestServiceStop(w.root, 'grant-relay', T0);
    const m = w.tick()![0]!;
    expect(m).toMatchObject({ to: 'failed', step: 'verify' });
    expect(m.error).toContain('left behind: firewall');
    expect(w.rows()[0]!.state).toBe('failed');
  });

  test('edge: no DNS zone covers the name → failed at dns, nothing published · stop still cleans every made resource', () => {
    const w = world({ state: emptyFakeState([{ name: 'other', dnsName: 'other.test.' }]) });
    w.ask('grant-relay', 'relay.class.example.test');
    expect(w.tick()![0]).toMatchObject({ to: 'failed', step: 'dns' });
    expect(Object.keys(w.state.records)).toHaveLength(0);
    requestServiceStop(w.root, 'grant-relay', T0);
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']);
    expect(empty(w.state)).toBe(0);
  });

  test('caps: duplicate live name · invalid name/DNS/secret · max live services · over the per-service month cap → refused, nothing written', () => {
    const w = world();
    expect(w.ask().ok).toBe(true);
    expect(w.ask()).toMatchObject({ ok: false, code: 'duplicate' });
    expect(w.ask('Bad_Name')).toMatchObject({ ok: false, code: 'invalid' });
    expect(w.ask('relay-two', 'not a host')).toMatchObject({ ok: false, code: 'invalid' });
    expect(w.ask('relay-two', null, ['bad name'])).toMatchObject({ ok: false, code: 'invalid' });
    for (let i = 0; i < policy.caps.maxLiveServices - 1; i++) expect(w.ask(`relay-${i}a`, null, []).ok).toBe(true);
    expect(w.ask('relay-full', null, [])).toMatchObject({ ok: false, code: 'cap' });
    const pricey = { ...policy, gcp: { ...policy.gcp, estUsdPerHour: 1 } }; // 출처: sim — $730/month, over any per-service cap
    const r = requestService(mkdtempSync(join(tmpdir(), 'svc-cap-')), pricey, { name: 'pricey', dns: null, secrets: [], reason: 'x', requester: 'OP' }, T0);
    expect(r).toMatchObject({ ok: false, code: 'needs-ceo' });
  });

  test('tailnet: the policy names no join key → IAP-only (skipped, «tailnet -») · the policy names one but eln secret lacks it → failed, never active', () => {
    const w = world({ noTailnet: true });
    w.ask(); w.tick();
    expect(w.rows()[0]!.state).toBe('active');
    expect(serviceLine(w.rows()[0]!)).toContain('tailnet -');
    const v = world({ key: null });
    v.ask();
    expect(v.tick()![0]).toMatchObject({ to: 'failed', step: 'tailnet' });
    expect(v.rows()[0]!.failReason).toContain('no management path');
  });

  test('edge (review r1): a stop written by another process while the run walks up is kept, ends the walk and tears down in the same tick', () => {
    const w = world({ cloud: (s, root) => {
      const base = fakeServiceCloud(s);
      return { ...base, ensureInstance: (t, e, ip) => { const out = base.ensureInstance(t, e, ip); requestServiceStop(root, 'grant-relay', T0); return out; } };
    } });
    w.ask();
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']);
    expect(w.rows()[0]!.stopRequestedAt).toBeTruthy();
    expect(empty(w.state)).toBe(0);
    expect(w.state.calls).not.toContain('dns'); // the walk up ended at the stop
  });

  test('edge (review r1): the DNS name already points elsewhere → failed at dns, the record untouched · stop leaves it as it was', () => {
    const state = emptyFakeState(ZONES);
    state.records['sub-zone:relay.class.example.test'] = '192.0.2.99'; // 출처: sim — someone else's record (TEST-NET-1)
    const w = world({ state });
    w.ask();
    expect(w.tick()![0]).toMatchObject({ to: 'failed', step: 'dns' });
    expect(state.records['sub-zone:relay.class.example.test']).toBe('192.0.2.99');
    requestServiceStop(w.root, 'grant-relay', T0);
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']);
    expect(state.records['sub-zone:relay.class.example.test']).toBe('192.0.2.99');
    expect(state.instances.length + Object.keys(state.addresses).length + state.identities.length).toBe(0);
  });

  test('edge (review r1): tailnet logout fails → the stop fails at tailnet (never «잔재 0» with a live node) · the retry finishes', () => {
    const w = world();
    w.ask(); w.tick();
    w.state.failOnce.push('tailnet-leave');
    requestServiceStop(w.root, 'grant-relay', T0);
    expect(w.tick()![0]).toMatchObject({ to: 'failed', step: 'tailnet' });
    expect(w.state.tailnet).toHaveLength(1);
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']);
    expect(empty(w.state)).toBe(0);
  });

  test('edge (review r1): a row that made its paid address but failed later is still counted by spend', () => {
    const w = world();
    w.state.failOnce.push('dns');
    w.ask(); w.tick();
    expect(w.rows()[0]!.state).toBe('failed');
    expect(serviceSpendRows(w.rows())).toHaveLength(1);
    const s = monthSpend(serviceSpendRows(w.rows()) as never, new Date(T0.getTime() + 3_600_000), null); // 출처: sim — one hour later
    expect(s.estUsd).toBeGreaterThan(0);
  });

  test('edge (review r2): the VM was deleted outside the door → stop still tears the rest down to 잔재 0', () => {
    const w = world();
    w.ask(); w.tick();
    w.state.instances.length = 0; // deleted by hand in the console
    requestServiceStop(w.root, 'grant-relay', T0);
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']);
    expect(empty(w.state)).toBe(0);
  });

  test('edge (review r2): the run dies right after the DNS record is made → the ledger already names it → stop removes it → 잔재 0', () => {
    const w = world({ cloud: (s) => { const base = fakeServiceCloud(s); return { ...base, ensureDns: (t, z, f, ip) => { base.ensureDns(t, z, f, ip); throw new Error('process died'); } }; } });
    w.ask();
    expect(w.tick()![0]).toMatchObject({ to: 'failed', step: 'dns' });
    expect(w.rows()[0]!.resources).toMatchObject({ dnsZone: 'sub-zone', dnsName: 'relay.class.example.test' });
    requestServiceStop(w.root, 'grant-relay', T0);
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']);
    expect(empty(w.state)).toBe(0);
  });

  test('edge (review r2): the address is gone but verify fails → the IP stays in the ledger, so the retry still checks the DNS record', () => {
    const w = world({ cloud: (s) => { const base = fakeServiceCloud(s); return { ...base, deleteDns: () => {} }; } }); // a DNS delete that silently does nothing
    w.ask(); w.tick();
    const ip = w.rows()[0]!.resources.ip;
    requestServiceStop(w.root, 'grant-relay', T0);
    const m = w.tick()![0]!;
    expect(m).toMatchObject({ to: 'failed', step: 'verify' });
    expect(m.error).toContain('dns relay.class.example.test');
    expect(w.rows()[0]!.resources.ip).toBe(ip);
  });

  test('edge (review r2): a damaged ledger is an error, never «no services» — requests refuse and the file is kept as it was', () => {
    const w = world();
    writeFileSync(join(w.root, 'service-leases.json'), '{ not json');
    expect(() => w.ask()).toThrow(/ledger unreadable/);
    expect(() => w.tick()).toThrow(/ledger unreadable/);
    expect(readFileSync(join(w.root, 'service-leases.json'), 'utf8')).toBe('{ not json');
  });

  test('GCP seam (review r2): a same-named VM without our marks/address/identity is refused · unreadable JSON is an error, not «absent»', () => {
    const vm = (over: Record<string, unknown>) => JSON.stringify({ status: 'RUNNING', labels: { owner: 'guardian-service', 'elanous-service': 'grant-relay' },
      networkInterfaces: [{ accessConfigs: [{ natIP: '198.51.100.7' }] }], serviceAccounts: [{ email: serviceNames('grant-relay', 'elanous-user-ops').saEmail }],
      machineType: `zones/x/machineTypes/${policy.gcp.machineType}`, tags: { items: ['elanous-svc-grant-relay'] }, ...over });
    const make = (instance: string, firewall: string | null = null): GcloudRunner => fakeGcloud({ instance, firewall }).run;
    const peers = () => ({ status: 0, stdout: '{"Peer":{}}', stderr: '' });
    const foreign = world({ cloud: () => gcpServiceCloud(make(vm({ labels: { owner: 'someone-else' } })), peers), noTailnet: true });
    foreign.ask('grant-relay', null, []);
    const f = foreign.tick()![0]!;
    expect(f).toMatchObject({ to: 'failed', step: 'instance' });
    expect(f.error).toContain('not this service');
    const ours = world({ cloud: () => gcpServiceCloud(make(vm({})), peers), noTailnet: true });
    ours.ask('grant-relay', null, []);
    expect(ours.tick()!.map((m) => m.to)).toEqual(['active']);
    const garbled = world({ cloud: () => gcpServiceCloud(make('<html>proxy error</html>'), peers), noTailnet: true });
    garbled.ask('grant-relay', null, []);
    expect(garbled.tick()![0]!.error).toContain('unreadable JSON');
    // review r3: the shape and the tag must match too, and a same-named firewall must open exactly what we need
    for (const [over, word] of [[{ machineType: 'zones/x/machineTypes/n2-standard-8' }, 'machine type'], [{ tags: { items: [] } }, 'network tag']] as const) {
      const w = world({ cloud: () => gcpServiceCloud(make(vm(over)), peers), noTailnet: true });
      w.ask('grant-relay', null, []);
      expect(w.tick()![0]!.error).toContain(word);
    }
    const wideOpen = JSON.stringify({ network: 'global/networks/default', direction: 'INGRESS', allowed: [{ IPProtocol: 'tcp', ports: ['22'] }],
      sourceRanges: ['0.0.0.0/0'], targetTags: ['elanous-svc-grant-relay'] }); // a same-named rule opening ssh to the world
    const fw = world({ cloud: () => gcpServiceCloud(make(vm({}), wideOpen), peers), noTailnet: true });
    fw.ask('grant-relay', null, []);
    const f2 = fw.tick()![0]!;
    expect(f2).toMatchObject({ to: 'failed', step: 'firewall' });
    expect(f2.error).toContain('differs');
  });

  test('review r3: create answers «already exists» (a racing creator) and the read-back is not ours → refused', () => {
    const racing = fakeGcloud();
    const run: GcloudRunner = (args, o) => {
      if (args[1] === 'instances' && args[2] === 'create') return { status: 1, stdout: '', stderr: 'ERROR: ALREADY_EXISTS' };
      if (args[1] === 'instances' && args[2] === 'describe') {
        const firstLook = !racing.calls.some((c) => c.args[1] === 'instances' && c.args[2] === 'create');
        racing.calls.push({ args: [...args] });
        return firstLook ? { status: 1, stdout: '', stderr: 'ERROR: NOT_FOUND' } : { status: 0, stdout: JSON.stringify({ status: 'RUNNING', labels: { owner: 'someone-else' } }), stderr: '' };
      }
      if (args[1] === 'instances' && args[2] === 'create') racing.calls.push({ args: [...args] });
      return racing.run(args, o);
    };
    const w = world({ cloud: () => gcpServiceCloud((a, o) => { if (a[1] === 'instances' && a[2] === 'create') racing.calls.push({ args: [...a] }); return run(a, o); }, () => ({ status: 0, stdout: '{"Peer":{}}', stderr: '' })), noTailnet: true });
    w.ask('grant-relay', null, []);
    const m = w.tick()![0]!;
    expect(m).toMatchObject({ to: 'failed', step: 'instance' });
    expect(m.error).toContain('not this service');
  });

  test('review r4: «already exists» races on the firewall and the DNS record are read back and refused when not ours', () => {
    for (const kind of ['firewall-rules', 'record-sets'] as const) {
      const g = fakeGcloud();
      let created = false;
      const run: GcloudRunner = (args, o) => {
        if (args[1] === kind && args[2] === 'create') { created = true; return { status: 1, stdout: '', stderr: 'ERROR: ALREADY_EXISTS' }; }
        if (args[1] === kind && args[2] === 'describe' && created) {
          return { status: 0, stdout: kind === 'record-sets' ? '{"rrdatas":["192.0.2.50"]}' : '{"network":"global/networks/default","direction":"INGRESS","allowed":[{"IPProtocol":"tcp","ports":["22"]}],"sourceRanges":["0.0.0.0/0"],"targetTags":["x"]}', stderr: '' }; // 출처: sim — a racer's record (TEST-NET-1)
        }
        return g.run(args, o);
      };
      const w = world({ cloud: () => gcpServiceCloud(run, () => ({ status: 0, stdout: '{"Peer":{}}', stderr: '' })), noTailnet: true });
      w.ask('grant-relay', kind === 'record-sets' ? 'relay.example.test' : null, []);
      const m = w.tick()![0]!;
      expect(m).toMatchObject({ to: 'failed', step: kind === 'record-sets' ? 'dns' : 'firewall' });
    }
  });

  test('review r4: crash boundaries — a join that dies before the save still logs out · a silent DNS delete is retried · spend counts from the address ask', () => {
    const w = world({ cloud: (s) => { const b = fakeServiceCloud(s); return { ...b, joinTailnet: (t, k) => { b.joinTailnet(t, k); throw new Error('process died'); } }; } });
    w.ask();
    expect(w.tick()![0]).toMatchObject({ to: 'failed', step: 'tailnet' });
    expect(w.rows()[0]!.resources.tailnetNode).toBeTruthy();
    requestServiceStop(w.root, 'grant-relay', T0);
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']);
    expect(empty(w.state)).toBe(0);

    let skips = 1;
    const v = world({ cloud: (s) => { const b = fakeServiceCloud(s); return { ...b, deleteDns: (t, z, f, ip) => { if (skips-- > 0) return; b.deleteDns(t, z, f, ip); } }; } });
    v.ask(); v.tick();
    requestServiceStop(v.root, 'grant-relay', T0);
    expect(v.tick()![0]).toMatchObject({ to: 'failed', step: 'verify' });
    expect(v.rows()[0]!.resources.dnsName).toBe('relay.class.example.test');
    expect(v.tick()!.map((m) => m.to)).toEqual(['stopped']);
    expect(empty(v.state)).toBe(0);

    const u = world({ cloud: (s) => { const b = fakeServiceCloud(s); return { ...b, ensureAddress: (t) => { b.ensureAddress(t); throw new Error('process died'); } }; } });
    u.ask(); u.tick();
    expect(u.rows()[0]!.billingFrom).toBe(T0.toISOString());
    expect(serviceSpendRows(u.rows())).toHaveLength(1);
  });

  test('review r5: a same-named static IP without our mark is refused (stop would delete it) · a project-level «not found» is never «absent»', () => {
    const peers = () => ({ status: 0, stdout: '{"Peer":{}}', stderr: '' });
    const foreign = fakeGcloud({ override: (a) => a[1] === 'addresses' && a[2] === 'describe' ? { status: 0, stdout: '{"address":"198.51.100.9","description":"someone else","addressType":"EXTERNAL"}', stderr: '' } : null });
    const w = world({ cloud: () => gcpServiceCloud(foreign.run, peers), noTailnet: true });
    w.ask('grant-relay', null, []);
    const m = w.tick()![0]!;
    expect(m).toMatchObject({ to: 'failed', step: 'address' });
    expect(m.error).toContain('not this service');
    expect(foreign.calls.some((c) => c.args[1] === 'addresses' && c.args[2] === 'create')).toBe(false);

    let gone = false;
    const scoped = fakeGcloud({ override: (a) => gone && a[2] === 'describe' ? { status: 1, stdout: '', stderr: "ERROR: The project 'elanous-user-ops' was not found" } : null });
    const v = world({ cloud: () => gcpServiceCloud(scoped.run, peers), noTailnet: true });
    v.ask('grant-relay', null, []); v.tick();
    gone = true;
    requestServiceStop(v.root, 'grant-relay', T0);
    expect(v.tick()![0]).toMatchObject({ to: 'failed' });
    expect(v.rows()[0]!.state).toBe('failed');
  });

  test('review r5: no tailnet in the policy → stop never asks tailscale · a VM that is not RUNNING is not ssh-ed for logout', () => {
    const noTs = (): { status: number; stdout: string; stderr: string } => ({ status: 1, stdout: '', stderr: 'tailscale: command not found' });
    const g = fakeGcloud();
    const w = world({ cloud: () => gcpServiceCloud(g.run, noTs), noTailnet: true });
    w.ask('grant-relay', null, []);
    expect(w.tick()!.map((m) => m.to)).toEqual(['active']);
    requestServiceStop(w.root, 'grant-relay', T0);
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']); // tailscale unavailable is not a leftover when the policy has no tailnet
    const sshTried: string[] = [];
    const term = fakeGcloud({ override: (a) => {
      if (a[1] === 'instances' && a[2] === 'describe') return { status: 0, stdout: JSON.stringify({ status: 'TERMINATED', labels: {} }), stderr: '' };
      if (a[1] === 'ssh') { sshTried.push(a.join(' ')); return { status: 255, stdout: '', stderr: 'ssh: connect timed out' }; }
      return null;
    } });
    const cloud = gcpServiceCloud(term.run, () => ({ status: 0, stdout: '{"Peer":{}}', stderr: '' }));
    const target = { lease: { ...w.rows()[0]!, resources: { tailnetNode: 'elanous-svc-grant-relay' } }, shape: { ...policy.gcp }, names: serviceNames('grant-relay', policy.gcp.project) };
    expect(() => cloud.leaveTailnet(target as never)).not.toThrow();
    expect(sshTried).toEqual([]);
  });

  test('review 45088: a refused foreign IP is never deleted by stop · a deny-list or empty policy does not block preflight · GCP DNS widened record is left and the row closes', () => {
    const peers = () => ({ status: 0, stdout: '{"Peer":{}}', stderr: '' });
    const foreignAddr = '{"address":"198.51.100.9","description":"someone else","addressType":"EXTERNAL"}';
    const g = fakeGcloud({ override: (a) => a[1] === 'addresses' && a[2] === 'describe' ? { status: 0, stdout: foreignAddr, stderr: '' } : null });
    const w = world({ cloud: () => gcpServiceCloud(g.run, peers), noTailnet: true });
    w.ask('grant-relay', null, []);
    expect(w.tick()![0]).toMatchObject({ to: 'failed', step: 'address' });
    requestServiceStop(w.root, 'grant-relay', T0);
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']);
    expect(g.calls.some((c) => c.args[1] === 'addresses' && c.args[2] === 'delete')).toBe(false);

    for (const listPolicy of [{ deniedValues: ['projects/x/zones/y/instances/other'] }, {}]) {
      const p = fakeGcloud({ override: (a) => a[0] === 'resource-manager' ? { status: 0, stdout: JSON.stringify({ listPolicy }), stderr: '' } : null });
      const v = world({ cloud: () => gcpServiceCloud(p.run, peers), noTailnet: true });
      v.ask('grant-relay', null, []);
      expect(v.tick()!.map((m) => m.to)).toEqual(['active']);
    }

    let widened = false;
    const d = fakeGcloud({ override: (a) => widened && a[1] === 'record-sets' && a[2] === 'describe' ? { status: 0, stdout: '{"rrdatas":["198.51.100.7","198.51.100.1"]}', stderr: '' } : null });
    const u = world({ cloud: () => gcpServiceCloud(d.run, peers), noTailnet: true });
    u.ask('grant-relay', 'relay.example.test', []);
    expect(u.tick()!.map((m) => m.to)).toEqual(['active']);
    widened = true; // someone added a second address to «our» record
    requestServiceStop(u.root, 'grant-relay', T0);
    expect(u.tick()!.map((m) => m.to)).toEqual(['stopped']);
    expect(d.calls.some((c) => c.args[1] === 'record-sets' && c.args[2] === 'delete')).toBe(false);
  });

  test('review r5: a DNS record someone widened to [our IP, another] is not ours any more — delete and verify agree, the row closes', () => {
    const w = world();
    w.ask(); w.tick();
    const k = 'sub-zone:relay.class.example.test';
    w.state.records[k] = `${w.state.records[k]},198.51.100.1`; // 출처: sim — a second address added by someone (TEST-NET-2)
    requestServiceStop(w.root, 'grant-relay', T0);
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']);
    expect(w.state.records[k]).toContain('198.51.100.1'); // left as someone made it
  });

  test('live 12-10: an org policy that refuses the external IP is caught by preflight before anything is made · retry after the fix resumes', () => {
    const state = emptyFakeState(ZONES);
    state.blockedInstances = ['elanous-svc-grant-relay'];
    const w = world({ state });
    w.ask();
    for (let i = 0; i < policy.caps.maxAttempts; i++) expect(w.tick()![0]).toMatchObject({ to: 'failed', step: 'preflight' });
    expect(w.tick()).toEqual([]); // attempts used up — waits
    expect(empty(state)).toBe(0); // nothing was made
    state.blockedInstances = [];
    expect(requestServiceRetry(w.root, 'grant-relay', T0)?.attempts).toBe(0);
    expect(w.tick()!.map((m) => m.to)).toEqual(['active']);
    const g = fakeGcloud({ override: (a) => a[0] === 'resource-manager' ? { status: 0, stdout: JSON.stringify({ listPolicy: { allowedValues: ['projects/elanous-user-ops/zones/asia-northeast3-a/instances/relay-edge-seoul-1'] } }), stderr: '' } : null });
    const v = world({ cloud: () => gcpServiceCloud(g.run, () => ({ status: 0, stdout: '{"Peer":{}}', stderr: '' })), noTailnet: true });
    v.ask('grant-relay', null, []);
    expect(v.tick()![0]!.error).toContain('compute.vmExternalIpAccess');
    expect(g.calls.some((c) => c.args[2] === 'create')).toBe(false);
  });

  test('review r3: a live row keeps the DNS and secret projects it was made with — a policy edit never redirects its tear-down', () => {
    const w = world();
    w.ask(); w.tick();
    const moved = { ...policy, gcp: { ...policy.gcp, dnsProject: 'another-dns-project', secretsProject: 'another-secret-project' } };
    const seen: string[] = [];
    const base = fakeServiceCloud(w.state);
    const spy: ServiceCloud = { ...base,
      deleteDns: (t, z, f, ip) => { seen.push(`dns:${t.shape.dnsProject}`); base.deleteDns(t, z, f, ip); },
      revokeSecret: (t, e, n) => { seen.push(`secret:${t.shape.secretsProject}`); base.revokeSecret(t, e, n); } };
    requestServiceStop(w.root, 'grant-relay', T0);
    expect(reconcileServices(w.root, { ...w.deps, cloud: spy, policy: moved })!.map((m) => m.to)).toEqual(['stopped']);
    expect(new Set(seen)).toEqual(new Set([`dns:${policy.gcp.dnsProject}`, `secret:${policy.gcp.secretsProject}`]));
  });

  test('GCP seam: argv never carries the tailnet key (stdin only) · ensure = describe first · secret bindings name only the asked secrets', () => {
    const { run, calls } = fakeGcloud();
    const w = world({ cloud: () => gcpServiceCloud(run, () => ({ status: 0, stdout: '{"Peer":{}}', stderr: '' })) });
    w.ask('grant-relay', 'relay.example.test', ['OPENROUTER_API_KEY']);
    expect(w.tick()!.map((m) => m.to)).toEqual(['active']);
    const flat = calls.map((c) => c.args.join(' '));
    expect(flat.some((x) => x.includes('tskey-SIM'))).toBe(false);
    expect(calls.find((c) => c.args.includes('--command') && c.args.join(' ').includes('tailscale up'))?.input).toContain('tskey-SIM');
    const sa = serviceNames('grant-relay', 'elanous-user-ops').saEmail;
    expect(flat.filter((x) => x.startsWith('secrets add-iam-policy-binding'))).toEqual([ // accessor (value) ⊕ viewer (labels — ssot pull · live 12-10)
      `secrets add-iam-policy-binding OPENROUTER_API_KEY --project elanous-ops --member serviceAccount:${sa} --role roles/secretmanager.secretAccessor --quiet`,
      `secrets add-iam-policy-binding OPENROUTER_API_KEY --project elanous-ops --member serviceAccount:${sa} --role roles/secretmanager.viewer --quiet`]);
    expect(flat.some((x) => x.startsWith('compute instances create') && x.includes('--address 198.51.100.7') && x.includes('owner=guardian-service'))).toBe(true);
    expect(flat.some((x) => x.startsWith('compute firewall-rules create elanous-svc-grant-relay-iap') && x.includes('35.235.240.0/20'))).toBe(true);
  });

  test('CLI (test universe · fake cloud · isolated --config-dir): request --kind service → list active → stop → list --all stopped', async () => {
    const root = mkdtempSync(join(tmpdir(), 'svc-cli-'));
    const allowPaths = [['res', 'lease', 'request'], ['res', 'lease', 'list'], ['res', 'lease', 'stop']];
    const env = { ELANOUS_SERVICE_CLOUD_FAKE: join(root, 'cloud.json'), ELANOUS_TRACK: 'OP' };
    const run = (...a: string[]) => simCli(['--config-dir', root, 'res', 'lease', ...a, '--root', join(root, 'res')],
      { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths, env, timeoutMs: 60_000 }); // 출처: CLI boot ≤ 60 s on a loaded host
    const req = await run('request', '--kind', 'service', '--name', 'grant-relay', '--dns', 'relay.example.test', '--secret', 'OPENROUTER_API_KEY', '--reason', 'class relay', '--json');
    expect({ exitCode: req.exitCode, diagnostic: req.exitCode === 0 ? '' : req.stderr || req.stdout })
      .toEqual({ exitCode: 0, diagnostic: '' });
    const j = JSON.parse(req.stdout.trim());
    expect(j).toMatchObject({ ok: true, moved: [{ to: 'active' }], lease: { name: 'grant-relay', state: 'active', resources: { dnsName: 'relay.example.test' } } });
    const host = serviceNames(j.lease.name, j.lease.project).instance;
    const registryRow = () => hostRowOf(foldWorld(readResourceLedger(resourceLedgerPath(root)), new Date()).actors, host);
    expect(registryRow()).toMatchObject({ state: 'active', tags: expect.arrayContaining(['role:service']) });
    const dup = await run('request', '--kind', 'service', '--name', 'grant-relay', '--reason', 'again', '--json');
    expect(dup.exitCode).toBe(2);
    expect(JSON.parse(dup.stdout.trim())).toMatchObject({ ok: false, code: 'duplicate' });
    const list = await run('list');
    expect(list.stdout).toMatch(/service grant-relay active .* dns relay\.example\.test/);
    expect(list.stdout).not.toContain('no live lease');
    // review 45088 r2: the retry verb through the CLI — a preflight block uses the attempts, the fix lands outside, retry resumes
    const cloudPath = join(root, 'cloud.json');
    const st0 = JSON.parse(readFileSync(cloudPath, 'utf8')) as FakeCloudState;
    writeFileSync(cloudPath, JSON.stringify({ ...st0, blockedInstances: ['elanous-svc-relay-blk'] }));
    allowPaths.push(['res', 'lease', 'retry'], ['res', 'lease', 'service-tick']);
    expect((await run('request', '--kind', 'service', '--name', 'relay-blk', '--reason', 'blocked', '--json')).exitCode).toBe(1);
    for (let i = 1; i < policy.caps.maxAttempts; i++) await run('service-tick', '--json');
    expect(JSON.parse((await run('service-tick', '--json')).stdout.trim())).toMatchObject({ moved: [] }); // attempts used up
    const st1 = JSON.parse(readFileSync(cloudPath, 'utf8')) as FakeCloudState;
    writeFileSync(cloudPath, JSON.stringify({ ...st1, blockedInstances: [] }));
    const retry = await run('retry', 'relay-blk');
    expect(retry.exitCode).toBe(0);
    expect(retry.stdout).toContain('→ active');
    expect((await run('stop', 'relay-blk')).stdout).toContain('→ stopped');
    const dry = await run('request', '--kind', 'service', '--name', 'relay-two', '--reason', 'plan', '--dry-run', '--json');
    expect(JSON.parse(dry.stdout.trim())).toMatchObject({ dryRun: true, name: 'relay-two', provider: 'gcp' });
    const idle = await run('service-tick', '--json');
    expect(JSON.parse(idle.stdout.trim())).toEqual({ busy: false, moved: [], services: [] });
    expect((await run('stop', 'grant-relay')).stdout).toContain('→ stopped');
    expect((await run('list', '--all')).stdout).toMatch(/service grant-relay stopped/);
    expect(registryRow()).toMatchObject({ state: 'retired', tags: expect.arrayContaining(['role:service']) });
    const cloud = JSON.parse(readFileSync(join(root, 'cloud.json'), 'utf8')) as FakeCloudState;
    expect(empty(cloud)).toBe(0);
  }, 300_000); // 출처: four CLI boots on a loaded host
});
