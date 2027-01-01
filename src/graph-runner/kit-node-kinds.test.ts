// KIT-AS-NODE-KIND (0.4.2 P1 · owner OP):
// Test-universe E4 proof: one `runGraph` v2 graph runs 6 kit node kinds (trigger-lock · host-pick ·
// reap · mail-route · secret-lease · receipt/gate.run) strictly in-process with ZERO shell calls,
// and records durable receipts into the isolated test-universe receipt ledger.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILTIN_KIT_KINDS, getNodeKind, hasNodeKind } from '../graph-kinds/registry.js';
import { readReceiptRows } from '../kit/receipt/index.js';
import { resolveFacts } from '../kit/resource-facts/index.js';
import { INSTALLED_KITS } from '../loop-agent/v3/node-kinds.js';
import { BUILTIN_KIT_NODE_NAMES, executeKitNode } from './kit-node-kinds.js';
import { KIT_NODE_HANDLERS } from './kit-nodes/registry.js';
import { runGraph } from './runner.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function fakeJwt(expSec: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ exp: expSec })).toString('base64url');
  return `${header}.${payload}.sig`;
}

describe('KIT-AS-NODE-KIND', () => {
  test('registers receipt, host-pick, reap, mail-route, trigger-lock, secret-lease in graph-kinds and INSTALLED_KITS', () => {
    for (const item of BUILTIN_KIT_KINDS) {
      expect(INSTALLED_KITS).toContain(item.kit);
      expect(hasNodeKind('harness', item.kind)).toBe(true);
      expect(hasNodeKind('workflow', item.kind)).toBe(true);
      expect(getNodeKind('harness', item.kind)?.run).toEqual({ kit: { name: item.kit } });
    }
    for (const name of ['receipt', 'host-pick', 'reap', 'mail-route', 'trigger-lock', 'secret-lease']) {
      expect(INSTALLED_KITS).toContain(name);
    }
  });

  test('one runGraph YAML graph executes 6 kit node kinds without any shell call and records receipt', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kit-node-kind-sim-'));
    dirs.push(root);
    const lockHome = join(root, 'locks');
    const authHome = join(root, 'auth-home');
    const stateRoot = join(root, 'state');
    const receiptLedger = join(root, 'receipts', 'gate-runs.jsonl');
    mkdirSync(lockHome, { recursive: true });
    mkdirSync(authHome, { recursive: true });
    mkdirSync(stateRoot, { recursive: true });

    const expSec = Math.floor(Date.now() / 1000) + 72 * 3600;
    writeFileSync(join(authHome, 'auth.json'), JSON.stringify({
      last_refresh: new Date().toISOString(),
      tokens: {
        access_token: fakeJwt(expSec),
        refresh_token: 'sim-refresh-token-do-not-expose',
      },
    }));

    const facts = resolveFacts({
      actors: [
        {
          id: 'host:sim-worker-a',
          kind: 'host',
          host: 'sim-worker-a',
          declaredState: 'active',
          state: 'active',
          reason: null,
          meta: { roles: ['gate', 'test'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 8 },
        },
        {
          id: 'host:sim-worker-b',
          kind: 'host',
          host: 'sim-worker-b',
          declaredState: 'active',
          state: 'active',
          reason: null,
          meta: { roles: ['gate', 'test'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 2, ncpu: 8 },
        },
      ],
      policy: null,
    });

    const graphPath = join(root, 'kit-pipeline.yaml');
    writeFileSync(graphPath, [
      'apiVersion: elanous.dev/graph/v2',
      'graph: { id: kit-nodes-e4-sim, version: 1.0.0, layer: flow, purpose: execute kit nodes without shell }',
      'entry: lock_step',
      'nodes:',
      '  - id: lock_step',
      '    type: kit:trigger-lock',
      '    with: { home: "$input.lockHome", release: true }',
      '  - id: pick_step',
      '    type: kit:host-pick',
      '    with: { purpose: "pregate", facts: "$input.facts", probeMap: "$input.probeMap", leaseFull: [] }',
      '  - id: reap_step',
      '    type: kit:reap',
      '    with: { host: "$pick_step.result.host", stateRoot: "$input.stateRoot", procs: "$input.procs", dryRun: true }',
      '  - id: route_step',
      '    type: kit:mail-route',
      '    with: { cause: "slot-isolation", seat: "WORKER-1", defaultTo: "OP", cell: "KIT-AS-NODE-KIND" }',
      '  - id: lease_step',
      '    type: kit:secret-lease',
      '    with: { host: "$pick_step.result.host", consumer: "graph-sim", purpose: "pregate", authHome: "$input.authHome" }',
      '  - id: receipt_step',
      '    type: kit:receipt',
      '    with:',
      '      action: "gate.run"',
      '      ledgerPath: "$input.receiptLedger"',
      '      pr: 49901',
      '      head: "$input.head"',
      '      host: "$pick_step.result.host"',
      '      status: "PASS"',
      '      details:',
      '        lockAcquired: "$lock_step.result.acquired"',
      '        reapCandidates: "$reap_step.result.candidateCount"',
      '        routedTo: "$route_step.result.to"',
      '        leaseAllowed: "$lease_step.result.lease.allowed"',
      'edges:',
      '  - { from: lock_step, on: outcome, map: { ok: pick_step, fail: failed } }',
      '  - { from: pick_step, on: outcome, map: { ok: reap_step, fail: failed } }',
      '  - { from: reap_step, on: outcome, map: { ok: route_step, fail: failed } }',
      '  - { from: route_step, on: outcome, map: { ok: lease_step, fail: failed } }',
      '  - { from: lease_step, on: outcome, map: { ok: receipt_step, fail: failed } }',
      '  - { from: receipt_step, on: outcome, map: { ok: done, fail: failed } }',
      'terminal: [done, failed]',
    ].join('\n'));

    const state = await runGraph(graphPath, {
      quiet: true,
      input: {
        lockHome,
        authHome,
        stateRoot,
        receiptLedger,
        head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        facts,
        probeMap: {
          'sim-worker-a': { host: 'sim-worker-a', reachable: true, load1: 1.0, ncpu: 8, memFreePct: 70, diskFreeMb: 100_000 },
          'sim-worker-b': { host: 'sim-worker-b', reachable: true, load1: 6.0, ncpu: 8, memFreePct: 40, diskFreeMb: 100_000 },
        },
        procs: [
          { pid: 99901, ppid: 1, pgid: 99901, ageMs: 3 * 60 * 60_000, cpu: 0, command: 'bun test /tmp/elanous-sim-old --state-root=/tmp/elanous-sim-old' },
        ],
      },
      deps: {
        root,
        toolNode: {
          runBash: async () => { throw new Error('shell execution must never be invoked for kit nodes'); },
        },
      },
    });

    expect(state.status).toBe('done');
    expect(state.nodes.map((n) => n.nodeId)).toEqual([
      'lock_step',
      'pick_step',
      'reap_step',
      'route_step',
      'lease_step',
      'receipt_step',
      'done',
    ]);
    expect(state.nodes.every((n) => n.ok)).toBe(true);

    // The host choice itself is a dispatch decision, in the runner-owned state root.
    const dispatchRows = readFileSync(join(root, 'resource-facts', 'host-pick-dispatch.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(dispatchRows).toHaveLength(1);
    expect(dispatchRows[0]).toMatchObject({ host: 'sim-worker-a', purpose: 'pregate' });

    // Durable receipt recorded on disk in the isolated test universe.
    expect(existsSync(receiptLedger)).toBe(true);
    const rows = readReceiptRows<Record<string, unknown>>(receiptLedger);
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({
      kind: 'gate.run',
      pr: 49901,
      head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      host: 'sim-worker-a',
      status: 'PASS',
      details: {
        lockAcquired: true,
        reapCandidates: 1,
        routedTo: 'GUARDIAN',
        leaseAllowed: true,
      },
    });

    // Secret token material never leaked into node outputs.
    const allOutputs = state.nodes.map((n) => n.output ?? '').join('\n');
    expect(allOutputs).not.toContain('sim-refresh-token-do-not-expose');
  });
});

// HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1: each kit node kind lives in its own module behind one registry,
// so two features adding/changing different kits never edit the same file body.
describe('HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1', () => {
  test('dispatcher holds no per-kit branches; every kit name resolves to a registered handler', () => {
    const src = readFileSync(join(import.meta.dir, 'kit-node-kinds.ts'), 'utf8');
    expect(src).not.toMatch(/case '[a-z-]+':/);
    for (const name of BUILTIN_KIT_NODE_NAMES) expect(typeof KIT_NODE_HANDLERS[name]).toBe('function');
    for (const name of ['bottleneck-doctor', 'chaos-drill']) expect(typeof KIT_NODE_HANDLERS[name]).toBe('function');
  });

  test('every lazily imported kit module resolves from its new kit-nodes/ location', () => {
    const dir = join(import.meta.dir, 'kit-nodes');
    const specs = readdirSync(dir).filter((f) => f.endsWith('.ts')).flatMap((f) =>
      [...readFileSync(join(dir, f), 'utf8').matchAll(/import\('([^']+)'\)/g)].map((m) => join(dir, m[1]!.replace(/\.js$/, '.ts'))));
    expect(specs.length).toBeGreaterThan(0);
    expect(specs.filter((p) => !existsSync(p))).toEqual([]);
  });

  test('unknown kit and inherited object keys still fail closed exactly as before', async () => {
    for (const kitName of ['nope', 'toString', '__proto__']) {
      const r = await executeKitNode({ kitName, inputs: {}, root: '/nonexistent', artifactsDir: '/nonexistent' });
      expect(r).toEqual({ ok: false, outcome: 'fail', error: `unknown kit node '${kitName}'`, evidence: { executor: 'kit', kit: kitName } });
    }
  });
});
