import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import type { PatternPorts } from '../../../kit/union-spec/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-A-CHECKER-WORKS-IN-CHAT', title: 'A fresh reader checks a notice through chat',
  async run() {
    const source = 'Write a teacher notice using this plan: meeting April 14; bring a notebook; room 204.';
    const checks = ['Date matches the plan', 'Asks for a notebook', 'Names room 204'];
    const good = 'Meeting April 14. Bring a notebook to room 204.';
    const bad = 'Meeting April 15. Bring a notebook to room 204.';
    for (const mode of ['good', 'repair', 'invented'] as const) {
      const calls: { id: string; prompt: string }[] = [];
      let drafts = 0, readings = 0;
      const outside: Pick<PatternPorts, 'launch'> = {
        async launch({ task }) {
          calls.push({ id: task.taskId, prompt: task.prompt });
          if (task.taskId === 'reading-check') {
            readings++;
            const draft = mode === 'repair' && readings === 1 ? bad : good;
            return { ok: true, output: JSON.stringify({ checks: [
              { check: checks[0], status: mode === 'repair' && readings === 1 ? 'failed' : 'passed', quote: mode === 'invented' ? 'April 99' : draft.slice(0, 16) },
              { check: checks[1], status: 'passed', quote: 'Bring a notebook' },
              { check: checks[2], status: 'passed', quote: 'room 204' },
            ] }) };
          }
          if (task.prompt.includes('Judge the result of somebody else')) return { ok: true, output: '{"pass":true}' };
          drafts++;
          return { ok: true, output: mode === 'repair' && drafts === 1 ? bad : good };
        },
      };
      const result = await dispatchWorkTogether({ way: 'generator-verifier', question: source, checks, why: 'person-chose' }, { surface: 'chat' }, outside);
      const observed = JSON.stringify({ result, calls });
      if (mode === 'invented') {
        if (result.ok || !('record' in result) || result.record?.detail?.status !== 'not checked' || !result.final?.open.some(s => s.includes(checks[0]!)))
          return simWorldFailure(`E1 expected an invented quote to leave the named date check open and not checked; observed ${observed}`);
      } else if (!result.ok || !('record' in result) || result.record?.endReason !== 'done' || result.final?.answer !== good) {
        return simWorldFailure(`C1 C2 U1 expected the correct notice done; observed ${observed}`);
      }
      const readerCalls = calls.filter(c => c.id === 'reading-check');
      if (readerCalls.length !== (mode === 'repair' ? 2 : 1) || readerCalls.some((c, i) => !c.prompt.includes(source) || !c.prompt.includes(mode === 'repair' && i === 0 ? bad : good) || !checks.every(check => c.prompt.includes(check)) || c.prompt.includes('failedChecks')))
        return simWorldFailure(`C1 expected one independent reader call per round with source and all checks but no writer reasoning; observed ${observed}`);
      if (mode === 'repair') {
        const writerCalls = calls.filter(c => c.prompt.includes('failedChecks'));
        if (writerCalls.length !== 2 || !writerCalls[1]!.prompt.includes(checks[0]!) || !writerCalls[1]!.prompt.includes('Meeting April 15'))
          return simWorldFailure(`C2 U1 expected the wrong date check and quoted place sent back to the writer; observed ${observed}`);
      }
    }
    return { ok: true };
  },
}];
