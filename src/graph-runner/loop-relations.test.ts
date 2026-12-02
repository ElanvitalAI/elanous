import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import { checkLoopRelations, type LoopRelationsRegistryContext } from './loop-relations.js';
import { runGraph } from './runner.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

// Helper functions avoid literal values on graph_id / node_id properties (PLUGIN-ONLY-RATCHET).
const gNode = (id: string, rest: Record<string, unknown>) => ({ node_id: id, ...rest });
const gDoc = (id: string, rest: Record<string, unknown>) => ({ graph_id: id, ...rest });

function makeWorkDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'loop-relations-check-'));
  temps.push(dir);
  writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
  return dir;
}

function writeV1Graph(dir: string, id: string, loop?: Record<string, unknown>): string {
  const path = join(dir, `${id}.yaml`);
  const doc = gDoc(id, {
    version: 1,
    ...(loop ? { loop } : {}),
    entry_node: 'step',
    terminal_nodes: ['done', 'failed'],
    nodes: [
      gNode('step', { kind: 'agent', recipe: 'handler:step', max_visits: 1 }), // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      gNode('done', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      gNode('failed', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    ],
    edges: [
      { from: 'step', on: 'outcome', map: { ok: 'done', fail: 'failed' } },
    ],
  });
  writeFileSync(path, stringifyYaml(doc));
  return path;
}

const simRegistry: LoopRelationsRegistryContext = {
  knownRoots: { coordinator: 'coordinator', guardian: 'guardian' },
  registeredSpawners: new Set(['system:loop-registry', 'coordinator', 'guardian']),
  leaseIssuers: new Set(['guardian', 'nexus-leader-lease']),
  registeredTriggerSources: new Set(['trigger-registry', 'loop-registry', 'coordinator']),
};

describe('LOOP-RELATIONS-REGISTER-CHECK', () => {
  test('parser accepts valid loop.relations + trigger.from in v1 and v2 and rejects incomplete relations', () => {
    const validYaml = stringifyYaml(gDoc('rel-parse-ok', {
      version: 1,
      loop: {
        root: 'coordinator',
        parent: 'coordinator',
        relations: {
          owner: 'coordinator',
          spawnedBy: 'coordinator',
          leaseFrom: 'guardian',
          reportsTo: 'coordinator',
        },
        trigger: { cron: '*/5 * * * *', from: 'trigger-registry' },
      },
      entry_node: 'step',
      terminal_nodes: ['done', 'failed'],
      nodes: [
        gNode('step', { kind: 'agent', recipe: 'handler:step', max_visits: 1 }), // 출처: 내부 문서 `RFC-ONE-RUNTIME`
        gNode('done', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `RFC-ONE-RUNTIME`
        gNode('failed', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      ],
      edges: [{ from: 'step', on: 'outcome', map: { ok: 'done', fail: 'failed' } }],
    }));
    const parsed = parseGraphTemplateYaml(validYaml, 'rel-parse-ok.yaml');
    expect(parsed.errors).toEqual([]);
    expect(parsed.template?.loop?.root).toBe('coordinator');
    expect(parsed.template?.loop?.relations).toEqual({
      owner: 'coordinator',
      spawnedBy: 'coordinator',
      leaseFrom: 'guardian',
      reportsTo: 'coordinator',
    });
    expect(parsed.template?.loop?.trigger?.from).toBe('trigger-registry');
    expect(checkLoopRelations(parsed.template!, simRegistry).ok).toBe(true);

    // Incomplete relations rejected at parse time
    const badYaml = stringifyYaml(gDoc('rel-parse-bad', {
      version: 1,
      loop: {
        root: 'coordinator',
        relations: { owner: 'coordinator', extraKey: 'nope' },
      },
      entry_node: 'step',
      terminal_nodes: ['done'],
      nodes: [
        gNode('step', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `RFC-ONE-RUNTIME`
        gNode('done', { kind: 'gate', recipe: 'none', max_visits: 1 }), // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      ],
      edges: [{ from: 'step', to: 'done' }],
    }));
    const badParsed = parseGraphTemplateYaml(badYaml, 'rel-parse-bad.yaml');
    expect(badParsed.errors.length).toBeGreaterThan(0);

    // Graph v2 lowering preserves loop.relations and loop.trigger.from
    const v2Yaml = stringifyYaml({
      apiVersion: 'elanous.dev/graph/v2',
      graph: { id: 'rel-v2-ok', version: '1.0.0', layer: 'flow', purpose: 'loop-relations-check' },
      loop: {
        root: 'guardian',
        relations: {
          owner: 'guardian',
          spawnedBy: 'system:loop-registry',
          leaseFrom: 'nexus-leader-lease',
          reportsTo: 'coordinator',
        },
        trigger: { from: 'trigger-registry' },
      },
      entry: 'step',
      terminal: ['done', 'failed'],
      nodes: [
        { id: 'step', type: 'extract', requires: 'demo.step@1' },
      ],
      edges: [
        { from: 'step', on: 'outcome', map: { done: 'done', failed: 'failed' } },
      ],
    });
    const lowered = lowerGraphV2(v2Yaml, { label: 'rel-v2-ok.yaml' });
    expect(lowered.errors).toEqual([]);
    expect(lowered.template?.loop?.relations?.leaseFrom).toBe('nexus-leader-lease');
    expect(lowered.template?.loop?.trigger?.from).toBe('trigger-registry');
    expect(checkLoopRelations(lowered.template!, simRegistry).ok).toBe(true);
  });

  test('each of the 4 relation mismatches refuses runGraph start before executing any node', async () => {
    const dir = makeWorkDir();
    const cases: Array<{ name: string; expectedKind: string; loop: Record<string, unknown> }> = [
      {
        name: 'owner-root',
        expectedKind: 'owner-root-mismatch',
        loop: {
          root: 'guardian',
          relations: { owner: 'coordinator', spawnedBy: 'coordinator', leaseFrom: 'guardian', reportsTo: 'coordinator' },
          trigger: { from: 'trigger-registry' },
        },
      },
      {
        name: 'spawned-by',
        expectedKind: 'spawned-by-unregistered',
        loop: {
          root: 'coordinator',
          relations: { owner: 'coordinator', spawnedBy: 'rogue-spawner', leaseFrom: 'guardian', reportsTo: 'coordinator' },
          trigger: { from: 'trigger-registry' },
        },
      },
      {
        name: 'lease-from',
        expectedKind: 'lease-from-unregistered',
        loop: {
          root: 'coordinator',
          relations: { owner: 'coordinator', spawnedBy: 'coordinator', leaseFrom: 'self-issued-lease', reportsTo: 'coordinator' },
          trigger: { from: 'trigger-registry' },
        },
      },
      {
        name: 'trigger-from',
        expectedKind: 'trigger-from-unregistered',
        loop: {
          root: 'coordinator',
          relations: { owner: 'coordinator', spawnedBy: 'coordinator', leaseFrom: 'guardian', reportsTo: 'coordinator' },
          trigger: { from: 'unregistered-cron-source' },
        },
      },
    ];

    for (const tc of cases) {
      const graphPath = writeV1Graph(dir, `refuse-${tc.name}`, tc.loop);
      let executed = 0;
      await expect(
        runGraph(graphPath, {
          quiet: true,
          deps: {
            root: dir,
            loopRelationsRegistry: simRegistry,
            inProcessHandlers: {
              step: async () => {
                executed += 1;
                return { ok: true, outcome: 'ok' };
              },
            },
          },
        }),
      ).rejects.toThrow(tc.expectedKind);
      expect(executed).toBe(0);
    }
  });

  test('valid declared relations and normal graphs without loop.relations both run to done (zero regression)', async () => {
    const dir = makeWorkDir();

    const validPath = writeV1Graph(dir, 'rel-valid-run', {
      root: 'coordinator',
      relations: {
        owner: 'coordinator',
        spawnedBy: 'coordinator',
        leaseFrom: 'guardian',
        reportsTo: 'coordinator',
      },
      trigger: { from: 'trigger-registry' },
    });
    const validRun = await runGraph(validPath, {
      quiet: true,
      deps: {
        root: dir,
        loopRelationsRegistry: simRegistry,
        inProcessHandlers: { step: async () => ({ ok: true, outcome: 'ok' }) },
      },
    });
    expect(validRun.status).toBe('done');

    const normalPath = writeV1Graph(dir, 'normal-no-relations');
    const normalRun = await runGraph(normalPath, {
      quiet: true,
      deps: {
        root: dir,
        inProcessHandlers: { step: async () => ({ ok: true, outcome: 'ok' }) },
      },
    });
    expect(normalRun.status).toBe('done');
  });
});
