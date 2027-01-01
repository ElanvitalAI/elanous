// HOSTS-FROM-REGISTRY-TAGS — the tag schema (graphs/policies/host-registry.yaml), selectors, and facts carrying tags/state.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';
import { effectiveTags, hostRegistryPolicyPath, loadHostTagSchema, matchesSelector, parseHostTagSchema, parseSelector, ratchetGateHosts, selectFrom, tagError } from './host-tags.js';
import { resolveFacts } from './facts.js';
import { hostsByTag, hostsFor } from './route.js';

const schema = loadHostTagSchema();

describe('host tag schema', () => {
  test('the YAML parses and declares the fields GUARDIAN owns', () => {
    expect(schema.writers).toContain('GUARDIAN');
    expect(schema.writers).toContain('CROWN');
    expect(schema.guardianOnlyFields).toEqual(expect.arrayContaining(['health', 'lastHeartbeatAt', 'lastHeartbeatSource', 'lastSanitizeAt', 'sanitizeVerdict', 'goldenImage', 'capacity']));
    expect(schema.health).toEqual(['ready', 'degraded', 'down', 'standby', 'sanitizing', 'onboarding', 'retired']);
    expect(schema.topics['codex-mirror']!.select).toBe('role:codex-mirror | role:hand | role:codex-only-mirror');
    expect(schema.purposeTags.tsc).toBe('role:test-shard');
  });
  test('host-registry.yaml inventory covers every census provider with its deadline and cost cadence', () => {
    const policy = readFileSync(hostRegistryPolicyPath(), 'utf8');
    expect(parseHostTagSchema(policy).reconcile.inventory).toEqual({
      providers: ['aws', 'gcp', 'azure', 'runpod'],
      // SPOT-RETIRE-ONLY-WITHOUT-DEMAND: providers without a census adapter are declared out of scope, with the reason.
      excluded: {
        azure: 'GUARDIAN: census adapter not enabled; restore adapter before admitting supply',
        runpod: 'GUARDIAN: census adapter not enabled; restore adapter before admitting supply',
      },
      cloudOnlyDeadlineMin: 30, // CONTRACT C1 · graphs/policies/host-registry.yaml reconcile.inventory
      costReportEveryH: 24, // graphs/policies/host-registry.yaml reconcile.inventory
    });
  });
  test('inventory policy rejects a non-positive deadline or cadence rather than silently disabling the census', () => {
    for (const field of ['cloud_only_deadline_min', 'cost_report_every_h']) {
      const policy = parse(readFileSync(hostRegistryPolicyPath(), 'utf8'));
      policy.reconcile.inventory[field] = 0;
      expect(() => parseHostTagSchema(stringify(policy))).toThrow(`${field} must be a number > 0`);
    }
  });
  test('inline policies still work and ambiguous or invalid section references fail closed', () => {
    const policy = parse(readFileSync(hostRegistryPolicyPath(), 'utf8'));
    policy.topics = { example: { select: 'role:hand', consumer: 'test', effect: 'fixture' } };
    expect(() => parseHostTagSchema(stringify(policy))).toThrow('conflicting topics_file');
    delete policy.topics_file;
    delete policy.capacity_knobs_file;
    expect(parseHostTagSchema(stringify(policy)).topics.example!.select).toBe('role:hand');
    delete policy.topics;
    policy.topics_file = '../other.yaml';
    expect(() => parseHostTagSchema(stringify(policy))).toThrow('invalid or conflicting topics_file');
    policy.topics_file = 'host-registry-capacity.yaml';
    expect(() => parseHostTagSchema(stringify(policy))).toThrow('host-registry-capacity.yaml.topics must be a mapping');
  });
  test('tags validate against the axes', () => {
    expect(tagError('role:codex-mirror', schema)).toBeNull();
    expect(tagError('cloud:aws', schema)).toBeNull();
    expect(tagError('cloud-name:elanous-x1', schema)).toBeNull();
    expect(tagError('brain:claude', schema)).toBeNull();
    expect(tagError('brain:codex', schema)).toBeNull();
    expect(tagError('brain:grok', schema)).toBeNull();
    expect(tagError('brain:unlisted', schema)).toContain('unknown brain');
    expect(tagError('role:wizard', schema)).toContain('unknown role');
    expect(tagError('colour:red', schema)).toContain('unknown axis');
    expect(tagError('nocolon', schema)).toContain('<axis>:<value>');
  });
  test('legacy roles read as role:<r> and implications apply (role:gate → role:test-shard)', () => {
    expect(effectiveTags(['cloud:gcp'], ['gate'], schema)).toEqual(['cloud:gcp', 'role:gate', 'role:test-shard']);
  });
  test('selectors: AND over terms · OR inside · state:active and health:ready implied', () => {
    const rows = [
      { host: 'a', tags: ['role:codex-mirror', 'cloud:aws'], state: 'active', registryHealth: 'ready' },
      { host: 'b', tags: ['role:codex-mirror', 'cloud:gcp'], state: 'retired', registryHealth: 'retired' },
      { host: 'c', tags: ['role:codex-mirror', 'cloud:gcp'], state: 'active', registryHealth: 'down' },
      { host: 'd', tags: ['role:review', 'cloud:gcp'], state: 'active', registryHealth: 'ready' },
    ];
    expect(selectFrom(rows, 'role:codex-mirror', schema).map(r => r.host)).toEqual(['a']);
    expect(selectFrom(rows, 'tag:role:codex-mirror health:*', schema).map(r => r.host)).toEqual(['a', 'c']);
    expect(selectFrom(rows, 'role:codex-mirror state:retired health:*', schema).map(r => r.host)).toEqual(['b']);
    expect(selectFrom(rows, 'cloud:gcp role:codex-mirror | role:review', schema).map(r => r.host)).toEqual(['d']);
    expect(parseSelector('role:a | role:b cloud:x')).toEqual([['role:a', 'role:b'], ['cloud:x']]);
    expect(matchesSelector(rows[0]!, '', schema)).toBe(true);
    // a mixed OR term never widens the active · ready default (a retired / down host does not leak through a health: branch)
    expect(selectFrom(rows, 'role:codex-mirror | health:down', schema).map(r => r.host)).toEqual(['a']);
    expect(selectFrom(rows, 'role:codex-mirror | state:retired', schema).map(r => r.host)).toEqual(['a']);
  });
});

