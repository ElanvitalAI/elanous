// AGY-ACP-DSP-WORKER (WORKER-UNIFY §19-8 ②) — an ACP-brained worker is spawnable through the fleet and its brain is on the
// ONE registry row: params.model → the runtime's {model} slot (hand tab) or the child env (child harness · ELANOUS_LLM_MODEL
// — CHILD-HARNESS-ELN-MODEL-ARGV) ⊕ capabilities.model → profile.ts classifies it. Expected values are literals (rule 11),
// never built from the product's constants.
import { afterEach, expect, test } from 'bun:test';
import { spawn as spawnProcess } from 'node:child_process';
import { join, normalize } from 'node:path';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { createChildHarnessFleetDriver } from './fleet-child-harness.js';
import { createHandFleetDriver, type HandElsRequest } from './fleet-hand.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from './fleet.js';
import { loadWorkerProfilePolicy, registryProfile } from './profile.js';

const stores: WorkerRegistryStore[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });
const NOW = new Date('2026-12-03T12:00:00.000Z');
function memStore(): WorkerRegistryStore {
  const s = new WorkerRegistryStore(':memory:', () => NOW);
  stores.push(s);
  return s;
}

function fakeEls(log: HandElsRequest[], pane = 'p7') {
  return createHandFleetDriver(async (request) => {
    log.push(request);
    return { exitCode: 0, message: request.op === 'new' ? JSON.stringify({ pane }) : 'ok' };
  });
}

const caps = (store: WorkerRegistryStore, id: string): Record<string, unknown> =>
  JSON.parse(store.getWorker(id)?.capabilitiesJson ?? '{}') as Record<string, unknown>;

test('the repo policy carries the brain runtimes and the two refusal lines', () => {
  const p = loadWorkerFleetPolicy();
  expect(p.drivers.hand!.runtimes['eln-model']).toEqual(['eln', '--provider', 'auto', '--model', '{model}']);
  // CHILD-HARNESS-ELN-MODEL-ARGV: no root-only flags — the brain rides the child env, so the runtime is the plain eln argv
  expect(p.drivers['child-harness']!.runtimes['eln-model']).toEqual(['eln', 'agent', '--json', '{goal}']);
  expect(p.drivers['child-harness']!.modelEnvRuntimes).toEqual(['eln-model']);
});

for (const [model, family] of [['claude:claude-sonnet-5-5', 'acp:claude'], ['agy:gemini-3.5-pro', 'acp:agy']] as const) {
  test(`hand tab on ${model}: argv carries --model, the row carries the brain, the profile reads family ${family}`, async () => {
    const store = memStore();
    const els: HandElsRequest[] = [];
    const policy = { ...loadWorkerFleetPolicy(), brief: { verifyHow: 'custom model verify' } };
    const fleet = createWorkerFleet({ store, policy, drivers: [fakeEls(els)] });
    const s = await fleet.spawn({ target: 'hand', owner: 'DSP', cellId: 'C-ACP', goal: 'do it',
      params: { ws: 'w1', cwd: '/tmp', runtime: 'eln-model', model } });
    expect(s).toEqual({ ok: true, workerId: 'worker-p7', driver: 'hand', selection: null });
    const queued = els.find((r) => r.op === 'do');
    expect(queued && 'text' in queued && queued.text).toContain('custom model verify');
    const opened = els.find((r) => r.op === 'new');
    expect(opened && 'command' in opened ? opened.command : null).toEqual(['eln', '--provider', 'auto', '--model', model]);
    expect(caps(store, 'worker-p7').model).toBe(model);
    const row = store.getWorker('worker-p7')!;
    const profile = registryProfile(row, loadWorkerProfilePolicy(), NOW.getTime());
    expect(profile.brain?.family).toBe(family);
    expect(profile.brain?.model).toBe(model);
    expect(profile.brain?.billing).toBe('subscription');
  });
}

