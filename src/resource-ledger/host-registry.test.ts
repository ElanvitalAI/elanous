// HOSTS-FROM-REGISTRY-TAGS — the registry CRUD door (authority · validation · idempotency · audit) and GUARDIAN's cloud reconcile.
// Test universe only: a temp lease ledger and a temp policy file; no live ledger, no cloud call.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHostTagSchema } from '../kit/resource-facts/host-tags.js';
import { readPolicyFile, readWorldActors, resetResourceFactsCache, resolveFacts, resourceFacts } from '../kit/resource-facts/facts.js';
import { hostsByTag, hostsFor, pulseProbeHosts } from '../kit/resource-facts/route.js';
import { hostEntries } from '../guardian-agent/world.js';
import { worldEvents } from '../guardian-agent/subagents.js';
import { mirrorTargets } from '../../graphs/loop-agents/guardian/nodes/codex-mirror.js';
import { trafficHostsFromRegistry } from '../res-graphs/release-traffic.js';
import { detectDrift, hostProposals, reconcileClouds, writeHost, writeServiceHost, type HostWrite } from './host-registry.js';
import { readResourceLedger, recordWorldEventsWith } from './resource-ledger.js';
import { foldWorld } from './world-registry.js';
import { reconcileStep, verifyStep } from '../../graphs/loop-agents/guardian/nodes/host-reconcile.js';
import { handleHostRegistryGet, handleHostRegistryPost } from '../nexus/world/hosts-api.js';
import type { HostFact } from '../kit/resource-facts/types.js';

const schema = loadHostTagSchema();
let dir: string; let ledger: string; let policy: string;
const now = new Date('2026-12-05T07:00:00Z');
const w = (x: Partial<HostWrite> & Pick<HostWrite, 'op' | 'host'>) => writeHost({ by: 'GUARDIAN', reason: 'test', ...x }, { ledgerPath: ledger, now, schema });
const facts = () => { resetResourceFactsCache(); return resourceFacts({ ledgerPath: ledger, policyFile: policy, now }); };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'host-registry-'));
  ledger = join(dir, 'events.jsonl'); policy = join(dir, 'policy.json');
  writeFileSync(ledger, ''); writeFileSync(policy, JSON.stringify({ hosts: {} }));
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); resetResourceFactsCache(); });

describe('HOST-ROLES-ONE-SOURCE', () => {
  test('migrates policy-only roles once, then ignores later policy role edits', () => {
    writeFileSync(policy, JSON.stringify({ hosts: { legacy: { roles: ['gate', 'test'], health: 'healthy' } } }));
    const migrated = facts();
    expect(migrated.hosts.find(h => h.host === 'legacy')?.roles).toEqual(['gate', 'test', 'test-shard']);
    expect(readWorldActors(ledger, now).actors?.find(a => a.host === 'legacy')?.meta.roles).toEqual(['gate', 'test']);

    writeFileSync(policy, JSON.stringify({ hosts: { legacy: { roles: ['review'] } } }));
    const fresh = facts();
    expect(fresh.hosts.find(h => h.host === 'legacy')?.roles).toEqual(['gate', 'test', 'test-shard']);
  });

  test('ledger roles win with one warning containing both values, and a tag removal appears on a fresh read', () => {
    writeFileSync(policy, JSON.stringify({ hosts: { vmx: { roles: ['test'] } } }));
    w({ op: 'add', host: 'vmx', roles: ['gate', 'review'] });
    const first = facts();
    const roleWarnings = first.warnings.filter(warning => warning.includes('vmx roles differ'));
    expect(first.hosts.find(h => h.host === 'vmx')?.roles).toEqual(['gate', 'review', 'test-shard']);
    expect(roleWarnings).toEqual(['host vmx roles differ: ledger=["gate","review"] policy=["test"]; ledger wins']);
    expect(facts().warnings.filter(warning => warning.includes('vmx roles differ'))).toHaveLength(1);

    expect(w({ op: 'tag', host: 'vmx', removeTags: ['role:gate'] }).result).toBe('applied');
    expect(facts().hosts.find(h => h.host === 'vmx')?.roles).toEqual(['review']);
  });
});

test('explicit ledger roles win and report a disagreement once with both values', () => {
  writeFileSync(policy, JSON.stringify({ hosts: { box: { roles: ['test'] } } }));
  expect(w({ op: 'add', host: 'box', roles: ['hand'], addTags: ['role:hand'] }).result).toBe('applied');
  const first = facts();
  expect(first.hosts.find(h => h.host === 'box')?.roles).toEqual(['hand']);
  expect(first.warnings.filter(x => x.startsWith('host roles differ: box') || x.startsWith('host roles disagree for box:'))).toEqual([
    'host roles differ: box · ledger=[hand] · policy=[test]',
  ]);
  expect(w({ op: 'tag', host: 'box', removeTags: ['role:hand'] }).result).toBe('applied');
  expect(facts().hosts.find(h => h.host === 'box')?.roles).toEqual([]);
});

test('registered file roles survive a direct removal and do not return after a fresh read', () => {
  writeFileSync(policy, JSON.stringify({ hosts: { box: { roles: ['gate', 'test'] } } }));
  expect(w({ op: 'add', host: 'box' }).result).toBe('applied');
  const deps = { ledgerPath: ledger, policyFile: policy, now, schema };
  expect(writeHost({ op: 'tag', host: 'box', by: 'GUARDIAN', reason: 'test', removeTags: ['role:gate'] }, deps).result).toBe('applied');
  expect(readWorldActors(ledger, now).actors?.find(a => a.host === 'box')?.meta.roles).toEqual(['test']);
  expect(facts().hosts.find(h => h.host === 'box')?.roles).toEqual(['test']);
  expect(writeHost({ op: 'tag', host: 'box', by: 'GUARDIAN', reason: 'test', removeTags: ['role:test'] }, deps).result).toBe('applied');
  expect(facts().hosts.find(h => h.host === 'box')?.roles).toEqual([]);
});