describe('facts carry tags · state · registry health', () => {
  const facts = (policyHosts: Record<string, unknown>, actors: unknown[] | null = null) => resolveFacts({ actors: actors as never, policy: { hosts: policyHosts } as never, tagSchema: schema, now: new Date('2026-12-05T07:00:00Z') });
  test('a retired host disappears from hosts, purpose routes and tag selectors (kept in retiredHosts)', () => {
    const f = facts({
      vmA: { roles: ['gate', 'test'], paid: true, paidApproved: true, health: 'healthy', tags: ['role:codex-mirror', 'cloud:aws'], state: 'retired' },
      vmB: { roles: ['gate', 'test'], paid: true, paidApproved: true, health: 'healthy', tags: ['role:codex-mirror', 'cloud:aws'] },
    });
    expect(f.hosts.map(h => h.host)).not.toContain('vmA');
    expect(f.retiredHosts!.map(h => h.host)).toContain('vmA');
    expect(hostsByTag('role:codex-mirror', { facts: f, schema })).toEqual(['vmB']);
    expect(hostsFor('tsc', { facts: f, capacity: null })).toContain('vmB');
    expect(hostsFor('tsc', { facts: f, capacity: null })).not.toContain('vmA');
    expect(hostsFor('pregate', { facts: f, capacity: null })).not.toContain('vmA');
  });
  test('registry health from the ledger maps onto the route health (stronger exclusion wins)', () => {
    const actors = [{ id: 'vm:vmC', kind: 'vm', host: 'vmC', declaredState: 'live', state: 'live', reason: null,
      meta: { roles: ['gate'], paid: true, paidApproved: true, health: 'healthy', tags: ['role:codex-mirror'], registryHealth: 'down', lastHeartbeatAt: '2026-12-05T06:59:00Z' } }];
    const f = facts({}, actors);
    const c = f.hosts.find(h => h.host === 'vmC')!;
    expect(c.health).toBe('unhealthy');
    expect(c.registryHealth).toBe('down');
    expect(c.guardian).toEqual({ lastHeartbeatAt: '2026-12-05T06:59:00Z' });
    expect(hostsByTag('role:codex-mirror', { facts: f, schema })).toEqual([]);
  });
  test('a retire on the host: row wins over a stale vm: sibling of the same machine (GUARDIAN-SPOT-TAILNET-JOIN)', () => {
    const vmRow = { id: 'vm:spot-x', kind: 'vm', host: 'spot-x', declaredState: 'live', state: 'live', reason: null,
      meta: { registryState: 'active', registryHealth: 'ready', tags: [] } };
    const hostRow = { id: 'host:spot-x', kind: 'host', host: 'spot-x', declaredState: 'off', state: 'live', reason: 'reconcile: no aws instance',
      meta: { health: 'unhealthy', registryState: 'retired', registryHealth: 'retired', tags: [] } };
    for (const actors of [[vmRow, hostRow], [hostRow, vmRow]]) {
      const f = facts({}, actors);
      expect(f.hosts.map(h => h.host)).not.toContain('spot-x');
      expect(f.retiredHosts!.map(h => h.host)).toContain('spot-x');
    }
    // only a vm: actor (no host: sibling) is still the row (keeps onboarding/ready)
    const f = facts({}, [vmRow]);
    expect(f.hosts.find(h => h.host === 'spot-x')?.registryHealth).toBe('ready');
    const vmOnboard = { id: 'vm:spot-new', kind: 'vm', host: 'spot-new', declaredState: 'live', state: 'live', reason: null,
      meta: { registryState: 'active', tags: [] } };
    const fOnboard = facts({}, [vmOnboard]);
    expect(fOnboard.hosts.find(h => h.host === 'spot-new')?.registryHealth).toBe('unmeasured');
  });
  test('readiness comes from the row actor (host:) over a stale vm: sibling in either order (READINESS-ROW-ACTOR)', () => {
    const vmRow = { id: 'vm:aws-x', kind: 'vm', host: 'aws-x', declaredState: 'live', state: 'live', reason: null,
      meta: { roles: ['gate'], registryState: 'active', tags: [], readiness: { verdict: 'ready', at: '2026-12-20T17:25:32Z', failed: [], kind: 'permanent', reason: 'old' } } };
    const hostRow = { id: 'host:aws-x', kind: 'host', host: 'aws-x', declaredState: 'live', state: 'live', reason: null,
      meta: { health: 'healthy', registryState: 'active', registryHealth: 'ready', registryHealthAt: '2026-12-20T23:27:11Z', tags: [],
        readiness: { verdict: 'ready', at: '2026-12-20T23:46:58Z', failed: [], kind: 'permanent', reason: 'fresh' } } };
    for (const actors of [[vmRow, hostRow], [hostRow, vmRow]]) {
      const h = facts({}, actors).hosts.find(x => x.host === 'aws-x')!;
      expect(h.readiness?.at).toBe('2026-12-20T23:46:58Z');
      expect(h.registryHealthAt).toBe('2026-12-20T23:27:11Z');
    }
    // A VM owns its measurement until a host owner exists. Never admit the new owner on sibling history.
    const bare = { ...hostRow, meta: { ...hostRow.meta, readiness: undefined } };
    expect(facts({}, [vmRow, bare]).hosts.find(x => x.host === bare.host)!.readiness).toBeUndefined();
    expect(facts({}, [vmRow]).hosts.find(x => x.host === vmRow.host)!.readiness?.at).toBe(vmRow.meta.readiness.at);
  });
  test('a guardian spot row keeps its policy tags over its registry row · a person\'s row does not (TEST-RUN-DESK-ZERO-RUN)', () => {
    const reg = (host: string, tags: string[]) => [
      { id: `vm:${host}`, kind: 'vm', host, declaredState: 'live', state: 'live', reason: null, meta: { registryState: 'active', registryHealth: 'onboarding', tags: [] } },
      { id: `host:${host}`, kind: 'host', host, declaredState: 'live', state: 'live', reason: null, meta: { health: 'healthy', registryState: 'active', registryHealth: 'ready', tags } },
    ];
    const spotRow = { roles: ['gate', 'test', 'hand'], paid: true, paidApproved: true, health: 'healthy', tags: ['capability:userns', 'billing:spot'], note: 'guardian-spot spot aws-spot-m7g-2xl-c i-0 · $0.2/h' };
    // 12-15 04:5x: the registry row says `tags: []` after the onboard «set ready» write — the declared capability stays
    const empty = facts({ 'spot-a': spotRow }, reg('spot-a', []));
    expect(empty.hosts.find(h => h.host === 'spot-a')!.tags).toEqual(expect.arrayContaining(['capability:userns', 'billing:spot', 'role:test']));
    expect(hostsByTag('capability:userns', { facts: empty, schema })).toEqual(['spot-a']);
    // 12-13: the registry row carries cloud tags only — union, not replace
    const cloud = facts({ 'spot-b': spotRow }, reg('spot-b', ['cloud:aws']));
    expect(cloud.hosts.find(h => h.host === 'spot-b')!.tags).toEqual(expect.arrayContaining(['capability:userns', 'billing:spot', 'cloud:aws']));
    // a person's policy row: the registry row still wins (no widening of owned hosts)
    const person = facts({ owned: { ...spotRow, tags: ['capability:userns', 'role:release-host'], note: 'OP hand row' } }, reg('owned', ['os:linux']));
    const ownedTags = person.hosts.find(h => h.host === 'owned')!.tags!;
    expect(ownedTags).toContain('os:linux');
    expect(ownedTags).not.toContain('capability:userns');
    expect(ownedTags).not.toContain('role:release-host');
  });
  test('no registry health yet: healthy reads as ready · unknown as unmeasured · an unapproved paid VM is never picked', () => {
    const f = facts({ vmD: { roles: ['review'], health: 'healthy', tags: ['role:codex-mirror'] },
      seedOnly: { roles: ['gate'], tags: ['role:codex-mirror'] },
      unpaid: { roles: ['gate'], health: 'healthy', paid: true, paidApproved: false, tags: ['role:codex-mirror'] } });
    expect(f.hosts.find(h => h.host === 'vmD')!.registryHealth).toBe('ready');
    expect(f.hosts.find(h => h.host === 'seedOnly')!.registryHealth).toBe('unmeasured');
    expect(hostsByTag('role:codex-mirror', { facts: f, schema })).toEqual(['vmD']);
  });
  test('ratchet computes effective tags even when raw tags are present', () => {
    const f = resolveFacts({ ledger: null, actors: [], tagSchema: schema, policy: { hosts: {
      gate: { roles: ['gate'], health: 'healthy' },
      other: { roles: ['test'], health: 'healthy' },
    } } });
    const gate = f.hosts.find(h => h.host === 'gate')!;
    const other = f.hosts.find(h => h.host === 'other')!;
    const rows = [{ ...gate, tags: [] }, { ...gate, host: 'tagged', tags: ['cloud:gcp'] }, { ...other, tags: [] },
      { ...gate, host: 'down', tags: [], registryHealth: 'down' as const },
      { ...gate, host: 'hq', tags: [], hq: true }, { ...gate, host: 'paid', tags: [], paid: true, paidApproved: false }];
    expect(ratchetGateHosts(rows, schema)).toEqual(['gate', 'tagged']);
    expect(ratchetGateHosts([{ ...gate, tags: [], health: 'reserved' }], schema)).toEqual([]);
    expect(ratchetGateHosts(rows, schema, ['paid', 'tagged', 'gate', 'tagged'])).toEqual(['tagged', 'gate']);
  });
  test('ratchet permits only ready gate hosts and preserves explicit placement order', () => {
    const f = resolveFacts({ ledger: null, actors: [], tagSchema: schema, policy: { hosts: {
      first: { roles: ['gate'], health: 'healthy' },
      second: { roles: ['gate'], health: 'healthy' },
      other: { roles: ['test'], health: 'healthy' },
      reserved: { roles: ['gate'], health: 'reserved' },
      authority: { roles: ['gate'], health: 'healthy', hq: true },
    } } });
    expect(ratchetGateHosts(f.hosts, schema)).toEqual(['first', 'second']);
    expect(ratchetGateHosts(f.hosts, schema, ['other', 'second', 'first', 'second'])).toEqual(['second', 'first']);
    expect(ratchetGateHosts(f.hosts, schema, [])).toEqual([]);
  });
});
