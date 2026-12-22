// LEASE-PROVIDER-ADAPTER-AZURE sim — the guardian door's vm shape against a fake provider (and the Azure seam against a fake `az`):
// request → active (provider · subscription · RG · vm id · image · NSG written back) → stop → group deleted → 잔재 0 ⊕ cost on the row,
// spot eviction → retry, an OS a provider does not offer is refused by name, a budget over the cap is refused, expiry → the tick
// stops it, a leftover keeps the row open with one card, adopt without a field is refused naming it, the password never leaves eln secret.
// No shadow mode: these scenes, then a live Windows 11 lease through the same door.
import { describe, expect, test } from 'bun:test';
import { writeFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { simCli } from '../ux-sim/in-process-cli.js';
import { monthSpend } from './spend.js';
import { azureVmCloud, type AzRunner } from './vm-lease-azure.js';
import { emptyFakeVmState, fakeVmCloud, type FakeVmState } from './vm-lease-fake.js';
import {
  VM_POLICY_PATH, adoptVm, loadVmLeases, loadVmPolicy, parseVmPolicy, planVm, requestVm, requestVmStop, retryVm, tickVmLeases, vmLine, vmSpendRows, vmTarget,
  type VmLease, type VmOs,
} from './vm-lease.js';

const policy = loadVmPolicy();
const T0 = new Date('2026-12-21T00:00:00.000Z');
const MS_PER_MINUTE = 60_000; // 출처: ms per minute

function world(opts: { state?: FakeVmState } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'vm-lease-'));
  const state = opts.state ?? emptyFakeVmState();
  const cloud = fakeVmCloud(state);
  const vault = new Map<string, string>();
  const cards: Array<{ id: string; left: string[] }> = [];
  let now = T0;
  const deps = {
    cloud, policy, now: () => now, card: (l: VmLease, left: string[]) => cards.push({ id: l.id, left }),
    secrets: { set: (id: string, v: string) => { vault.set(id, v); }, get: (id: string) => vault.get(id), delete: (id: string) => { vault.delete(id); } },
  };
  const ask = (o: { provider?: string; os?: VmOs; ttlMin?: number; budgetUsd?: number | null; regular?: boolean; size?: string } = {}) =>
    requestVm(root, policy, { provider: o.provider ?? 'azure', os: o.os ?? 'windows11', ttlMin: o.ttlMin ?? 120, budgetUsd: o.budgetUsd ?? null, regular: o.regular, size: o.size,
      reason: 'win11 recording', requester: 'OP', subscription: cloud.subscription(), egressIp: cloud.egressIp() }, now);
  return { root, state, cloud, vault, cards, deps, ask, tick: () => tickVmLeases(root, deps), rows: () => loadVmLeases(root), at: (d: Date) => { now = d; } };
}