test('adding a tag does not erase registered file-only roles', () => {
  writeFileSync(policy, JSON.stringify({ hosts: { box: { roles: ['test'] } } }));
  expect(w({ op: 'add', host: 'box' }).result).toBe('applied');
  expect(writeHost({ op: 'tag', host: 'box', by: 'GUARDIAN', reason: 'test', addTags: ['role:gate'] }, { ledgerPath: ledger, policyFile: policy, now, schema }).result).toBe('applied');
  expect(readWorldActors(ledger, now).actors?.find(a => a.host === 'box')?.meta.roles).toEqual(['test']);
  expect(facts().hosts.find(h => h.host === 'box')?.roles).toContain('test');
});

test('fresh reads migrate registered file roles once without reviving retired hosts', () => {
  writeFileSync(policy, JSON.stringify({ hosts: { box: { roles: ['gate', 'test'] } } }));
  expect(w({ op: 'add', host: 'box' }).result).toBe('applied');
  expect(w({ op: 'retire', host: 'box' }).result).toBe('applied');
  facts();
  const actor = readWorldActors(ledger, now).actors?.find(a => a.host === 'box');
  expect(actor?.meta.roles).toEqual(['gate', 'test']);
  expect(actor?.meta.registryState).toBe('retired');
  const events = readResourceLedger(ledger);
  facts();
  expect(readResourceLedger(ledger)).toEqual(events);
});

test('unreadable role policy refuses a removal without recording an empty role list', () => {
  writeFileSync(policy, '{broken');
  expect(w({ op: 'add', host: 'box' }).result).toBe('applied');
  const before = readResourceLedger(ledger);
  expect(() => writeHost({ op: 'tag', host: 'box', by: 'GUARDIAN', reason: 'test', removeTags: ['role:gate'] }, { ledgerPath: ledger, policyFile: policy, now, schema })).toThrow('host role policy unreadable');
  expect(readResourceLedger(ledger)).toEqual(before);
});

test('service lifecycle ignores an unregistered stop and restores a retired VM idempotently', () => {
  const host = 'test-service';
  const deps = { ledgerPath: ledger, now, schema };
  const sync = (active: boolean) => writeServiceHost(host, 'gcp', active, 'test-lease', deps);
  sync(false);
  expect(readResourceLedger(ledger)).toEqual([]);
  sync(true);
  sync(false);
  expect(facts().retiredHosts?.find(h => h.host === host)?.tags).toContain('role:service');
  sync(true);
  const events = readResourceLedger(ledger);
  sync(true);
  expect(readResourceLedger(ledger)).toEqual(events);
  expect(facts().hosts.find(h => h.host === host)).toMatchObject({ state: 'active', registryHealth: 'onboarding' });
});

test('migrates policy-only hosts once without overwriting existing registry roles', () => {
  writeFileSync(policy, JSON.stringify({ hosts: { legacy: { roles: ['gate', 'test'] }, existing: { roles: ['test'] } } }));
  expect(w({ op: 'add', host: 'existing', addTags: ['role:gate'] }).result).toBe('applied');
  const first = facts();
  expect(first.hosts.find(h => h.host === 'legacy')?.roles).toEqual(['gate', 'test', 'test-shard']);
  const actors = readWorldActors(ledger, now).actors!;
  expect(actors.find(a => a.host === 'legacy')?.meta.roles).toEqual(['gate', 'test']);
  const count = readResourceLedger(ledger).length;
  facts();
  expect(readResourceLedger(ledger)).toHaveLength(count);
  expect(actors.find(a => a.host === 'existing')?.meta.tags).toContain('role:gate');
});

test('tag-only registry roles remain authoritative after policy changes', () => {
  writeFileSync(policy, JSON.stringify({ hosts: { box: { roles: ['test'] } } }));
  expect(w({ op: 'add', host: 'box', addTags: ['role:gate'] }).result).toBe('applied');
  expect(facts().hosts.find(h => h.host === 'box')?.roles).toEqual(['gate', 'test-shard']);
  const count = readResourceLedger(ledger).length;
  writeFileSync(policy, JSON.stringify({ hosts: { box: { roles: ['review'] } } }));
  expect(facts().hosts.find(h => h.host === 'box')?.roles).toEqual(['gate', 'test-shard']);
  expect(readResourceLedger(ledger)).toHaveLength(count);
  expect(readWorldActors(ledger, now).actors?.find(a => a.host === 'box')?.meta.roles).toBeUndefined();
});

test('migrates registered retired host roles without reviving it', () => {
  writeFileSync(policy, JSON.stringify({ hosts: { box: { roles: ['gate'] } } }));
  expect(w({ op: 'add', host: 'box' }).result).toBe('applied');
  expect(w({ op: 'retire', host: 'box' }).result).toBe('applied');
  facts();
  const row = readWorldActors(ledger, now).actors!.find(a => a.host === 'box')!;
  expect(row.meta.roles).toEqual(['gate']);
  expect(row.meta.registryState).toBe('retired');
});

test('role migration preserves unmeasured health and a later guardian observation', () => {
  writeFileSync(policy, JSON.stringify({ hosts: { legacy: { roles: ['gate'] } } }));
  const first = facts().hosts.find(h => h.host === 'legacy')!;
  expect(first.health).toBe('unknown');
  expect(readWorldActors(ledger, now).actors!.find(a => a.host === 'legacy')!.meta.registryHealth).toBeUndefined();
  recordWorldEventsWith(ledger, () => [{ event: 'world-actor', at: now.toISOString(), by: 'loop:guardian', actor: { id: 'host:legacy', kind: 'host', host: 'legacy', mode: 'discover', meta: { health: 'healthy' } } }]);
  expect(facts().hosts.find(h => h.host === 'legacy')!.health).toBe('healthy');
  expect(hostsFor('pregate', { facts: facts(), probe: () => ({ host: 'legacy', reachable: true, load1: 0, ncpu: 8, diskFreeMb: 30000 }) })).toContain('legacy');
}, 30_000);

