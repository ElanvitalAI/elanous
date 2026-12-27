import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { requestEls } from '../../../els/client.js';
import { elsSocketPath, startElsServer } from '../../../els/server.js';
import { join } from 'node:path';
import { createAgentEventEmitter } from '../../../agent-events/emit.js';
import { createChildTabs } from '../../../els/child-tabs.js';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { loadElanImplementPolicy, type CellView, type ElanImplementState, type PrView } from '../../../kit/elan-implement/index.js';
import { implementHome, runElanImplementTick, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { runHeadlessGoalLoopPty } from '../../../self-implement/headless-elanous-driver.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

// The holder is real: its authenticated descendant runs the shipped harness driver and
// sends its events over the actual ELS socket. Only the harness's external PTY is faked.
export async function realLocalPlacement(part: 'C1.1' | 'E1.3' | 'U1.1'): Promise<void> {
  const localRoot = mkdtempSync('/tmp/sc1105-local-');
  const remoteRoot = mkdtempSync('/tmp/sc1105-remote-');
  let pid = 0;
  const local = await startElsServer({ stateRoot: localRoot, stall: false, mailWake: false,
    ps: async () => pid ? `${pid} ${pid} bun /fake/elanous.mjs` : '' });
  if ('exitCode' in local) throw new Error(`C1.1: expected local ELS server, observed ${local.message}`);
  const remote = await startElsServer({ stateRoot: remoteRoot, stall: false, mailWake: false });
  if ('exitCode' in remote) { await local.close(); throw new Error(`U1.1: expected remote ELS server, observed ${remote.message}`); }
  let pane = '';
  try {
    // The holder must not depend on the host's login shell configuration. Supply
    // the fixture shell's explicit environment through the real pane contract;
    // the holder, PTY, authenticated descendant and event socket remain real.
    const made = local.core.newPane({ ws: 'SC1105', cwd: localRoot, command: ['/bin/sh'], title: 'ELN-SEAT',
      contractEnv: { HOME: localRoot, SHELL: '/bin/sh', PATH: process.env.PATH ?? '/usr/bin:/bin' } });
    if (made.exitCode !== 0) throw new Error(`C1.1: expected parent pane, observed ${made.message}`);
    pane = (JSON.parse(made.message) as { pane: string }).pane;
    const deadline = Date.now() + 20_000;
    while (!pid && Date.now() < deadline) { pid = local.core.shellPids()[0]?.pid ?? 0; if (!pid) await Bun.sleep(50); }
    if (!pid) throw new Error('C1.1: expected one parent holder, observed zero');
    local.core.setForegrounds(new Map([[pane, { kind: 'eln', command: ['eln'], pid }]]));
    const driver = new URL('../../../self-implement/headless-elanous-driver.ts', import.meta.url).pathname;
    const emit = new URL('../../../agent-events/emit.ts', import.meta.url).pathname;
    const cases = [
      { part: 'C1.1', event: 'one harness child', expect: 'one local child tab' },
      { part: 'E1.3', event: 'one harness child', expect: 'one local child tab' },
      { part: 'U1.1', event: 'one harness child', expect: 'one local and zero remote child tabs' },
    ] as const;
    for (const [index, row] of cases.filter(c => c.part === part).entries()) {
      const script = join(localRoot, `driver-${index}.ts`);
      const marker = join(localRoot, `done-${index}`);
      writeFileSync(script, `import {writeFileSync} from 'node:fs'; import {runHeadlessGoalLoopPty} from ${JSON.stringify(driver)}; import {getAgentEventEmitter} from ${JSON.stringify(emit)}; let n=0; try {const result=await runHeadlessGoalLoopPty({binRoot:${JSON.stringify(localRoot)},cwd:${JSON.stringify(localRoot)},configDir:${JSON.stringify(localRoot)},featurePrompt:'probe',maxWaitSec:1,maxHardWaitSec:1,pollMs:1,activityGraceSec:100,ptyAvailable:()=>true,spawn:(opts)=>({id:opts.id,write:()=>{},resize:()=>{},renderScreen:async()=>'',renderScreenPng:async()=>null,snapshot:()=> 'working',drainDelta:()=>'',isAlive:()=>n++<2,exitCode:0,kill:()=>{}})}); await getAgentEventEmitter()?.flush(); writeFileSync(${JSON.stringify(marker)},JSON.stringify({id:result.ptyId,home:process.env.HOME}))} catch(e) {writeFileSync(${JSON.stringify(marker)},JSON.stringify({error:String(e?.stack??e)}))}`);
      const sent = local.core.input(pane, `${process.execPath} ${script}\r`);
      if (sent.exitCode !== 0) throw new Error(`${row.part}: expected driver input accepted, observed ${sent.message}`);
      const until = Date.now() + 20_000;
      while (!existsSync(marker) && Date.now() < until) await Bun.sleep(50);
      if (!existsSync(marker)) throw new Error(`${row.part}: expected driver completion, observed timeout`);
      const result = readFileSync(marker, 'utf8');
      const completed = JSON.parse(result) as { id?: string; home?: string; error?: string };
      if (!completed.id || completed.error) throw new Error(`${row.part}: expected ${row.event} to complete with an id, observed ${result}`);
      if (completed.home !== localRoot) throw new Error(`${row.part}: expected the holder contract HOME ${localRoot}, observed ${completed.home ?? 'empty'}`);
      const listed = JSON.parse(local.core.list().message) as { panes: { pane: string; tab: string; workspace: string; kind: string }[] };
      const childPanes = listed.panes.filter(p => p.workspace === 'SC1105' && p.kind === 'harness-child');
      if (childPanes.length !== index + 1) throw new Error(`${row.part}: expected ${index + 1} local child tabs after ${index + 1} children, observed ${childPanes.length}`);
      if (new Set(childPanes.map(p => p.tab)).size !== index + 1) throw new Error(`${row.part}: expected ${index + 1} distinct local child tabs, observed ${new Set(childPanes.map(p => p.tab)).size}`);
      const localTree = await requestEls(elsSocketPath(localRoot), { op: 'child', action: 'tree', ws: 'SC1105' });
      const localRows = JSON.parse(localTree.message) as { id: string; text: string }[];
      if (localTree.exitCode !== 0 || localRows.length !== index + 1 || new Set(localRows.map(r => r.id)).size !== index + 1) throw new Error(`${row.part}: expected ${index + 1} distinct local child records, observed ${localTree.message}`);
      if (localRows.filter(r => r.id === completed.id).length !== 1) throw new Error(`${row.part}: expected one local record for child ${completed.id}, observed ${localTree.message}`);
      const screen = await local.core.read(childPanes[index]!.pane);
      if (screen.exitCode !== 0 || !screen.message.includes('Harness child')) throw new Error(`${row.part}: expected rendered Harness child, observed ${screen.message}`);
      const remoteTree = await requestEls(elsSocketPath(remoteRoot), { op: 'child', action: 'tree', ws: 'SC1105' });
      const remoteRows = remoteTree.exitCode === 0 ? JSON.parse(remoteTree.message) as unknown[] : null;
      if (remoteRows?.length !== 0) throw new Error(`${row.part}: expected zero remote child records, observed ${remoteTree.message}`);
      const remoteList = remote.core.list();
      const remotePanes = remoteList.exitCode === 0 ? (JSON.parse(remoteList.message) as { panes: { kind: string }[] }).panes : null;
      const remoteChildren = remotePanes?.filter(p => p.kind === 'harness-child').length;
      if (remoteChildren !== 0) throw new Error(`${row.part}: expected zero remote child panes, observed ${remoteChildren ?? remoteList.message}`);
    }
  } finally {
    if (pane) local.core.close(pane);
    await local.close();
    await remote.close();
    rmSync(localRoot, { recursive: true, force: true });
    rmSync(remoteRoot, { recursive: true, force: true });
  }
}

async function bodyPlacement(part: 'E1.1' | 'E1.2', ctx: Parameters<SimWorldScenario['run']>[0]): Promise<void> {
      // Row E1: use a capsule when the main thread is exclusive, and switch bodies after two failures on the same body.
      const policy = loadElanImplementPolicy();
      const t0 = Date.parse('2026-12-22T00:00:00Z');
      const head = 'a'.repeat(40);
      const staleAt = new Date(t0 - 40 * 60_000).toISOString();
      const cells = new Map<string, CellView>([
        ['LAND-REPAIR-49733', { id: 'LAND-REPAIR-49733', status: 'yellow', updatedAt: staleAt }],
        ['LAND-REPAIR-49734', { id: 'LAND-REPAIR-49734', status: 'yellow', updatedAt: staleAt }],
      ]);
      const prs = new Map<number, PrView>([
        [49733, { number: 49733, head, branch: 'fix/49733', title: 'fixture 49733' }],
        [49734, { number: 49734, head, branch: 'fix/49734', title: 'fixture 49734' }],
      ]);
      const implRoot = join(ctx.universeRoot, `table-${part}-elan-implement`);
      const home = implementHome(implRoot, 'DSP');
      mkdirSync(home, { recursive: true });
      const seedState: ElanImplementState = {
        leases: [{
          cell: 'LAND-REPAIR-49734', pr: 49734, kind: 'repair', body: 'harness-child', door: 'harness-child',
          run: '', startHead: head, startedAt: staleAt, n: 2, tried: ['main-thread'],
          failedBodies: ['harness-child', 'harness-child'], pending: true, quietTicks: 0,
        }],
        closed: [],
      };
      writeFileSync(join(home, 'state.json'), JSON.stringify(seedState));
      const bodyStarts: string[] = [];
      let implNow = t0;
      const implWorld: ElanImplementWorld = {
        now: () => new Date(implNow),
        board: () => ({ version: '9.9.9', cells: [...cells.values()] }),
        openPrs: () => prs,
        commitsSince: () => 0,
        weights: () => ({ codex: 10 }),
        doors: {
          'main-thread': {
            async start(t) { bodyStarts.push(`main-thread:${t.cell}:refused`); return { refused: 'exclusive: main thread busy' }; },
            async observe() { return { state: 'ended' }; },
            async stop() {},
          },
          'harness-child': {
            async start(t) { bodyStarts.push(`harness-child:${t.cell}`); return { run: `capsule:${t.cell}` }; },
            async observe() { return { state: 'working' }; },
            async stop() {},
          },
          subagent: {
            async start(t) { bodyStarts.push(`subagent:${t.cell}:${t.brain ?? ''}`); return { run: `subagent:${t.cell}` }; },
            async observe() { return { state: 'working' }; },
            async stop() {},
          },
        },
      };
      const tick1 = await runElanImplementTick(implRoot, 'DSP', implWorld, policy);
      assert.equal(tick1.status, 'ok');
      implNow += 5 * 60_000;
      const tick2 = await runElanImplementTick(implRoot, 'DSP', implWorld, policy);
      assert.equal(tick2.status, 'ok');
      assert.equal(bodyStarts.includes('main-thread:LAND-REPAIR-49733:refused'), true, 'exclusive main-thread refuses');
      if (part === 'E1.2') assert.equal(bodyStarts.includes('harness-child:LAND-REPAIR-49733'), true, `E1.2: expected capsule for exclusive main thread, observed ${JSON.stringify(bodyStarts)}`);
      if (part === 'E1.1') assert.equal(bodyStarts.includes('subagent:LAND-REPAIR-49734:codex'), true, `E1.1: expected subagent after two harness-child failures, observed ${JSON.stringify(bodyStarts)}`);
      if (part === 'E1.1') assert.equal(bodyStarts.includes('harness-child:LAND-REPAIR-49734'), false, `E1.1: expected no retry of twice-failed harness-child, observed ${JSON.stringify(bodyStarts)}`);

      if (part === 'E1.1') {
      // PROMISE-KEPT-M5-BODY-SUCCESS-RATE-WEIGHT samples rather than always
      // picking the highest rate. Give the competing body a measured zero rate
      // to exercise two actual failures deterministically, without changing assertions.
      const retryRoot = join(ctx.universeRoot, `table-${part}-two-observed-failures`);
      const retryHome = implementHome(retryRoot, 'DSP');
      mkdirSync(retryHome, { recursive: true });
      writeFileSync(join(retryHome, 'ledger.jsonl'), [
        ...Array.from({ length: 4 }, () => JSON.stringify({ at: new Date(t0).toISOString(), do: 'harvest', body: 'subagent' })),
        JSON.stringify({ at: new Date(t0).toISOString(), do: 'giveup', body: 'harness-child' }),
      ].join('\n') + '\n');
      const retryCell = 'LAND-REPAIR-49734';
      const initial: ElanImplementState = { leases: [{ cell: retryCell, pr: 49734, kind: 'repair',
        body: 'subagent', door: 'subagent', brain: 'codex', run: 'first-run', startHead: head,
        startedAt: staleAt, n: 1, tried: ['main-thread', 'subagent:codex'], quietTicks: 0 }], closed: [] };
      writeFileSync(join(retryHome, 'state.json'), JSON.stringify(initial));
      const retryStarts: string[] = [];
      const retryWorld: ElanImplementWorld = { ...implWorld,
        board: () => ({ version: '9.9.9', cells: [cells.get(retryCell)!] }),
        weights: () => ({ codex: 10, agy: 9, claude: 8 }),
        doors: { ...implWorld.doors,
          subagent: { async start(t) { retryStarts.push(`subagent:${t.brain}`); return { run: 'second-run' }; },
            async observe() { return { state: 'ended' }; }, async stop() {} },
          'harness-child': { async start() { retryStarts.push('harness-child'); return { run: 'third-run' }; },
            async observe() { return { state: 'working' }; }, async stop() {} },
        } };
      const firstFailure = await runElanImplementTick(retryRoot, 'DSP', retryWorld, policy);
      assert.equal(firstFailure.status, 'ok');
      assert.deepEqual(retryStarts, ['subagent:agy'], 'E1: one failure still allows a different brain on the same body');
      assert.deepEqual(firstFailure.state.leases[0]?.failedBodies, ['subagent']);
      implNow += 60_000;
      const secondFailure = await runElanImplementTick(retryRoot, 'DSP', retryWorld, policy);
      assert.equal(secondFailure.status, 'ok');
      assert.deepEqual(retryStarts, ['subagent:agy', 'harness-child'], 'E1: two observed failures switch bodies');
      assert.deepEqual(secondFailure.state.leases[0]?.failedBodies, ['subagent', 'subagent']);
      assert.equal(secondFailure.state.leases[0]?.body, 'harness-child');

      }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-HARNESS-CHILD-LOCAL-TAB-PROOF',
  title: 'One harness child occupies one local tab and reports its terminal outcome',
  async run(ctx) {
    const previous = process.env.ELANOUS_STATE_DIR;
    const previousSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    try {
      const rows = [
        { part: 'C1.1', event: 'one harness child', expect: 'one local child tab' },
        { part: 'E1.1', event: 'two failures on the same body', expect: 'a different body' },
        { part: 'E1.2', event: 'main thread is exclusive', expect: 'a capsule' },
        { part: 'E1.3', event: 'one harness child', expect: 'one local child tab' },
        { part: 'U1.1', event: 'one harness child', expect: 'one local and zero remote child tabs' },
      ] as const;
      const failures: string[] = [];
      for (const row of rows) {
        try {
          if (row.part === 'E1.1' || row.part === 'E1.2') await bodyPlacement(row.part, ctx);
          else await realLocalPlacement(row.part);
        } catch (error) {
          const observed = error instanceof Error ? error.message.replace(/\s+/g, ' ') : String(error);
          failures.push(`${row.part} ${row.event}: expected ${row.expect}, observed ${observed}`);
        }
      }
      // Kernel summaries retain only the first LF-delimited line; U+2028 is a line
      // separator too, and preserves each independent failure in that summary.
      if (failures.length) throw new assert.AssertionError({ message: failures.join('\u2028') });
      for (const outcome of ['success', 'failure', 'spawn-error'] as const) {
        let journal = emptyJournal();
        const core = createElsCore({ load: () => journal, save: next => { journal = next; },
          spawn: () => { throw new Error('Virtual tabs must not spawn another PTY'); } });
        core.start();
        const notices: string[] = [];
        const timers: Array<() => void> = [];
        const tabs = createChildTabs({ core, notifyParent: (_ws, line) => notices.push(line),
          setTimer: fn => { timers.push(fn); return fn; }, clearTimer: () => {} });
        const actions: string[] = [];
        const emitter = createAgentEventEmitter({ ws: 'proof', socketPath: 'synthetic',
          send: async (_path, frame) => {
            const e = frame.event;
            assert.equal(e.kind, 'child');
            if (e.kind !== 'child') throw new Error('Unexpected event');
            actions.push(e.action);
            if (e.action === 'start') {
              assert.ok(e.source && typeof e.label === 'string');
              const result = tabs.start({ ...e, source: e.source, label: e.label, ws: frame.ws });
              assert.equal(result.exitCode, 0);
              assert.equal(journal.tabs.length, 1, 'C1: one immediate local tab');
              assert.equal(journal.panes[0]?.kind, 'harness-child');
              assert.equal(journal.panes[0]?.cwd, ctx.universeRoot);
            } else if (e.action === 'end') {
              assert.ok(typeof e.ok === 'boolean' && typeof e.summary === 'string');
              assert.equal(e.ok, outcome === 'success');
              assert.equal(tabs.end(e.id, e.ok, e.summary).exitCode, 0);
            }
            return { exitCode: 0, message: '' };
          } });
        let reads = 0;
        const run = runHeadlessGoalLoopPty({ binRoot: ctx.universeRoot, cwd: ctx.universeRoot,
          configDir: ctx.universeRoot, featurePrompt: 'PRIVATE TASK CONTENT',
          maxWaitSec: 1, maxHardWaitSec: 1, pollMs: 1, activityGraceSec: 100,
          childTabEmitter: emitter, ptyAvailable: () => true,
          spawn: (() => {
            if (outcome === 'spawn-error') throw new Error('Synthetic spawn failure');
            return { id: 'synthetic-child', write: () => {}, renderScreen: async () => 'working',
              renderScreenPng: async () => null, snapshot: () => 'working', drainDelta: () => '',
              isAlive: () => reads++ < 2, exitCode: outcome === 'success' ? 0 : 1, kill: () => {} };
          }) as never });
        if (outcome === 'spawn-error') await assert.rejects(run, /Synthetic spawn failure/);
        else await run;
        await emitter.flush();
        // Emitter transport is fail-soft, so assert its observable effects outside the transport too.
        assert.deepEqual(actions, outcome === 'spawn-error' ? [] : ['start', 'end']);
        assert.equal(journal.tabs.length, outcome === 'spawn-error' ? 0 : 1);
        if (outcome === 'success') {
          const tab = journal.tabs[0]!;
          const pane = journal.panes.find(p => p.id === tab.focusPaneId);
          assert.equal(pane?.tabId, tab.id, 'U1: the locally stored tab contains the child pane');
          assert.equal(pane?.kind, 'harness-child', 'U1: the real child is local, not a remote pane');
        }
        assert.equal(notices.length, outcome === 'spawn-error' ? 0 : 1);
        assert.equal(JSON.stringify(journal).includes('PRIVATE TASK CONTENT'), false);
        if (outcome !== 'spawn-error') {
          assert.equal(notices[0]!.includes(outcome === 'success' ? 'done:' : 'FAILED:'), true);
          for (const timer of timers) timer();
          assert.equal(journal.tabs.length, 0, 'Terminal tab is reclaimed by the existing close policy');
        }
        ctx.recorder.event('harness-local-tab', { outcome, actions, notices });
      }

      // Row E1: use a capsule when the main thread is exclusive, and switch bodies after two failures on the same body.
      const policy = loadElanImplementPolicy();
      const t0 = Date.parse('2026-12-22T00:00:00Z');
      const head = 'a'.repeat(40);
      const staleAt = new Date(t0 - 40 * 60_000).toISOString();
      const cells = new Map<string, CellView>([
        ['LAND-REPAIR-49733', { id: 'LAND-REPAIR-49733', status: 'yellow', updatedAt: staleAt }],
        ['LAND-REPAIR-49734', { id: 'LAND-REPAIR-49734', status: 'yellow', updatedAt: staleAt }],
      ]);
      const prs = new Map<number, PrView>([
        [49733, { number: 49733, head, branch: 'fix/49733', title: 'fixture 49733' }],
        [49734, { number: 49734, head, branch: 'fix/49734', title: 'fixture 49734' }],
      ]);
      const implRoot = join(ctx.universeRoot, 'elan-implement');
      const home = implementHome(implRoot, 'DSP');
      mkdirSync(home, { recursive: true });
      const seedState: ElanImplementState = {
        leases: [{
          cell: 'LAND-REPAIR-49734', pr: 49734, kind: 'repair', body: 'harness-child', door: 'harness-child',
          run: '', startHead: head, startedAt: staleAt, n: 2, tried: ['main-thread'],
          failedBodies: ['harness-child', 'harness-child'], pending: true, quietTicks: 0,
        }],
        closed: [],
      };
      writeFileSync(join(home, 'state.json'), JSON.stringify(seedState));
      const bodyStarts: string[] = [];
      let implNow = t0;
      const implWorld: ElanImplementWorld = {
        now: () => new Date(implNow),
        board: () => ({ version: '9.9.9', cells: [...cells.values()] }),
        openPrs: () => prs,
        commitsSince: () => 0,
        weights: () => ({ codex: 10 }),
        doors: {
          'main-thread': {
            async start(t) { bodyStarts.push(`main-thread:${t.cell}:refused`); return { refused: 'exclusive: main thread busy' }; },
            async observe() { return { state: 'ended' }; },
            async stop() {},
          },
          'harness-child': {
            async start(t) { bodyStarts.push(`harness-child:${t.cell}`); return { run: `capsule:${t.cell}` }; },
            async observe() { return { state: 'working' }; },
            async stop() {},
          },
          subagent: {
            async start(t) { bodyStarts.push(`subagent:${t.cell}:${t.brain ?? ''}`); return { run: `subagent:${t.cell}` }; },
            async observe() { return { state: 'working' }; },
            async stop() {},
          },
        },
      };
      const tick1 = await runElanImplementTick(implRoot, 'DSP', implWorld, policy);
      assert.equal(tick1.status, 'ok');
      implNow += 5 * 60_000;
      const tick2 = await runElanImplementTick(implRoot, 'DSP', implWorld, policy);
      assert.equal(tick2.status, 'ok');
      assert.equal(bodyStarts.includes('main-thread:LAND-REPAIR-49733:refused'), true, 'exclusive main-thread refuses');
      assert.equal(bodyStarts.includes('harness-child:LAND-REPAIR-49733'), true, `E1.2: expected capsule for exclusive main thread, observed ${JSON.stringify(bodyStarts)}`);
      assert.equal(bodyStarts.includes('subagent:LAND-REPAIR-49734:codex'), true, `E1.1: expected subagent after two harness-child failures, observed ${JSON.stringify(bodyStarts)}`);
      assert.equal(bodyStarts.includes('harness-child:LAND-REPAIR-49734'), false, `E1.1: expected no retry of twice-failed harness-child, observed ${JSON.stringify(bodyStarts)}`);

      // PROMISE-KEPT-M5-BODY-SUCCESS-RATE-WEIGHT samples rather than always
      // picking the highest rate. Give the competing body a measured zero rate
      // to exercise two actual failures deterministically, without changing assertions.
      const retryRoot = join(ctx.universeRoot, 'two-observed-failures');
      const retryHome = implementHome(retryRoot, 'DSP');
      mkdirSync(retryHome, { recursive: true });
      writeFileSync(join(retryHome, 'ledger.jsonl'), [
        ...Array.from({ length: 4 }, () => JSON.stringify({ at: new Date(t0).toISOString(), do: 'harvest', body: 'subagent' })),
        JSON.stringify({ at: new Date(t0).toISOString(), do: 'giveup', body: 'harness-child' }),
      ].join('\n') + '\n');
      const retryCell = 'LAND-REPAIR-49734';
      const initial: ElanImplementState = { leases: [{ cell: retryCell, pr: 49734, kind: 'repair',
        body: 'subagent', door: 'subagent', brain: 'codex', run: 'first-run', startHead: head,
        startedAt: staleAt, n: 1, tried: ['main-thread', 'subagent:codex'], quietTicks: 0 }], closed: [] };
      writeFileSync(join(retryHome, 'state.json'), JSON.stringify(initial));
      const retryStarts: string[] = [];
      const retryWorld: ElanImplementWorld = { ...implWorld,
        board: () => ({ version: '9.9.9', cells: [cells.get(retryCell)!] }),
        weights: () => ({ codex: 10, agy: 9, claude: 8 }),
        doors: { ...implWorld.doors,
          subagent: { async start(t) { retryStarts.push(`subagent:${t.brain}`); return { run: 'second-run' }; },
            async observe() { return { state: 'ended' }; }, async stop() {} },
          'harness-child': { async start() { retryStarts.push('harness-child'); return { run: 'third-run' }; },
            async observe() { return { state: 'working' }; }, async stop() {} },
        } };
      const firstFailure = await runElanImplementTick(retryRoot, 'DSP', retryWorld, policy);
      assert.equal(firstFailure.status, 'ok');
      assert.deepEqual(retryStarts, ['subagent:agy'], 'E1: one failure still allows a different brain on the same body');
      assert.deepEqual(firstFailure.state.leases[0]?.failedBodies, ['subagent']);
      implNow += 60_000;
      const secondFailure = await runElanImplementTick(retryRoot, 'DSP', retryWorld, policy);
      assert.equal(secondFailure.status, 'ok');
      assert.deepEqual(retryStarts, ['subagent:agy', 'harness-child'], 'E1: two observed failures switch bodies');
      assert.deepEqual(secondFailure.state.leases[0]?.failedBodies, ['subagent', 'subagent']);
      assert.equal(secondFailure.state.leases[0]?.body, 'harness-child');

      // U1: landing reads a clear review on the repaired #56819 head through
      // the shipped admission rule, rather than assuming that review is green.
      const reviewPolicy = loadReviewHoldPolicy();
      const reviewNow = Date.parse(reviewPolicy.absenceDelegation!.expiresAt) + 3_600_000;
      const repairedHead = 'b'.repeat(40);
      const reviewFacts: ReviewHoldFacts = { pr: 56819, head: repairedHead, title: 'repair #56819', labels: [],
        files: ['src/kit/elan-implement/index.ts'], landHold: null,
        pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 }, postLand: true,
        reviews: [{ head: repairedHead, verdict: 'pass', reviewer: 'reviewer', at: new Date(reviewNow).toISOString(), security: 0, must: 0 }],
        waivers: [], now: reviewNow, carries: () => ({ same: false, unmeasured: false, reason: 'changed' }), repairPush: () => false };
      const admission = reviewAdmission(reviewFacts, reviewPolicy);
      assert.equal(admission.admit, true, 'U1: reviewed repaired head is admitted');
      assert.equal(admission.admit && admission.via, 'clear', 'U1: admission reads the current head review');
      assert.equal(reviewAdmission({ ...reviewFacts, reviews: [] }, reviewPolicy).admit, false, 'U1: without the head review admission is refused');

      // No process creation semantics changed: setsid, double-fork, sync-busy, reaper,
      // Windows and inherited-fd edges are n/a; the scene replaces only the PTY device.
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
      if (previousSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
      else process.env.ELANOUS_STATE_DIR_SOURCE = previousSource;
    }
  },
}];