test('child harness on claude: the brain rides the child env (ELANOUS_LLM_MODEL); the argv is the plain eln argv; the capsule row carries the brain', async () => {
  const store = memStore();
  const started: { argv: string[]; env: Record<string, string> }[] = [];
  const driver = createChildHarnessFleetDriver({
    git: (_cwd, args) => (args[0] === 'rev-parse' ? 'abc123\n' : ''),
    start: (argv, _cwd, env) => { started.push({ argv: [...argv], env: { ...env } }); return spawnProcess('true', [], { stdio: ['ignore', 'pipe', 'pipe'] }); },
    rssBytes: () => null,
  });
  const fleet = createWorkerFleet({ store, drivers: [driver] });
  const s = await fleet.spawn({ target: 'child-harness', owner: 'DSP', goal: 'fix it', params: { repo: '/repo', runtime: 'eln-model', model: 'claude:claude-sonnet-5-5' } });
  expect(s.ok).toBe(true);
  // ELAN-WORKDIR-CONTRACT: `eln` = the parent's own entry (bun + this tree's bin/elanous.mjs + --config-dir <test universe>)
  expect(started.length).toBe(1);
  expect(started[0]!.argv.slice(1, 4)).toEqual([join(import.meta.dir, '..', '..', 'bin', 'elanous.mjs'), '--config-dir', normalize(process.env.ELANOUS_STATE_DIR!)]);
  // CHILD-HARNESS-ELN-MODEL-ARGV: the argv tail is the plain eln runtime — no --provider/--model; the brain rides the env
  expect(started[0]!.argv.slice(4, -1)).toEqual(['agent', '--json']);
  expect(started[0]!.argv.at(-1)).toBe(`fix it\n\n<!-- verify_how -->\n${loadWorkerFleetPolicy().brief!.verifyHow}\n<!-- /verify_how -->`);
  expect(started[0]!.env.ELANOUS_LLM_MODEL).toBe('claude:claude-sonnet-5-5');
  expect(s.ok && caps(store, s.workerId).model).toBe('claude:claude-sonnet-5-5');
});

test('child harness eln-model with no params.model is refused (model_env is a named-brain runtime)', async () => {
  const store = memStore();
  const started: string[][] = [];
  const driver = createChildHarnessFleetDriver({
    git: (_cwd, args) => (args[0] === 'rev-parse' ? 'abc123\n' : ''),
    start: (argv) => { started.push([...argv]); return spawnProcess('true', [], { stdio: ['ignore', 'pipe', 'pipe'] }); },
    rssBytes: () => null,
  });
  const fleet = createWorkerFleet({ store, drivers: [driver] });
  const s = await fleet.spawn({ target: 'child-harness', owner: 'DSP', goal: 'fix it', params: { repo: '/repo', runtime: 'eln-model' } });
  expect(s).toEqual({ ok: false, refused: 'child-harness runtime eln-model runs on a named brain — give params.model (e.g. claude:… · agy:… · gpt-…)', selection: null });
  expect(started).toEqual([]);
});

test('a bad model id is refused before anything opens', async () => {
  const store = memStore();
  const els: HandElsRequest[] = [];
  const fleet = createWorkerFleet({ store, drivers: [fakeEls(els)] });
  const s = await fleet.spawn({ target: 'hand', owner: 'DSP', params: { ws: 'w1', cwd: '/tmp', runtime: 'eln-model', model: 'x y\nrm' } });
  expect(s).toEqual({ ok: false, refused: 'params.model "x y\\nrm" is not a model id (letters · digits · . _ : / @ [ ] - · no spaces · ≤128) — spawn refused', selection: null });
  const n = await fleet.spawn({ target: 'hand', owner: 'DSP', params: { ws: 'w1', cwd: '/tmp', model: 42 } });
  expect(n).toEqual({ ok: false, refused: 'params.model "number" is not a model id (letters · digits · . _ : / @ [ ] - · no spaces · ≤128) — spawn refused', selection: null });
  expect(els).toEqual([]);
  expect(store.getWorker('worker-p7')).toBeUndefined();
});

test('a runtime that runs on a named brain without params.model is refused', async () => {
  const store = memStore();
  const els: HandElsRequest[] = [];
  const fleet = createWorkerFleet({ store, drivers: [fakeEls(els)] });
  const s = await fleet.spawn({ target: 'hand', owner: 'DSP', params: { ws: 'w1', cwd: '/tmp', runtime: 'eln-model' } });
  expect(s).toEqual({ ok: false, refused: 'hand runtime eln-model runs on a named brain — give params.model (e.g. claude:… · agy:… · gpt-…)', selection: null });
  expect(els).toEqual([]);
});

test('no model: the row carries no brain (unchanged); an adopted els row is never rewritten', async () => {
  const store = memStore();
  const fleet = createWorkerFleet({ store, drivers: [fakeEls([], 'p1')] });
  const plain = await fleet.spawn({ target: 'hand', owner: 'DSP', params: { ws: 'w1', cwd: '/tmp' } });
  expect(plain.ok).toBe(true);
  expect('model' in caps(store, 'worker-p1')).toBe(false);

  const store2 = memStore();
  store2.registerWorker({ id: 'worker-p2', kind: 'pane-agent', owner: 'els', paneId: 'p2', capabilities: { source: 'els' } });
  const fleet2 = createWorkerFleet({ store: store2, drivers: [fakeEls([], 'p2')] });
  const adopted = await fleet2.spawn({ target: 'hand', owner: 'DSP', params: { ws: 'w1', cwd: '/tmp', runtime: 'eln-model', model: 'claude:claude-sonnet-5-5' } });
  expect(adopted.ok).toBe(true);
  expect(caps(store2, 'worker-p2')).toEqual({ source: 'els' });
  expect(store2.getWorker('worker-p2')?.owner).toBe('els');
});