test('migrates roles for an unregistered observed host without repeating', () => {
  writeFileSync(policy, JSON.stringify({ hosts: { observed: { roles: ['gate', 'test'] } } }));
  recordWorldEventsWith(ledger, () => [{ event: 'world-actor', at: now.toISOString(), by: 'probe', actor: { id: 'host:observed', kind: 'host', host: 'observed', mode: 'discover', meta: { ncpu: 8 } } }]);
  facts();
  const row = readWorldActors(ledger, now).actors!.find(a => a.host === 'observed')!;
  expect(row.meta.roles).toEqual(['gate', 'test']);
  expect(row.meta.ncpu).toBe(8);
  const events = readResourceLedger(ledger);
  facts();
  expect(readResourceLedger(ledger)).toEqual(events);
});

test('concurrent readers finish an interrupted migration without duplicate role rows', async () => {
  writeFileSync(policy, JSON.stringify({ hosts: { first: { roles: ['gate'] }, second: { roles: ['test'] }, third: { roles: ['gate', 'test'] } } }));
  // A previous process stopped after its first durable per-host append.
  expect(w({ op: 'add', host: 'first', roles: ['gate'] }).result).toBe('applied');
  const script = `import { resourceFacts } from './src/kit/resource-facts/facts.ts'; resourceFacts({ ledgerPath: process.env.TEST_LEDGER, policyFile: process.env.TEST_POLICY, fresh: true, allowFallback: false });`;
  const start = () => Bun.spawn({ cmd: [process.execPath, '-e', script], env: { ...process.env, TEST_LEDGER: ledger, TEST_POLICY: policy }, stdout: 'pipe', stderr: 'pipe' });
  const a = start(), b = start();
  const [ac, bc, ae, be] = await Promise.all([a.exited, b.exited, new Response(a.stderr).text(), new Response(b.stderr).text()]);
  expect([ac, bc], `${ae}\n${be}`).toEqual([0, 0]);
  const actors = readWorldActors(ledger, now).actors!;
  expect(actors.find(x => x.host === 'first')?.meta.roles).toEqual(['gate']);
  expect(actors.find(x => x.host === 'second')?.meta.roles).toEqual(['test']);
  expect(actors.find(x => x.host === 'third')?.meta.roles).toEqual(['gate', 'test']);
  const writes = readResourceLedger(ledger).filter(e => e.event === 'world-actor' && ['first', 'second', 'third'].includes(e.actor.host ?? ''));
  expect(writes).toHaveLength(3);
});

test('records removal of an absent role so policy migration cannot restore it', () => {
  writeFileSync(policy, JSON.stringify({ hosts: { box: { roles: ['gate'] } } }));
  expect(w({ op: 'add', host: 'box' }).result).toBe('applied');
  expect(w({ op: 'tag', host: 'box', removeTags: ['role:gate'] }).result).toBe('applied');
  expect(readWorldActors(ledger, now).actors!.find(a => a.host === 'box')!.meta.roles).toEqual([]);
  expect(facts().hosts.find(h => h.host === 'box')!.roles).not.toContain('gate');
  expect(w({ op: 'tag', host: 'box', removeTags: ['role:gate'] }).result).toBe('noop');
});

test('reports role disagreement once with both ledger and policy values', () => {
  writeFileSync(policy, JSON.stringify({ hosts: { box: { roles: ['gate', 'test'] } } }));
  expect(w({ op: 'add', host: 'box', addTags: ['role:gate'] }).result).toBe('applied');
  expect(facts().warnings.filter(x => x.startsWith('host roles differ: box'))).toEqual([
    'host roles differ: box · ledger=[gate] · policy=[gate,test]',
  ]);
});

describe('CRUD verbs', () => {
  test('add creates a GUARDIAN-owned row with tags (onboarding until GUARDIAN says ready) · add again = noop', () => {
    const a = w({ op: 'add', host: 'vmx', addTags: ['cloud:aws', 'role:codex-mirror'] });
    expect(a.result).toBe('applied');
    expect(a.after).toMatchObject({ kind: 'vm', state: 'active', health: 'onboarding', tags: ['cloud:aws', 'role:codex-mirror'] });
    const row = foldWorld(readResourceLedger(ledger), now).actors.find(x => x.id === 'vm:vmx')!;
    expect(row).toMatchObject({ registered: true, owner: 'GUARDIAN' });
    expect(row.meta).toMatchObject({ registryOp: 'add', registryReason: 'test', registryBy: 'GUARDIAN' });
    const again = w({ op: 'add', host: 'vmx', addTags: ['cloud:aws', 'role:codex-mirror'] });
    expect(again.result).toBe('noop');
    expect(readResourceLedger(ledger).filter(e => e.event === 'world-actor')).toHaveLength(1);
  });
  test('ls by tag (read) · tag (update) · set GUARDIAN fields · retire · rm · restore', () => {
    writeFileSync(policy, JSON.stringify({ hosts: { vmx: { paid: true, paidApproved: true } } })); // OP/RES approve the paid VM (policy layer)
    w({ op: 'add', host: 'vmx', addTags: ['cloud:aws', 'role:codex-mirror'] });
    expect(hostsByTag('role:codex-mirror', { facts: facts(), schema })).toEqual([]); // onboarding ≠ ready
    expect(w({ op: 'set', host: 'vmx', health: 'ready', lastHeartbeatAt: '2026-12-05T06:59:00Z', lastHeartbeatSource: 'guardian-pulse', capacity: { cores: 16, memGb: 128 } }).result).toBe('applied');
    expect(hostsByTag('role:codex-mirror', { facts: facts(), schema })).toEqual(['vmx']);
    expect(facts().hosts.find(h => h.host === 'vmx')!.guardian).toMatchObject({ lastHeartbeatSource: 'guardian-pulse', capacity: { cores: 16, memGb: 128 } });
    expect(w({ op: 'tag', host: 'vmx', addTags: ['billing:spot'], removeTags: ['role:codex-mirror'] }).after!.tags).toEqual(['billing:spot', 'cloud:aws']);
    expect(hostsByTag('role:codex-mirror', { facts: facts(), schema })).toEqual([]);
    w({ op: 'tag', host: 'vmx', addTags: ['role:codex-mirror'] });
    expect(w({ op: 'retire', host: 'vmx', reason: 'deleted in aws' }).after).toMatchObject({ state: 'retired', health: 'retired' });
    expect(facts().hosts.map(h => h.host)).not.toContain('vmx');
    expect(facts().retiredHosts!.map(h => h.host)).toContain('vmx');
    expect(foldWorld(readResourceLedger(ledger), now).actors.find(x => x.id === 'vm:vmx')!.declaredState).toBe('off');
    expect(w({ op: 'retire', host: 'vmx' }).result).toBe('noop');
    expect(w({ op: 'rm', host: 'vmx' }).after!.state).toBe('removed');
    expect(foldWorld(readResourceLedger(ledger), now).actors.some(x => x.id === 'vm:vmx')).toBe(true); // nothing deleted
    expect(w({ op: 'restore', host: 'vmx', reason: 'came back' }).after!.state).toBe('active');
    expect(foldWorld(readResourceLedger(ledger), now).actors.find(x => x.id === 'vm:vmx')!.declaredState).toBe('live');
  });
});

