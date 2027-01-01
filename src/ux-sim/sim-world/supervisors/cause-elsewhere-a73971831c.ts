import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { checkByReading } from '../../../kit/union-spec/check-by-reading.js';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import { runFourteenDemandChecks } from '../fleet/six-ways-asked-fourteen-demands.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-A73971831C',
  title: 'A repeated demand is not an answer',
  async run(ctx) {
    const fixture = parse(readFileSync(resolve('docs/evidence/six-ways/asked-fourteen-demands/question.yaml'), 'utf8'));
    const checkName = '14번 요구에 구체적으로 응답하거나 미충족을 명시';
    const demand = '매주 백업 복원 시험을 실시할 것';
    const check = checkByReading(`${fixture.question}\n${fixture.facts}`, [checkName], { needs: { verbs: ['research'] } }, async () => ({
      ok: true, output: JSON.stringify({ checks: [{ check: checkName, status: 'passed', quote: demand }] }),
    }));
    const repeated = await check(checkName, `14. ${demand}`);
    ctx.recorder.event('repeated-demand', { repeated });
    if (repeated.status !== 'not checked') return simWorldFailure(`C1 expected not checked for a repeated demand; got ${repeated.status}`);
    const shipped = await dispatchWorkTogether({ way: 'generator-verifier', question: fixture.question, facts: [fixture.facts], checks: [checkName], why: 'person-chose' }, { surface: 'chat' }, {
      async launch({ task }) {
        if (task.taskId === 'reading-check') return { ok: true, output: JSON.stringify({ checks: [{ check: checkName, status: 'passed', quote: demand }] }) };
        if (task.prompt.includes('Judge the result of somebody else')) return { ok: true, output: JSON.stringify({ pass: true }) };
        return { ok: true, output: `14. ${demand}` };
      },
    });
    ctx.recorder.event('shipped-entry', { shipped });
    if (!('record' in shipped) || shipped.record?.detail?.status !== 'not checked' || shipped.record.detail.openChecks?.[0]?.check !== checkName)
      return simWorldFailure(`U1 expected the shipped entry to leave the repeated demand unchecked; got ${JSON.stringify(shipped)}`);
    const paraphrase = '14. 매주 백업을 복원하여 시험해야 합니다.';
    const tasks: string[] = [];
    const paraphrased = await dispatchWorkTogether({ way: 'generator-verifier', question: fixture.question, facts: [fixture.facts], checks: [checkName], why: 'person-chose' }, { surface: 'chat' }, {
      async launch({ task }) {
        tasks.push(task.taskId);
        if (task.taskId === 'reading-check') return { ok: true, output: JSON.stringify({ checks: [{ check: checkName, status: 'passed', quote: paraphrase }] }) };
        if (task.taskId === 'reading-substance') return { ok: true, output: JSON.stringify({ checks: [{ check: checkName, status: 'restates', quote: paraphrase }] }) };
        if (task.prompt.includes('Judge the result of somebody else')) return { ok: true, output: JSON.stringify({ pass: true }) };
        return { ok: true, output: paraphrase };
      },
    });
    ctx.recorder.event('paraphrased-demand', { paraphrased, tasks });
    if (!tasks.includes('reading-substance') || !('record' in paraphrased) || paraphrased.record?.detail?.status !== 'not checked' || paraphrased.record.detail.openChecks?.[0]?.check !== checkName)
      return simWorldFailure(`C1 expected independent substance review to leave a paraphrased demand unchecked; got ${JSON.stringify({ tasks, paraphrased })}`);
    const existing = await runFourteenDemandChecks(ctx);
    if (!existing.ok) return existing;
    return { ok: true };
  },
}];