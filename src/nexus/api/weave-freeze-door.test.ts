// WEAVE-FREEZE-APPEND (door) — proof in a test-universe daemon (routeRequest in-process · state root = a temp config dir):
// a synthetic run writes ARG append events to the durable run ledger (the producers' spelling: `$default` · `$absent`);
// the door rebuilds the strip and the proposal from that ledger itself; [적용] needs the operator gate and the confirmed
// proposal text; [이번만]/[버리기] go through the same door. 10 synthetic run kinds × 3 seeds ⊕ the CLI door.
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { resetUserConfig } from '../../user-config.js';
import { appendRunLedgerEntries, appendRunLedgerEntry } from '../../self-implement/run-ledger.js';
import { runLedgerDir } from '../../self-implement/run-ledger-paths.js';
import { pinActiveGraph, readCanvasApplyHistory, seedCanvasGraph } from '../../graph-v2/author/apply-history.js';
import { publishGraphVersion } from '../../graph-runner/graph-publish.js';
import { createNexusState } from '../state/state.js';
import { TabRegistry } from '../state/tab-registry.js';
import { createDevProxyRuntimeRef } from './admin-dev-proxy.js';
import { NexusEventBus } from './event-bus.js';
import { routeRequest } from './http-server.js';
import { simCli } from '../../ux-sim/in-process-cli.js';