describe('authority and validation', () => {
  test('a non-writer only proposes (audit row · nothing changes)', () => {
    const p = writeHost({ op: 'add', host: 'vmy', by: 'OP', reason: 'new box', addTags: ['cloud:gcp'] }, { ledgerPath: ledger, now, schema });
    expect(p.result).toBe('proposed');
    expect(foldWorld(readResourceLedger(ledger), now).actors.some(x => x.host === 'vmy')).toBe(false);
    expect(hostProposals(readResourceLedger(ledger))[0]).toMatchObject({ host: 'vmy', by: 'OP', op: 'add', result: 'proposed', reason: 'new box' });
  });
  test('CROWN writes tags and lifecycle but GUARDIAN-only fields are refused', () => {
    expect(writeHost({ op: 'add', host: 'vmz', by: 'CROWN', reason: 'r', addTags: ['cloud:gcp'] }, { ledgerPath: ledger, now, schema }).result).toBe('applied');
    const r = writeHost({ op: 'set', host: 'vmz', by: 'CROWN', reason: 'r', health: 'ready' }, { ledgerPath: ledger, now, schema });
    expect(r.result).toBe('refused');
    expect(r.why).toContain('GUARDIAN only');
  });
  test('unknown tags · health · capacity keys · missing reason · unknown host are refused', () => {
    expect(w({ op: 'add', host: 'vmq', addTags: ['role:wizard'] }).result).toBe('refused');
    w({ op: 'add', host: 'vmq', addTags: ['cloud:aws'] });
    expect(w({ op: 'set', host: 'vmq', health: 'great' }).result).toBe('refused');
    expect(w({ op: 'set', host: 'vmq', capacity: { gpus: 1 } }).result).toBe('refused');
    expect(writeHost({ op: 'tag', host: 'vmq', by: 'GUARDIAN', reason: '', addTags: ['os:linux'] }, { ledgerPath: ledger, now, schema }).result).toBe('refused');
    expect(w({ op: 'retire', host: 'never-added' }).result).toBe('refused');
    expect(hostProposals(readResourceLedger(ledger)).filter(p => p.result === 'refused')).toHaveLength(5); // wizard tag · bad health · bad capacity key · no reason · unknown host
  });
});

describe('one retire moves every consumer', () => {
  test('codex mirror targets · test shards · release absorb · purpose routes all drop the retired host', () => {
    // Close this synthetic world: live resourceFacts deliberately seeds production defaults.
    const closedFacts = () => resolveFacts({ actors: readWorldActors(ledger, now).actors, ledger: null, policy: readPolicyFile(policy).policy, now, hqHost: null, reservations: [], tagSchema: schema });
    writeFileSync(policy, JSON.stringify({ hosts: {
      vmA: { roles: ['gate', 'test'], paid: true, paidApproved: true, health: 'healthy' },
      vmB: { roles: ['gate', 'test'], paid: true, paidApproved: true, health: 'healthy' },
      boxR: { roles: ['gate'], health: 'healthy' },
    } }));
    for (const h of ['vmA', 'vmB']) w({ op: 'add', host: h, kind: 'vm', roles: ['gate', 'test'], addTags: ['cloud:aws', 'role:codex-mirror', 'role:release-absorb'] });
    w({ op: 'add', host: 'boxR', kind: 'host', roles: ['gate'], addTags: ['cloud:local', 'role:release-host'] });
    for (const h of ['vmA', 'vmB', 'boxR']) w({ op: 'set', host: h, health: 'ready' });
    // #45105 also selects role:hand; closed facts exclude unrelated default hosts.
    let f = closedFacts();
    // Isolate this registry test from the machine's spot fleet ledger.
    expect(mirrorTargets(f, schema, () => false).targets).toEqual(['vmA', 'vmB']);
    expect(hostsFor('tsc', { facts: f, capacity: null })).toEqual(expect.arrayContaining(['vmA', 'vmB']));
    expect(trafficHostsFromRegistry(f, schema)).toMatchObject({ release: 'boxR', absorb: 'vmA' });

    w({ op: 'retire', host: 'vmA', reason: 'VM deleted' });
    f = closedFacts();
    expect(mirrorTargets(f, schema, () => false).targets).toEqual(['vmB']);
    expect(hostsFor('tsc', { facts: f, capacity: null })).not.toContain('vmA');
    expect(hostsFor('pregate', { facts: f, capacity: null })).not.toContain('vmA');
    expect(trafficHostsFromRegistry(f, schema).absorb).toBe('vmB');
    w({ op: 'retire', host: 'vmB', reason: 'VM deleted' });
    expect(trafficHostsFromRegistry(closedFacts(), schema).absorb).toBeNull(); // → release-traffic takes the local fallback path
  });
});

