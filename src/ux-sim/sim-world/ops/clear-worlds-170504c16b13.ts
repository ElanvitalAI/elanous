// CLEAR-WORLDS-170504C16B13 — Verify clear-sweep worlds check splits into detached pieces and treats timeouts as unknown
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  getElanousConfigDirOverride,
  getElanousConfigDirOverrideSource,
  resetElanousConfigDir,
  setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { clearNode, type Piece } from '../../../land-graph/train/clear-sweep.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MAIN_COMMIT = '170504c16b1374e4eba9df4c96381e317c346b31';
const BASE_NOW = new Date('2026-12-22T14:00:00Z');

interface ClearRunFile {
  done?: boolean;
  pieces: Piece[];
}

function makeReport(main: string, failing: string[] = []) {
  return {
    kind: 'ran' as const,
    rc: 0,
    commit: main,
    host: 'synthetic',
    ms: 1,
    stderr: Buffer.from(''),
    stdout: Buffer.from(`__CLEAR_PIECE__=${JSON.stringify({ ran: 1, failing })}\n`),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CLEAR-WORLDS-170504C16B13',
    title: 'Verify clear-sweep worlds check splits into detached pieces and treats timeouts as unknown',
    async run(ctx) {
      const prev = getElanousConfigDirOverride();
      const source = getElanousConfigDirOverrideSource();
      const hosts = ['h1', 'h2', 'h3', 'h4'];
      let tasks = 0;
      let completed = 0;

      try {
        // Case 1: worlds splits into 6 detached pieces; piece 0 times out across 3 hosts -> unknown, never error/fail, no CLEAR-WORLDS cell.
        const timeoutRoot = join(ctx.universeRoot, 'timeout-case');
        mkdirSync(join(timeoutRoot, 'land-graph'), { recursive: true });
        setElanousConfigDir(timeoutRoot, 'flag');
        setBoard({ to: '0.4.24', by: 'OP', cause: 'sim' });

        const none = { outcome: 'ok', failing: [], unknown: [] };
        writeFileSync(
          join(timeoutRoot, 'land-graph', 'clear.jsonl'),
          JSON.stringify({ status: 'clear', measured: true, outputs: { typecheck: none, suite: none, worlds: none } }) + '\n',
        );

        const alarms: string[] = [];
        const timeoutPorts = {
          pin: () => MAIN_COMMIT,
          hosts: () => hosts,
          launch: () => ({ state: 'running' as const }),
          poll: (p: Piece) =>
            p.check === 'worlds' && p.index === 0
              ? { kind: 'pending' as const, why: 'still running' }
              : makeReport(MAIN_COMMIT),
          collected() {},
          alarm: (body: string) => { alarms.push(body); },
          async judge() { return { outcome: 'skipped', signed: undefined, why: 'should not judge when worlds is unknown' }; },
        };

        const batchOut = await clearNode('batch', { input: { vars: { stateRoot: timeoutRoot } }, outputs: {} }, timeoutPorts, BASE_NOW) as { outcome: string; why?: string; main?: string; at?: string };
        if (batchOut.outcome !== 'ok') {
          return simWorldFailure(`Expected batch outcome ok, got ${batchOut.outcome}: ${batchOut.why ?? ''}`, 'batch failed');
        }

        const readRun = (): ClearRunFile => JSON.parse(readFileSync(join(timeoutRoot, 'land-graph', 'clear-run.json'), 'utf8'));
        const initialWorlds = readRun().pieces.filter(p => p.check === 'worlds');
        tasks += 1;
        if (initialWorlds.length !== 6 || initialWorlds.some((p, idx) => p.index !== idx || p.of !== 6)) {
          return simWorldFailure(`Expected 6 worlds pieces (0..5 of 6), got ${JSON.stringify(initialWorlds)}`, 'worlds split mismatch');
        }
        completed += 1;

        let now = new Date(+BASE_NOW + 60_000);
        for (let step = 0; step < 30; step++) {
          const out = await clearNode('checks', { input: { vars: { stateRoot: timeoutRoot } }, outputs: { batch: batchOut } }, timeoutPorts, now);
          if (out.outcome === 'ok') break;
          // Advance 75 minutes per tick so each running worlds piece 0 exceeds check_minutes (60) + late_grace_minutes (10).
          now = new Date(+now + 75 * 60_000);
        }

        const finishedRun = readRun();
        tasks += 1;
        if (!finishedRun.done) {
          return simWorldFailure('Expected clear-run to finish after retries exhausted', 'run not done');
        }
        completed += 1;

        const piece0 = finishedRun.pieces.find(p => p.check === 'worlds' && p.index === 0);
        tasks += 1;
        if (!piece0 || piece0.state !== 'unknown' || piece0.tries !== 3 || (piece0.avoid?.length ?? 0) !== 3) {
          return simWorldFailure(`Expected worlds piece 0 to be unknown after 3 tries across 3 hosts, got ${JSON.stringify(piece0)}`, 'piece0 state mismatch');
        }
        completed += 1;

        const reportOut = await clearNode(
          'report',
          { input: { vars: { stateRoot: timeoutRoot } }, outputs: { batch: batchOut, review: { outcome: 'ok', pending: [], repairs: [], cells: [] } } },
          timeoutPorts,
          now,
        ) as { outcome: string; status?: string; cells?: string[] };
        tasks += 1;
        if (reportOut.outcome !== 'ok' || reportOut.status !== 'unknown' || (reportOut.cells?.length ?? 0) !== 0) {
          return simWorldFailure(`Expected report status=unknown and 0 cells, got ${JSON.stringify(reportOut)}`, 'report status mismatch');
        }
        completed += 1;

        const logRows = readFileSync(join(timeoutRoot, 'land-graph', 'clear.jsonl'), 'utf8').trim().split('\n');
        const lastRow = JSON.parse(logRows[logRows.length - 1]!) as {
          status: string;
          measured: boolean;
          outputs: { worlds: { outcome: string; failing: string[]; unknown: string[] } };
        };
        tasks += 1;
        if (
          lastRow.status !== 'unknown' ||
          lastRow.measured !== false ||
          lastRow.outputs.worlds.outcome !== 'unknown' ||
          lastRow.outputs.worlds.failing.length !== 0 ||
          lastRow.outputs.worlds.unknown.length !== 1 ||
          !lastRow.outputs.worlds.unknown[0]!.startsWith('1/6: no result after ')
        ) {
          return simWorldFailure(`Unexpected worlds result in clear.jsonl: ${JSON.stringify(lastRow)}`, 'clear.jsonl worlds mismatch');
        }
        completed += 1;

        const cells = listChecklist('0.4.24').items;
        tasks += 1;
        if (cells.some(c => c.id.startsWith('CLEAR-WORLDS-'))) {
          return simWorldFailure(`Did not expect CLEAR-WORLDS cell on timeout/unknown, got ${JSON.stringify(cells)}`, 'unexpected cell filed');
        }
        completed += 1;

        ctx.recorder.event('clear-worlds.timeout-unknown', {
          worldsPieces: initialWorlds.length,
          piece0State: piece0.state,
          piece0Tries: piece0.tries,
          worldsOutcome: lastRow.outputs.worlds.outcome,
          alarmsCount: alarms.length,
        });

        // Case 2: all 6 worlds pieces finish cleanly -> worlds outcome ok, status clear, measured true.
        const cleanRoot = join(ctx.universeRoot, 'clean-case');
        mkdirSync(join(cleanRoot, 'land-graph'), { recursive: true });
        setElanousConfigDir(cleanRoot, 'flag');
        setBoard({ to: '0.4.24', by: 'OP', cause: 'sim' });

        let judgeCalled = false;
        const cleanPorts = {
          pin: () => MAIN_COMMIT,
          hosts: () => hosts,
          launch: () => ({ state: 'running' as const }),
          poll: () => makeReport(MAIN_COMMIT),
          collected() {},
          alarm: () => {},
          async judge() { judgeCalled = true; return { outcome: 'ok', signed: ['LANDED'], why: 'sim evidence' }; },
        };

        const cleanBatch = await clearNode('batch', { input: { vars: { stateRoot: cleanRoot } }, outputs: {} }, cleanPorts, BASE_NOW);
        if (cleanBatch.outcome !== 'ok') {
          return simWorldFailure(`Expected clean batch outcome ok, got ${cleanBatch.outcome}`, 'clean batch failed');
        }
        let cleanNow = new Date(+BASE_NOW + 60_000);
        for (let step = 0; step < 20; step++) {
          const out = await clearNode('checks', { input: { vars: { stateRoot: cleanRoot } }, outputs: { batch: cleanBatch } }, cleanPorts, cleanNow);
          if (out.outcome === 'ok') break;
          cleanNow = new Date(+cleanNow + 60_000);
        }
        const reviewOut = { outcome: 'ok', pending: [], repairs: [], cells: [] };
        const judgeOut = await clearNode('judge', { input: { vars: { stateRoot: cleanRoot } }, outputs: { batch: cleanBatch, review: reviewOut } }, cleanPorts, cleanNow);
        const cleanReport = await clearNode('report', { input: { vars: { stateRoot: cleanRoot } }, outputs: { batch: cleanBatch, review: reviewOut, judge: judgeOut } }, cleanPorts, cleanNow) as { outcome: string; status?: string; cells?: string[] };
        tasks += 1;
        if (!judgeCalled || cleanReport.outcome !== 'ok' || cleanReport.status !== 'clear' || (cleanReport.cells?.length ?? 0) !== 0) {
          return simWorldFailure(`Expected clean sweep to judge and report clear, got judgeCalled=${judgeCalled} report=${JSON.stringify(cleanReport)}`, 'clean sweep mismatch');
        }
        completed += 1;

        const cleanRows = readFileSync(join(cleanRoot, 'land-graph', 'clear.jsonl'), 'utf8').trim().split('\n');
        const cleanRow = JSON.parse(cleanRows[cleanRows.length - 1]!) as {
          status: string;
          measured: boolean;
          outputs: { worlds: { outcome: string; failing: string[]; unknown: string[] } };
        };
        tasks += 1;
        if (
          cleanRow.status !== 'clear' ||
          cleanRow.measured !== true ||
          cleanRow.outputs.worlds.outcome !== 'ok' ||
          cleanRow.outputs.worlds.failing.length !== 0 ||
          cleanRow.outputs.worlds.unknown.length !== 0
        ) {
          return simWorldFailure(`Unexpected clean clear.jsonl row: ${JSON.stringify(cleanRow)}`, 'clean clear.jsonl mismatch');
        }
        completed += 1;

        ctx.recorder.event('clear-worlds.clean-clear', {
          status: cleanRow.status,
          measured: cleanRow.measured,
          worldsOutcome: cleanRow.outputs.worlds.outcome,
          existsRunFile: existsSync(join(cleanRoot, 'land-graph', 'clear-run.json')),
        });
        ctx.recorder.event('simkit.metric', { tasks, completed, hints: 0, calls: 2 });

        return { ok: true };
      } finally {
        if (prev) setElanousConfigDir(prev, source);
        else resetElanousConfigDir();
      }
    },
  },
];
