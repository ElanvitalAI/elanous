// M5-RUN-ORGAN-WORK-LIVE-WIRE — Wire runOrganWork into live organ execution with ticks as triggers only.
// Drives the real triggerOrganWork + runOrganWork + organTick + loadOrgans paths against fake bash/files in ctx.universeRoot.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick } from '../../../kit/elan-organ/tick.js';
import { organsStateRoot, readOrganMemory, readOrganState } from '../../../kit/elan-organ/store.js';
import { triggerOrganWork } from '../../../kit/elan-organ/trigger-work.js';
import { missingOrgansPath } from '../../../kit/elan-resident/contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'M5-RUN-ORGAN-WORK-LIVE-WIRE',
    title: 'Wire runOrganWork into live organ execution with ticks as triggers only',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, 'state');
      mkdirSync(stateRoot, { recursive: true });
      const row = loadOrgans(undefined, undefined, []).find(x => x.name === 'land-stage');
      if (!row?.spec || row.spec.level !== 'live') {
        return simWorldFailure(`expected live land-stage organ, got ${row?.spec?.level ?? 'missing'}`, 'organ-missing');
      }
      const spec = { ...row.spec, verbs: row.spec.verbs.slice(0, 1) };
      const now = new Date(Date.UTC(2026, 11, 22, 0, ctx.seed, 0));
      const facts = {
        pending: [{ id: 'observation', since: now.toISOString() }],
        members: { convener: 'up', doctor: 'up' },
        hands: null,
      } as const;

      const calls: string[] = [];
      let lockObservedDuringWork: boolean | null = null;
      let slotStatusDuringWork: string | undefined;
      let reentryError = '';
      const result = await triggerOrganWork(spec, stateRoot, facts, now, {
        now: () => now,
        runBash: async command => {
          calls.push(command.includes('verbs/watch.ts') ? 'collect' : 'unexpected');
          lockObservedDuringWork = existsSync(join(organsStateRoot(stateRoot), 'hand-board.lock'));
          slotStatusDuringWork = readOrganState(stateRoot, spec.id)?.slots[0]?.status;
          try {
            await triggerOrganWork(spec, stateRoot, facts, now, { now: () => now });
          } catch (err) {
            reentryError = err instanceof Error ? err.message : String(err);
          }
          return {
            exitCode: 0,
            stdout: JSON.stringify({ outcome: 'done', result: { met: true }, evidence: { method: 'sim' } }),
            stderr: '',
          };
        },
      });

      const runMoves = result.moves.filter(m => m.kind === 'run').map(m => `${m.slot}:${m.shadow}`);
      const unitsDone = readOrganMemory(stateRoot, spec.id).map(n => n.unitsDone);
      if (JSON.stringify(calls) !== JSON.stringify(['collect'])
          || lockObservedDuringWork !== false
          || slotStatusDuringWork !== 'running'
          || !reentryError.includes('already in progress')
          || JSON.stringify(runMoves) !== JSON.stringify(['slot-1:false'])
          || JSON.stringify(unitsDone) !== JSON.stringify([['observation']])
          || JSON.stringify(result.note?.verbsRun) !== JSON.stringify({ collect: 1 })
          || result.state.phase !== 'dormant') {
        return simWorldFailure(
          `live run mismatch: ${JSON.stringify({ calls, lockObservedDuringWork, slotStatusDuringWork, reentryError, runMoves, unitsDone, verbsRun: result.note?.verbsRun, phase: result.state.phase })}`,
          'live-run-mismatch',
        );
      }

      // Tick must act only as a trigger: passing `work` inside organTick is refused with 0 inline executions,
      // and a plain trigger tick produces only claim moves (0 run moves).
      let inlineExecutions = 0;
      let tickRefusal = '';
      try {
        await organTick(spec, null, facts, emptyBoard(), now, { work: () => { inlineExecutions++; } } as unknown as Parameters<typeof organTick>[5]);
      } catch (err) {
        tickRefusal = err instanceof Error ? err.message : String(err);
      }
      const triggerOnly = await organTick(spec, null, facts, emptyBoard(), now);
      const triggerMoveKinds = triggerOnly.moves.map(m => m.kind);
      const tickRunCount = triggerOnly.moves.filter(m => m.kind === 'run').length;
      if (inlineExecutions !== 0 || !tickRefusal.includes('outside the tick')
          || JSON.stringify(triggerMoveKinds) !== JSON.stringify(['convene', 'open-channel', 'elect', 'split'])
          || tickRunCount !== 0) {
        return simWorldFailure(
          `tick-only trigger mismatch: ${JSON.stringify({ inlineExecutions, tickRefusal, triggerMoveKinds, tickRunCount })}`,
          'tick-executed-work',
        );
      }

      // Edge: level: shadow remaining on an installed organ fails lint.
      const shadowRepo = join(ctx.universeRoot, 'shadow-repo');
      const shadowOrganDir = join(shadowRepo, 'graphs/loop-agents/_organs', spec.id);
      mkdirSync(shadowOrganDir, { recursive: true });
      writeFileSync(
        join(shadowOrganDir, 'organ.yaml'),
        readFileSync(join(row.dir, 'organ.yaml'), 'utf8').replace('level: live', 'level: shadow'),
      );
      const shadowLoaded = loadOrgans(shadowRepo, undefined, []);
      const shadowErrors = shadowLoaded[0]?.errors.join(' | ') ?? '';
      if (shadowLoaded[0]?.spec !== null || !shadowErrors.includes('level: shadow')) {
        return simWorldFailure(`expected shadow lint failure, got ${JSON.stringify({ spec: shadowLoaded[0]?.spec, shadowErrors })}`, 'shadow-lint-missed');
      }

      // Edge: consecutive zero-output generations escalate to supervisor intervention.
      const broken = { ...spec, verbs: [{ ...spec.verbs[0]!, call: null }] };
      const firstEmpty = await triggerOrganWork(broken, stateRoot, facts, now, { now: () => now });
      const secondEmpty = await triggerOrganWork(broken, stateRoot, facts, now, { now: () => now });
      const escalated = secondEmpty.missing.find(m => m.kpi === 'organ_output')?.organ;
      const missingLog = existsSync(missingOrgansPath(stateRoot)) ? readFileSync(missingOrgansPath(stateRoot), 'utf8') : '';
      if (firstEmpty.note?.unitsDone.length !== 0
          || firstEmpty.missing.some(m => m.kpi === 'organ_output')
          || escalated !== 'run-doctor'
          || !missingLog.includes('No output in generations 2 and 3')) {
        return simWorldFailure(
          `empty generation escalation mismatch: ${JSON.stringify({ firstUnits: firstEmpty.note?.unitsDone, escalated, missingLog })}`,
          'empty-gen-escalation-missed',
        );
      }

      ctx.recorder.step('trigger-organ-work');
      ctx.recorder.step('verify-tick-trigger-only');
      ctx.recorder.step('verify-shadow-lint-and-escalation');
      ctx.recorder.event('live-organ-work', {
        liveRuns: calls.length,
        tickExecutions: inlineExecutions + tickRunCount,
        shadow: false,
        escalatedTo: escalated,
      });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: calls.length, costUsd: 0, timeMs: 1 });
      return { ok: true };
    },
  },
];