describe('drift detection (GUARDIAN reconcile)', () => {
  const host = (h: string, x: Partial<HostFact> = {}): HostFact => ({ host: h, roles: [], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 50, ncpu: null, note: null, source: 'ledger', tags: [], state: 'active', registryHealth: 'ready', ...x });
  test('cloud VM unregistered · registry row with no VM · retired row still running', () => {
    const drift = detectDrift({
      active: [host('aws7', { tags: ['cloud:aws'] }), host('gone1', { tags: ['cloud:aws'], health: 'unhealthy' }), host('hqbox', { tags: ['cloud:gcp'], hq: true }), host('office', {})],
      retired: [host('old1', { tags: ['cloud:aws'], state: 'retired' })],
      instances: [
        { provider: 'aws', id: 'i-1', name: 'elanous-aws7', state: 'running' },
        { provider: 'aws', id: 'i-2', name: 'elanous-newbox', state: 'running' },
        { provider: 'aws', id: 'i-3', name: 'elanous-old1', state: 'stopped' },
        { provider: 'aws', id: 'i-4', name: 'elanous-dead', state: 'terminated' },
        { provider: 'gcp', id: 'g-1', name: 'elanous-dream', state: 'running' },
      ],
      measured: ['aws', 'gcp'], schema,
    });
    const by = Object.fromEntries(drift.map(d => [`${d.kind}:${d.host}`, d]));
    expect(Object.keys(by).sort()).toEqual(['cloud-unregistered:newbox', 'registry-missing:gone1', 'registry-missing:hqbox', 'retired-still-running:old1']);
    expect(by['cloud-unregistered:newbox']!).toMatchObject({ safe: true, heal: { op: 'add', addTags: ['cloud:aws', 'cloud-name:elanous-newbox'] } });
    expect(by['registry-missing:gone1']!.safe).toBe(true);
    expect(by['registry-missing:hqbox']!.safe).toBe(false); // the HQ is never retired by reconcile
    expect(by['retired-still-running:old1']!.safe).toBe(false);
  });
  test('a stopped GCP VM (TERMINATED · disk kept) is present — never «missing», never retired (GUARDIAN-RECONCILE-ALL-ZONES)', () => {
    const warm = (h: string) => host(h, { tags: ['cloud:gcp'], health: 'down' as HostFact['health'] });
    const drift = detectDrift({
      active: [warm('hq-cloud'), warm('hq-cloud-w1'), host('awsgone', { tags: ['cloud:aws'], health: 'unhealthy' })],
      retired: [],
      instances: [
        { provider: 'gcp', id: 'g-1', name: 'hq-cloud', state: 'TERMINATED' },
        { provider: 'gcp', id: 'g-2', name: 'hq-cloud-w1', state: 'terminated' },
        { provider: 'aws', id: 'i-9', name: 'elanous-awsgone', state: 'terminated' }, // AWS terminated = gone
      ],
      measured: ['aws', 'gcp'], schema,
    });
    expect(drift.map(d => `${d.kind}:${d.host}`)).toEqual(['registry-missing:awsgone']);
  });
  test('apply retires an untagged census-missing safe spot host and excludes it from host-unreachable', async () => {
    writeFileSync(policy, JSON.stringify({ hosts: { spotx: { paid: true, paidApproved: true, preemptible: true, health: 'unhealthy' } } }));
    const added = w({ op: 'add', host: 'spotx', kind: 'vm' });
    expect(added.result).toBe('applied');
    expect(added.after?.tags).toEqual([]);
    const entries = () => hostEntries(pulseProbeHosts(facts().hosts).filter(host => host === 'spotx').map(host => ({ host, reachable: false, load1: null, ncpu: null })), now.toISOString());
    expect(entries().filter(entry => entry.status === 'unreachable')).toHaveLength(1);
    expect(worldEvents(entries()).has('host-unreachable')).toBe(true);
    const report = await reconcileClouds({ schema, now, apply: true,
      census: async () => ({ instances: [], measured: ['aws', 'gcp'], unavailable: [] }),
      facts: () => ({ active: [...facts().hosts], retired: [...(facts().retiredHosts ?? [])] }),
      write: x => writeHost(x, { ledgerPath: ledger, now, schema }) });
    expect(report.applied).toEqual([expect.objectContaining({ host: 'spotx', kind: 'registry-missing', result: 'applied' })]);
    expect(facts().retiredHosts?.map(h => h.host)).toContain('spotx');
    expect(pulseProbeHosts(facts().hosts)).not.toContain('spotx');
    expect(entries().filter(entry => entry.status === 'unreachable')).toHaveLength(0);
    expect(worldEvents(entries()).has('host-unreachable')).toBe(false);
  });
  test('apply leaves an untagged missing spot active when a provider census is unavailable', async () => {
    writeFileSync(policy, JSON.stringify({ hosts: { spotx: { paid: true, paidApproved: true, preemptible: true, health: 'unhealthy' } } }));
    expect(w({ op: 'add', host: 'spotx', kind: 'vm' }).result).toBe('applied');
    const report = await reconcileClouds({ schema, now, apply: true,
      census: async () => ({ instances: [], measured: ['aws'], unavailable: ['gcp'] }),
      facts: () => ({ active: [...facts().hosts], retired: [...(facts().retiredHosts ?? [])] }),
      write: x => writeHost(x, { ledgerPath: ledger, now, schema }) });
    expect(report.applied).toEqual([]);
    expect(facts().hosts.map(h => h.host)).toContain('spotx');
    expect(facts().retiredHosts?.map(h => h.host) ?? []).not.toContain('spotx');
    expect(pulseProbeHosts(facts().hosts)).toContain('spotx');
  });
  test('untagged spots require a complete census, and present, healthy, HQ and non-spot hosts are protected', () => {
    const spot = host('spot', { tags: [], preemptible: true, health: 'unhealthy' });
    const detect = (active: HostFact[], measured: string[], instances: Array<{ provider: string; id: string; name: string; state: string }> = []) =>
      detectDrift({ active, retired: [], measured, instances, schema });
    expect(detect([spot], ['aws'])).toEqual([]);
    // GUARDIAN-HOST-HEAL: present in the census ⇒ never missing — but its lost cloud tag comes back (safe), so its power is judged next tick
    expect(detect([spot], ['aws', 'gcp'], [{ provider: 'gcp', id: '1', name: 'elanous-spot', state: 'stopped' }]).map(d => [d.kind, d.host, d.safe, d.heal.addTags])).toEqual([['cloud-tag-missing', 'spot', true, ['cloud:gcp']]]);
    expect(detect([{ ...spot, host: 'elanous-dream' }], ['aws', 'gcp'], [{ provider: 'gcp', id: '2', name: 'elanous-dream', state: 'running' }])).toEqual([]);
    expect(detect([spot, host('other', { tags: ['cloud-name:spot'] })], ['aws', 'gcp'], [{ provider: 'gcp', id: '3', name: 'spot', state: 'running' }]).some(d => d.kind === 'registry-missing' && d.host === 'spot')).toBe(false);
    expect(detect([{ ...spot, preemptible: false }], ['aws', 'gcp'])).toEqual([]);
    expect(detect([{ ...spot, paid: false }], ['aws', 'gcp'])).toEqual([]);
    expect(detect([{ ...spot, health: 'healthy' }, { ...spot, host: 'hq', hq: true }], ['aws', 'gcp']).map(d => d.safe)).toEqual([false, false]);
  });
  test('a spot row named by the declared provider prefix (no cloud tag · not paid-flagged) is judged against that provider only', () => {
    // 12-06 live: spot-aws-12061225-byc4 · -lv9f · -9xkm · -qnx2 absent in AWS · -5o2n terminated — rows had no tags, paid=false
    const row = host('spot-aws-12061225-byc4', { tags: [], health: 'unhealthy' });
    const detect = (measured: string[], instances: Array<{ provider: string; id: string; name: string; state: string }> = []) =>
      detectDrift({ active: [row], retired: [], measured, instances, schema });
    expect(detect(['aws'])).toEqual([expect.objectContaining({ kind: 'registry-missing', host: 'spot-aws-12061225-byc4', provider: 'aws', safe: true })]);
    expect(detect(['aws'], [{ provider: 'aws', id: 'i-1', name: 'elanous-spot-aws-12061225-byc4', state: 'terminated' }]).map(d => d.kind)).toEqual(['registry-missing']);
    expect(detect(['aws'], [{ provider: 'aws', id: 'i-1', name: 'elanous-spot-aws-12061225-byc4', state: 'running' }])).toEqual([]);
    expect(detect(['gcp'])).toEqual([]);   // its provider was not measured → unknown, never missing
    expect(detect(['aws']).map(d => d.safe)).toEqual([true]);
    expect(detectDrift({ active: [{ ...row, health: 'healthy' }], retired: [], measured: ['aws'], instances: [], schema }).map(d => d.safe)).toEqual([false]);
  });
  test('an unmeasured provider judges nothing missing', () => {
    expect(detectDrift({ active: [host('aws7', { tags: ['cloud:aws'], health: 'unhealthy' })], retired: [], instances: [], measured: ['gcp'], schema })).toEqual([]);
  });
  test('reconcile applies safe heals as loop:guardian, proposes the rest once, escalates a still-billing retired VM', async () => {
    const writes: HostWrite[] = []; const esc: string[] = [];
    const rep = await reconcileClouds({
      schema, now, apply: true,
      census: async () => ({ instances: [{ provider: 'aws', id: 'i-2', name: 'elanous-newbox', state: 'running' }, { provider: 'aws', id: 'i-3', name: 'elanous-old1', state: 'running' }], measured: ['aws'], unavailable: ['gcp'] }),
      facts: () => ({ active: [], retired: [host('old1', { tags: ['cloud:aws'], state: 'retired' })] }),
      write: x => { writes.push(x); return { result: x.by === 'loop:guardian' ? 'applied' : 'proposed', why: 'ok', events: [], before: null, after: null }; },
      escalate: b => { esc.push(b); },
    });
    expect(rep.applied).toEqual([{ host: 'newbox', kind: 'cloud-unregistered', result: 'applied', why: 'ok' }]);
    expect(writes.map(x => `${x.op}:${x.host}:${x.by}`)).toEqual(['add:newbox:loop:guardian', 'restore:old1:reconcile-proposal(loop:guardian)']);
    expect(esc).toHaveLength(1);
    expect(esc[0]).toContain('CROWN 검토 요청');
  });
  test('a failed self-heal escalates', async () => {
    const esc: string[] = [];
    await reconcileClouds({ schema, now, apply: true,
      census: async () => ({ instances: [{ provider: 'gcp', id: 'g', name: 'newgcp', state: 'RUNNING' }], measured: ['gcp'], unavailable: [] }),
      facts: () => ({ active: [], retired: [] }),
      write: () => ({ result: 'refused', why: 'ledger locked', events: [], before: null, after: null }),
      escalate: b => { esc.push(b); } });
    expect(esc[0]).toContain('self-heal failed');
  });
});

