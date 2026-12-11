// CANVAS-EDIT-DIFF ⊕ CANVAS-IMPORT-DROP (daemon v2 door) — proof in a test-universe daemon (routeRequest in-process,
// state root = a temp config dir), driven through the PWA's own session module (graph-v2-session.ts):
//   open v2 → add a node [적용] → new version hash → history row → roll back → hash restored   (synthetic graphs × seeds)
//   n8n file dropped → daemon import doors → v2 → [적용] (seed) → edit [적용] → history
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { resetUserConfig } from '../../user-config.js';
import { createNexusState } from '../state/state.js';
import { TabRegistry } from '../state/tab-registry.js';
import { createDevProxyRuntimeRef } from './admin-dev-proxy.js';
import { NexusEventBus } from './event-bus.js';
import { routeRequest } from './http-server.js';
import {
  applyV2Draft,
  historyV2,
  importDroppedFile,
  listV2,
  openV2,
  rollbackV2,
  type GraphV2Client,
} from '../../../apps/pwa/src/components/workflows/graph-v2-session.js';

const OWNER = 'owner-token-graphs-v2';
const dirs: string[] = [];
const startCwd = process.cwd();
afterEach(() => {
  process.chdir(startCwd);
  resetUserConfig();
  resetElanousConfigDir();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function daemon() {
  const dir = mkdtempSync(join(tmpdir(), 'graphs-v2-api-'));
  dirs.push(dir);
  setElanousConfigDir(dir);
  resetUserConfig();
  // Operator mode on, as on the HQ daemon (the same fixture as graph-run-route.test.ts) — the door is operator-only.
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ operator: { enabled: true, proxySecretFile: join(dir, 'secret') } }));
  writeFileSync(join(dir, 'secret'), 'graphs-v2-proxy-secret-0123456789', { mode: 0o600 });
  chmodSync(join(dir, 'secret'), 0o600);
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  const opts = { state, registry: new TabRegistry(state), eventBus: new NexusEventBus(), metaApi: { bearerToken: OWNER, noAuth: false } };
  const send = async (method: string, path: string, body?: unknown, token: string | null = OWNER): Promise<Response> => {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await routeRequest(new Request(`http://ops.test${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      opts, {} as never, null, createDevProxyRuntimeRef());
    return res!;
  };
  /** The PWA client surface over the in-process daemon (same paths as apps/pwa/src/nexus/client.ts). */
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await send(method, path, body);
    const json = await res.json() as T;
    if (!res.ok) throw Object.assign(new Error(`nexus ${res.status} on ${path}: ${JSON.stringify(json)}`), { status: res.status, body: json });
    return json;
  };
  const client: GraphV2Client = {
    listGraphsV2: () => call('GET', '/v1/graphs/v2'),
    getGraphV2: (id: string) => call('GET', `/v1/graphs/${id}/v2`),
    getGraphV2History: (id: string) => call('GET', `/v1/graphs/${id}/v2/history`),
    applyGraphV2: (id: string, body: unknown) => call('POST', `/v1/graphs/${id}/v2/apply`, body),
    rollbackGraphV2: (id: string, body: unknown) => call('POST', `/v1/graphs/${id}/v2/rollback`, body),
    importGraphDrop: (file: unknown) => call('POST', '/v1/graphs/import', file),
  };
  return { send, client };
}

/** Ten deterministic shapes: chain length · branch to done · a rework self-loop · per-seed purpose. */
function synthetic(shape: number, seed: number): { id: string; yaml: string; withNode: string } {
  const id = `wv-${shape}-${seed}`;
  const length = 1 + (shape % 5);
  const nodes = Array.from({ length }, (_, i) => `s${i}`);
  const doc = (extra: string[]) => {
    const all = [...nodes, ...extra];
    return stringifyYaml({
      apiVersion: 'elanous.dev/graph/v2',
      graph: { id, version: '1.0.0', layer: 'flow', purpose: `weave scene ${shape}/${seed}` },
      entry: all[0],
      nodes: all.map((node) => ({ id: node, type: 'gate' })),
      edges: all.map((node, i) => ({
        from: node, on: 'outcome',
        map: { ok: all[i + 1] ?? 'done', failed: shape % 2 === 0 ? 'failed' : 'done', ...(shape % 3 === 0 ? { rework: node } : {}) },
      })),
      terminal: ['done', 'failed'],
    });
  };
  return { id, yaml: doc([]), withNode: doc([`added-${seed}`]) };
}

const SHAPES = 10;
const SEEDS = 3;

describe('daemon v2 door — open → add node [적용] → history → roll back', () => {
  test(`${SHAPES} synthetic graphs × ${SEEDS} seeds through the PWA session module`, async () => {
    const { client, send } = daemon();
    let passed = 0;
    for (let shape = 0; shape < SHAPES; shape += 1) {
      for (let seed = 0; seed < SEEDS; seed += 1) {
        const scene = synthetic(shape, seed);
        expect(await openV2(client, scene.id)).toBeNull(); // never stored yet
        // First [적용] of an unstored graph seeds it as the active version.
        const seeded = await applyV2Draft(client, null, scene.yaml, 'open');
        expect(seeded.response).toMatchObject({ ok: true, changed: false, seeded: true });
        const h0 = seeded.response.hash;
        expect((await openV2(client, scene.id))!.hash).toBe(h0);
        // Add a node → one new version ⊕ one history row.
        const added = await applyV2Draft(client, seeded.session, scene.withNode, 'add a node');
        expect(added.response.changed).toBe(true);
        const h1 = added.response.hash;
        expect(h1).not.toBe(h0);
        expect((await openV2(client, scene.id))!.hash).toBe(h1);
        const rows = await historyV2(client, scene.id);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ action: 'apply', fromHash: h0, toHash: h1, why: 'add a node' });
        expect(rows[0]!.what).toContain(`added-${seed}`);
        // Roll back that row → the hash is back, the active text is the base again, a rollback row is appended.
        const restored = await rollbackV2(client, scene.id, { row: rows[0]!.seq });
        expect(restored.hash).toBe(h0);
        expect(parseYaml(restored.baseYaml)).toEqual(parseYaml(scene.yaml));
        expect((await openV2(client, scene.id))!.hash).toBe(h0);
        const after = await historyV2(client, scene.id);
        expect(after.map((row) => row.action)).toEqual(['apply', 'rollback']);
        expect(after[1]).toMatchObject({ fromHash: h1, toHash: h0, undoes: rows[0]!.seq });
        // Reopen from the stored list without a session (the panel's «graph.yaml v2» list) and edit again: the base is the
        // daemon's active version, so the apply lands instead of a 409.
        expect((await listV2(client)).map((graph) => graph.id)).toContain(scene.id);
        const reapplied = await applyV2Draft(client, null, scene.withNode, 'add it again from the list');
        expect(reapplied.response.changed).toBe(true);
        expect(reapplied.response.hash).toBe(h1);
        const back = await rollbackV2(client, scene.id, { toHash: h0 });
        expect(back.hash).toBe(h0);
        // The stale session (still on h1) cannot overwrite: the daemon refuses, nothing moves.
        const stale = await send('POST', `/v1/graphs/${scene.id}/v2/apply`, { baseYaml: scene.withNode, nextYaml: scene.yaml, why: 'stale' });
        expect(stale.status).toBe(409);
        expect((await openV2(client, scene.id))!.hash).toBe(h0);
        passed += 1;
      }
    }
    expect(passed).toBe(SHAPES * SEEDS);
    console.info(`[CANVAS-DAEMON-V2] apply/rollback scenes=${SHAPES * SEEDS} passed=${passed}`);
  }, 120_000); // 출처: 내부 문서 `WORKFLOW-CANVAS` §5 — 30 scenes × (lower ×4 · publish · ledger) measured ~0.3s each on msb1

  test('the door is operator-only and refuses bad requests without moving anything', async () => {
    const { send } = daemon();
    const scene = synthetic(1, 0);
    expect((await send('GET', `/v1/graphs/${scene.id}/v2`, undefined, null)).status).toBe(403);
    expect((await send('POST', `/v1/graphs/${scene.id}/v2/apply`, { baseYaml: scene.yaml, nextYaml: scene.yaml }, 'wrong-token')).status).toBe(403);
    expect((await send('POST', `/v1/graphs/other/v2/apply`, { baseYaml: scene.yaml, nextYaml: scene.yaml })).status).toBe(400);
    const broken = scene.yaml.replace('entry: s0', 'entry: ghost');
    expect((await send('POST', `/v1/graphs/${scene.id}/v2/apply`, { baseYaml: broken, nextYaml: broken })).status).toBe(422);
    expect((await send('POST', `/v1/graphs/${scene.id}/v2/rollback`, { row: 9 })).status).toBe(404);
    expect((await send('GET', `/v1/graphs/${scene.id}/v2`)).status).toBe(404);
  });
});

describe('daemon v2 door — n8n file dropped → import doors → v2 → [적용]', () => {
  /** An n8n export whose Execute Workflow targets an installed unit (graphs/units) ⊕ seed-dependent extras. */
  function n8nExport(seed: number): string {
    const nodes: unknown[] = [{ id: `run-${seed}`, name: 'Run', type: 'n8n-nodes-base.executeWorkflow', typeVersion: 1, position: [0, 0], parameters: { workflowId: 'autopsy' } }];
    if (seed % 3 === 1) nodes.push({ id: `code-${seed}`, type: 'n8n-nodes-base.code', parameters: { jsCode: 'return [];' } });
    if (seed % 3 === 2) nodes.push({ id: `slack-${seed}`, type: 'n8n-nodes-base.slack', parameters: {}, credentials: { slackApi: { id: '1', name: 'team slack' } } });
    return JSON.stringify({ id: `n8n-weave-${seed}`, name: `Dropped ${seed}`, active: false, nodes });
  }

  test(`${SHAPES} dropped exports × ${SEEDS} seeds: v2 graph → seed apply → edit apply → history`, async () => {
    const { client } = daemon();
    // Unit lookup starts at the caller's directory (cwd for the daemon): run from an empty directory, as an installed
    // daemon does, so the lookup reads graphs/units — not the whole checkout the test runner happens to sit in.
    const previousCwd = process.cwd();
    process.chdir(dirs.at(-1)!);
    let passed = 0;
    try {
    for (let shape = 0; shape < SHAPES; shape += 1) {
      for (let seed = 0; seed < SEEDS; seed += 1) {
        const index = shape * SEEDS + seed;
        const text = n8nExport(index);
        const { result, session } = await importDroppedFile(client, { name: `export-${index}.json`, text });
        expect(result.format).toBe('n8n');
        expect(result.graphYaml).not.toBeNull();
        expect(result.badges).toHaveLength(index % 3 === 0 ? 0 : 1);
        expect(JSON.stringify(result)).not.toContain('team slack');
        expect(JSON.stringify(result)).not.toContain('return [];');
        const seeded = await applyV2Draft(client, session, result.graphYaml!, 'import');
        expect(seeded.response).toMatchObject({ ok: true, seeded: true });
        // A semantic edit on the imported graph: a new purpose is metadata; widen the unit budget = a real change.
        const doc = parseYaml(result.graphYaml!) as { nodes: Array<{ budget: { inner_steps: number } }> };
        doc.nodes[0]!.budget.inner_steps += 1;
        const edited = await applyV2Draft(client, seeded.session, stringifyYaml(doc), 'widen budget');
        expect(edited.response.changed).toBe(true);
        expect((await historyV2(client, `n8n-weave-${index}`)).map((row) => row.toHash)).toEqual([edited.response.hash]);
        passed += 1;
      }
    }
    } finally {
      process.chdir(previousCwd);
    }
    expect(passed).toBe(SHAPES * SEEDS);
    console.info(`[CANVAS-DAEMON-V2] import→apply scenes=${SHAPES * SEEDS} passed=${passed}`);
  }, 120_000); // 출처: 내부 문서 `WORKFLOW-CANVAS` §7b — 30 imports with unit resolution and lowering (~1s each under load)
});
