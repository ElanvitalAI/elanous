import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runChecklistEvidence } from '../../../cli/release-checklist-read-cli.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { recordAction } from '../../../fed-state/actions.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { addItem, assignItem, HandPushWipError, listChecklist, setItemIfSnapshot, type ChecklistItem } from '../../../release-loop/checklist.js';
import type { HandPoolEntry } from '../../../seat/hand-pool.js';
import { liveSeatAssignDeps } from '../../../seat/seat-assign-live.js';
import { seatAssign, type SeatAssignDeps } from '../../../seat/seat-assign.js';
import { loadSeatAssignPolicy } from '../../../seat/seat-assign-policy.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const FORBIDDEN_SEATS = ['DEAD', 'EXITED', 'UNKNOWN', 'STALLED', 'BUSY', 'HELD'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POOL-ASSIGN-PICKS-BUSY-HAND',
  title: 'POOL skips unavailable hands and retries a WIP refusal without displacing work',
  async run(ctx) {
    const policy = loadSeatAssignPolicy().wip1;
    const now = Date.parse('2026-12-19T00:00:00Z') + ctx.seed;
    const item: ChecklistItem = { id: 'NEXT', title: 'Next', status: 'yellow', priority: 'P0',
      updatedAt: new Date(now).toISOString(), updatedBy: 'HQ' };
    const idle = (seat: string, since: number): HandPoolEntry =>
      ({ seat, since, home: 'HQ', state: 'idle', pane: 'IDLE', lent: false, closeCandidate: false });
    const { pane: _, ...unknown } = idle('UNKNOWN', 0);
    const dead: HandPoolEntry = { seat: 'DEAD', since: 0, home: 'HQ', state: 'no-pane', lent: false, closeCandidate: false };
    const exited: HandPoolEntry = { ...idle('EXITED', 0), pane: 'EXITED' };
    const unavailable = [dead, exited, unknown, { ...idle('STALLED', 1), stalled: true },
      { ...idle('BUSY', 2), cell: 'CLAIM' }, idle('HELD', 3)];
    const effects: string[] = [];
    const deps: SeatAssignDeps = {
      now: () => new Date(now), coordinators: () => ({ hq: 'HQ', spaces: [] }),
      federationSeats: () => new Set([...unavailable.map(h => h.seat), 'RACE', 'FREE']),
      findCell: () => ({ version: '0.4.23', item }), writers: () => [],
      handPool: () => [...unavailable, idle('FREE', 5), idle('RACE', 4)],
      heldCells: () => [{ ...item, id: 'OLD', owner: 'HELD/sub', priority: 'P1',
        updatedAt: new Date(now - policy.activeWindowMs - 1).toISOString() }],
      wip1Policy: () => policy,
      returnToBoard: id => { effects.push('return ' + id); return { ok: true, line: id }; },
      assign: (_v, _id, seat) => {
        effects.push('try ' + seat);
        if (seat === 'RACE') throw new HandPushWipError('WIP changed under lock');
        return { from: null, outcome: 'assigned' };
      },
      post: mail => { effects.push('mail ' + mail.to); return { id: 1 }; },
      wake: async seat => { effects.push('wake ' + seat); return { result: 'injected' }; },
      pool: () => ({ hosts: [], scope: 'test', source: 'code-default' }),
    };
    const input = { seat: 'POOL', actor: 'HQ', cellId: item.id };
    try {
      const picked = await seatAssign(input, deps);
      const empty = await seatAssign(input, { ...deps, handPool: () => unavailable });
      const deadOnly = await seatAssign(input, { ...deps, handPool: () => [dead, exited] });
      const refused = await seatAssign(input, { ...deps, handPool: () => [idle('RACE', 4)] });
      const checks: string[] = [];
      const global = await seatAssign(input, { ...deps, directiveRefusal: ({ seat }) => {
        checks.push(seat);
        return 'Assignment paused';
      } });
      const attempted = effects.filter(e => e.startsWith('try ')).map(e => e.slice(4));
      const forbiddenAttempted = attempted.filter(seat => (FORBIDDEN_SEATS as readonly string[]).includes(seat));
      const observed = { checks, global: !global.ok && global.code, picked: picked.ok && picked.seat, empty: !empty.ok && empty.code,
        deadOnly: !deadOnly.ok && deadOnly.code, refused: !refused.ok && refused.code, forbiddenAttempted, effects: [...effects] };
      ctx.recorder.event('pool-assign', observed);
      // C3: independently observe distinct writer/owner exclusion and fail-closed dependencies.
      const c3Effects: string[] = [];
      const c3Deps: SeatAssignDeps = {
        ...deps,
        federationSeats: () => new Set(['WRITER', 'OWNER', 'NEXT-HAND']),
        handPool: () => [idle('OWNER', 0), idle('WRITER', 1), idle('NEXT-HAND', 2)],
        heldCells: () => [{ ...item, id: 'OTHER', owner: 'OWNER/sub', writer: { seat: 'WRITER', at: new Date(now).toISOString(), by: 'HQ' } }],
        assign: (_v, _id, seat) => { c3Effects.push(seat); return { from: null, outcome: 'assigned' }; },
        post: mail => { c3Effects.push('mail ' + mail.to); return { id: 1 }; },
        wake: async seat => { c3Effects.push('wake ' + seat); return { result: 'injected' }; },
      };
      const c3Pick = await seatAssign(input, c3Deps);
      const pickEffects = c3Effects.join(',');
      c3Effects.length = 0;
      const noHeld = await seatAssign(input, { ...c3Deps, heldCells: undefined });
      const failedHeld = await seatAssign(input, { ...c3Deps, heldCells: () => { throw new Error('board unavailable'); } });
      const noPolicy = await seatAssign(input, { ...c3Deps, wip1Policy: undefined });
      const failedPolicy = await seatAssign(input, { ...c3Deps, wip1Policy: () => { throw new Error('policy unavailable'); } });
      const c3Ok = c3Pick.ok && c3Pick.seat === 'NEXT-HAND'
        && pickEffects === 'NEXT-HAND,mail NEXT-HAND,wake NEXT-HAND'
        && !noHeld.ok && !failedHeld.ok && !noPolicy.ok && !failedPolicy.ok && c3Effects.length === 0;
      ctx.recorder.event('pool-assign-c3', { c3Pick, pickEffects, noHeld, failedHeld, noPolicy, failedPolicy, c3Effects });
      const unitOk = c3Ok && observed.global === 'crown-directive' && checks.join(',') === 'RACE'
        && observed.picked === 'FREE' && observed.empty === 'pool-empty' && observed.deadOnly === 'pool-empty'
        && observed.refused === 'wip-1' && forbiddenAttempted.length === 0
        && effects.join(',') === 'try RACE,try FREE,mail FREE,wake FREE,try RACE';

      // C1: one actual non-shadow live assignment through the shipped seatAssign + liveSeatAssignDeps entry,
      // verifying persisted checklist/mail/action state and recording its run ID as cell evidence via runChecklistEvidence.
      const ownsTempRoot = !ctx.universeRoot;
      const liveRoot = ctx.universeRoot
        ? join(ctx.universeRoot, `live-s${ctx.seed}`)
        : mkdtempSync(join(tmpdir(), `pool-assign-live-s${ctx.seed}-`));
      const prevConfig = getElanousConfigDirOverride();
      const prevState = process.env.ELANOUS_STATE_DIR;
      const prevSource = process.env.ELANOUS_STATE_DIR_SOURCE;
      const prevSeatState = process.env.ELANOUS_SEAT_STATE;
      const prevFactTest = process.env.ELANOUS_FED_STATE_IN_TEST;
      let liveOk = false;
      let liveObserved: Record<string, unknown> = {};
      try {
        mkdirSync(liveRoot, { recursive: true });
        setElanousConfigDir(liveRoot, 'programmatic');
        process.env.ELANOUS_STATE_DIR = liveRoot;
        process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
        process.env.ELANOUS_SEAT_STATE = join(liveRoot, 'seat-state');
        process.env.ELANOUS_FED_STATE_IN_TEST = '1';

        const liveVersion = '0.4.28';
        const liveCellId = `POOL-LIVE-S${ctx.seed}`;
        const heldCellId = `POOL-HELD-S${ctx.seed}`;
        const evidenceCmd = 'bun test src/ux-sim/sim-world/supervisors/pool-assign-picks-busy-hand.test.ts';
        addItem(liveVersion, { id: heldCellId, title: 'Held WIP cell', priority: 'P1' });
        assignItem(liveVersion, heldCellId, 'HELD', { actor: 'HQ', reason: 'existing WIP' });
        addItem(liveVersion, { id: liveCellId, title: `Live POOL assignment · 완료 경계 증거 명령: ${evidenceCmd}`, priority: 'P1' });

        const live = liveSeatAssignDeps();
        const liveTried: string[] = [];
        const liveWakes: string[] = [];
        const liveLogs: Array<{ event: string; data: Record<string, unknown> }> = [];
        const liveDeps: SeatAssignDeps = {
          ...live,
          now: () => new Date(now),
          coordinators: () => ({ hq: 'HQ', spaces: [] }),
          federationSeats: () => new Set(['HQ', ...unavailable.map(h => h.seat), 'RACE', 'FREE']),
          handPool: () => [...unavailable, idle('FREE', 5), idle('RACE', 4)],
          heldCells: () => listChecklist(liveVersion).items,
          assign: (version, cellId, seat, options) => {
            liveTried.push(seat);
            if (seat === 'RACE') throw new HandPushWipError('WIP changed under lock');
            return live.assign(version, cellId, seat, options);
          },
          cellPrLink: () => ({}),
          writers: () => [],
          wake: async seat => { liveWakes.push(seat); return { result: 'injected' }; },
          pool: () => ({ hosts: [], scope: 'test', source: 'code-default' }),
          directiveRefusal: () => null,
          directiveCheck: () => null,
          writerHold: () => null,
          seatFit: () => ({ ok: true, rule: 'general', area: false }),
          targetVersion: () => liveVersion,
          liveStewardScope: () => null,
          log: (event, data) => { liveLogs.push({ event, data }); },
        };

        const liveAssigned = await seatAssign(
          { seat: 'POOL', actor: 'HQ', cellId: liveCellId, version: liveVersion, caller: 'sim-live' },
          liveDeps,
        );
        const afterAssign = listChecklist(liveVersion);
        const savedCell = afterAssign.items.find(row => row.id === liveCellId);
        const claimRow = afterAssign.history.find(h => h.id === liveCellId && h.field === 'claim' && h.to === 'FREE');

        let mailConfirmed = false;
        if (liveAssigned.ok) {
          const store = openMsgStore();
          try {
            const mail = store.getMessage(liveAssigned.mailId);
            mailConfirmed = Boolean(
              mail && mail.to.toUpperCase() === 'FREE' && mail.kind === 'assign'
              && (mail.refs ?? []).includes(`cell:${liveCellId}`),
            );
          } finally {
            store.close();
          }
        }

        const factsPath = join(liveRoot, 'fed-state', 'facts.jsonl');
        const actionRecorded = liveAssigned.ok && !liveAssigned.already
          ? recordAction({ kind: 'assign', by: 'HQ', cell: liveAssigned.cellId, to: liveAssigned.seat, ref: liveAssigned.version, source: 'seat-assign' }, factsPath)
          : false;
        const factConfirmed = actionRecorded && existsSync(factsPath)
          && readFileSync(factsPath, 'utf8').includes(`"cell":"${liveCellId}"`)
          && readFileSync(factsPath, 'utf8').includes(`"to":"FREE"`);

        const liveForbidden = liveTried.filter(seat => (FORBIDDEN_SEATS as readonly string[]).includes(seat));
        const liveRunId = `pool-assign-live-s${ctx.seed}`;
        const evidenceLogs: Record<string, unknown>[] = [];
        let evidenceRunId: string | null = null;
        let savedEvidence: string | null = null;
        if (liveAssigned.ok && liveAssigned.seat === 'FREE' && savedCell?.owner === 'FREE' && claimRow && mailConfirmed && factConfirmed) {
          const ev = runChecklistEvidence(liveVersion, liveCellId, {
            hqWriteAllowed: () => true,
            readItem: (version, id) => listChecklist(version).items.find(row => row.id === id),
            localHost: () => 'sim-host',
            execute: () => ({ status: 0 }),
            log: (data) => { evidenceLogs.push(data); },
            appendEvidence: (version, current, line) => {
              setItemIfSnapshot(version, current.id, { evidence: current.evidence ? `${current.evidence}\n${line}` : line }, 'HQ',
                { title: current.title, status: current.status, evidence: current.evidence, doneCriterion: current.doneCriterion, doneProof: current.doneProof });
            },
            now: () => new Date(now),
            runId: () => liveRunId,
            cwd: REPO_ROOT,
            registryHosts: () => [],
            hostHealth: () => null,
            headSha: () => '0'.repeat(40),
            treeClean: () => true,
            localTreeRunsTests: () => true,
            dispatch: () => { throw new Error('unexpected remote dispatch'); },
            logDispatch: () => {},
            remoteEventObserved: () => false,
          });
          evidenceRunId = ev.rc === 0 ? ev.runId : null;
          savedEvidence = listChecklist(liveVersion).items.find(row => row.id === liveCellId)?.evidence ?? null;
        }

        const liveLogSeen = liveLogs.some(entry => entry.event === 'seat.assign' && entry.data.seat === 'FREE' && entry.data.cellId === liveCellId);
        const evidenceLogSeen = evidenceLogs.some(entry => entry.runId === liveRunId && entry.cellId === liveCellId && entry.rc === 0);
        liveOk = liveAssigned.ok && liveAssigned.seat === 'FREE' && savedCell?.owner === 'FREE'
          && Boolean(claimRow) && mailConfirmed && factConfirmed && liveLogSeen
          && liveTried.join(',') === 'RACE,FREE' && liveForbidden.length === 0 && liveWakes.join(',') === 'FREE'
          && evidenceRunId === liveRunId && evidenceLogSeen
          && Boolean(savedEvidence?.includes(`runId ${liveRunId}`))
          && Boolean(savedEvidence?.includes(`칸 ${liveCellId}`))
          && Boolean(savedEvidence?.includes('rc 0'));

        liveObserved = {
          ok: liveAssigned.ok,
          seat: liveAssigned.ok ? liveAssigned.seat : liveAssigned.code,
          savedOwner: savedCell?.owner ?? null,
          claimRecorded: Boolean(claimRow),
          mailConfirmed,
          factConfirmed,
          liveLogSeen,
          liveTried,
          liveForbidden,
          liveWakes,
          evidenceRunId,
          evidenceLogSeen,
          evidenceHasRunId: Boolean(savedEvidence?.includes(`runId ${liveRunId}`)),
        };
        ctx.recorder.event('pool-assign-live', liveObserved);
      } finally {
        resetElanousConfigDir();
        if (prevConfig) setElanousConfigDir(prevConfig, 'programmatic');
        const restore = (key: string, value: string | undefined) => {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        };
        restore('ELANOUS_STATE_DIR', prevState);
        restore('ELANOUS_STATE_DIR_SOURCE', prevSource);
        restore('ELANOUS_SEAT_STATE', prevSeatState);
        restore('ELANOUS_FED_STATE_IN_TEST', prevFactTest);
        if (ownsTempRoot || existsSync(liveRoot)) rmSync(liveRoot, { recursive: true, force: true });
      }

      if (!unitOk || !liveOk) {
        return {
          ok: false,
          reason: !unitOk ? 'Unexpected POOL assignment or side effects' : 'Live POOL assignment or runId evidence check failed',
          diff: JSON.stringify({ observed, liveObserved }),
        };
      }
      return { ok: true };
    } finally {
      effects.length = 0;
    }
  },
}];