describe('review round 1 (terra) — failures stay failures · one lock · API door', () => {
  test('concurrent tag writes from two processes both land (read · plan · append under one ledger lock)', async () => {
    w({ op: 'add', host: 'vmc', addTags: ['cloud:aws'] });
    const script = (tag: string) => `const m = await import(${JSON.stringify(join(import.meta.dir, 'host-registry.ts'))}); const s = (await import(${JSON.stringify(join(import.meta.dir, '../kit/resource-facts/host-tags.ts'))})).loadHostTagSchema();
      const go = (x) => m.writeHost({ op: 'tag', host: 'vmc', by: 'GUARDIAN', reason: 'race', ...x }, { ledgerPath: ${JSON.stringify(ledger)}, schema: s });
      for (let i = 0; i < 8; i++) { go({ addTags: ['${tag}'] }); go({ removeTags: ['${tag}'] }); }
      go({ addTags: ['${tag}'] });`;
    const procs = ['os:linux', 'arch:arm64'].map(t => Bun.spawn([process.execPath, '-e', script(t)], { stdout: 'pipe', stderr: 'pipe' }));
    const codes = await Promise.all(procs.map(p => p.exited));
    expect(codes).toEqual([0, 0]);
    const row = foldWorld(readResourceLedger(ledger), new Date()).actors.find(x => x.id === 'vm:vmc')!;
    expect(row.meta.tags).toEqual(['arch:arm64', 'cloud:aws', 'os:linux']);
  }, 60_000);
  test('the reconcile judge keeps a failed self-heal and an undelivered escalation as failures', async () => {
    const measured = [...(schema.reconcile.inventory?.providers ?? schema.reconcile.providers)];
    const census = async () => ({ instances: [{ provider: 'aws', id: 'i-9', name: 'elanous-nb', state: 'running' }], measured, unavailable: [] });
    const out = await reconcileStep(dir, { schema, now: new Date(), census, facts: () => ({ active: [], retired: [] }),
      write: () => ({ result: 'refused', why: 'ledger locked', events: [], before: null, after: null }), escalate: () => false, recentlyProposed: () => false });
    expect(out).toMatchObject({ outcome: 'fail', failedHeals: ['cloud-unregistered:nb'], escalationFailures: 1 });
    expect(verifyStep(dir, Date.now() - 60_000)).toMatchObject({ outcome: 'fail' });
    const okOut = await reconcileStep(dir, { schema, now: new Date(), census, facts: () => ({ active: [], retired: [] }),
      write: () => ({ result: 'applied', why: 'ok', events: [], before: null, after: null }), escalate: () => true, recentlyProposed: () => false });
    expect(okOut.outcome).toBe('ok');
    expect(verifyStep(dir, Date.now() - 60_000).outcome).toBe('ok');
  });
  test('API POST refuses a GUARDIAN-only field whole (nothing written) · GET never hands out an unapproved paid VM', async () => {
    const before = readResourceLedger(ledger).length;
    const r = await handleHostRegistryPost(new Request('http://x/v1/ops/world/hosts', { method: 'POST', body: JSON.stringify({ op: 'tag', host: 'vmz', reason: 'r', addTags: ['os:linux'], health: 'ready' }) }));
    expect(r.status).toBe(422);
    expect((await r.json()).error).toBe('guardian-only-fields');
    expect(readResourceLedger(ledger).length).toBe(before);
    writeFileSync(policy, JSON.stringify({ hosts: { okvm: { paid: true, paidApproved: true, health: 'healthy', tags: ['role:codex-mirror'] }, badvm: { paid: true, paidApproved: false, health: 'healthy', tags: ['role:codex-mirror'] } } }));
    process.env.RESOURCE_FACTS_POLICY = policy; process.env.RESOURCE_FACTS_LEDGER = ledger; resetResourceFactsCache();
    try {
      const g = await handleHostRegistryGet(new URL('http://x/v1/ops/world/hosts?tag=role:codex-mirror')).json() as { hosts: { host: string }[] };
      expect(g.hosts.map(h => h.host)).toEqual(['okvm']);
    } finally { delete process.env.RESOURCE_FACTS_POLICY; delete process.env.RESOURCE_FACTS_LEDGER; resetResourceFactsCache(); }
  });
});

