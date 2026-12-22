import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import { bodyManifest, bodyPickKpi, loadBodyPickPolicy, type BodyCapability, type BodyNeeds, type BodyPickRow } from '../../../worker/body-picker.js';
import type { SimWorldScenario } from '../types.js';

export const cases = ['verify', 'heavy', 'windows', 'landed', 'host-loss', 'timeout-promotion', 'missing-facts'] as const;
export async function bodyPickerScene(root: string, scene: typeof cases[number]) {
  const now = 1000;
  const picks: BodyPickRow[] = [];
  const starts: string[] = [];
  const capability = (os: string, levels: number[]): BodyCapability => ({
    verbs: ['verify', 'make'], levels, maxRuntimeMs: 60_000, idleTimeoutMs: null,
    checkpoint: true, resume: true, relay: true, brains: ['test-brain'], paths: ['src'],
    hosts: [{ host: `test-${os}`, os, spot: false, available: true, brains: ['test-brain'], tools: ['read'], expiresAt: 2000 }],
  });
  let sub = capability('linux', [1]);
  if (scene === 'landed') sub = { ...sub, verbs: ['verify'] };
  if (scene === 'host-loss') sub = { ...sub, hosts: sub.hosts.map(h => ({ ...h, available: false })) };
  const driver = (id: string, caps: () => BodyCapability): FleetDriver => ({
    id, ...(scene === 'missing-facts' ? {} : { capabilities: caps }),
    async spawn(input) { starts.push(`${id}:${input.params?.model}:${input.params?.host}`); return { ref: id, registryId: `test-${id}`, adopt: false }; },
    async collect() { return {}; }, async stop() { return 'stopped'; },
  });
  const modules = [driver('subagent', () => sub), driver('child-harness', () => capability('win32', [2]))];
  const store = new WorkerRegistryStore(join(root, `${scene}.sqlite`), () => new Date(now));
  try {
    const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: modules, now: () => new Date(now),
      bodyPicks: { read: () => picks, append: row => { picks.push(row); } } });
    const needs: BodyNeeds = { verbs: [scene === 'heavy' || scene === 'landed' ? 'make' : 'verify'], tools: ['read'], paths: ['src/a.ts'],
      risk: 'low', expectedMs: 100, ...(scene === 'heavy' ? { heavy: true, relay: true } : {}),
      ...(scene === 'windows' ? { os: 'win32' } : {}), ...(scene === 'timeout-promotion' ? { failedLevel: 1 } : {}) };
    const before = bodyManifest(loadWorkerFleetPolicy(), modules).find(r => r.body === 'subagent')!.capability?.verbs ?? [];
    // Synthetic capability landing at the body module: the coordinator and picker do not change.
    if (scene === 'landed') sub = { ...sub, verbs: [...sub.verbs, 'make'] };
    const result = await fleet.spawn({ target: 'auto', owner: 'test-elan', goal: 'verify fixture', needs });
    return { ok: result.ok, body: result.ok ? result.driver : null, level: picks[0]?.level ?? null,
      relay: picks[0]?.relay ?? null, starts: starts.length, newlyVisible: scene === 'landed' ? !before.includes('make') && picks[0]?.body === 'subagent' : null,
      capsuleShare: bodyPickKpi(picks, now, loadBodyPickPolicy()).capsuleShare };
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(scene => ({
  id: `GOAL-ELAN-BODY-PICKER-CAPSULE-CAPABILITY-PROOF-${scene}`, title: `Body picker: ${scene}`,
  async run(ctx) {
    const observed = await bodyPickerScene(ctx.universeRoot, scene);
    ctx.recorder.event('body.pick', { scene, observed });
    const expected = (await import('../../worlds/expect/supervisors/GOAL-ELAN-BODY-PICKER-CAPSULE-CAPABILITY-PROOF.json')).default;
    const row = expected.entries[`supervisors/GOAL-ELAN-BODY-PICKER-CAPSULE-CAPABILITY-PROOF-${scene}`];
    return JSON.stringify(observed) === JSON.stringify(row.observed) ? { ok: true }
      : { ok: false, reason: `body pick mismatch: ${scene}`, diff: JSON.stringify({ expected: row.observed, observed }) };
  },
}));
