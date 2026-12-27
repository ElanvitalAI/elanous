// CLEAR-WORLDS-3F599EBDDDAF — Verify clear-sweep worlds check splits into detached pieces without remote-run-timeout
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { clearNode, type Piece } from '../../../land-graph/train/clear-sweep.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PINNED_MAIN = '3f599ebdddafaf94048344e08942f7624e32c02b';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CLEAR-WORLDS-3F599EBDDDAF',
    title: 'Verify clear-sweep worlds check splits into detached pieces without remote-run-timeout',
    async run({ universeRoot: root, recorder }) {
      const prev = getElanousConfigDirOverride();
      const source = getElanousConfigDirOverrideSource();
      try {
        setElanousConfigDir(root, 'flag');
        const none = { outcome: 'ok', failing: [], unknown: [] };
        mkdirSync(join(root, 'land-graph'), { recursive: true });
        writeFileSync(
          join(root, 'land-graph/clear.jsonl'),
          JSON.stringify({ status: 'clear', measured: true, outputs: { typecheck: none, suite: none, worlds: none } }) + '\n',
        );

        const now = new Date('2026-12-22T06:00:00Z');
        const input = { vars: { stateRoot: root } };
        const worldsHosts: string[] = [];
        let allowWorldsFinish = false;

        const ports = {
          pin: () => PINNED_MAIN,
          hosts: () => ['h1', 'h2', 'h3', 'h4'],
          launch(p: Piece) {
            if (p.check === 'worlds') worldsHosts.push(p.host!);
            return { state: 'running' as const };
          },
          poll(p: Piece) {
            if (p.check === 'worlds' && !allowWorldsFinish) return { kind: 'pending' as const, why: 'running' };
            return {
              kind: 'ran' as const,
              rc: 0,
              commit: PINNED_MAIN,
              host: p.host ?? 'synthetic',
              ms: 1,
              stderr: Buffer.from(''),
              stdout: Buffer.from('__CLEAR_PIECE__={"ran":1,"failing":[]}\n'),
            };
          },
          collected() {},
          alarm() {},
          async judge() { return { outcome: 'ok', signed: ['LANDED'], why: 'sim evidence' }; },
        };

        const batch = await clearNode('batch', { input, outputs: {} }, ports, now);
        const runAfterBatch = JSON.parse(readFileSync(join(root, 'land-graph/clear-run.json'), 'utf8')) as {
          done?: boolean;
          pieces: Piece[];
        };
        const worldsPieces = runAfterBatch.pieces.filter(p => p.check === 'worlds');

        // Tick until at least one worlds piece is running (after typecheck/suite pieces clear the parallel=8 slots).
        let t = +now + 60_000;
        const firstCheck = await clearNode('checks', { input, outputs: { batch } }, ports, new Date(t));
        for (let i = 0; i < 20; i++) {
          const cur = JSON.parse(readFileSync(join(root, 'land-graph/clear-run.json'), 'utf8')) as { pieces: Piece[] };
          if (cur.pieces.some(p => p.check === 'worlds' && p.state === 'running')) break;
          await clearNode('checks', { input, outputs: { batch } }, ports, new Date(t += 60_000));
        }

        // Advance past check_minutes (60m) + late_grace_minutes (10m) while worlds pieces are still pending:
        // timed-out worlds pieces must requeue on another host (not fail with Error: remote-run-timeout).
        const afterTimeout = await clearNode('checks', { input, outputs: { batch } }, ports, new Date(t += 72 * 60_000));
        const runAfterTimeout = JSON.parse(readFileSync(join(root, 'land-graph/clear-run.json'), 'utf8')) as {
          pieces: Piece[];
        };
        const retriedWithAvoid = runAfterTimeout.pieces.filter(p => p.check === 'worlds' && (p.avoid?.length ?? 0) > 0).length;

        // Now let all remaining pieces finish cleanly.
        allowWorldsFinish = true;
        let lastCheck = afterTimeout;
        for (let i = 0; lastCheck.outcome === 'pending' && i < 20; i++) {
          lastCheck = await clearNode('checks', { input, outputs: { batch } }, ports, new Date(t += 300_000));
        }

        const report = await clearNode(
          'report',
          { input, outputs: { batch: { outcome: 'ok' }, review: { outcome: 'ok' }, judge: { outcome: 'ok' } } },
          ports,
          new Date(t),
        );
        const lastRow = JSON.parse(
          readFileSync(join(root, 'land-graph/clear.jsonl'), 'utf8').trim().split('\n').at(-1)!,
        ) as { status: string; measured: boolean; cells: string[]; outputs: { worlds: { outcome: string; failing: string[]; unknown: string[] } } };

        const actual = {
          batchOutcome: batch.outcome,
          batchMain: 'main' in batch ? batch.main : undefined,
          worldsPieceCount: worldsPieces.length,
          worldsIndices: worldsPieces.map(p => [p.index, p.of]),
          firstCheckOutcome: firstCheck.outcome,
          retriedWithAvoidPositive: retriedWithAvoid > 0,
          finalCheckOutcome: lastCheck.outcome,
          reportOutcome: report.outcome,
          reportStatus: lastRow.status,
          measured: lastRow.measured,
          worldsOutcome: lastRow.outputs.worlds.outcome,
          worldsFailing: lastRow.outputs.worlds.failing,
          worldsUnknown: lastRow.outputs.worlds.unknown,
          cells: lastRow.cells,
        };

        const expected = {
          batchOutcome: 'ok',
          batchMain: PINNED_MAIN,
          worldsPieceCount: 6,
          worldsIndices: [[0, 6], [1, 6], [2, 6], [3, 6], [4, 6], [5, 6]],
          firstCheckOutcome: 'pending',
          retriedWithAvoidPositive: true,
          finalCheckOutcome: 'ok',
          reportOutcome: 'ok',
          reportStatus: 'clear',
          measured: true,
          worldsOutcome: 'ok',
          worldsFailing: [],
          worldsUnknown: [],
          cells: [],
        };

        recorder.event('clear-worlds', { actual, worldsHostsCount: worldsHosts.length });
        recorder.event('simkit.metric', { tasks: 1, completed: isDeepStrictEqual(actual, expected) ? 1 : 0, hints: 0 });

        if (!isDeepStrictEqual(actual, expected)) {
          return simWorldFailure('clear-worlds check mismatch', JSON.stringify({ actual, expected }));
        }
        return { ok: true, summary: 'clear-sweep worlds check splits into 6 detached pieces and recovers from host timeout without remote-run-timeout' };
      } finally {
        if (prev) setElanousConfigDir(prev, source);
        else resetElanousConfigDir();
      }
    },
  },
];