const OWNER = 'owner-token-weave-freeze';
const dirs: string[] = [];
afterEach(() => {
  resetUserConfig();
  resetElanousConfigDir();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function daemon() {
  const dir = mkdtempSync(join(tmpdir(), 'weave-freeze-door-'));
  dirs.push(dir);
  setElanousConfigDir(dir);
  resetUserConfig();
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ operator: { enabled: true, proxySecretFile: join(dir, 'secret') } }));
  writeFileSync(join(dir, 'secret'), 'weave-freeze-proxy-secret-0123456789', { mode: 0o600 });
  chmodSync(join(dir, 'secret'), 0o600);
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  const opts = { state, registry: new TabRegistry(state), eventBus: new NexusEventBus(), metaApi: { bearerToken: OWNER, noAuth: false } };
  const send = async (method: string, path: string, body?: unknown, token: string | null = OWNER) => {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = (await routeRequest(new Request(`http://ops.test${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      opts, {} as never, null, createDevProxyRuntimeRef()))!;
    return { status: res.status, json: await res.json() as Record<string, any> };
  };
  return { dir, send };
}

/** A canon chain n0 → … → n{k-1} → done with map edges (ok) — the weave a run grows. */
function canon(id: string, k: number): string {
  const nodes = Array.from({ length: k }, (_, i) => `n${i}`);
  return stringifyYaml({
    apiVersion: 'elanous.dev/graph/v2',
    graph: { id, version: '1.0.0', layer: 'flow', purpose: `freeze scene ${id}` },
    entry: 'n0',
    nodes: nodes.map((node) => ({ id: node, type: 'gate' })),
    edges: nodes.map((node, i) => ({ from: node, on: 'outcome', map: { ok: nodes[i + 1] ?? 'done', failed: 'failed' } })),
    terminal: ['done', 'failed'],
  });
}

let ts = 0;
type Ledger = { event: string; data: Record<string, unknown> };
const at = () => new Date(Date.UTC(2026, 11, 12, 2, 0, ts++)).toISOString();
/** ARG insertion of `node` after `after` (map outcome ok) before `before`, as the run ledger records it. */
function insert(node: string, after: string, before: string, eventPrefix = node): Ledger[] {
  const base = { decider: 'loop:keeper@1', reason: `${node} needed` };
  return [
    { event: 'node-added', data: { ...base, node, kind: 'gate', trigger: `${eventPrefix}-add` } },
    { event: 'edge-rerouted', data: { ...base, from: after, outcome: 'ok', was: before, to: node, trigger: `${eventPrefix}-in` } },
    { event: 'edge-rerouted', data: { ...base, from: node, outcome: '$default', was: '$absent', to: before, trigger: `${eventPrefix}-out` } },
  ];
}
function writeRun(runId: string, graphId: string | null, steps: Ledger[], finished = true, dir = runLedgerDir()): void {
  appendRunLedgerEntry({ runId, timestamp: at(), event: 'graph-run-started', data: graphId ? { graphId } : {} }, dir);
  appendRunLedgerEntries(steps.map((step) => ({ runId, timestamp: at(), event: step.event, data: step.data })), dir);
  if (finished) finishRun(runId, dir);
}
function finishRun(runId: string, dir = runLedgerDir()): void {
  appendRunLedgerEntry({ runId, timestamp: at(), event: 'run-status', data: { runStatus: 'done' } }, dir);
}

const KINDS = 10;
const SEEDS = 3;

describe('WEAVE-FREEZE-APPEND door — strip · once · discard · freeze · apply through the daemon', () => {
  test(`${KINDS} synthetic run kinds × ${SEEDS} seeds`, async () => {
    const { send } = daemon();
    let passed = 0;
    for (let kind = 0; kind < KINDS; kind += 1) {
      for (let seed = 0; seed < SEEDS; seed += 1) {
        const id = `weave-${kind}-${seed}`;
        const k = 2 + ((kind + seed) % 3);
        expect(seedCanvasGraph(canon(id, k), { by: 'test', why: 'canon' })).toMatchObject({ ok: true, seeded: true });
        const h0 = pinActiveGraph(id)!.hash;
        const runId = `run-${kind}-${seed}`;
        const path = `/v1/graphs/${id}/v2/freeze/${runId}`;
        const x = `x${seed}`;
        if (kind === 0 || kind === 1 || kind === 2) {
          // 0: one insertion · 1: two insertions · 2: the node-added event delivered twice (same trigger id → one change).
          // (The run-step projection carries `trigger` for node-added only; a reroute's key is its ledger seq.)
          const steps = kind === 1 ? [...insert(x, 'n0', 'n1'), ...insert(`y${seed}`, 'n1', k > 2 ? 'n2' : 'done')]
            : kind === 2 ? [insert(x, 'n0', 'n1')[0]!, ...insert(x, 'n0', 'n1')] : insert(x, 'n0', 'n1');
          writeRun(runId, id, steps);
          const strip = await send('GET', path);
          expect(strip.status).toBe(200);
          expect(strip.json.strip.changes).toHaveLength(kind === 1 ? 6 : 3);
          const proposal = await send('POST', path, { choice: 'freeze' });
          expect(proposal.json.proposal).toMatchObject({ applicable: true, issues: [] });
          expect(pinActiveGraph(id)!.hash).toBe(h0); // a proposal changes nothing
          const applied = await send('POST', path, { choice: 'apply', confirm: proposal.json.proposal.nextYaml, why: 'keep it' });
          expect(applied.status).toBe(200);
          expect(applied.json.why).toContain(`promoted_from: [${runId}]`);
          expect(pinActiveGraph(id)!.hash).toBe(applied.json.hash);
          expect(applied.json.hash).not.toBe(h0);
          const doc = parseYaml(pinActiveGraph(id)!.yaml) as { nodes: Array<{ id: string }> };
          expect(doc.nodes.map((n) => n.id)).toContain(x);
          expect(readCanvasApplyHistory(id).map((row) => row.toHash)).toEqual([applied.json.hash]);
        } else if (kind === 3) {
          // [버리기]: tombstones; the next run's identical change is shown as discarded before. Canon untouched.
          writeRun(runId, id, insert(x, 'n0', 'n1'));
          expect((await send('POST', path, { choice: 'discard' })).json).toMatchObject({ ok: true, choice: 'discard', tombstones: 3 });
          writeRun(`${runId}-again`, id, insert(x, 'n0', 'n1', `${x}-again`));
          const again = await send('GET', `/v1/graphs/${id}/v2/freeze/${runId}-again`);
          expect(again.json.strip.changes.every((c: { discardedBefore: boolean }) => c.discardedBefore)).toBe(true);
          expect(pinActiveGraph(id)!.hash).toBe(h0);
        } else if (kind === 4) {
          // [이번만]: nothing changes.
          writeRun(runId, id, insert(x, 'n0', 'n1'));
          expect((await send('POST', path, { choice: 'once' })).json).toEqual({ ok: true, choice: 'once' });
          expect(pinActiveGraph(id)!.hash).toBe(h0);
          expect(readCanvasApplyHistory(id)).toEqual([]);
        } else if (kind === 5) {
          // A run of another weave, or a ledger that does not say which weave ran, is refused at the door.
          writeRun(runId, `${id}-other`, insert(x, 'n0', 'n1'));
          expect((await send('GET', path)).status).toBe(400);
          writeRun(`${runId}-anon`, null, insert(x, 'n0', 'n1'));
          const anon = await send('POST', `/v1/graphs/${id}/v2/freeze/${runId}-anon`, { choice: 'freeze' });
          expect(anon.status).toBe(400);
          expect(anon.json.error).toBe('run_graph_unknown');
          expect(pinActiveGraph(id)!.hash).toBe(h0);
        } else if (kind === 6) {
          // An unknown run · a run still going: no strip, no apply — until it ends.
          expect((await send('GET', path)).status).toBe(404);
          writeRun(`${runId}-live`, id, insert(x, 'n0', 'n1'), false);
          const livePath = `/v1/graphs/${id}/v2/freeze/${runId}-live`;
          expect((await send('GET', livePath)).status).toBe(409);
          expect((await send('POST', livePath, { choice: 'apply', confirm: 'anything' })).status).toBe(409);
          // A status that is not an ended state (parked · unknown) is still not the end.
          appendRunLedgerEntry({ runId: `${runId}-live`, timestamp: at(), event: 'run-status', data: { runStatus: 'parked' } }, runLedgerDir());
          expect((await send('GET', livePath)).status).toBe(409);
          finishRun(`${runId}-live`);
          const proposal = await send('POST', livePath, { choice: 'freeze' });
          expect(proposal.json.proposal.applicable).toBe(true);
          expect((await send('POST', livePath, { choice: 'apply', confirm: proposal.json.proposal.nextYaml })).status).toBe(200);
        } else if (kind === 7) {
          // One eventId carrying two different changes: the run is partial → proposed but never applicable.
          const steps = insert(x, 'n0', 'n1');
          steps.push({ event: 'node-added', data: { decider: 'loop:keeper@1', reason: 'conflict', node: `z${seed}`, kind: 'gate', trigger: `${x}-add` } });
          writeRun(runId, id, steps);
          const proposal = await send('POST', path, { choice: 'freeze' });
          expect(proposal.json.proposal.applicable).toBe(false);
          expect(proposal.json.proposal.issues[0].check).toBe('freeze-events');
          expect((await send('POST', path, { choice: 'apply', confirm: proposal.json.proposal.nextYaml })).status).toBe(422);
          expect(pinActiveGraph(id)!.hash).toBe(h0);
        } else if (kind === 8) {
          // [적용] without a confirmation, or with a text the door did not fold, is refused; nothing moves.
          writeRun(runId, id, insert(x, 'n0', 'n1'));
          expect((await send('POST', path, { choice: 'apply' })).status).toBe(400);
          const forged = canon(id, k).replace('purpose: freeze scene', 'purpose: forged scene');
          expect((await send('POST', path, { choice: 'apply', confirm: forged })).status).toBe(422);
          expect((await send('POST', path, { choice: 'apply', confirm: 'x' }, null)).status).toBe(403); // no operator token
          expect(pinActiveGraph(id)!.hash).toBe(h0);
        } else {
          // A reroute to a node that does not exist is refused while folding → not applicable.
          writeRun(runId, id, [{ event: 'edge-rerouted', data: { decider: 'loop:keeper@1', reason: 'bad', from: 'n0', outcome: 'ok', was: 'n1', to: 'ghost', trigger: 'bad-1' } }]);
          const strip = await send('GET', path);
          expect(strip.json.strip).toBeNull();
          expect(strip.json.refused.map((r: { reason: string }) => r.reason)).toEqual(['no target ghost']);
          expect(pinActiveGraph(id)!.hash).toBe(h0);
        }
        passed += 1;
      }
    }
    expect(passed).toBe(KINDS * SEEDS);
    console.info(`[WEAVE-FREEZE-DOOR] runs=${KINDS * SEEDS} passed=${passed}`);
  }, 300_000); // 출처: #45408 — 30 runs × (ledger fold · lowering checks · publish) on the remote gate host
});

describe('WEAVE-FREEZE-APPEND door — eln graph freeze (the same door from the terminal)', () => {
  test('strip → freeze proposal (text ⊕ digest) → apply refused without / with a wrong digest → applied with the shown digest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'weave-freeze-cli-'));
    dirs.push(dir);
    setElanousConfigDir(dir);
    resetUserConfig();
    const id = 'weave-cli';
    expect(seedCanvasGraph(canon(id, 3), { by: 'test', why: 'canon' }, { root: dir })).toMatchObject({ ok: true });
    const h0 = pinActiveGraph(id, { root: dir })!.hash;
    writeRun('cli-run', id, insert('xc', 'n0', 'n1'), true, join(dir, 'run-ledger'));
    const run = (args: string[]) => simCli(['graph', 'freeze', id, 'cli-run', ...args, '--json'], { allowPaths: [['graph', 'freeze']], stateRoot: dir });
    const strip = await run([]);
    expect(strip.exitCode).toBe(0);
    expect(JSON.parse(strip.stdout.trim().split('\n').at(-1)!).strip.changes).toHaveLength(3);
    const proposal = JSON.parse((await run(['--choice', 'freeze'])).stdout.trim().split('\n').at(-1)!);
    expect(proposal.proposal.applicable).toBe(true);
    expect(proposal.digest).toMatch(/^[0-9a-f]{16}$/u);
    const refused = await run(['--choice', 'apply']);
    expect(refused.exitCode).toBe(1);
    const wrong = await run(['--choice', 'apply', '--confirm', '0000000000000000']);
    expect(wrong.exitCode).toBe(1);
    expect(pinActiveGraph(id, { root: dir })!.hash).toBe(h0);
    const applied = await run(['--choice', 'apply', '--confirm', proposal.digest, '--by', 'person-at-terminal']);
    expect(applied.exitCode).toBe(0);
    const result = JSON.parse(applied.stdout.trim().split('\n').at(-1)!);
    expect(result).toMatchObject({ ok: true, choice: 'apply' });
    expect(pinActiveGraph(id, { root: dir })!.hash).toBe(result.hash);
    expect(readCanvasApplyHistory(id, { root: dir }).at(-1)).toMatchObject({ by: 'person:person-at-terminal' });
  }, 120_000); // 출처: #45408 — four in-process CLI runs with lowering on the remote gate host
});

describe('WEAVE-FREEZE-APPEND door — a weave published by name', () => {
  test('`eln graph publish` under 1.0.0 → freeze → apply: the base is compared by meaning, not by its version label', async () => {
    const { dir, send } = daemon();
    const id = 'weave-named';
    const file = join(dir, 'weave-named.yaml');
    writeFileSync(file, canon(id, 3));
    expect(publishGraphVersion({ graphFile: file, version: '1.0.0', actor: 'test', reason: 'publish by name' })).toMatchObject({ ok: true });
    expect(pinActiveGraph(id)!.hash).toBe('1.0.0');
    writeRun('named-run', id, insert('xn', 'n1', 'n2'));
    const proposal = await send('POST', `/v1/graphs/${id}/v2/freeze/named-run`, { choice: 'freeze' });
    expect(proposal.json.proposal.applicable).toBe(true);
    const applied = await send('POST', `/v1/graphs/${id}/v2/freeze/named-run`, { choice: 'apply', confirm: proposal.json.proposal.nextYaml });
    expect(applied.status).toBe(200);
    expect(pinActiveGraph(id)!.hash).toBe(applied.json.hash);
    // The row can be rolled back to the named version's content (stored under its hash).
    const row = readCanvasApplyHistory(id).at(-1)!;
    expect((await send('POST', `/v1/graphs/${id}/v2/rollback`, { row: row.seq })).status).toBe(200);
    expect(parseYaml(pinActiveGraph(id)!.yaml)).toEqual(parseYaml(canon(id, 3)));
  }, 120_000); // 출처: #45408 — publish ⊕ lowering ⊕ apply ⊕ rollback on the remote gate host
});
