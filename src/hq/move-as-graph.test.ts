// HQ-MOVE-AS-GRAPH (0.4.3 P0 · HQ-STANDBY-SWITCH §3) —
//   - graphs/hq/move.yaml parses cleanly and executes via runGraph
//   - `eln hq move --to <standby> --dry-run` produces durable receipts for all 5 A0-A3 nodes with 0 writes
//   - E4 sim-universe round-trip (primary -> standby promote -> writes -> standby -> primary handback): 0 data loss, 0 human cmds
//   - Failure after lease switch triggers automatic rollback node and restores previous holder
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import { decideAcquire, decideRelease, fileLeaseStore, parseLease, serializeLease } from './lease.js';
import { defaultHqMovePorts, formatHqMoveResult, resolveHqMoveGraphPath, runHqMoveGraph, type HqMovePorts } from './promote.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const PRIMARY_HOST = 'hq-primary';
const STANDBY_HOST = 'hq-standby';

interface SimHostState {
  mail: Array<{ id: number; body: string }>;
  cells: Record<string, string>;
  servicesRunning: boolean;
}

describe('HQ-MOVE-AS-GRAPH', () => {
  test('production ports reject offline targets, preview handback with one probe and refuse apply', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-move-guard-'));
    temps.push(dir);
    const calls: string[] = [];
    let reachable = false;
    const ports = defaultHqMovePorts({
      lease: () => ({ holder: PRIMARY_HOST, generation: 1, expired: false }),
      run: (host, script) => { calls.push(`${host}:${script}`); return { status: reachable ? 0 : 255, stdout: '', stderr: reachable ? '' : 'offline' }; },
    });
    const offline = await runHqMoveGraph({ to: STANDBY_HOST, dryRun: true, runsRoot: join(dir, 'offline'), ports });
    expect(offline.ok).toBe(false);
    expect(offline.receipts[0]?.nodeId).toBe('a0-preflight');
    expect(offline.receipts[0]?.measurement).toContain('unreachable');
    reachable = true;
    calls.length = 0;
    const preview = await runHqMoveGraph({ to: PRIMARY_HOST, direction: 'handback', dryRun: true, runsRoot: join(dir, 'preview'), ports });
    expect(preview.ok).toBe(true);
    expect(preview.receipts[0]?.measurement).toContain('handback preflight to=hq-primary');
    expect(calls).toEqual(['hq-primary:true']);
    calls.length = 0;
    const handback = await runHqMoveGraph({ to: PRIMARY_HOST, direction: 'handback', apply: true, runsRoot: join(dir, 'handback'), ports });
    expect(handback.ok).toBe(false);
    expect(handback.receipts[0]?.measurement).toContain('promote --planned');
    expect(calls).toEqual([`${PRIMARY_HOST}:true`]);
  });
  test('graphs/hq/move.yaml parses cleanly as a v1 GraphTemplateSpec', () => {
    const graphPath = resolveHqMoveGraphPath();
    const parsed = parseGraphTemplateYaml(readFileSync(graphPath, 'utf8'), graphPath);
    expect(parsed.errors).toEqual([]);
    expect(parsed.template?.graphId).toBe('hq-move');
    expect(parsed.template?.entryNode).toBe('a0-preflight');
    expect(parsed.template?.terminalNodes).toEqual(['done', 'failed']);
    expect(parsed.template?.nodes.map((n) => n.nodeId)).toEqual([
      'a0-preflight',
      'a1-final-sync',
      'a3-lease-switch',
      'a3-promote-services',
      'a3-verify',
      'devices-reconcile',
      'rollback',
      'done',
      'failed',
    ]);
  });

  test('eln hq move --to <standby> --dry-run emits receipts for every forward node in the ledger with 0 writes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-move-dryrun-'));
    temps.push(dir);
    let mutations = 0;

    const result = await runHqMoveGraph({
      to: STANDBY_HOST,
      dryRun: true,
      runsRoot: join(dir, 'runs'),
      ports: {
        preflight: (ctx) => ({ ok: true, measurement: `dry-run preflight to=${ctx.to} holder=${PRIMARY_HOST} gen=1` }),
        finalSync: (ctx) => { if (!ctx.dryRun) mutations += 1; return { ok: true, measurement: `dry-run final sync to=${ctx.to}` }; },
        leaseSwitch: (ctx) => { if (!ctx.dryRun) mutations += 1; return { ok: true, measurement: `dry-run lease switch to=${ctx.to}` }; },
        promoteServices: (ctx) => { if (!ctx.dryRun) mutations += 1; return { ok: true, measurement: `dry-run promote services on=${ctx.to}` }; },
        verify: (ctx) => ({ ok: true, measurement: `dry-run verify on=${ctx.to}` }),
        reconcileDevices: () => ({ ok: true, measurement: 'Synthetic device reconciliation' }),
        rollback: () => ({ ok: true, measurement: 'not called' }),
      },
    });

    expect(result.ok).toBe(true);
    expect(result.dryRun).toBe(true);
    expect(result.rolledBack).toBe(false);
    expect(result.graphStatus).toBe('done');
    expect(result.path).toEqual(['a0-preflight', 'a1-final-sync', 'a3-lease-switch', 'a3-promote-services', 'a3-verify', 'devices-reconcile', 'done']);
    expect(result.receipts.map((r) => r.nodeId)).toEqual([
      'a0-preflight',
      'a1-final-sync',
      'a3-lease-switch',
      'a3-promote-services',
      'a3-verify',
      'devices-reconcile',
    ]);
    expect(result.receipts.every((r) => r.status === 'dry-run')).toBe(true);
    expect(mutations).toBe(0);

    const ledgerRows = readFileSync(result.ledgerPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(ledgerRows).toHaveLength(result.receipts.length);
    expect(formatHqMoveResult(result)).toContain(`hq move --to ${STANDBY_HOST} (promote · dry-run) → ok`);
  });

  test('E4 sim universe round-trip (promote primary->standby, write on standby, handback standby->primary): 0 loss, 0 human commands', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-move-e4-'));
    temps.push(dir);
    let nowSec = 1_796_000_000;
    const ttlSeconds = 1500; // 출처: src/hq/lease.ts (DEFAULT_TTL_SECONDS)
    const store = fileLeaseStore(join(dir, 'arbiter', 'lease.json'), () => nowSec);
    store.cas(null, serializeLease({ holder: PRIMARY_HOST, generation: 1, acquiredAt: nowSec, renewedAt: nowSec, ttlSeconds }));

    const hosts: Record<string, SimHostState> = {
      [PRIMARY_HOST]: {
        mail: [
          { id: 1, body: 'boot-1' },
          { id: 2, body: 'boot-2' },
          { id: 3, body: 'boot-3' },
        ],
        cells: { 'HQ-MOVE-AS-GRAPH': 'yellow', 'HQ-LEASE-DRIVES-SERVICES': 'yellow' },
        servicesRunning: true,
      },
      [STANDBY_HOST]: { mail: [], cells: {}, servicesRunning: false },
    };

    const makeSimPorts = (from: string, to: string, failNode?: string): HqMovePorts => {
      let prevHolder = from;
      return {
        preflight: () => {
          const cur = parseLease(store.read().raw);
          if (!cur || cur.holder !== from) return { ok: false, measurement: `expected holder=${from} got=${cur?.holder ?? 'none'}` };
          return { ok: true, measurement: `holder=${cur.holder} gen=${cur.generation}` };
        },
        finalSync: () => {
          hosts[to]!.mail = structuredClone(hosts[from]!.mail);
          hosts[to]!.cells = structuredClone(hosts[from]!.cells);
          return { ok: true, measurement: `synced mail=${hosts[to]!.mail.length} cells=${Object.keys(hosts[to]!.cells).length}` };
        },
        leaseSwitch: () => {
          const raw1 = store.read().raw;
          const cur = parseLease(raw1);
          if (!cur) return { ok: false, measurement: 'no lease' };
          prevHolder = cur.holder;
          hosts[from]!.servicesRunning = false;
          const rel = decideRelease(cur, from, { holder: cur.holder, generation: cur.generation });
          if (!rel.ok || !store.cas(raw1, serializeLease(rel.next))) return { ok: false, measurement: 'release failed' };
          nowSec += 1;
          const raw2 = store.read().raw;
          const acq = decideAcquire(parseLease(raw2), to, nowSec, ttlSeconds);
          if (!acq.ok || !store.cas(raw2, serializeLease(acq.next))) return { ok: false, measurement: 'acquire failed' };
          return { ok: true, measurement: `lease ${from}->${to} gen=${acq.next.generation}` };
        },
        promoteServices: () => {
          if (failNode === 'a3-promote-services') return { ok: false, measurement: 'simulated nexus startup failure' };
          if (hosts[from]!.servicesRunning) return { ok: false, measurement: 'split-brain: source still running' };
          hosts[to]!.servicesRunning = true;
          return { ok: true, measurement: `services active on ${to}` };
        },
        verify: () => {
          const cur = parseLease(store.read().raw);
          const ok = cur?.holder === to && hosts[to]!.servicesRunning && !hosts[from]!.servicesRunning;
          return { ok, measurement: `holder=${cur?.holder ?? 'none'} mail=${hosts[to]!.mail.length}` };
        },
        reconcileDevices: () => ({ ok: true, measurement: 'Synthetic device reconciliation' }),
        rollback: (ctx) => {
          hosts[to]!.servicesRunning = false;
          const raw1 = store.read().raw;
          const cur = parseLease(raw1);
          if (cur && cur.holder === to) {
            const rel = decideRelease(cur, to, { holder: cur.holder, generation: cur.generation });
            if (rel.ok) store.cas(raw1, serializeLease(rel.next));
          }
          nowSec += 1;
          const raw2 = store.read().raw;
          const acq = decideAcquire(parseLease(raw2), prevHolder, nowSec, ttlSeconds);
          if (acq.ok) store.cas(raw2, serializeLease(acq.next));
          hosts[prevHolder]!.servicesRunning = true;
          return { ok: true, measurement: `rolled back from ${ctx.failedNode} to ${prevHolder}` };
        },
      };
    };

    // 1. Promote primary -> standby
    const promote = await runHqMoveGraph({
      to: STANDBY_HOST,
      direction: 'promote',
      apply: true,
      runsRoot: join(dir, 'runs'),
      ports: makeSimPorts(PRIMARY_HOST, STANDBY_HOST),
    });
    expect(promote.ok).toBe(true);
    expect(parseLease(store.read().raw)).toMatchObject({ holder: STANDBY_HOST, generation: 2 });
    expect(hosts[STANDBY_HOST]!.servicesRunning).toBe(true);
    expect(hosts[PRIMARY_HOST]!.servicesRunning).toBe(false);

    // 2. Write new mail & update cell while standby is active HQ
    hosts[STANDBY_HOST]!.mail.push({ id: 4, body: 'written-on-standby' }, { id: 5, body: 'written-on-standby-2' });
    hosts[STANDBY_HOST]!.cells['HQ-MOVE-AS-GRAPH'] = 'green';

    // 3. Handback standby -> primary
    const handback = await runHqMoveGraph({
      to: PRIMARY_HOST,
      direction: 'handback',
      apply: true,
      runsRoot: join(dir, 'runs'),
      ports: makeSimPorts(STANDBY_HOST, PRIMARY_HOST),
    });
    expect(handback.ok).toBe(true);
    expect(parseLease(store.read().raw)).toMatchObject({ holder: PRIMARY_HOST, generation: 3 });
    expect(hosts[PRIMARY_HOST]!.servicesRunning).toBe(true);
    expect(hosts[STANDBY_HOST]!.servicesRunning).toBe(false);
    // Zero data loss across round-trip:
    expect(hosts[PRIMARY_HOST]!.mail.map((m) => m.id)).toEqual([1, 2, 3, 4, 5]);
    expect(hosts[PRIMARY_HOST]!.cells['HQ-MOVE-AS-GRAPH']).toBe('green');

    // 4. Failure during promote triggers automatic rollback back to primary
    const failed = await runHqMoveGraph({
      to: STANDBY_HOST,
      direction: 'promote',
      apply: true,
      runsRoot: join(dir, 'runs'),
      ports: makeSimPorts(PRIMARY_HOST, STANDBY_HOST, 'a3-promote-services'),
    });
    expect(failed.ok).toBe(false);
    expect(failed.rolledBack).toBe(true);
    expect(failed.path).toEqual(['a0-preflight', 'a1-final-sync', 'a3-lease-switch', 'a3-promote-services', 'rollback', 'failed']);
    expect(parseLease(store.read().raw)?.holder).toBe(PRIMARY_HOST);
    expect(hosts[PRIMARY_HOST]!.servicesRunning).toBe(true);
    expect(hosts[STANDBY_HOST]!.servicesRunning).toBe(false);
  });
});
