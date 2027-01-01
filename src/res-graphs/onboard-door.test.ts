// GUARDIAN-HOST-ONBOARD-DOOR (0.4.3) — the production onboarding driver (src/res-graphs/onboard-door.ts) on a disposable
// root with a fake actuator (the real res-actuator.sh detect step is exercised in the E4 actuator shell test below).
// Fixtures: a healthy new host · each stage failing (fail-closed) · a bad host token · the door intent wiring in
// graphs/policies/doors/resource.yaml (parse + match + fill + rights). Host names are neutral (RESOURCE-FACTS).
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { onboardHost, onboardHostAsync, parseDetection, elsHostsHumanLine, loadOnboardLedger, onboardStatus, type Detection, type OnboardDeps, type OnboardStep } from './onboard-door.js';
import { loadReady, loadLeases, READY_MAX_AGE_DAYS } from './burst.js';
import { hostsByTag, hostsFor } from '../kit/resource-facts/route.js';
import { resourceFacts, resetResourceFactsCache, readWorldActors, resolveFacts } from '../kit/resource-facts/facts.js';
import { writeHost } from '../resource-ledger/host-registry.js';
import { readResourceLedger } from '../resource-ledger/resource-ledger.js';
import { loadDoor, matchDoor, fillStep, unitsOf, parseDoor } from '../kit/mail-act-door/index.js';
import { agentRightsFor, checkArgv } from '../kit/agent-rights/profile.js';
import { liveWriteRows } from '../kit/host-readiness/live.js';

const REPO = resolve(import.meta.dir, '../..');

type Act = Record<string, { status: number | null; stdout: string; stderr: string }>;
const fakeAct = (over: Act): OnboardDeps['actuate'] => (step, host, _lease) => {
  if (step === 'detect') return over.detect ?? { status: 0, stdout: JSON.stringify({ os: 'linux-ubuntu', cpus: 8, ramGiB: 32, ramBytes: 34359738368, container: 'none', wsl: false }) + '\n', stderr: '' };
  if (step === 'sanitize') return over.sanitize ?? { status: 0, stdout: '{"diskFreePct":42,"memAvailGiB":27}\n', stderr: '' };
  if (step === 'catchup') return over.catchup ?? { status: 0, stdout: 'rail catchup ok\n', stderr: '' };
  if (step === 'auth') return over.auth ?? { status: 0, stdout: 'codex mirror pushed\n', stderr: '' };
  if (step === 'smoke') return over.smoke ?? { status: 0, stdout: 'pregate --light PASS\n', stderr: '' };
  return { status: 2, stdout: '', stderr: `unknown step ${step} for ${host}` };
};

