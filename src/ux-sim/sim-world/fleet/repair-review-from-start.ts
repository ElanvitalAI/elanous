// REPAIR-REVIEW-FROM-START: on 2026-12-23 a repair canary did its one-line work in 3 minutes. The review then read the test of the draft as
// something the body had added and asked to delete it. The body did, and the gate said «No focused repair tests found» until the end.
// The repository, the gate marker and the harness's review step are real. The reviewer is synthetic: it asks to delete every file that the
// diff shows as new and the goal did not ask for, which is what the real one did.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultSeams } from '../../../self-implement/seams.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function review(ctx: SimWorldScenarioContext, name: string, work: (cwd: string, git: (...args: string[]) => string) => void, repairing = true) {
  const root = join(ctx.universeRoot, name), cwd = join(root, 'checkout'), body = join(root, 'body');
  mkdirSync(cwd, { recursive: true }); mkdirSync(body, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main'); writeFileSync(join(cwd, 'other.txt'), 'main\n'); git('add', '.'); git('commit', '-qm', 'main');
  const base = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', base);
  git('switch', '-qc', 'the-pull-request');
  writeFileSync(join(cwd, 'probe.txt'), 'pending\n'); writeFileSync(join(cwd, 'probe.txt.test.js'), 'the test of the draft\n');
  git('add', '.'); git('commit', '-qm', 'the draft');
  writeFileSync(join(body, 'repair-gate.json'), JSON.stringify({ base, start: git('rev-parse', 'HEAD'), capMs: 1000 }));
  writeFileSync(join(cwd, 'probe.txt'), 'repaired\n');
  work(cwd, git);
  let prompt = '';
  const reviewer = async (asked: string) => {
    prompt = asked;
    const added = [...asked.matchAll(/^diff --git a\/(\S+) b\/\S+\nnew file mode/gm)].map(m => m[1]!).filter(f => f !== 'probe.txt');
    return [`VERDICT: ${added.length ? 'FAIL' : 'PASS'}`, 'MUST-FIX:', ...added.map(f => `- delete ${f}`), 'SHOULD-FIX:'].join('\n');
  };
  const seams = defaultSeams({ repoRoot: cwd, llmReview: reviewer, repairGateEnv: repairing ? { ELANOUS_ELAN_BODY: 'child-harness', TMPDIR: body } : {} } as Parameters<typeof defaultSeams>[0]);
  const r = await seams.reviewDiff!(cwd, { runId: 'sim', goal: 'Correct the marker in probe.txt', round: 0 } as never);
  ctx.recorder.event('review', { name, verdict: r.verdict, mustFix: r.mustFix } as never);
  return { mustFix: r.mustFix, deletes: /deleted file mode[\s\S]*the test of the draft/.test(prompt), named: prompt.includes('These files were in the pull request before the run: probe.txt, probe.txt.test.js'), main: prompt.includes('newer main') };
}
const verdict = (got: unknown, want: unknown, reason: string) => JSON.stringify(got) === JSON.stringify(want) ? { ok: true as const } : { ok: false as const, reason, diff: JSON.stringify({ got, want }) };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-REVIEW-KEEPS-THE-TEST', title: 'The review of a repair does not ask to delete a test that was in the pull request before',
  async run(ctx) {
    const plain = await review(ctx, 'plain', () => {});
    const synced = await review(ctx, 'synced', (cwd, git) => {
      git('commit', '-qam', 'repair'); git('switch', '-q', 'main'); writeFileSync(join(cwd, 'other.txt'), 'newer main\n'); writeFileSync(join(cwd, 'new-on-main.txt'), 'x\n');
      git('add', '.'); git('commit', '-qm', 'newer main'); git('update-ref', 'refs/remotes/origin/main', 'HEAD'); git('switch', '-q', 'the-pull-request'); git('merge', '-q', '--no-edit', 'main');
    });
    return verdict([plain, synced], [{ mustFix: [], deletes: false, named: true, main: false }, { mustFix: [], deletes: false, named: true, main: false }], 'the review asked for the removal of what the run did not add');
  },
}, {
  id: 'REPAIR-REVIEW-STILL-FINDS-EXTRAS', title: 'What the repair itself added or deleted is still in front of the reviewer',
  async run(ctx) {
    const extra = await review(ctx, 'extra', cwd => writeFileSync(join(cwd, 'notes-nobody-asked-for.md'), 'x\n'));
    const gone = await review(ctx, 'gone', cwd => rmSync(join(cwd, 'probe.txt.test.js')));
    const newWork = await review(ctx, 'new-work', () => {}, false);
    return verdict([extra.mustFix, gone.deletes, newWork.mustFix], [['delete notes-nobody-asked-for.md'], true, ['delete probe.txt.test.js']], 'the review lost sight of something the run did');
  },
}];
