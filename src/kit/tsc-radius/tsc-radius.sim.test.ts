// TSC-RADIUS SIM — edge scenes on a fake fleet (fake clock · per-host ledgers · fake memory) and on the real file ledger in a scratch dir.
// Expectations are independent literals. One `TSC-RADIUS-SIM {json}` line per scene (the raw log reads them).
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireSlot, baseCacheKey, liveEntries, planRadius, readBaseCache, releaseSlot, writeBaseCacheOk, type RadiusInput, type SlotEntry, type SlotKind, type SlotPorts } from './index.js';
import { fileSlotPorts, loadTscRadiusPolicy } from './live.js';

const policy = loadTscRadiusPolicy();
const log = (scene: string, o: unknown): void => console.log(`TSC-RADIUS-SIM ${JSON.stringify({ scene, ...(o as object) })}`);

interface FakeHost { name: string; totalGb: number; outsideGb: number; entries: SlotEntry[]; locked: boolean; dead: Set<number> }
function hostPorts(h: FakeHost, clock: { now: number }): SlotPorts {
  return {
    now: () => clock.now,
    alive: (pid) => !h.dead.has(pid),
    // Memory really used = live holders only (a dead pid or an expired lease whose pid number was reused holds no RAM).
    memory: () => ({ totalGb: h.totalGb, availableGb: h.totalGb - h.outsideGb - liveEntries(h.entries, clock.now, (pid) => !h.dead.has(pid), policy.slots).reduce((s, e) => s + e.gb, 0) }),
    lock: () => (h.locked ? false : (h.locked = true)), unlock: () => { h.locked = false; },
    read: () => [...h.entries], write: (e) => { h.entries = [...e]; },
    sleep: (ms) => { clock.now += ms; }, log: () => {},
  };
}
/** A runner tries hosts in order, each with no wait (try once) — the last host waits the policy's wait_sec. */
function place(kind: SlotKind, pid: number, hosts: FakeHost[], clock: { now: number }): string {
  for (const [i, h] of hosts.entries()) {
    const r = acquireSlot(kind, { pid, owner: `pr-${pid}` }, hostPorts(h, clock), policy.slots, i === hosts.length - 1 ? policy.slots.waitSec : 0);
    if (r.ok) return h.name;
  }
  return 'no-free-slot';
}
const host = (name: string, totalGb: number, outsideGb = 0): FakeHost => ({ name, totalGb, outsideGb, entries: [], locked: false, dead: new Set() });

test('scene 1: 12 PRs arrive at once on 3 hosts — never past RAM, the rest wait then no-free-slot', () => {
  const clock = { now: 0 };
  // gcp4 125 GB with a pregate gate-full (27 GB) already in the ledger · aws1 123 GB · gcp3 125 GB with 70 GB used outside the ledger.
  const gcp4 = host('gcp4', 125); const aws1 = host('aws1', 123); const gcp3 = host('gcp3', 125, 70);
  acquireSlot('gate-full', { pid: 1, owner: 'pregate' }, hostPorts(gcp4, clock), policy.slots, 0);
  const placed = Array.from({ length: 12 }, (_, i) => place('land-full', 100 + i, [gcp4, aws1, gcp3], clock));
  const counts = { gcp4: placed.filter((p) => p === 'gcp4').length, aws1: placed.filter((p) => p === 'aws1').length, gcp3: placed.filter((p) => p === 'gcp3').length };
  log('12-prs-3-hosts', { counts });
  // gcp4: (125−16−27)/9 → 9 · aws1: (123−16)/9 → 3 left after gcp4 took 9 · gcp3 never needed.
  expect(counts).toEqual({ gcp4: 9, aws1: 3, gcp3: 0 });
  expect(gcp4.entries.reduce((s, e) => s + e.gb, 0)).toBe(108);
  // Same 12 as affected-radius runs (6 GB): all fit on gcp4 alone → (125−16−27)/6 → 13 ≥ 12.
  const g = host('gcp4', 125); acquireSlot('gate-full', { pid: 1, owner: 'pregate' }, hostPorts(g, clock), policy.slots, 0);
  const affected = Array.from({ length: 12 }, (_, i) => place('affected', 200 + i, [g], clock));
  expect(affected.every((p) => p === 'gcp4')).toBe(true);
  // The old land graph («slots 6» × 3 launchers) on one 125 GB host: the 13th land-full is refused, never started.
  const one = host('gcp4', 125);
  const old = Array.from({ length: 13 }, (_, i) => place('land-full', 300 + i, [one], clock));
  expect(old.filter((p) => p === 'gcp4').length).toBe(12);
  expect(old[12]).toBe('no-free-slot');
});

const plainInput = (changed: string[], roots: string[]): RadiusInput => ({
  changed, listedSources: 4000, affectedRoots: () => ({ roots: new Set(roots) }), promotions: () => [], ambientChanged: () => [],
});

test('scene 2: docs-only PR → no tsc · scene 3: hub-file PR → whole program', () => {
  const docs = planRadius(plainInput(['docs/conductor/X.md', 'graphs/policies/land-checks-remote.yaml', '.rules/README.md'], []), policy.radius);
  expect(docs).toEqual({ mode: 'skip', reason: 'no-typecheck-relevant-file', changed: 3 });
  const hubRoots = ['src/debug/log.ts', ...Array.from({ length: 2400 }, (_, i) => `src/m${i}.ts`)];
  const hub = planRadius(plainInput(['src/debug/log.ts'], hubRoots), policy.radius);
  log('hub', { mode: hub.mode, reason: hub.reason });
  expect(hub).toEqual({ mode: 'full', reason: 'hub:roots 2401 > 600', changed: 1, roots: 2401 });
});

