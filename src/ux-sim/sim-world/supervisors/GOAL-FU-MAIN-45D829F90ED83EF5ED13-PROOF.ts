import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { runResearchQuestionLadder } from '../../../auto-research/research-turn.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const testName = 'the production no-options call uses the default generator and native axis bridge';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-45D829F90ED83EF5ED13-PROOF',
  title: 'Default research turn completes three synthetic fanout calls',
  async run(ctx) {
    const calls: string[] = [];
    let axesCalls = 0;
    const questions = ([1, 2, 3, 4, 5, 6] as const).map(level => ({
      id: `q${level}`, level, prompt: `Question ${level}`,
      searchTerms: [`fixture term ${level}`], sectionId: 'findings',
    }));
    const result = await runResearchQuestionLadder('Explain this research event', {
      generateContract: async () => JSON.stringify({
        deliverable: 'Sourced answer', format: 'Memo',
        sections: [{ id: 'findings', title: 'Findings', purpose: 'Answer with sources.' }],
        completionCriteria: ['Support claims or state uncertainty.'],
      }),
      generate: async () => JSON.stringify({ questions }),
      invokeAxes: async axes => {
        axesCalls++;
        return { plan: [], axes: axes.map(axis => ({ questionId: axis.id,
          evidence: ['one.example', 'two.example'].map(host => ({
            questionId: axis.id, sourceKind: 'web-search:fixture', source: `https://${host}/${axis.id}`,
            content: `Finding for ${axis.id} at ${host}`, outcome: 'complete' as const, truncated: false,
          })) })) };
      },
      researchFanoutWorker: async angle => {
        calls.push(angle.id);
        return { text: `${angle.label}: fixture finding`, sources: [{ url: `https://${angle.id}.example/primary` }] };
      },
      routeOutput: () => ({ weight: 'light', weightSource: 'estimated', format: 'text',
        observation: { resultChars: 0, axisCount: 6, estimatedWeight: 'light' } }),
      allowOutputSkill: false,
    });
    const observed = { ok: result.ok, axesCalls, calls: [...calls].sort(), questions: result.ladder.questions.length,
      evidence: result.ladder.evidence.length, output: result.output };
    ctx.recorder.event('research-turn-synthetic', observed);
    if (!observed.ok || observed.axesCalls !== 1 || observed.questions !== 6 || observed.evidence !== 12
      || JSON.stringify(observed.calls) !== JSON.stringify(['counterevidence', 'news-filings', 'primary-data'])
      || !observed.output.includes('https://primary-data.example/primary')
      || !observed.output.includes('https://news-filings.example/primary')
      || !observed.output.includes('https://counterevidence.example/primary')) {
      return simWorldFailure('Synthetic research turn did not produce the three expected fanout results', JSON.stringify(observed));
    }

    // The separate no-options regression owns the default LLM and native bridge mocks from #58673.
    // source: src/ux-sim/sim-world/supervisors/fu-main-45d829f90ed83ef5ed13-rest-remaining.ts
    const regression = spawnSync(process.execPath, ['test', 'src/auto-research/research-turn-default-options.test.ts', '--test-name-pattern', `^${testName}$`], {
      cwd: repo, encoding: 'utf8', timeout: 120_000,
    });
    const output = `${regression.stdout ?? ''}\n${regression.stderr ?? ''}`;
    ctx.recorder.event('research-turn-default-options-regression', { status: regression.status, signal: regression.signal, output });
    if (regression.error || regression.signal || regression.status !== 0 || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
      return simWorldFailure('The named no-options regression did not pass', regression.error?.message ?? output.slice(-2000));
    }
    return { ok: true };
  },
}];
