// FU-MAIN-CD38D67F04C3A1DAAB37 — RECOVERY test failure 34210B1923F016CB17EA-39.
// The historical ID is known, but its original diagnostic is unavailable. This synthetic row exercises
// the linked-goal lifecycle only. The literal source scan below cannot prove absence of dynamic tests.
// E1: the same goal id is placed again after its first capsule failed, and a later green receipt still closes that one id.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { failures, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionDoorFor } from '../../../kit/fleet-conductor/mission-door.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL = 'FU-MAIN-CD38D67F04C3A1DAAB37';
const FAILURE = '34210B1923F016CB17EA-39';
const TARGET = '34210B1923F016CB17EA';
const LINE = 'RECOVERY test failure ' + FAILURE;
// sha256(['test', LINE, LINE]) — the id recordFailure mints for this line, independent of the inbox row it returns.
const TICKET = '577A211E306CCAEF4308';
const SHA = 'c'.repeat(40);
const PASSES = 7;
const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const call = /\b(describe|test|it)(?:\.\w+(?:\([^)]*\))?)*\s*\(\s*(['"`])((?:\\.|(?!\2).)*)\2/g;

function close(src: string, open: number) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && !--depth) return i;
  }
  return src.length;
}

function identities(file: string, src: string) {
  const calls = [...src.matchAll(call)];
  const blocks = calls.filter(m => m[1] === 'describe').map(m => ({ name: m[3]!, s: m.index!, e: close(src, src.indexOf('(', m.index!)) }));
  const out = [file + ' > # Unhandled error between tests'];
  for (const m of calls) {
    const name = [...blocks.filter(b => b.s < m.index! && b.e > m.index!).map(b => b.name), m[3]!].join(' > ');
    out.push(name, file + ' > ' + name, m[3]!, file + ' > ' + m[3]!);
  }
  return out;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-' + CELL + '-PROOF',
    title: 'Synthetic historical failure ID follows its linked goal through retry and closure',
    async run(ctx) {
      const hash = (s: string) => createHash('sha256').update(JSON.stringify(['test', s, s])).digest('hex').slice(0, 20).toUpperCase();
      const files = execFileSync('git', ['ls-files', '*.test.ts', '*.test.tsx', '*.test.mjs', '*.test.js'], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 })
        .split('\n').filter(Boolean);
      let tried = 0;
      const hits: string[] = [];
      for (const file of files) {
        let src = '';
        try { src = readFileSync(join(repo, file), 'utf8'); } catch { continue; }
        for (const name of identities(file, src)) {
          tried++;
          if (hash(name) === TARGET || hash(file + ' > ' + name) === TARGET) hits.push(file + ' :: ' + name);
        }
      }
      ctx.recorder.event('main-scan', { files: files.length, tried, hits });
      if (files.length < 1000 || tried < 1000) return simWorldFailure(`scan too small files=${files.length} tried=${tried}`, 'checkout scan is not evidence');
      if (hits.length !== 0) return simWorldFailure(hits.slice(0, 3).join(' | '), 'the failing identity is still declared on main');
      if (hash(LINE) !== TICKET) return simWorldFailure(hash(LINE), 'failure id formula drifted from ' + TICKET);

      const root = ctx.universeRoot;
      const now = Date.parse('2026-12-22T02:30:00.000Z');
      // Synthetic historical input: the available report names the row, but not its original diagnostic.
      writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ id: FAILURE, kind: 'test', ref: LINE,
        line: LINE, by: 'RECOVERY', goalId: CELL, count: 1, submitted: now, status: 'new' }) + '\n');
      await sweepFailures(root, now, { brain: async () => 'P0 surgery STRUCTURAL', register() {} });
      const ticket = failures(root).find(row => row.id === FAILURE);
      if (ticket?.goalId !== CELL || ticket.id !== FAILURE || ticket.line !== LINE)
        return simWorldFailure(`${ticket?.goalId} ${ticket?.id} ${ticket?.line}`, 'intake did not pin the cell to this failure line');
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      const policy = loadFleetConductorPolicy();
      const planFor = (at: number) => writeFileSync(join(dir, 'execution.json'), JSON.stringify({
        run: 'sim-' + at, paths: { local: { 'main-red': 'mission' }, spot: {} }, limited: {},
      }));
      const launches: string[] = [];
      const ports = {
        boards: () => ['0.4.23'], boardList: () => [], throughput: () => ({ lands: null, target: null }), boardSet: () => false,
        brain: async () => null, hosts: () => ['sim-host'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
        launch: () => ({ ok: false, detail: 'capsule launch is not this path' }), readBatch: () => null,
        pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
        missionAvailable: () => missionDoorFor({ nativeLogin: true, relayCli: true, relayEnabled: false, relayUrl: null }),
        launchMission: (_host: string, _batch: string, goal: string) => { launches.push(goal); return { ok: true, id: 'sim-mission' }; },
        openRepairs: () => [],
      } as unknown as ConductorPorts;
      const deps = (at: number): ConductorDeps => ({ dir, now: new Date(at), policy, ports, runId: 'sim-' + at });
      planFor(now);
      const placedOut = nodePlace(deps(now));
      const placed = readLedger({ dir }).goals[CELL];
      ctx.recorder.event('placed', { out: placedOut, launches: launches.length, status: placed?.status });
      if (launches.length !== 1 || !launches[0]!.includes('CHILD_RESULT ' + CELL + ' pr=none test-green') || placed?.status !== 'placed' || placed.pr)
        return simWorldFailure(`launches=${launches.length} status=${placed?.status} out=${JSON.stringify(placedOut)}`, 'the failure was not placed as a no-PR green check');

      const failed = 'terminal aborted before any commit';
      nodeHarvest({ ...deps(now + 60_000), ports: { ...ports, readMission: () => ({ status: 'failed', summary: failed }) } });
      nodeAutopsy(deps(now + 120_000));
      const afterFail = readLedger({ dir }).goals[CELL];
      if (afterFail?.id !== CELL || afterFail.status !== 'verified' || afterFail.attempts !== 1 || afterFail.pr)
        return simWorldFailure(`${afterFail?.id} ${afterFail?.status} attempts=${afterFail?.attempts}`, 'the failed capsule was not placed again under the same goal id');
      planFor(now + 180_000);
      nodePlace(deps(now + 180_000));
      const again = launches.filter(goal => goal.includes('CHILD_RESULT ' + CELL + ' pr=none test-green'));
      if (again.length !== 2 || readLedger({ dir }).goals[CELL]?.status !== 'placed')
        return simWorldFailure(`relaunches=${again.length}`, 'the pinned goal was not placed a second time');

      const summary = `bun test\n ${PASSES} pass\n 0 fail\nCHILD_RESULT ${CELL} pr=none test-green ${SHA} ${PASSES} pass 0 fail`;
      nodeHarvest({ ...deps(now + 240_000), ports: { ...ports, readMission: () => ({ status: 'done', summary, testedGreen: true }) } });
      const done = readLedger({ dir }).goals[CELL];
      if (done?.status !== 'done' || done.pr || done.greenReceipt !== `test green ${SHA} ${PASSES} pass 0 fail` || Object.keys(readLedger({ dir }).goals).length !== 1)
        return simWorldFailure(`${done?.status} pr=${done?.pr} receipt=${done?.greenReceipt}`, 'green evidence did not close the one goal without a PR');
      await sweepFailures(root, now + 300_000, { register() {} });
      const row = failures(root).find(r => r.id === FAILURE);
      ctx.recorder.event('closed', { id: row?.id, proof: row?.proof, status: row?.status, goals: Object.keys(readLedger({ dir }).goals) });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: launches.length, costUsd: 0, timeMs: 0 });
      if (row?.status !== 'closed' || row.proof !== `test green ${SHA} ${PASSES} pass 0 fail` || row.goalId !== CELL)
        return simWorldFailure(`${row?.status} ${row?.proof} ${row?.goalId}`, 'the failure inbox did not close on the test evidence');
      return { ok: true };
    },
  },
];
