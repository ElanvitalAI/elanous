import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { runSimWorldPackInProcess } from '../kernel.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './scene-author-8f4a2879342c59089ffb6dfd-rest-remaining.js';
import { simWorldFailure, type SimWorldScenarioContext } from '../types.js';

const scenario = simWorldScenarios[0]!;

async function delegateScene() {
  const { simWorldScenarios: supervisorScenes } = await import('./ELS-UPDATE-PENDING-NOT-FIRED.js');
  return supervisorScenes[0]!;
}

function context(root: string, events: Array<{ kind: string; data?: unknown }>, counts: unknown[] = []): SimWorldScenarioContext {
  return {
    universeRoot: root,
    recorder: { event: (kind: string, data?: Readonly<Record<string, unknown>>) => {
      if (kind === 'remaining.measured' && data?.wait === 1) counts.push(data);
      else events.push({ kind, data });
    } },
  } as unknown as SimWorldScenarioContext;
}

test('registering the remaining scene does not load its delegated supervisor', () => {
  const sceneUrl = import.meta.resolve('./scene-author-8f4a2879342c59089ffb6dfd-rest-remaining.js');
  const script = `
    import { plugin } from 'bun';
    plugin({ name: 'detect-eager-supervisor', setup(build) {
      build.onLoad({ filter: /ELS-UPDATE-PENDING-NOT-FIRED\\.ts$/ }, () => {
        throw new Error('supervisor loaded during registration');
      });
    }});
    const scene = await import(${JSON.stringify(sceneUrl)});
    if (scene.simWorldScenarios[0].id !== 'SCENE-AUTHOR-8F4A2879342C59089FFB6DFD-REST-REMAINING') throw new Error('wrong scene');
  `;
  const result = Bun.spawnSync([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' });
  expect(result.stderr.toString()).toBe('');
  expect(result.exitCode).toBe(0);
});

test('remaining supervisor scene has the registered identity and preserves its expectation row', async () => {
  expect(scenario.id).toBe('SCENE-AUTHOR-8F4A2879342C59089FFB6DFD-REST-REMAINING');
  expect(scenario.title).toContain('Synthetic pending update events');
  expect(await scenario.run).toBeTypeOf('function');
});

test('remaining supervisor scene refuses a failed delegated result', async () => {
  const delegate = await delegateScene();
  const original = delegate.run;
  delegate.run = async () => simWorldFailure('delegated failure', 'delegated failure');
  const root = mkdtempSync(join(tmpdir(), 'scene-author-60701-'));
  try {
    await expect(scenario.run(context(root, []))).rejects.toThrow('an empty or failed outcome is not measured success');
  } finally {
    delegate.run = original;
    rmSync(root, { recursive: true, force: true });
  }
});

test('remaining supervisor scene runs the real delegated entry point and records all observations', async () => {
  const events: Array<{ kind: string; data?: unknown }> = [];
  const root = mkdtempSync(join(tmpdir(), 'scene-author-60701-'));
  try {
    expect(await scenario.run(context(root, events))).toEqual({ ok: true });
    expect(events.map(event => event.kind)).toEqual([
      'pending.first-tick',
      'pending.wait',
      'pending.completed',
      'pending.failure',
      'remaining.measured',
    ]);
    expect(events.find(event => event.kind === 'remaining.measured')?.data).toEqual({ wait: 'yes', completed: 'no', failureRc: 1 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('remaining supervisor scene also emits the numeric measurement', async () => {
  const counts: unknown[] = [];
  const root = mkdtempSync(join(tmpdir(), 'scene-author-60701-counts-'));
  try {
    expect(await scenario.run(context(root, [], counts))).toEqual({ ok: true });
    expect(counts).toEqual([{ wait: 1, completed: 1, failure: 1 }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('registered pending-update scene retains both measurements on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pending-scene-'));
  try {
    const packRoot = join(process.cwd(), 'src/ux-sim/worlds');
    const id = 'SCENE-AUTHOR-8F4A2879342C59089FFB6DFD-REST-REMAINING';
    const result = await runSimWorldPackInProcess({ world: 'supervisors', seed: 1, engine: 'both', only: id,
      runDir: root, packRoot, expectFile: join(packRoot, 'expect/supervisors/scene-author-8f4a2879342c59089ffb6dfd-rest-remaining.json'), expectBaseFile: null });
    expect(result.rows.map(row => row.verdict)).toEqual(['pass', 'pass']);
    for (const engine of ['legacy', 'graph']) {
      const events = readFileSync(join(root, `${id}@${engine}`, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(event => ['pending.first-tick', 'pending.wait', 'pending.completed', 'pending.failure'].includes(event.kind)).map(event => event.kind)).toEqual([
        'pending.first-tick', 'pending.wait', 'pending.completed', 'pending.failure',
      ]);
      expect(events.filter(event => event.kind === 'remaining.measured').map(event => event.data)).toEqual([
        { wait: 1, completed: 1, failure: 1 },
        { wait: 'yes', completed: 'no', failureRc: 1 },
      ]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