describe('review round 2 (terra) — census · matching · retry · API fields', () => {
  const hf = (host: string, tags: string[], extra: Partial<HostFact> = {}): HostFact => ({ host, roles: [], paid: true, paidApproved: true, hq: false, health: 'unknown', priority: 10, tags, ...extra } as HostFact);
  test('a same-named VM in another cloud does not match a row that names its cloud', () => {
    const d = detectDrift({ active: [hf('box', ['cloud:aws'])], retired: [], instances: [{ provider: 'gcp', id: 'g1', name: 'box', state: 'RUNNING' }], measured: ['aws', 'gcp'], schema });
    expect(d.map(x => `${x.kind}:${x.provider}`).sort()).toEqual(['cloud-unregistered:gcp', 'registry-missing:aws']);
  });
  test('an undelivered retired-VM escalation leaves no dedupe mark — the next run retries it', async () => {
    const writes: string[] = []; let deliver = false; const sent: string[] = [];
    const deps = { schema, now, apply: true, census: async () => ({ instances: [{ provider: 'aws', id: 'i-1', name: 'old1', state: 'running' }], measured: ['aws'], unavailable: [] }),
      facts: () => ({ active: [], retired: [hf('old1', ['cloud:aws'], { state: 'retired' } as Partial<HostFact>)] }),
      write: (x: HostWrite) => { writes.push(`${x.op}:${x.host}`); return { result: 'proposed', why: 'p', events: [], before: null, after: null } as never; },
      escalate: (b: string) => { sent.push(b); return deliver; }, recentlyProposed: () => writes.length > 0 };
    const r1 = await reconcileClouds(deps);
    expect(r1.escalationFailures).toHaveLength(1); expect(writes).toEqual([]);
    deliver = true;
    const r2 = await reconcileClouds(deps);
    expect(r2.escalationFailures).toEqual([]); expect(writes).toEqual(['restore:old1']); expect(sent).toHaveLength(2);
  });
  test('the default GUARDIAN tick persists census-blind and cloud-only incidents with the policy deadline', async () => {
    w({ op: 'add', host: 'gcp1', addTags: ['cloud:gcp'] });
    const out = await reconcileStep(dir, {
      schema, now,
      census: async () => ({
        instances: [{ provider: 'aws', id: 'sim-untagged', name: 'sim-untagged', state: 'running' }],
        measured: ['aws', 'azure', 'runpod'], unavailable: ['gcp'],
      }),
      facts: () => ({ active: facts().hosts.filter(h => h.host === 'gcp1'), retired: [] }),
      write: x => writeHost(x, { ledgerPath: ledger, now, schema }),
      recentlyProposed: () => false,
    });
    const inventory = JSON.parse(readFileSync(join(dir, 'host-registry/reconcile/inventory.json'), 'utf8'));
    expect(out.outcome).toBe('fail');
    expect(inventory.status).toBe('incident');
    expect(inventory.incidents.map((i: { kind: string; provider: string }) => `${i.kind}:${i.provider}`)).toEqual([
      'census-blind:gcp', 'cloud-only:aws',
    ]);
    expect(inventory.deadlines).toEqual([{
      host: 'sim-untagged', provider: 'aws', detectedAt: '2026-12-05T07:00:00.000Z',
      dueAt: '2026-12-05T07:30:00.000Z', // graphs/policies/host-registry.yaml reconcile.inventory.cloud_only_deadline_min
      overdue: false, action: 'register-or-terminate',
    }]);
    expect(inventory.costReport.complete).toBe(false);
    expect(inventory.costReportAt).toBe(now.toISOString());
    expect(facts().hosts.find(h => h.host === 'sim-untagged')?.tags).toContain('cloud:aws');
  });
  test('a census with an unavailable cloud fails the reconcile run', async () => {
    const out = await reconcileStep(dir, { schema, now: new Date(), census: async () => ({ instances: [], measured: ['aws'], unavailable: ['gcp'] }), facts: () => ({ active: [], retired: [] }), recentlyProposed: () => false });
    expect(out.outcome).toBe('fail');
    expect(verifyStep(dir, Date.now() - 60_000).outcome).toBe('fail');
  });
  test('API POST refuses malformed addTags / kind before any write', async () => {
    for (const body of [{ op: 'tag', host: 'vmz', reason: 'r', addTags: 'os:linux' }, { op: 'add', host: 'vmz', reason: 'r', kind: 'pod' }]) {
      const r = await handleHostRegistryPost(new Request('http://x/v1/ops/world/hosts', { method: 'POST', body: JSON.stringify(body) }));
      expect(r.status).toBe(400);
      expect((await r.json()).error).toBe('invalid-fields');
    }
  });
});