describe('GUARDIAN-HOST-ONBOARD-DOOR · driver', () => {
  for (const seam of ['markReady', 'registerBurstHost', 'receipt', 'appendOnboardLedger'] as const) {
    test(`register failure at ${seam} does not publish a ready OP row`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'onboard-register-failure-'));
      try {
        const policyFile = join(root, 'policy.json');
        const registryLedgerPath = join(root, 'world.jsonl');
        writeFileSync(policyFile, JSON.stringify({ hosts: { 'newhost-a': { tags: ['role:gate'] } } }));
        const result = await onboardHost(root, 'newhost-a', { requester: 'OP', reason: 'test' }, {
          actuate: fakeAct({}), policyFile, registryLedgerPath,
          [seam]: () => { throw new Error(`injected ${seam}`); },
        });
        expect(result.outcome).toBe('incident');
        if (result.outcome === 'incident') {
          expect(result.step).toBe('register');
          expect(result.reason).toContain(`injected ${seam}`);
        }
        expect(loadReady(root)['newhost-a']?.state).toBe('failed');
        expect(existsSync(registryLedgerPath)).toBe(false);
        expect(loadOnboardLedger(root).map(row => row.outcome)).toEqual(['incident']);
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
  }

  test('missing policy fails registration without a ready registry row', async () => {
    const root = mkdtempSync(join(tmpdir(), 'onboard-missing-policy-'));
    try {
      const registryLedgerPath = join(root, 'world.jsonl');
      const result = await onboardHost(root, 'newhost-a', { requester: 'OP', reason: 'test' }, {
        actuate: fakeAct({}), policyFile: join(root, 'missing.json'), registryLedgerPath,
      });
      expect(result.outcome).toBe('incident');
      if (result.outcome === 'incident') expect(result.step).toBe('register');
      expect(loadReady(root)['newhost-a']?.state).toBe('failed');
      expect(existsSync(registryLedgerPath)).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('non-object policy root fails registration without a ready registry row', async () => {
    const root = mkdtempSync(join(tmpdir(), 'onboard-invalid-policy-'));
    try {
      const policyFile = join(root, 'policy.json');
      const registryLedgerPath = join(root, 'world.jsonl');
      writeFileSync(policyFile, '[]');
      const result = await onboardHost(root, 'newhost-a', { requester: 'OP', reason: 'test' }, {
        actuate: fakeAct({}), policyFile, registryLedgerPath,
      });
      expect(result.outcome).toBe('incident');
      if (result.outcome === 'incident') expect(result.step).toBe('register');
      expect(loadReady(root)['newhost-a']?.state).toBe('failed');
      expect(existsSync(registryLedgerPath)).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('malformed policy host row fails registration without a ready registry row', async () => {
    const root = mkdtempSync(join(tmpdir(), 'onboard-invalid-row-'));
    try {
      const policyFile = join(root, 'policy.json');
      const registryLedgerPath = join(root, 'world.jsonl');
      writeFileSync(policyFile, JSON.stringify({ hosts: { 'newhost-a': null } }));
      const result = await onboardHost(root, 'newhost-a', { requester: 'OP', reason: 'test' }, {
        actuate: fakeAct({}), policyFile, registryLedgerPath,
      });
      expect(result.outcome).toBe('incident');
      if (result.outcome === 'incident') expect(result.step).toBe('register');
      expect(loadReady(root)['newhost-a']?.state).toBe('failed');
      expect(existsSync(registryLedgerPath)).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a spot without a pinned source check is not admitted', async () => {
    const root = mkdtempSync(join(tmpdir(), 'spot-source-unpinned-'));
    const steps: string[] = [];
    try {
      const base = fakeAct({})!;
      const result = await onboardHostAsync(root, 'spot-test', { requester: 'guardian-spot', reason: 'source test' }, {
        actuate: async (step, host, lease) => { steps.push(step); return await base(step, host, lease); },
        now: new Date(), spot: true, registryHealth: () => {},
      });
      expect(result).toMatchObject({ outcome: 'incident', step: 'sanitize', reason: expect.stringContaining('source-head-missing') });
      expect(steps).not.toContain('catchup');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('source preparation failure writes onboarding to registry and excludes shard selection', async () => {
    const root = mkdtempSync(join(tmpdir(), 'spot-source-'));
    const ledger = join(root, 'world.jsonl'); const policy = join(root, 'facts.json'); const now = new Date();
    const previousLedger = process.env.RESOURCE_FACTS_LEDGER; const previousPolicy = process.env.RESOURCE_FACTS_POLICY;
    try {
      process.env.RESOURCE_FACTS_LEDGER = ledger; process.env.RESOURCE_FACTS_POLICY = policy;
      writeFileSync(ledger, '');
      writeFileSync(policy, JSON.stringify({ hosts: { 'spot-test': { paid: true, paidApproved: true, health: 'healthy' } } }));
      expect(writeHost({ op: 'add', host: 'spot-test', kind: 'vm', by: 'GUARDIAN', reason: 'fixture', health: 'ready', addTags: ['role:test-shard'] }, { ledgerPath: ledger, now }).result).toBe('applied');
      resourceFacts(); // Prime the regular cache before the registry changes.
      const selected = () => hostsByTag('role:test-shard', { facts: resolveFacts({ actors: readWorldActors(ledger, now).actors, ledger: null, policy: { hosts: { 'spot-test': { paid: true, paidApproved: true, health: 'healthy' } } }, now }) });
      expect(selected()).toEqual(['spot-test']);
      const result = await onboardHost(root, 'spot-test', { requester: 'guardian-spot', reason: 'source test' }, {
        actuate: fakeAct({}), now: () => now, registryLedgerPath: ledger,
        sourceTree: () => {
          expect(selected()).toEqual([]);
          return { id: 'source_tree_fresh', ok: false, remediated: false, detail: 'install failed' };
        },
      });
      expect(result).toMatchObject({ outcome: 'incident', step: 'sanitize' });
      expect(selected()).toEqual([]);
      expect(readResourceLedger(ledger).at(-1)).toMatchObject({ event: 'world-actor', actor: { meta: { registryHealth: 'onboarding' } } });
      expect(readFileSync(join(root, 'receipts.jsonl'), 'utf8')).toContain('source_tree_fresh: install failed');
    } finally {
      if (previousLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = previousLedger;
      if (previousPolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = previousPolicy;
      rmSync(root, { recursive: true, force: true }); resetResourceFactsCache();
    }
  });
  test('tsc routing rejects a spot immediately after cached ready becomes onboarding', async () => {
    const root = mkdtempSync(join(tmpdir(), 'spot-cache-'));
    const ledger = join(root, 'world.jsonl'); const policy = join(root, 'facts.json'); const now = new Date();
    const oldLedger = process.env.RESOURCE_FACTS_LEDGER; const oldPolicy = process.env.RESOURCE_FACTS_POLICY;
    try {
      writeFileSync(ledger, '');
      writeFileSync(policy, JSON.stringify({ hosts: { 'spot-test': { paid: true, paidApproved: true, health: 'healthy' } } }));
      process.env.RESOURCE_FACTS_LEDGER = ledger; process.env.RESOURCE_FACTS_POLICY = policy; resetResourceFactsCache();
      expect(writeHost({ op: 'add', host: 'spot-test', kind: 'vm', by: 'GUARDIAN', reason: 'fixture', health: 'ready', addTags: ['role:test-shard'] }, { ledgerPath: ledger, now }).result).toBe('applied');
      liveWriteRows([{ host: 'spot-test', row: { verdict: 'ready', at: new Date(now.getTime() + 1000).toISOString(), failed: [] } }], ledger, now); // HOST-READINESS-GATE: probe passed after the health write
      expect(hostsFor('tsc', { capacity: null })).toContain('spot-test');
      const result = await onboardHost(root, 'spot-test', { requester: 'guardian-spot', reason: 'source test' }, {
        now: () => now, registryLedgerPath: ledger, actuate: fakeAct({}),
        sourceTree: () => {
          expect(hostsFor('tsc', { capacity: null })).not.toContain('spot-test');
          return { id: 'source_tree_fresh', ok: false, remediated: false, detail: 'install failed' };
        },
      });
      expect(result).toMatchObject({ outcome: 'incident', step: 'sanitize' });
      expect(hostsFor('tsc', { capacity: null })).not.toContain('spot-test');
    } finally {
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
      if (oldPolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = oldPolicy;
      resetResourceFactsCache(); rmSync(root, { recursive: true, force: true });
    }
  });

  test('spot registry becomes ready only after source remeasurement and smoke', async () => {
    const root = mkdtempSync(join(tmpdir(), 'spot-source-ready-'));
    const ledger = join(root, 'world.jsonl'); const now = new Date();
    const policy = join(root, 'facts.json');
    const savedSmoke = process.env.ELANOUS_RES_SMOKE_PR;
    let smokeCalled = false;
    try {
      process.env.ELANOUS_RES_SMOKE_PR = 'spot-task';
      writeFileSync(ledger, '');
      writeFileSync(policy, JSON.stringify({ hosts: { 'spot-test': { paid: true, paidApproved: true, health: 'healthy' } } }));
      expect(writeHost({ op: 'add', host: 'spot-test', kind: 'vm', by: 'GUARDIAN', reason: 'fixture', health: 'ready', addTags: ['role:test-shard'] }, { ledgerPath: ledger, now }).result).toBe('applied');
      const selected = () => hostsByTag('role:test-shard', { facts: resolveFacts({ actors: readWorldActors(ledger, now).actors, ledger: null, policy: { hosts: { 'spot-test': { paid: true, paidApproved: true, health: 'healthy' } } }, now }) });
      const result = await onboardHost(root, 'spot-test', { requester: 'guardian-spot', reason: 'source test' }, {
        now: () => now, registryLedgerPath: ledger,
        sourceTree: () => { expect(selected()).toEqual([]); return { id: 'source_tree_fresh', ok: true, remediated: true, detail: 'remeasured' }; },
        actuate: (step, ...args) => { if (step === 'smoke') { smokeCalled = true; expect(selected()).toEqual([]); return { status: 0, stdout: '{"task":"SPOT_TASK sha=0123456789abcdef0123456789abcdef01234567 secs=2 rc=0"}\n', stderr: '' }; } return fakeAct({})!(step, ...args); },
      });
      expect(result.outcome).toBe('registered');
      expect(smokeCalled).toBe(true);
      expect(selected()).toEqual(['spot-test']);
      expect(readResourceLedger(ledger).at(-1)).toMatchObject({ event: 'world-actor', actor: { meta: { registryHealth: 'ready' } } });
    } finally {
      if (savedSmoke === undefined) delete process.env.ELANOUS_RES_SMOKE_PR; else process.env.ELANOUS_RES_SMOKE_PR = savedSmoke;
      rmSync(root, { recursive: true, force: true }); resetResourceFactsCache();
    }
  });

  test('spot rejects a successful smoke without a real-task receipt', async () => {
    const root = mkdtempSync(join(tmpdir(), 'spot-missing-receipt-'));
    const ledger = join(root, 'world.jsonl'); const savedSmoke = process.env.ELANOUS_RES_SMOKE_PR;
    try {
      process.env.ELANOUS_RES_SMOKE_PR = 'spot-task';
      writeFileSync(ledger, '');
      const result = await onboardHost(root, 'spot-test', { requester: 'guardian-spot', reason: 'source test' }, {
        registryLedgerPath: ledger, actuate: fakeAct({}),
        sourceTree: () => ({ id: 'source_tree_fresh', ok: true, remediated: true, detail: 'remeasured' }),
      });
      expect(result).toMatchObject({ outcome: 'incident', step: 'smoke', reason: 'real-task PASS receipt missing or invalid' });
      expect(readResourceLedger(ledger).at(-1)).toMatchObject({ event: 'world-actor', actor: { meta: { registryHealth: 'onboarding' } } });
      expect(loadReady(root)['spot-test']?.state).toBe('failed');
    } finally {
      if (savedSmoke === undefined) delete process.env.ELANOUS_RES_SMOKE_PR; else process.env.ELANOUS_RES_SMOKE_PR = savedSmoke;
      rmSync(root, { recursive: true, force: true }); resetResourceFactsCache();
    }
  });

  test('spot without a real-work smoke target remains onboarding', async () => {
    const root = mkdtempSync(join(tmpdir(), 'spot-no-smoke-'));
    const ledger = join(root, 'world.jsonl'); const savedSmoke = process.env.ELANOUS_RES_SMOKE_PR;
    try {
      delete process.env.ELANOUS_RES_SMOKE_PR;
      writeFileSync(ledger, '');
      const result = await onboardHost(root, 'spot-test', { requester: 'guardian-spot', reason: 'source test' }, {
        registryLedgerPath: ledger, actuate: fakeAct({}),
        sourceTree: () => ({ id: 'source_tree_fresh', ok: true, remediated: true, detail: 'remeasured' }),
      });
      expect(result).toMatchObject({ outcome: 'incident', step: 'smoke' });
      expect(readResourceLedger(ledger).at(-1)).toMatchObject({ event: 'world-actor', actor: { meta: { registryHealth: 'onboarding' } } });
    } finally {
      if (savedSmoke === undefined) delete process.env.ELANOUS_RES_SMOKE_PR; else process.env.ELANOUS_RES_SMOKE_PR = savedSmoke;
      rmSync(root, { recursive: true, force: true }); resetResourceFactsCache();
    }
  });

  test('a healthy new host → registered: ready.json ready · BOARD · pregate pool · onboard ledger · all steps rc 0', async () => {
    const root = mkdtempSync(join(tmpdir(), 'onboard-door-'));
    try {
      const now = new Date('2026-12-02T05:00:00.000Z');
      const policyFile = join(root, 'policy.json');
      writeFileSync(policyFile, JSON.stringify({ hosts: {} }));
      const r = await onboardHost(root, 'newhost-a', { requester: 'OP', reason: 'msg:1 OP: 새 머신 편입' }, { actuate: fakeAct({}), now: () => now, policyFile, registryLedgerPath: join(root, 'world.jsonl') });
      expect(r.outcome).toBe('registered');
      if (r.outcome !== 'registered') return;
      expect(r.detection).toEqual({ os: 'linux-ubuntu', cpus: 8, ramGiB: 32, container: 'none', wsl: false, ramBytes: 34359738368 });
      expect(r.steps.map(s => s.step)).toEqual(['detect', 'sanitize', 'catchup', 'auth', 'smoke']);
      expect(r.steps.every(s => s.rc === 0)).toBe(true);
      const ready = loadReady(root);
      expect(ready['newhost-a']?.state).toBe('ready');
      expect(ready['newhost-a']?.evidence).toContain('detect → sanitize → catchup → auth → smoke ok');
      expect(JSON.parse(readFileSync(join(root, 'burst-hosts.json'), 'utf8'))).toEqual([{ host: 'newhost-a', leaseId: expect.stringMatching(/^onboard-newhost-a-/), pregateSlots: 2, until: '2026-12-03T05:00:00.000Z' }]);
      expect(loadOnboardLedger(root)).toEqual([expect.objectContaining({ host: 'newhost-a', outcome: 'registered', requester: 'OP' })]);
      expect(loadLeases(root)).toEqual([]); // no lease lifecycle row — the graph never starts/stops an onboarded machine
      expect(onboardStatus(root, 'newhost-a', READY_MAX_AGE_DAYS, now).ready).toBe(true);
      expect(onboardStatus(root, 'newhost-a', READY_MAX_AGE_DAYS, new Date('2026-12-20T05:00:00.000Z')).ready).toBe(false); // stale
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('fail-closed at each stage: ready.json failed · no pregate pool · no ledger row · receipts.jsonl incident line', async () => {
    const smokeSaved = process.env.ELANOUS_RES_SMOKE_PR;
    process.env.ELANOUS_RES_SMOKE_PR = '41433'; // force the real smoke branch — identical to production, environment-independent
    try {
    for (const [step, over] of [
      ['detect', { detect: { status: 255, stdout: '', stderr: 'ssh: connect to host newhost-b port 22: Connection refused' } }],
      ['detect', { detect: { status: 0, stdout: 'no json here\n', stderr: '' } }],
      ['sanitize', { sanitize: { status: 1, stdout: '{"diskFreePct":9,"memAvailGiB":27}\n', stderr: 'disk 9% < 15%' } }],
      ['catchup', { catchup: { status: 1, stdout: '', stderr: `first line\n${'x '.repeat(400)}\nrail-catchup: clone failed` } }],
      ['auth', { auth: { status: 1, stdout: '', stderr: 'codex mirror push failed' } }],
      ['smoke', { smoke: { status: 1, stdout: '', stderr: 'pregate --light FAILED (3 fail)' } }],
    ] as Array<[OnboardStep, Act]>) {
      const root = mkdtempSync(join(tmpdir(), 'onboard-door-'));
      try {
        const now = new Date('2026-12-02T05:00:00.000Z');
        const r = await onboardHost(root, 'newhost-b', { requester: 'TC', reason: 'fail probe' }, { actuate: fakeAct(over), now: () => now });
        expect(r.outcome).toBe('incident');
        if (r.outcome !== 'incident') continue;
        expect(r.host).toBe('newhost-b');
        if (step === 'detect' && over.detect?.status === 0) expect(r.step).toBe('detect'); // unparseable JSON = detect incident
        else expect(r.step).toBe(step);
        expect(loadReady(root)['newhost-b']?.state).toBe('failed');
        expect(existsSync(join(root, 'burst-hosts.json')) ? JSON.parse(readFileSync(join(root, 'burst-hosts.json'), 'utf8')) : []).toEqual([]); // no partial registration
        const ledger = loadOnboardLedger(root);
        expect(ledger).toEqual([expect.objectContaining({ host: 'newhost-b', outcome: 'incident' })]);
        const receipts = readFileSync(join(root, 'receipts.jsonl'), 'utf8').trim().split('\n');
        expect(receipts.some(l => l.includes('onboard-incident'))).toBe(true);
        if (step === 'catchup') expect(receipts.some(l => l.includes('first line') && l.includes('rail-catchup: clone failed'))).toBe(true); // a long text keeps both ends
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
    } finally {
      if (smokeSaved === undefined) delete process.env.ELANOUS_RES_SMOKE_PR; else process.env.ELANOUS_RES_SMOKE_PR = smokeSaved;
    }
  });

  test('a bad host token is refused before any actuator call', async () => {
    let calls = 0;
    const act: OnboardDeps['actuate'] = () => { calls += 1; return { status: 0, stdout: '{}', stderr: '' }; };
    const root = mkdtempSync(join(tmpdir(), 'onboard-door-'));
    try {
      const r = await onboardHost(root, 'bad host; rm -rf', { requester: 'OP', reason: 'x' }, { actuate: act, now: () => new Date('2026-12-02T05:00:00.000Z') });
      expect(r.outcome).toBe('incident');
      expect(calls).toBe(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('els/hosts.json stays person-edited: the receipt prints the human line, code never writes it', () => {
    const d: Detection = { os: 'linux-ubuntu', cpus: 8, ramGiB: 32, container: 'none', wsl: false };
    expect(elsHostsHumanLine('newhost-a', d)).toContain('"name": "newhost-a"');
    expect(elsHostsHumanLine('newhost-a', d)).toContain('person edit only');
  });
});

describe('GUARDIAN-HOST-ONBOARD-DOOR · parseDetection', () => {
  test('rejects unmeasured Darwin version and non-finite memory', () => {
    expect(parseDetection('{"os":"darwin-unknown","cpus":8,"ramGiB":16,"container":"none","wsl":false}')).toBeNull();
    expect(parseDetection('{"os":"darwin-15.2","cpus":8,"ramGiB":"Infinity","container":"none","wsl":false}')).toBeNull();
  });

  test('reads the last JSON line · refuses garbage · accepts docker/wsl', () => {
    expect(parseDetection('boot log\n{"os":"linux-ubuntu","cpus":8,"ramGiB":32,"container":"none","wsl":false}\n')).toEqual({ os: 'linux-ubuntu', cpus: 8, ramGiB: 32, container: 'none', wsl: false });
    expect(parseDetection('{"os":"linux-ubuntu","cpus":8,"ramGiB":32,"container":"docker","wsl":true,"ramBytes":34359738368}\n')?.container).toBe('docker');
    expect(parseDetection('{"os":"linux-ubuntu","cpus":8,"ramGiB":32,"container":"docker","wsl":true}\n')?.wsl).toBe(true);
    expect(parseDetection('no json')).toBe(null);
    expect(parseDetection('{"os":"linux","cpus":0,"ramGiB":32,"container":"none","wsl":false}\n')).toBe(null);
    expect(parseDetection('{"os":"linux","cpus":8,"ramGiB":0,"container":"weird","wsl":false}\n')).toBe(null);
  });
});

describe('GUARDIAN-HOST-ONBOARD-DOOR · door wiring', () => {
  const doors = [loadDoor('graphs/policies/doors/resource.yaml', REPO)];
  test('the resource door declares the onboard intent — no budget (registering an already-running machine costs 0)', () => {
    const d = doors[0]!;
    expect(d.intents.map(i => i.id)).toEqual(['mesh-status', 'status', 'gate', 'need', 'release', 'onboard']);
    const ob = d.intents.find(i => i.id === 'onboard')!;
    expect(ob.ref).toBe('res:onboard:');
    expect(ob.arg).toBe('host');
    expect(ob.budget).toBe(false);
    expect(ob.maxUnits).toBe(null); // money: never set — onboarding powers nothing on
  });

  test('match by ref prefix · the host token fills the argv slot · a shell-metachar host is refused', () => {
    const m = matchDoor(doors, { refs: ['res:onboard:newhost-a'] })!;
    expect(m.intent.id).toBe('onboard');
    expect(m.arg).toBe('newhost-a');
    expect(unitsOf(m)).toBe(1);
    expect(fillStep(m.intent.run[0]!, { id: 9, from: 'op', body: '새 머신 편입; rm -rf', refs: [] }, m))
      .toEqual(['eln', 'res', 'onboard', 'newhost-a', '--requester', 'OP', '--reason', 'msg:9 op: 새 머신 편입 rm -rf']);
    const bad = matchDoor(doors, { refs: ['res:onboard:cloud-b;id'] })!;
    expect(fillStep(bad.intent.run[0]!, { id: 8, from: 'OP', body: '', refs: [] }, bad)).toBe(null);
  });

  test('the onboard step passes the guardian rights profile (coordinator · allow)', () => {
    const eff = agentRightsFor('guardian', REPO)!;
    const m = matchDoor(doors, { refs: ['res:onboard:newhost-a'] })!;
    expect(checkArgv(eff.profile, fillStep(m.intent.run[0]!, { id: 9, from: 'OP', body: 'x', refs: [] }, m)!, []).verdict).toBe('allow');
  });

  test('the simulation path stays wired (regression guard for #41433)', () => {
    // the fixture CLI and node kind remain — the production door adds to them, never replaces them
    expect(matchDoor(doors, { refs: ['res:status'] })?.intent.id).toBe('status');
    expect(matchDoor(doors, { refs: ['res:release:aws1'] })?.intent.arg).toBe('target');
    expect(parseDoor({ door: { id: 'x', owner: 'A', sla_min: 5, intents: { a: { ref: 'res:onboard:', arg: 'host', run: [{ label: 'l', argv: ['eln'] }] } } } }).errors).toEqual([]);
  });
});
