// THE-GRID-MEASURES-A-CHECK — generator-verifier needs somebody who measures its checks. No caller did, so every such document ended «not checked» after its first result (12-29).
// The grid already looks up each quoted line of an answer; here the same measuring answers the pattern. Real pattern, real measuring, a small repository, made-up members.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gridCheck, QUOTES_STAND } from '../../../kit/grid/evidence.js';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const doc = (checks: string[]): string => JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'measured' }, spec: { goal: 'Say what it is called', topology: { pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks }, maxRounds: 3 },
  bodies: { maker: { needs: { verbs: ['research'] } }, checker: { needs: { verbs: ['verify'] } } }, failure: { retry: 0 }, output: { kind: 'report' } } });

async function measures(root: string): Promise<unknown> {
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true }); git(repo, 'init', '-q'); writeFileSync(join(repo, 'facts.ts'), "const first = 'one';\nconst name = 'old';\nconst marks = /[\",\\r\\n]/;\n"); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
  // What lies in the folder and is not in the commit is no evidence.
  writeFileSync(join(repo, 'facts.ts'), "const first = 'one';\nconst name = 'not in the commit';\n");
  const play = async (checks: string[], says: string[], at = repo) => {
    const asked: { who: string; prompt: string }[] = []; let made = 0;
    const r = await runUnionDocument(doc(checks), { now: () => 0, record() {}, check: gridCheck(at), launch: async ({ needs, task }) => {
      const who = needs.verbs[0]!; asked.push({ who, prompt: task.prompt }); return { ok: true, output: who === 'verify' ? '{"pass":true}' : says[Math.min(made++, says.length - 1)]! }; } });
    return { asked, who: asked.map(a => a.who), detail: r.record.detail!, end: r.record.endReason };
  };
  // C1: a quote that does not stand there goes back to the maker with what does stand there; the checker is asked only when the measuring holds.
  const a = await play([QUOTES_STAND], ["facts.ts:2 const name = 'new';", "It is old.\\nfacts.ts:2 const name = 'old';"]);
  assert.deepEqual([a.end, a.who], ['done', ['research', 'research', 'verify']], JSON.stringify(a.detail)); assert.match(a.asked[1]!.prompt, /const name = 'old'/u);
  // C2: a line of the source that itself holds \\n stands there, whether the answer gives it as it is or its line breaks were turned into real ones on the way. Another line does not.
  const line = 'facts.ts:3 const marks = /[",\\r\\n]/;'; for (const said of [line, `It is old.\\n${line}`, line.replaceAll('\\n', '\n')]) assert.equal((await play([QUOTES_STAND], [said])).end, 'done', said);
  assert.equal((await play([QUOTES_STAND], ['facts.ts:3 const marks = /[",\\r\\t]/;'])).end, 'failed');
  // E1: words of the folder that are in no commit, a place that does not exist, and an answer without any place are not taken.
  for (const bad of ["facts.ts:2 const name = 'not in the commit';", 'gone.ts:1 const x = 1;', 'It is old, believe me.']) { const b = await play([QUOTES_STAND], [bad]); assert.equal(b.end, 'failed', bad); assert.ok(!b.who.includes('verify'), bad); assert.equal(b.detail.status, 'unchanged failure', bad); }
  // E2: a check nobody can measure is said to be so. It is not passed, and the opinion of the checker does not stand in for it.
  const c = await play(['focused-tests'], ['whatever']); assert.deepEqual([c.end, c.detail.status, c.who], ['failed', 'not checked', ['research']]); assert.match(c.detail.openChecks![0]!.evidence, /nothing here measures «focused-tests»/u);
  // E3: outside of a repository nothing is measured, and it says so.
  const out = join(root, 'plain'); mkdirSync(out); git(out, 'init', '-q'); const d = await play([QUOTES_STAND], ['x'], out); assert.equal(d.detail.status, 'not checked'); assert.match(d.detail.openChecks![0]!.evidence, /no checkout/u);
  return { rounds: a.who, unmeasured: c.detail.openChecks };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'THE-GRID-MEASURES-A-CHECK', title: 'The measuring of the grid answers the checks of generator-verifier', async run(ctx) {
  try { ctx.recorder.event('check', { seen: await measures(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return simWorldFailure(String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 900), 'the checks of a pattern are not measured'); }
} }];
