// SMART-MERGE-LLM-NO-PUSH-ON-OWN-CHANGE — real temp git worlds through smartRefresh (the finisher's LLM capsule entry):
//  ① #46890 shape: the PR adds a `uv` block under `windows:` · the LLM moves it (same lines, re-indented) under another parent
//     → conflict card · branch unchanged;  ② a rewritten PR value → card · unchanged;  ③ #40165 shape: both sides add the same
//     test, the LLM keeps both assertions → pushed;  ④ the LLM keeps the PR line and adds main's beside it → pushed;
//  ⑤ dry run (push:false) with the rewritten value → merged, nothing pushed (the check is a push guard).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as guardianScenarios } from '../guardian/smart-merge-llm-no-push-on-own-change.js';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { llmOwnChangeMoved, smartRefresh } from '../../../kit/smart-merge/smart-refresh.js';
import { simWorldScenarios as anchorScenarios } from '../ops/smart-merge-anchor-position.js';
import type { SimWorldScenario } from '../types.js';

const BASE_YAML = 'platforms:\n  windows:\n    arch: x64\n  linux:\n    arch: x64\n';
const PR_YAML = 'platforms:\n  windows:\n    arch: x64\n    uv:\n      asset: uv-win-x64.zip\n  linux:\n    arch: x64\n';
const MAIN_YAML = 'platforms:\n  windows:\n    arch: arm64\n  linux:\n    arch: x64\n';
const MOVED = 'platforms:\n  windows:\n    arch: arm64\n  linux:\n    arch: x64\n    uv:\n      asset: uv-win-x64.zip\n';
const KEPT = 'platforms:\n  windows:\n    arch: arm64\n    uv:\n      asset: uv-win-x64.zip\n  linux:\n    arch: x64\n';
const HEAD_TS = "import { expect, test } from 'bun:test';\n";
const parity = (line: string) => `\ntest('parity counts hits', () => {\n  const parsed = { hits: 7 };\n  ${line}\n  expect(typeof parsed.hits).toBe('number');\n});\n`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SMART-MERGE-LLM-NO-PUSH-ON-OWN-CHANGE',
  title: 'an LLM merge that moves (re-indents) or rewrites the PR-own lines is not pushed; one that keeps them in place is pushed',
  async run(ctx) {
    const guardianRoot = join(ctx.universeRoot, 'guardian'); mkdirSync(guardianRoot);
    const guardian = await guardianScenarios[0]!.run({ ...ctx, universeRoot: guardianRoot });
    if (!guardian.ok) return guardian;
    const anchor = await anchorScenarios[0]!.run(ctx);
    if (!anchor.ok) return anchor;
    const worlds: GitWorld[] = [];
    const yamlWorld = () => {
      const w = new GitWorld({ 'graphs/policies/desktop-win.yaml': BASE_YAML }); worlds.push(w);
      const h = w.onBranch('pr', { 'graphs/policies/desktop-win.yaml': PR_YAML }, 'pr', 'main');
      w.onMain({ 'graphs/policies/desktop-win.yaml': MAIN_YAML });
      return { w, input: { repo: w.land, pr: 46890, head: h, branch: 'pr', lockDir: w.lockDir } };
    };
    try {
      const a = yamlWorld();
      const moved = await smartRefresh({ ...a.input, llm: async () => MOVED });
      const afterMoved = a.w.show('pr', 'graphs/policies/desktop-win.yaml');
      // the own-change check alone on the same move (a merge commit main ⊕ head carrying MOVED · whatever the revert guard says)
      const mainSha = a.w.remoteHead('main');
      a.w.checkout('mv', a.input.head);
      a.w.a(['merge', '-q', '--no-edit', '-s', 'ours', mainSha]);
      a.w.write({ 'graphs/policies/desktop-win.yaml': MOVED });
      const movedCommit = a.w.commit('llm moved block');
      a.w.a(['push', '-q', 'origin', 'mv']);
      const ownOnly = llmOwnChangeMoved(gitAt(a.w.origin), mainSha, a.input.head, movedCommit);
      const b = yamlWorld();
      const rewrite = await smartRefresh({ ...b.input, llm: async () => KEPT.replace('uv-win-x64.zip', 'undefined') });
      const afterRewrite = b.w.show('pr', 'graphs/policies/desktop-win.yaml');
      const dropped = yamlWorld();
      const deletion = await smartRefresh({ ...dropped.input, llm: async () => MAIN_YAML });
      const afterDeletion = dropped.w.show('pr', 'graphs/policies/desktop-win.yaml');
      const c = new GitWorld({ 'src/bench.test.ts': HEAD_TS }); worlds.push(c);
      const hc = c.onBranch('b', { 'src/bench.test.ts': HEAD_TS + parity('expect(parsed.hits).toBe(7);') }, 'pr', 'main');
      c.onMain({ 'src/bench.test.ts': HEAD_TS + parity('expect(parsed.hits).not.toBe(0);') });
      const both = await smartRefresh({ repo: c.land, pr: 40165, head: hc, branch: 'b', lockDir: c.lockDir, llm: async () => HEAD_TS + parity('expect(parsed.hits).not.toBe(0);\n  expect(parsed.hits).toBe(7);') });
      const d = yamlWorld();
      const keep = await smartRefresh({ ...d.input, llm: async () => KEPT });
      const afterKeep = d.w.show('pr', 'graphs/policies/desktop-win.yaml');
      const e = yamlWorld();
      const dry = await smartRefresh({ ...e.input, push: false, llm: async () => KEPT.replace('uv-win-x64.zip', 'undefined') });
      const afterDry = e.w.show('pr', 'graphs/policies/desktop-win.yaml');
      // ⑥ #46943#2: `git show` failure when reading the head file in llmOwnChangeMoved fails closed (card · nothing pushed)
      const f = yamlWorld();
      let llmRan = false;
      const showFail = await smartRefresh({
        ...f.input,
        llm: async () => { llmRan = true; return KEPT; },
        gitFor: (cwd) => {
          const g = gitAt(cwd);
          return (args, opts) => (llmRan && args[0] === 'show' && args[1] === `${f.input.head}:graphs/policies/desktop-win.yaml`
            ? { status: 128, stdout: '', stderr: 'sim: injected head show failure' } : g(args, opts));
        },
      });
      const afterShowFail = f.w.show('pr', 'graphs/policies/desktop-win.yaml');
      const absorbed = new GitWorld({ 'src/conflict.ts': 'base();\n' }); worlds.push(absorbed);
      const absorbedHead = absorbed.onBranch('pr', { 'src/shared.ts': 'shared();\n', 'src/conflict.ts': 'pr();\n' }, 'pr', 'main');
      absorbed.onMain({ 'src/shared.ts': 'shared();\n', 'src/conflict.ts': 'main();\n' });
      const absorbedResult = await smartRefresh({ repo: absorbed.land, pr: 47547, head: absorbedHead, branch: 'pr', lockDir: absorbed.lockDir, llm: async () => 'pr();\nmain();\n' });
      const pr = PR_YAML.trimEnd();
      const checks = [
        { reason: 'main absorbed an identical PR file but the LLM merge was pushed', got: [absorbedResult.result, 'card' in absorbedResult && absorbedResult.card.includes('the author merges main'), absorbed.remoteHead('pr')], want: ['conflict', true, absorbedHead] },
        // the move is refused before any push — by the revert guard or by the own-change check (both end in a card)
        { reason: '#46890 shape: the PR block moved under another parent was pushed', got: [['conflict', 'guard'].includes(moved.result), 'card' in moved && !!moved.card, afterMoved], want: [true, true, pr] },
        { reason: 'own-change check alone did not refuse the moved block', got: !!ownOnly && ownOnly.includes('desktop-win.yaml:4'), want: true },
        { reason: 'a rewritten PR value was pushed or the author request card is missing', got: [rewrite.result, 'card' in rewrite && rewrite.card.includes('desktop-win.yaml:4') && rewrite.card.includes('the author merges main'), b.w.remoteHead('pr'), afterRewrite], want: ['conflict', true, b.input.head, pr] },
        { reason: 'a deleted PR block was pushed or the author request card is missing', got: [deletion.result, 'card' in deletion && deletion.card.includes('desktop-win.yaml:4') && deletion.card.includes('the author merges main'), dropped.w.remoteHead('pr'), afterDeletion], want: ['conflict', true, dropped.input.head, pr] },
        { reason: '#40165 lost an assertion or failed to push', got: [both.result, c.show('b', 'src/bench.test.ts')],
          want: ['merged', "import { expect, test } from 'bun:test';\n\ntest('parity counts hits', () => {\n  const parsed = { hits: 7 };\n  expect(parsed.hits).not.toBe(0);\n  expect(parsed.hits).toBe(7);\n  expect(typeof parsed.hits).toBe('number');\n});"] },
        { reason: 'an LLM merge that keeps the PR block in place was not pushed', got: [keep.result, afterKeep], want: ['merged', KEPT.trimEnd()] },
        { reason: 'dry run changed behaviour or pushed', got: [dry.result, afterDry], want: ['merged', pr] },
        { reason: 'git show failure on head file pushed instead of failing closed', got: [showFail.result, 'card' in showFail && !!showFail.card, afterShowFail], want: ['conflict', true, pr] },
      ];
      for (const x of checks) ctx.recorder.event('done-when', { ...x, pass: JSON.stringify(x.got) === JSON.stringify(x.want) });
      const failed = checks.find((x) => JSON.stringify(x.got) !== JSON.stringify(x.want));
      return failed ? { ok: false, reason: failed.reason, diff: JSON.stringify({ got: failed.got, want: failed.want }) } : { ok: true };
    } finally { for (const w of worlds) w.dispose(); }
  },
}];
