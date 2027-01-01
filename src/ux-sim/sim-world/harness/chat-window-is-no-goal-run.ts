import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { activeRunsForGoal, preLaunchGate } from '../../../execution-loop/launch-gate.js';
import { loadRunLedger } from '../../../self-implement/run-ledger.js';
import type { SimWorldScenario } from '../types.js';

const CHAT = 'run-11111111-1111-4111-8111-111111111111', WORK = 'run-22222222-2222-4222-8222-222222222222';

/** 12-21 to 12-29: one chat window with a run number stood open, and every launch read «active runs unknown». */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-WINDOW-IS-NO-GOAL-RUN', title: 'With a chat window open for days, a goal asked for twice is still stopped and a new one still starts',
  run: async ({ universeRoot, recorder }) => {
    const dir = join(universeRoot, 'state/run-ledger'); mkdirSync(dir, { recursive: true });
    const write = (runId: string, rows: object[]) => writeFileSync(join(dir, `${runId}.jsonl`), rows.map(row => `${JSON.stringify({ timestamp: '2026-12-21T05:39:14.383Z', runId, ...row })}\n`).join(''));
    write(CHAT, [{ event: 'child-first-llm-call', data: { status: 'observed' } }, { event: 'child-first-tool-call', data: { status: 'observed' } }]);
    write(WORK, [{ event: 'start', goalId: 'goal-running', data: {} }]);
    const open = (runId: string, kind: string) => ({ runId, status: 'running' as const, presence: 'ledger-live-and-pty-observed' as const, reason: 'scene', lifecycle: 'live' as const,
      lastActivityTimestamp: null, ptyUpdatedAt: null, ledgerDirectories: [dir], ptyRefs: [{ instance: 'prod', id: `${kind}:1`, kind }] });
    const deps = { queryRuns: () => ({ entries: [open(CHAT, 'tui'), open(WORK, 'mission')], completeness: 'complete', pty: { unreadable: [] } }) as never, loadLedger: loadRunLedger };
    const seen = { again: preLaunchGate({ goalId: 'goal-running' }, deps).action, fresh: preLaunchGate({ goalId: 'goal-new' }, deps).action, running: activeRunsForGoal('goal-new', deps) };
    recorder.event('launch-gate', seen);
    return { ok: JSON.stringify(seen) === JSON.stringify({ again: 'blocked-duplicate', fresh: 'proceed', running: [] }), diff: JSON.stringify(seen) };
  },
}];
