import { join } from 'node:path';
import { dispatchPtyShellTool } from '../../../boot/daemon-tools/pty-shell.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { bodies } from '../fleet/GOAL-SUBAGENT-TOOLS-PROOF.js';
import { ladderScene } from '../fleet/capsule-isolation-ladder.js';

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

const until = async (predicate: () => boolean) => {
  for (let i = 0; i < 100 && !predicate(); i++) await Bun.sleep(50); // source: #66578
  return predicate();
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66578-PROOF',
  title: 'A capsule body owns its shell while the main isolation result stays pinned',
  async run(ctx) {
    const mine = { cmd: 'echo pid=$$; echo started; sleep 300', yield_time_ms: 600 }; // source: #66578
    const neighbour = await dispatchPtyShellTool('PtyShellStart', mine) as { output: string };
    const neighbourId = /process_id=(\S+)/.exec(neighbour.output)?.[1];
    if (!neighbourId) return simWorldFailure('Neighbour shell did not start', 'The outside shell was not available for isolation verification.');
    try {
      const main = await ladderScene(join(ctx.universeRoot, 'main'), 'mixed');
      const { got } = await bodies(join(ctx.universeRoot, 'body'), {
        L2b: [
          ['PtyShellStart', mine],
          ['PtyShellPoll', { process_id: 'OWN' }],
          ['PtyShellList', {}],
          ['PtyShellKill', { process_id: neighbourId }],
        ],
      });
      const [start, poll, list, kill] = got.L2b ?? [];
      const bodyPid = Number(/pid=(\d+)/.exec(start ?? '')?.[1] ?? 0);
      const bodyEnded = bodyPid > 0 && await until(() => !alive(bodyPid));
      const neighbourKept = alive(Number(/pid=(\d+)/.exec(neighbour.output)?.[1] ?? 0));
      const bodyOwnsShell = start?.includes('started') === true
        && poll?.includes('status=running') === true
        && list?.includes('running') === true
        && !list?.includes(neighbourId)
        && kill?.includes('unknown process_id') === true;
      ctx.recorder.event('land-repair-66578', { main, got, bodyEnded, neighbourKept });
      return main.ok && bodyOwnsShell && bodyEnded && neighbourKept
        ? { ok: true }
        : { ok: false, reason: 'Body shell ownership or pinned main result failed', diff: JSON.stringify({ main, got, bodyEnded, neighbourKept }) };
    } finally {
      await dispatchPtyShellTool('PtyShellKill', { process_id: neighbourId, signal: 'SIGKILL' }).catch(() => undefined);
    }
  },
}];