describe('LEASE-PROVIDER-ADAPTER-AZURE · vm lease door', () => {
  test('Azure quota cause survives the CLI consumed-content traceback into failReason and transition', () => {
    const w = world();
    w.ask();
    const run: AzRunner = (args) => {
      if (args[0] === 'group' && args[1] === 'show') return { status: 1, stdout: '', stderr: 'ResourceGroupNotFound' };
      // 출처: #46146 — 20 repetitions put quota fields past the diagnostic truncation boundary.
      return { status: 1, stdout: '', stderr: `ERROR: (QuotaExceeded) Operation could not be completed. ${'Detailed Azure service explanation. '.repeat(20)}\nCurrent Limit: 4\nCurrent Usage: 4\nAdditional Required: 4\nTraceback (most recent call last):\n  File "cli.py", line 42\n    raise RuntimeError()\nRuntimeError: The content for this response was already consumed` };
    };
    const moved = tickVmLeases(w.root, { ...w.deps, cloud: azureVmCloud(run, () => null) })!;
    const reason = w.rows()[0]!.failReason!;
    expect(reason).toContain('QuotaExceeded');
    expect(reason).toContain('Current Limit: 4');
    expect(reason).toContain('Current Usage: 4');
    expect(reason).toContain('Additional Required: 4');
    expect(moved[0]!.error).toBe(reason);
    expect(readFileSync(join(w.root, 'receipts.jsonl'), 'utf8')).toContain('QuotaExceeded');
  });
  test('single-line Azure quota diagnostics retain limit numbers after a long explanation', () => {
    const w = world();
    w.ask();
    const run: AzRunner = (args) => args[0] === 'group' && args[1] === 'show'
      ? { status: 1, stdout: '', stderr: 'ResourceGroupNotFound' }
      // 출처: #46146 — 20 repetitions put quota fields past the diagnostic truncation boundary.
      : { status: 1, stdout: '', stderr: `ERROR: (QuotaExceeded) ${'Azure explanation. '.repeat(20)}Current Limit: 12, Current Usage: 10, Additional Required: 4\nTraceback (most recent call last):\nRuntimeError: content already consumed` };
    const moved = tickVmLeases(w.root, { ...w.deps, cloud: azureVmCloud(run, () => null) })!;
    const reason = w.rows()[0]!.failReason!;
    for (const detail of ['QuotaExceeded', 'Current Limit: 12', 'Current Usage: 10', 'Additional Required: 4']) expect(reason).toContain(detail);
    expect(moved[0]!.error).toBe(reason);
    expect(readFileSync(join(w.root, 'receipts.jsonl'), 'utf8')).toContain('Current Limit: 12');
  });
  test('spot quota failure retries only to policy cap, retains reasons and never falls back to regular', () => {
    const w = world();
    w.ask();
    const lease = w.rows()[0]!;
    const creates: string[][] = [];
    const run: AzRunner = (args) => {
      if (args[0] === 'group' && args[1] === 'show') return { status: 0, stdout: JSON.stringify({ id: 'group-id', tags: { owner: 'guardian-lease', lease: lease.id } }), stderr: '' };
      if (args[0] === 'vm' && args[1] === 'show') return { status: 1, stdout: '', stderr: 'ResourceNotFound' };
      if (args[0] === 'vm' && args[1] === 'create') {
        creates.push([...args]);
        return { status: 1, stdout: '', stderr: 'ERROR: (QuotaExceeded) Current Limit: 0, Additional Required: 4\nRuntimeError: content already consumed' };
      }
      throw new Error(`unexpected az command: ${args.slice(0, 2).join(' ')}`);
    };
    const deps = { ...w.deps, cloud: azureVmCloud(run, () => null) };
    for (let attempt = 1; attempt <= policy.caps.maxAttempts; attempt++) {
      const moved = tickVmLeases(w.root, deps)!;
      expect(w.rows()[0]).toMatchObject({ state: 'failed', priority: 'spot', attempts: attempt });
      expect(w.rows()[0]!.failReason).toContain('Current Limit: 0');
      expect(w.rows()[0]!.failReason).toContain('Additional Required: 4');
      expect(moved[0]!.error).toBe(w.rows()[0]!.failReason);
    }
    expect(tickVmLeases(w.root, deps)).toEqual([]);
    expect(creates).toHaveLength(policy.caps.maxAttempts);
    for (const args of creates) {
      expect(args[args.indexOf('--priority') + 1]).toBe('Spot');
      expect(args[args.indexOf('--eviction-policy') + 1]).toBe('Delete');
    }
    const failures = readFileSync(join(w.root, 'receipts.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((row) => row.event === 'failed');
    expect(failures).toHaveLength(policy.caps.maxAttempts);
    expect(failures.every((row) => row.reason.includes('QuotaExceeded') && row.reason.includes('Additional Required: 4'))).toBe(true);
  });
  test('lowPriorityCores quota with consumed traceback selects policy D2 spot and records the decision before retry', () => {
    const w = world();
    w.ask();
    const lease = w.rows()[0]!;
    const creates: string[][] = [];
    const run: AzRunner = (args) => {
      if (args[0] === 'group' && args[1] === 'show') return { status: 0, stdout: JSON.stringify({ id: 'group-id', tags: { owner: 'guardian-lease', lease: lease.id } }), stderr: '' };
      if (args[0] === 'vm' && args[1] === 'show') return { status: 1, stdout: '', stderr: 'ResourceNotFound' };
      if (args[0] === 'vm' && args[1] === 'create') {
        creates.push([...args]);
        return { status: 1, stdout: 'ERROR: (QuotaExceeded) Quota exceeded for lowPriorityCores. Current Limit: 3, Current Usage: 0, Additional Required: 4', stderr: 'Traceback (most recent call last):\nRuntimeError: The content for this response was already consumed' };
      }
      throw new Error(`unexpected az command: ${args.slice(0, 2).join(' ')}`);
    };
    const deps = { ...w.deps, cloud: azureVmCloud(run, () => null) };
    tickVmLeases(w.root, deps);
    const row = w.rows()[0]!;
    expect(row).toMatchObject({ state: 'failed', size: 'Standard_D2s_v5', priority: 'spot', ratePerHourUsd: 0.038808,
      quotaFallbacks: [{ from: 'Standard_D4s_v5', to: 'Standard_D2s_v5', reason: expect.stringContaining('Current Limit: 3') }] });
    for (const detail of ['QuotaExceeded', 'Current Limit: 3', 'Additional Required: 4']) expect(row.failReason).toContain(detail);
    const receipts = readFileSync(join(w.root, 'receipts.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(receipts.filter((r) => r.event === 'quota-fallback')).toEqual([expect.objectContaining({ id: lease.id, fromSize: 'Standard_D4s_v5', toSize: 'Standard_D2s_v5', priority: 'spot', reason: expect.stringContaining('QuotaExceeded') })]);
    const failed = receipts.find((r) => r.event === 'failed');
    for (const detail of ['QuotaExceeded', 'Current Limit: 3', 'Additional Required: 4']) expect(failed.reason).toContain(detail);
    expect(receipts.findIndex((r) => r.event === 'quota-fallback')).toBeLessThan(receipts.findIndex((r) => r.event === 'failed'));
    tickVmLeases(w.root, deps);
    expect(creates.map((a) => [a[a.indexOf('--size') + 1], a[a.indexOf('--priority') + 1]])).toEqual([['Standard_D4s_v5', 'Spot'], ['Standard_D2s_v5', 'Spot']]);
    expect(w.rows()[0]!.location).toBe('koreacentral');
    expect(w.rows()[0]!.quotaFallbacks).toHaveLength(1);
  });

  test.each(['no policy', 'regular', 'evicted', 'vm exists', 'unknown power'] as const)('quota fallback is forbidden for %s', (scenario) => {
    const w = world();
    w.ask({ regular: scenario === 'regular' });
    if (scenario === 'evicted') { w.tick(); w.cloud.evict(w.rows()[0]!.resourceGroup); }
    const lease = w.rows()[0]!;
    const testPolicy = structuredClone(policy);
    // RegExp must remain a RegExp; structuredClone retains it.
    if (scenario === 'no policy') (testPolicy.providers.azure as { spot: { quotaFallbackSizes: Record<string, string> } }).spot.quotaFallbackSizes = {};
    let createFailed = false;
    const creates: string[][] = [];
    const run: AzRunner = (args) => {
      if (args[0] === 'group' && args[1] === 'show') return { status: 0, stdout: JSON.stringify({ id: 'group-id', tags: { owner: 'guardian-lease', lease: lease.id } }), stderr: '' };
      if (args[0] === 'vm' && args[1] === 'show') {
        if (createFailed && scenario === 'unknown power') return { status: 1, stdout: '', stderr: 'authorization failed' };
        if (createFailed && scenario === 'vm exists') return { status: 0, stdout: JSON.stringify({ powerState: 'VM running' }), stderr: '' };
        return { status: 1, stdout: '', stderr: 'ResourceNotFound' };
      }
      if (args[0] === 'vm' && args[1] === 'create') {
        createFailed = true; creates.push([...args]);
        return { status: 1, stdout: '', stderr: 'ERROR: (QuotaExceeded) lowPriorityCores Current Limit: 3, Current Usage: 0, Additional Required: 4\nRuntimeError: content already consumed' };
      }
      throw new Error(`unexpected az command: ${args.slice(0, 2).join(' ')}`);
    };
    tickVmLeases(w.root, { ...w.deps, policy: testPolicy, cloud: azureVmCloud(run, () => null) });
    // An eviction is detected first; the following tick attempts its recreation.
    if (scenario === 'evicted' && creates.length === 0) tickVmLeases(w.root, { ...w.deps, policy: testPolicy, cloud: azureVmCloud(run, () => null) });
    expect(creates).toHaveLength(1);
    expect(w.rows()[0]).toMatchObject({ size: 'Standard_D4s_v5', priority: scenario === 'regular' ? 'regular' : 'spot', state: 'failed' });
    expect(w.rows()[0]!.quotaFallbacks ?? []).toEqual([]);
    const receipts = readFileSync(join(w.root, 'receipts.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(receipts.some((r) => r.event === 'quota-fallback')).toBe(false);
  });

  test('policy: the real YAML loads · Windows images ⊕ nested-virt sizes · admin sources never wider than /8', () => {
    expect(policy.providers.azure).toMatchObject({ adapter: 'azure-cli', location: 'koreacentral', spot: { default: true, evictionPolicy: 'Delete' } });
    expect(Object.keys((policy.providers.azure as { images: object }).images).sort()).toEqual(['linux', 'windows-server', 'windows11']);
    const raw = parseYaml(readFileSync(VM_POLICY_PATH, 'utf8'));
    raw.providers.azure.admin_sources = ['0.0.0.0/0'];
    expect(() => parseVmPolicy(raw)).toThrow(/no wider than \/8/);
  });

  test('C1 · request → active: the row holds provider · subscription · RG · vm id · image · NSG · IP; tags; the password only in the vault', () => {
    const w = world();
    const r = w.ask();
    expect(r.ok).toBe(true);
    expect(w.tick()!.map((m) => m.to)).toEqual(['active']);
    const [l] = w.rows();
    expect(l).toMatchObject({ state: 'active', provider: 'azure', subscription: 'sub-sim-0000', os: 'windows11', size: 'Standard_D4s_v5', priority: 'spot',
      image: 'MicrosoftWindowsDesktop:windows-11:win11-25h2-pro:latest', evictionPolicy: 'Delete', adminPorts: [3389] });
    expect(l!.resourceGroup).toBe(`rg-eln-lease-${l!.id.toLowerCase()}`);
    expect(l!.resources).toMatchObject({ vm: expect.any(String), vmId: expect.stringContaining('/virtualMachines/'), nsg: expect.stringMatching(/-nsg$/), ip: expect.any(String), rules: ['eln-admin'] });
    expect(l!.adminSources).toEqual(['100.64.0.0/10', '198.51.100.7/32']);
    expect(w.state.rules[l!.resourceGroup]).toEqual(['100.64.0.0/10', '198.51.100.7/32']);
    expect(w.state.groups[l!.resourceGroup]).toMatchObject({ owner: 'guardian-lease', lease: l!.id, requester: 'OP' });
    expect(Date.parse(l!.expiresAt!) - Date.parse(l!.startedAt!)).toBe(120 * MS_PER_MINUTE);
    const pw = w.vault.get(l!.adminSecret)!;
    expect(pw.length).toBe(24); // 출처: res-vm-providers.yaml admin.password_length
    expect(readFileSync(join(w.root, 'vm-leases.json'), 'utf8')).not.toContain(pw);
    expect(readFileSync(join(w.root, 'receipts.jsonl'), 'utf8')).not.toContain(pw);
    expect(vmLine(l!, T0)).toMatch(/vm azure:.*windows11 Standard_D4s_v5 spot .* admin 3389 ← 2 src/);
  });

  test('C2 · stop → the group is deleted → 잔재 0 → stopped with hours · cost · the vault entry removed', () => {
    const w = world();
    w.ask(); w.tick();
    const id = w.rows()[0]!.id;
    w.at(new Date(T0.getTime() + 90 * MS_PER_MINUTE));
    expect(requestVmStop(w.root, id, new Date(T0.getTime() + 90 * MS_PER_MINUTE))?.stopReason).toBe('requester');
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']);
    const [l] = w.rows();
    expect(l).toMatchObject({ state: 'stopped', hours: 1.5, costUsd: 0.12, stopReason: 'requester' }); // 출처: 1.5 h × $0.077616 (D4s_v5 windows spot)
    expect(Object.keys(w.state.groups)).toEqual([]);
    expect(w.vault.size).toBe(0);
    expect(monthSpend(vmSpendRows(w.rows()) as never, new Date(T0.getTime() + 120 * MS_PER_MINUTE), null).estUsd).toBeGreaterThan(0);
    expect(readFileSync(join(w.root, 'receipts.jsonl'), 'utf8')).toMatch(/"event":"stopped".*"remnants":0/);
  });

  test('spot eviction (Delete) → evicted → retried on the same tick → a fresh VM · deallocated → started again', () => {
    const w = world();
    w.ask(); w.tick();
    const l0 = w.rows()[0]!;
    w.cloud.evict(l0.resourceGroup);
    expect(w.tick()!.map((m) => m.to)).toEqual(['active']);
    expect(w.rows()[0]).toMatchObject({ state: 'active', evictions: 1 });
    expect(w.state.resources[l0.resourceGroup]!.filter((r) => r === l0.resources.vm)).toHaveLength(1);
    expect(readFileSync(join(w.root, 'receipts.jsonl'), 'utf8')).toContain('"event":"evicted"');
    w.cloud.evict(l0.resourceGroup, 'deallocate');
    w.tick();
    expect(w.state.power[l0.resourceGroup]).toBe('running');
    expect(w.rows()[0]!.evictions).toBe(2);
  });

  test('evicted past caps.max_attempts waits; `retry` gives a fresh budget and brings it back', () => {
    const w = world();
    w.ask(); w.tick();
    const g = w.rows()[0]!.resourceGroup;
    for (let i = 0; i < policy.caps.maxAttempts; i++) { w.cloud.evict(g); w.tick(); }
    w.cloud.evict(g);
    expect(w.tick()![0]).toMatchObject({ to: 'evicted', error: expect.stringContaining('over caps.max_attempts') });
    expect(w.tick()).toEqual([]);
    expect(retryVm(w.root, w.rows()[0]!.id, T0)?.state).toBe('requested');
    expect(w.tick()!.map((m) => m.to)).toEqual(['active']);
  });

  test('OS a provider does not offer → refused by name · linux on aws/gcp → the capacity planner · Windows on a non-nested size refused', () => {
    const w = world();
    for (const p of ['aws', 'gcp']) {
      expect(w.ask({ provider: p, os: 'windows11' })).toMatchObject({ ok: false, code: 'os-unsupported', message: expect.stringContaining('use --provider azure') });
      expect(w.ask({ provider: p, os: 'linux' })).toMatchObject({ ok: false, code: 'capacity' });
    }
    expect(w.ask({ provider: 'oracle' })).toMatchObject({ ok: false, code: 'provider-unknown' });
    const raw = parseYaml(readFileSync(VM_POLICY_PATH, 'utf8'));
    raw.providers.azure.sizes.Standard_B2s = { linux: { regular: 0.05, spot: 0.01 }, windows: { regular: 0.07, spot: 0.02 } };
    const pol = parseVmPolicy(raw);
    const base = { provider: 'azure', ttlMin: 60, reason: 'x', requester: 'OP' };
    expect(planVm(pol, { ...base, os: 'windows11', size: 'Standard_B2s' })).toMatchObject({ ok: false, code: 'size-unsupported' });
    expect(planVm(pol, { ...base, os: 'linux', size: 'Standard_B2s' })).toMatchObject({ ok: true, image: 'Canonical:ubuntu-24_04-lts:server:latest' });
    expect(planVm(pol, { ...base, os: 'windows-server', size: 'Standard_Q9' })).toMatchObject({ ok: false, code: 'size-unsupported' });
    expect(w.rows()).toEqual([]);
  });

  test('budget: estimate over --budget or caps.budget_usd_per_lease → needs-ceo · nothing written', () => {
    const w = world();
    expect(w.ask({ ttlMin: 1440, budgetUsd: 1 })).toMatchObject({ ok: false, code: 'needs-ceo' }); // 출처: 24 h × $0.0776 = $1.86 > $1
    expect(w.ask({ ttlMin: 1440, regular: true, budgetUsd: 5 })).toMatchObject({ ok: false, code: 'needs-ceo' });
    expect(w.ask({ ttlMin: 1441 })).toMatchObject({ ok: false, code: 'invalid' });
    expect(w.rows()).toEqual([]);
    expect(w.ask({ ttlMin: 60, budgetUsd: 1 }).ok).toBe(true);
  });

  test('expiry: an active row past expiresAt is stopped by the tick (no person) → 잔재 0', () => {
    const w = world();
    w.ask({ ttlMin: 60 }); w.tick();
    w.at(new Date(T0.getTime() + 59 * MS_PER_MINUTE));
    expect(w.tick()).toEqual([]);
    w.at(new Date(T0.getTime() + 61 * MS_PER_MINUTE));
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']);
    expect(w.rows()[0]).toMatchObject({ state: 'stopped', stopReason: 'expired' });
    expect(Object.keys(w.state.groups)).toEqual([]);
  });

  test('E2 · a leftover after the group delete → row not released · one GUARDIAN card · released once the provider is empty', () => {
    const w = world();
    w.ask(); w.tick();
    const l = w.rows()[0]!;
    w.state.leak.push(`${l.resources.vm}_OsDisk`);
    requestVmStop(w.root, l.id, T0);
    expect(w.tick()![0]).toMatchObject({ to: 'stopping', step: 'verify', error: expect.stringContaining('_OsDisk') });
    w.tick();
    expect(w.cards).toEqual([{ id: l.id, left: [`${l.resources.vm}_OsDisk`] }]);
    expect(w.rows()[0]!.state).toBe('stopping');
    w.state.leak = [];
    w.tick();
    expect(w.rows()[0]!.state).toBe('stopped');
    expect(w.cards).toHaveLength(1);
  });

  test('a failed step resumes on the next tick without a second VM', () => {
    const w = world();
    w.state.failOnce.push('vm');
    w.ask();
    expect(w.tick()![0]).toMatchObject({ to: 'failed', step: 'vm' });
    expect(w.tick()!.map((m) => m.to)).toEqual(['active']);
    expect(w.state.passwordLengths).toHaveLength(1);
  });

  test('caps.max_live refuses the next request', () => {
    const w = world();
    for (let i = 0; i < policy.caps.maxLive; i++) { w.at(new Date(T0.getTime() + i * MS_PER_MINUTE)); expect(w.ask().ok).toBe(true); }
    expect(w.ask()).toMatchObject({ ok: false, code: 'cap' });
  });

  test('C3/E1 · adopt without provider / subscription / RG / vm / os / size → refused naming the field · a full adopt is stopped like any lease', () => {
    const w = world();
    const full = { provider: 'azure', subscription: 'sub-sim-0000', resourceGroup: 'rg-hand-made', vm: 'winhand', os: 'windows11', size: 'Standard_D4s_v5',
      startedAt: T0.toISOString(), endsAt: new Date(T0.getTime() + 60 * MS_PER_MINUTE).toISOString(), reason: 'hand made', requester: 'OP' };
    for (const [k, flag] of [['provider', '--provider'], ['subscription', '--subscription'], ['resourceGroup', '--resource-group'], ['vm', '--vm'], ['os', '--os'], ['size', '--size']] as const) {
      expect(() => adoptVm(w.root, policy, { ...full, [k]: undefined }, T0)).toThrow(`${flag} is required`);
    }
    expect(() => adoptVm(w.root, policy, { ...full, provider: 'aws' }, T0)).toThrow(/no create\/delete adapter/);
    const l = adoptVm(w.root, policy, full, T0);
    expect(l).toMatchObject({ state: 'active', adopted: true, resourceGroup: 'rg-hand-made' });
    w.state.groups['rg-hand-made'] = {}; w.state.resources['rg-hand-made'] = ['winhand'];
    w.at(new Date(T0.getTime() + 61 * MS_PER_MINUTE));
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']);
    expect(w.state.groups['rg-hand-made']).toBeUndefined();
  });

  test('review fixes: a stop out of attempts is re-armed by stop/retry · a VM made but never active still expires · an adopted VM that vanished is closed, not re-made', () => {
    const w = world();
    w.ask(); w.tick();
    const l = w.rows()[0]!;
    w.state.leak.push(l.resources.vm!);
    requestVmStop(w.root, l.id, T0);
    for (let i = 0; i < policy.caps.maxAttempts + 1; i++) w.tick();
    expect(w.rows()[0]).toMatchObject({ state: 'stopping', attempts: policy.caps.maxAttempts });
    expect(w.tick()).toEqual([]);
    w.state.leak = [];
    expect(retryVm(w.root, l.id, T0)?.attempts).toBe(0);
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']);

    const v = world();
    for (let i = 0; i < policy.caps.maxAttempts; i++) v.state.failOnce.push('access');
    v.ask({ ttlMin: 60 });
    for (let i = 0; i < policy.caps.maxAttempts; i++) v.tick();
    expect(v.rows()[0]).toMatchObject({ state: 'failed', attempts: policy.caps.maxAttempts, expiresAt: new Date(T0.getTime() + 60 * MS_PER_MINUTE).toISOString() });
    expect(v.cards).toHaveLength(1);
    v.at(new Date(T0.getTime() + 61 * MS_PER_MINUTE));
    expect(v.tick()!.map((m) => m.to)).toEqual(['stopped']);
    expect(Object.keys(v.state.groups)).toEqual([]);

    const a = world();
    a.state.groups['rg-hand'] = {}; a.state.resources['rg-hand'] = [];
    adoptVm(a.root, policy, { provider: 'azure', subscription: 'sub-sim-0000', resourceGroup: 'rg-hand', vm: 'gone', os: 'windows11', size: 'Standard_D4s_v5',
      startedAt: T0.toISOString(), endsAt: new Date(T0.getTime() + 60 * MS_PER_MINUTE).toISOString(), reason: 'hand', requester: 'OP' }, T0);
    a.tick(); a.tick();
    expect(a.rows()[0]).toMatchObject({ state: 'stopped', stopReason: 'vanished (absent)' });
    expect(a.state.passwordLengths).toEqual([]);
  });

  test('review fixes: an IPv6 egress is skipped (IPv4 NSG rule) · a NaN budget is refused', () => {
    const base = { provider: 'azure', os: 'windows11' as VmOs, ttlMin: 60, reason: 'x', requester: 'OP' };
    expect(planVm(policy, { ...base, egressIp: '2001:db8::1' })).toMatchObject({ ok: true, sources: ['100.64.0.0/10'] });
    expect(planVm(policy, { ...base, budgetUsd: Number.NaN })).toMatchObject({ ok: false, code: 'invalid' });
  });

  test('review: a stop written during the walk up makes nothing more (re-read before each provider call) · the budget compares the unrounded estimate', () => {
    const w = world();
    w.ask();
    const id = w.rows()[0]!.id;
    const ensureGroup = w.cloud.ensureGroup.bind(w.cloud);
    w.cloud.ensureGroup = (t) => { const g = ensureGroup(t); requestVmStop(w.root, id, T0); return g; }; // another process stops mid-walk
    expect(w.tick()![0]).toMatchObject({ to: 'stopping', step: 'vm' });
    expect(w.state.passwordLengths).toEqual([]);
    expect(w.tick()!.map((m) => m.to)).toEqual(['stopped']);
    expect(Object.keys(w.state.groups)).toEqual([]);
    const base = { provider: 'azure', os: 'linux' as VmOs, size: 'Standard_D2s_v5', reason: 'x', requester: 'OP', budgetUsd: 0 };
    expect(planVm(policy, { ...base, ttlMin: 10 })).toMatchObject({ ok: false, code: 'needs-ceo' }); // 출처: #45149 review — $0.0036 rounds to $0.00 but is > $0
  });

  test('Azure seam (fake az): password via @file not argv · spot ⊕ license ⊕ tags · admin rule = the row sources · an untagged group is never deleted', () => {
    const calls: string[][] = [];
    const groups = new Map<string, Record<string, string>>();
    let vm: Record<string, unknown> | null = null;
    const ok = (o: unknown) => ({ status: 0, stdout: JSON.stringify(o), stderr: '' });
    const nf = { status: 3, stdout: '', stderr: 'ERROR: (ResourceGroupNotFound) Resource group could not be found.' };
    const run: AzRunner = (a) => {
      const args = [...a]; calls.push(args);
      const v = (f: string) => args[args.indexOf(f) + 1]!;
      const tags = () => Object.fromEntries(args.slice(args.indexOf('--tags') + 1).filter((x) => x.includes('=')).map((x) => x.split('=') as [string, string]));
      const k = args.slice(0, 2).join(' ');
      if (k === 'account show') return { status: 0, stdout: 'sub-az\n', stderr: '' };
      if (k === 'group show') return groups.has(v('-n')) ? ok({ id: `/g/${v('-n')}`, tags: groups.get(v('-n')) }) : nf;
      if (k === 'group create') { groups.set(v('-n'), tags()); return ok(null); }
      if (k === 'group delete') { groups.delete(v('-n')); return ok(null); }
      if (k === 'group exists') return { status: 0, stdout: groups.has(v('-n')) ? 'true' : 'false', stderr: '' };
      if (k === 'resource list') return ok([]);
      if (k === 'vm show') return vm ? ok(vm) : { status: 3, stdout: '', stderr: '(ResourceNotFound)' };
      if (k === 'vm create') {
        const pwArg = v('--admin-password');
        expect(pwArg.startsWith('@')).toBe(true);
        expect(readFileSync(pwArg.slice(1), 'utf8')).toBe('Secret-Pw-Not-Real-123!');
        vm = { id: '/vm/id', powerState: 'VM running', publicIps: '20.0.0.9', tags: tags(), networkProfile: { networkInterfaces: [{ id: '/nic/x' }] }, storageProfile: { osDisk: { name: 'd1' } } };
        return ok(null);
      }
      if (k === 'network nsg') {
        if (args[3] === 'list') return ok([{ name: 'eln-admin', access: 'Allow', direction: 'Inbound', sourceAddressPrefixes: ['100.64.0.0/10'] }]);
        return ok(null);
      }
      return { status: 1, stdout: '', stderr: `unexpected ${args.join(' ')}` };
    };
    const az = azureVmCloud(run, () => '198.51.100.9');
    const root = mkdtempSync(join(tmpdir(), 'vm-az-'));
    const r = requestVm(root, policy, { provider: 'azure', os: 'windows11', ttlMin: 60, reason: 'x', requester: 'OP', subscription: az.subscription(), egressIp: az.egressIp() }, T0);
    if (!r.ok) throw new Error(r.message);
    const t = vmTarget(r.lease, policy);
    az.ensureGroup(t);
    const made = az.ensureVm(t, () => 'Secret-Pw-Not-Real-123!');
    expect(made).toMatchObject({ vm: t.vmName, vmId: '/vm/id', ip: '20.0.0.9', nsg: `${t.vmName}-nsg`, nic: 'x', disk: 'd1' });
    expect(az.ensureAdminAccess(t, made.nsg!)).toEqual(['eln-admin']);
    const flat = calls.map((c) => c.join(' '));
    expect(flat.some((x) => x.includes('Secret-Pw-Not-Real'))).toBe(false);
    const create = flat.find((x) => x.startsWith('vm create'))!;
    for (const want of ['--priority Spot', '--eviction-policy Delete', '--license-type Windows_Client', '--nsg-rule NONE', '--subscription sub-az', 'owner=guardian-lease', `lease=${r.lease.id}`, '--nic-delete-option Delete']) {
      expect(create).toContain(want);
    }
    expect(flat.find((x) => x.startsWith('network nsg rule create'))).toContain('--source-address-prefixes 100.64.0.0/10 198.51.100.9/32 --destination-port-ranges 3389');
    expect(az.power(t)).toBe('running');
    az.deleteGroup(t);
    expect(az.leftovers(t)).toEqual([]);
    groups.set(r.lease.resourceGroup, { owner: 'someone-else' });
    expect(() => az.deleteGroup(t)).toThrow(/not tagged as this lease/);
    // an adopted (hand-made, untagged) group is deleted by name — the adopt carried provider · subscription · RG
    const adopted = vmTarget({ ...r.lease, adopted: true }, policy);
    az.deleteGroup(adopted);
    expect(groups.has(r.lease.resourceGroup)).toBe(false);
    groups.set(r.lease.resourceGroup, { owner: 'someone-else' });
    expect(az.leftovers(t)).toEqual([`group ${r.lease.resourceGroup} (empty)`]);
  });

  test('CLI (test universe · fake provider · isolated --config-dir): request --provider azure --os windows11 → list → stop → 잔재 0 · aws windows refused', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vm-cli-'));
    const allowPaths = [['res', 'lease', 'request'], ['res', 'lease', 'list'], ['res', 'lease', 'stop']];
    const actuator = join(root, 'spot-fake'); writeFileSync(actuator, `#!/bin/sh
printf '%s\\n' '{"usd":null}'
`, { mode: 0o700 });
    const env = { ELANOUS_VM_CLOUD_FAKE: join(root, 'cloud.json'), ELANOUS_SPOT_ACTUATOR: actuator, ELANOUS_TRACK: 'OP' };
    const run = (...a: string[]) => simCli(['--config-dir', root, 'res', 'lease', ...a, '--root', join(root, 'res')],
      { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths, env, timeoutMs: 60_000 }); // 출처: CLI boot ≤ 60 s on a loaded host
    const req = await run('request', '--provider', 'azure', '--os', 'windows11', '--ttl', '2h', '--reason', 'win11 recording', '--json');
    expect(req.exitCode).toBe(0);
    expect(JSON.parse(req.stdout.trim())).toMatchObject({ busy: false, moved: [{ to: 'active' }], leases: [{ provider: 'azure', os: 'windows11', state: 'active' }] });
    const aws = await run('request', '--provider', 'aws', '--os', 'windows11', '--reason', 'x', '--json');
    expect(aws.exitCode).toBe(2);
    const awsLinux = await run('request', '--provider', 'aws', '--os', 'linux', '--ram', '16G', '--reason', 'x', '--json');
    expect(JSON.parse(awsLinux.stdout.trim())).toMatchObject({ outcome: 'none', why: 'No suitable supply' });
    expect(JSON.parse(aws.stdout.trim())).toMatchObject({ ok: false, code: 'os-unsupported' });
    const plain = await run('request', '--os', 'windows-server', '--ram', '16G', '--reason', 'x', '--json');
    expect(JSON.parse(plain.stdout.trim())).toMatchObject({ ok: false, code: 'os-unsupported' });
    expect((await run('list')).stdout).toMatch(/vm azure:.*active · windows11 Standard_D4s_v5 spot/);
    const id = (JSON.parse(readFileSync(join(root, 'res', 'vm-leases.json'), 'utf8')) as VmLease[])[0]!.id;
    expect((await run('stop', id)).stdout).toContain('→ stopped');
    expect((await run('list', '--all')).stdout).toMatch(/stopped · windows11/);
    const cloud = JSON.parse(readFileSync(join(root, 'cloud.json'), 'utf8')) as FakeVmState;
    expect(Object.keys(cloud.groups)).toEqual([]);
  }, 360_000); // 출처: seven CLI boots on a loaded host
});