describe('review round 3 (terra) — restore · stronger exclusion · name clash', () => {
  test('restore brings a GUARDIAN-retired row back as onboarding; GUARDIAN ready puts it back in the selector', () => {
    writeFileSync(policy, JSON.stringify({ hosts: { vmr: { paid: true, paidApproved: true } } }));
    w({ op: 'add', host: 'vmr', addTags: ['cloud:aws', 'role:codex-mirror'] });
    w({ op: 'set', host: 'vmr', health: 'ready' });
    w({ op: 'retire', host: 'vmr' });
    expect(w({ op: 'restore', host: 'vmr' }).after).toMatchObject({ state: 'active', health: 'onboarding' });
    expect(hostsByTag('role:codex-mirror', { facts: facts(), schema })).not.toContain('vmr');
    w({ op: 'set', host: 'vmr', health: 'ready' });
    writeFileSync(policy, JSON.stringify({ hosts: { vmr: { paid: true, paidApproved: true, health: 'healthy' } } }));
    expect(hostsByTag('role:codex-mirror', { facts: facts(), schema })).toContain('vmr');
  });
  test('a registry «ready» never lifts a policy exclusion (reserved / unhealthy) out of the selector', () => {
    writeFileSync(policy, JSON.stringify({ hosts: { vmq: { paid: true, paidApproved: true } } }));
    w({ op: 'add', host: 'vmq', addTags: ['cloud:aws', 'role:codex-mirror'] });
    w({ op: 'set', host: 'vmq', health: 'ready' });
    expect(hostsByTag('role:codex-mirror', { facts: facts(), schema })).toContain('vmq');
    writeFileSync(policy, JSON.stringify({ hosts: { vmq: { paid: true, paidApproved: true, health: 'reserved' } } }));
    expect(hostsByTag('role:codex-mirror', { facts: facts(), schema })).not.toContain('vmq');
    writeFileSync(policy, JSON.stringify({ hosts: { vmq: { paid: true, paidApproved: true, health: 'unhealthy' } } }));
    const f = facts();
    expect(f.hosts.find(h => h.host === 'vmq')!.registryHealth).toBe('down');
    expect(hostsByTag('role:codex-mirror', { facts: f, schema })).not.toContain('vmq');
  });
  test('a same-named VM in another cloud is a proposal under its own name — never merged into the existing row', () => {
    const d = detectDrift({ active: [{ host: 'box', roles: [], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 10, tags: ['cloud:aws'] } as unknown as HostFact], retired: [],
      instances: [{ provider: 'aws', id: 'i-1', name: 'box', state: 'running' }, { provider: 'gcp', id: 'g1', name: 'box', state: 'RUNNING' }], measured: ['aws', 'gcp'], schema });
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ kind: 'cloud-unregistered', provider: 'gcp', safe: false, heal: { op: 'add', host: 'box-gcp', addTags: ['cloud:gcp', 'cloud-name:box'] } });
  });

  test('an unregistered discovery migrates policy roles once without duplicating the ledger', () => {
    writeFileSync(policy, JSON.stringify({ hosts: { observed: { roles: ['gate'] } } }));
    recordWorldEventsWith(ledger, () => [{ event: 'world-actor', at: now.toISOString(), by: 'probe', actor: { id: 'host:observed', kind: 'host', host: 'observed', mode: 'discover', meta: { ncpu: 8 } } }]);
    expect(facts().hosts.find(host => host.host === 'observed')?.roles).toEqual(['gate', 'test-shard']);
    const events = readResourceLedger(ledger);
    facts();
    expect(readResourceLedger(ledger)).toEqual(events);
    expect(readWorldActors(ledger, now).actors!.find(host => host.host === 'observed')?.meta.ncpu).toBe(8);
  });
});
