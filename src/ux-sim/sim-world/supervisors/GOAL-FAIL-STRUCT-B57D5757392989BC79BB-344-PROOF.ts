import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { restartSteward } from '../ops/fu-recovery-b57d5757392989bc79bb-19.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ref = 'loop-agents/steward-mail/last-tick.json';
const stale = `Organ tick stale:${ref}`;
const now = Date.parse('2026-12-21T08:32:00Z');
const head = 'a'.repeat(40);

/** Replay the interrupted max-wait claim, then ask the production watcher about its tick. */
export async function replay(root: string, disableRestart = false) {
  const restart = await restartSteward(root, { disableRestart });
  const caught = catchTick(root, now, {
    decisions: [], snapshot: { at: now, count: 0 }, hosts: () => ['left', 'right'],
    git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '25' }),
    door: () => ({ rc: 0, out: '' }),
  });
  return { restart, active: caught.result.active, stale: caught.result.active.includes(stale) };
}

export async function evaluateScene(root: string, disableRestart = false) {
  const result = await replay(root, disableRestart);
  if (result.stale || result.restart.after !== '2026-12-21T08:31:00.000Z' ||
      result.restart.starts.join(',') !== 'steward-mail condition,steward-mail max-wait')
    return { result, verdict: simWorldFailure(JSON.stringify(result), 'Expected one overdue fire and a fresh organ tick') };
  return { result, verdict: { ok: true as const } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-B57D5757392989BC79BB-344-PROOF',
  title: 'Interrupted steward-mail deadline resumes before the organ goes stale',
  async run({ universeRoot, recorder }) {
    const broken = await evaluateScene(join(universeRoot, 'disabled'), true);
    const repaired = await evaluateScene(join(universeRoot, 'repaired'));
    recorder.event('repair-disabled', broken);
    recorder.event('restart-repaired', repaired);
    if (!broken.result.stale || broken.result.restart.before !== broken.result.restart.after || broken.verdict.ok)
      return simWorldFailure(JSON.stringify(broken), 'Interrupted trigger without restart must make the same assertion RED');
    return repaired.verdict;
  },
}];
