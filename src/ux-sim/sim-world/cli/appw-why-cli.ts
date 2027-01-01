import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildBoundedInterviewCard, runBoundedInterview } from '../../../graph-runner/app-build/bounded-interview.js';
import { ruleAnswers } from '../../../app-questions/questions.js';
import { decideApp } from '../../../app-rules/decide.js';
import { loadAppRules } from '../../../app-rules/load.js';
import { makeDecisionFile, writeDecisionFile } from '../../../app-rules/decision-file.js';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-WHY-CLI', title: 'Read saved app decisions',
  async run(ctx) {
    const root = join(ctx.universeRoot, `why-${ctx.seed}`);
    const project = join(root, 'nexus', 'apps', 'booking');
    mkdirSync(project, { recursive: true });
    const card = buildBoundedInterviewCard({ ask: 'booking', assumptions: [], mode: 'bounded' });
    const resolution = await runBoundedInterview({ ask: 'booking', card, skip: true });
    const answers = ruleAnswers(resolution.selections);
    const rules = loadAppRules();
    const decision = decideApp(answers, rules);
    const sourced = Object.fromEntries(Object.entries(answers).map(([id, value]) => [id, { value, source: 'assumed' as const }]));
    writeDecisionFile(project, makeDecisionFile(sourced, decision, rules));
    const run = async (name: string) => {
      const child = spawnElanousBun(['--config-dir', root, 'app', 'why', name], { cwd: root, stateDir: root, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
      child.stdin.end();
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      return { out, err, code };
    };
    const actual = await run('booking');
    const file = makeDecisionFile(sourced, decision, rules);
    for (const [key, label] of Object.entries({ form: 'Form', sign_in: 'Sign-in', database: 'Database', place: 'Place' })) {
      const detail = file.fields[key];
      const expected = detail && `${label}: ${decision[key as 'form' | 'sign_in' | 'database' | 'place']}. ${detail.reason} [${detail.rule_id}] Change when: ${detail.leave_when}`;
      if (actual.code !== 0 || !expected || !actual.out.includes(expected)) return simWorldFailure(`expected exit 0 and ${expected}`, `observed ${JSON.stringify(actual)}`);
    }
    if (!actual.out.includes('(assumed)')) return simWorldFailure('expected assumed answers', `observed ${JSON.stringify(actual)}`);
    mkdirSync(join(root, 'nexus', 'apps', 'old'), { recursive: true });
    const old = await run('old');
    if (old.code !== 0 || !old.out.includes('Decided before reasons were kept')) return simWorldFailure('expected old app explanation and exit 0', `observed ${JSON.stringify(old)}`);
    ctx.recorder.event('decisions-readable', { old: true });
    return { ok: true };
  },
}];