test('scene 4: base sha changes mid-run → the old key is never read for the new main', () => {
  const plan = { mode: 'full' as const, reason: 'x', changed: 1 };
  const cache = new Map<string, { body: string; ok: string }>();
  const before = baseCacheKey('1111111111111111111111111111111111111111', plan);
  cache.set(before, { body: 'src/a.ts: error TS1: x.', ok: writeBaseCacheOk('src/a.ts: error TS1: x.', 2) });
  const after = baseCacheKey('2222222222222222222222222222222222222222', plan);
  expect(after).toBe('2222222222222222222222222222222222222222-full');
  expect(cache.get(after)).toBeUndefined();
  expect(readBaseCache(cache.get(before)!.body, cache.get(before)!.ok)).toEqual(['src/a.ts: error TS1: x.']);
});

test('scene 5: host dies mid-tsc (holder pid gone) → its slot frees on the next acquire · reused pid freed by lease', () => {
  const clock = { now: 0 };
  const h = host('aws2', 64); // 48 GB → 5 land-full (45)
  for (let pid = 1; pid <= 5; pid++) expect(acquireSlot('land-full', { pid, owner: 'x' }, hostPorts(h, clock), policy.slots, 0).ok).toBe(true);
  expect(acquireSlot('land-full', { pid: 6, owner: 'x' }, hostPorts(h, clock), policy.slots, 0).ok).toBe(false);
  h.dead.add(3);
  const r = acquireSlot('land-full', { pid: 6, owner: 'x' }, hostPorts(h, clock), policy.slots, 0);
  expect(r.ok).toBe(true);
  expect(h.entries.map((e) => e.pid)).toEqual([1, 2, 4, 5, 6]);
  // pid 1 is «alive» (number reused) but its lease (1800 s) ran out.
  clock.now += 1_800_001;
  expect(acquireSlot('land-full', { pid: 7, owner: 'x' }, hostPorts(h, clock), policy.slots, 0).ok).toBe(true);
  expect(h.entries.map((e) => e.pid)).toEqual([7]);
});

test('scene 6: two runners race for the last slot (real file ledger) — exactly one gets it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsc-slot-'));
  try {
    const slots = { ...policy.slots, dir, waitSec: 0 };
    const logs: string[] = [];
    const ports = { ...fileSlotPorts(slots, (l) => logs.push(l)), memory: () => ({ totalGb: 34, availableGb: 34 }) }; // 18 GB → 2 land-full
    expect(acquireSlot('land-full', { pid: process.pid, owner: 'a' }, ports, slots).ok).toBe(true);
    const b = acquireSlot('land-full', { pid: process.pid, owner: 'b' }, ports, slots);
    const c = acquireSlot('land-full', { pid: process.pid, owner: 'c' }, ports, slots);
    expect([b.ok, c.ok]).toEqual([true, false]);
    expect(JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).map((e: SlotEntry) => e.owner)).toEqual(['a', 'b']);
    // A lock held by a live holder blocks the ledger: the runner does not read it and gives up (no double booking).
    writeFileSync(join(dir, 'ledger.lock'), String(process.pid));
    const d = acquireSlot('affected', { pid: process.pid, owner: 'd' }, ports, slots);
    expect(d).toEqual({ ok: false, why: 'no-free-slot: ledger lock busy', waitedMs: d.waitedMs });
    rmSync(join(dir, 'ledger.lock'));
    // A lock whose holder died is NEVER broken automatically: live ports require fenced operator
    // recovery (live.ts «Never break it automatically; an operator must fence admissions before recovery»).
    writeFileSync(join(dir, 'ledger.lock'), '999999999');
    expect(ports.lock()).toBe(false);
    expect(logs.some((l) => l.startsWith('TSC_SLOT broke-stale-lock'))).toBe(false);
    rmSync(join(dir, 'ledger.lock'));
    expect(ports.lock()).toBe(true); ports.unlock();
    // Release frees the slot.
    const entries = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as SlotEntry[];
    releaseSlot(entries[0]!, ports, slots);
    expect(JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).map((e: SlotEntry) => e.owner)).toEqual(['b']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('scene 7: cached base result stale or corrupt → recompute; unreadable ledger → empty (MemAvailable still guards)', () => {
  const body = 'src/a.ts: error TS2322: x.\nsrc/b.ts: error TS7006: y.';
  const ok = writeBaseCacheOk(body, 2);
  expect(readBaseCache(body.slice(0, 20), ok)).toBeNull();
  expect(readBaseCache(body, ok.replace(/sha256=[0-9a-f]{4}/, 'sha256=0000'))).toBeNull();
  const dir = mkdtempSync(join(tmpdir(), 'tsc-slot-'));
  try {
    writeFileSync(join(dir, 'ledger.json'), '{not json');
    const logs: string[] = [];
    const ports = fileSlotPorts({ ...policy.slots, dir }, (l) => logs.push(l));
    expect(ports.read()).toEqual([]);
    expect(logs).toEqual(['TSC_SLOT ledger unreadable — treated as empty (MemAvailable still guards)']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
