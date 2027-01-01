import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from '../../../agent-substrate/self-review-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { readReviewProof } from '../../../kit/review-loop/proof.js';
import { generalReviewCoreClear } from '../../../kit/requirement-judge/contract-review.js';
import type { ReviewStageEntry } from '../../../kit/stage-ledger/review.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40);
const CORE = 'A member session swap keeps the old permission';
const PROOF = 'MEMBER-SESSION-SWAP-PROOF';
/** The name an earlier review invented: no scene of this repository may have it (`member-session-swap` was written since). */
const INVENTED = 'member-session-swap-never-written';
const PACK = 'src/ux-sim/worlds/packs/desktop/member-session.yaml';
const diffWith = (scene: boolean) => 'diff --git a/src/session.ts b/src/session.ts\n-old\n+new // C1\n' + (scene
  ? `diff --git a/${PACK} b/${PACK}\n+scenarios:\n+  - id: ${PROOF}\n+    module: src/ux-sim/sim-world/desktop/member-session.ts\n` : '');

/** 출처: #46794 (12-18) — a landed WARN whose three fixed cores name scenes nobody wrote (`member-session-swap`); all contract scenes registered,
 *  never signed. About 90 cells on 12-22. The reviewer here answers from the prompt it is given. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-FINDING-SCENE-PROOF', title: 'A re-review binds a fixed core finding to a scene the PR registered',
  async run(ctx) {
    const prev = process.env.ELANOUS_STATE_DIR;
    // `sim run` starts with no config root: without this the checklist read would point at the operational one.
    const configDir = getElanousConfigDirOverride(), configSource = getElanousConfigDirOverrideSource();
    const round = async (name: string, scene: boolean, answer: (intent: string) => string[]) => {
      const root = join(ctx.universeRoot, name), dir = join(root, 'review-results'); mkdirSync(dir, { recursive: true });
      process.env.ELANOUS_STATE_DIR = root; setElanousConfigDir(root);
      const file = join(dir, `pr-5502-${HEAD.slice(0, 12)}.json`);
      writeFileSync(file, JSON.stringify({ pr: '5502', headCommit: HEAD, at: '2026-12-18T06:50:37Z', reviewed: true, verdict: 'warn', mustFix: [], shouldFix: [],
        findings: [{ text: CORE, class: 'core', fixed: true, scene: INVENTED }], reviewInputChars: 1000, reviewDurationMs: 1000 }));
      let intent = '';
      const deps: SelfReviewCliDeps = {
        gh: args => args[1] === 'diff' || (args[0] === 'api' && args[1]?.includes('/compare/')) ? { status: 0, stderr: '', stdout: diffWith(scene) }
          : { status: 0, stderr: '', stdout: JSON.stringify({ title: 'Fix', body: 'src/session.ts:1', headRefOid: HEAD, headRefName: 'feature', baseRefName: 'main', baseRefOid: 'd'.repeat(40),
            headRepositoryOwner: { login: 'joosung80' }, headRepository: { name: 'elanous-agent' }, isCrossRepository: false, url: 'https://github.com/joosung80/elanous-agent/pull/5502' }) },
        reviewPullRequest: async (input, llm) => { intent = input.phaseIntent; await llm('review');
          return { reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [], requirements: answer(intent) }; },
        makeApiLlm: (model, options) => async () => { options?.onResolved?.('fake', model); return 'ok'; },
        makeAcpLlm: () => async () => 'ok', renderReview: () => '', registerSink: async () => {}, log: () => {}, info: () => {}, error: () => {}, print: () => {},
        now: () => Date.now(), envModel: () => 'fake', lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
      };
      const out = await runSelfReviewCliCommand(['5502'], { reviewerMix: null, json: true, noContextPack: true }, deps);
      const row = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>, proof = readReviewProof(row);
      const entry = { securityFindings: [], must: [], verdict: row.verdict, ...proof } as unknown as ReviewStageEntry;
      return { reviewed: out.results[0]?.reviewed, intent, core: proof.findings?.find(f => f.text === CORE),
        clearWhenGreen: generalReviewCoreClear(entry, s => s === PROOF), clearWhenRed: generalReviewCoreClear(entry, () => false) };
    };
    try {
      // The reviewer picks the listed scene for the finding shown to it.
      const picks = (intent: string) => {
        const n = /^S(\d+): (.*)$/mu.exec(intent), scene = /^- (\S+)$/mu.exec(intent.split('장면 목록:')[1] ?? '');
        return n && scene ? [`FINDING-SCENE ${n[1]}: ${scene[1]} | src/ux-sim/sim-world/desktop/member-session.ts:12 swaps the session`] : [];
      };
      const bound = await round('bound', true, picks);
      const invented = await round('invented', true, () => ['FINDING-SCENE 1: member-session-swap-2 | looks right']);
      const noReason = await round('no-reason', true, () => [`FINDING-SCENE 1: ${PROOF}`]);
      const none = await round('none', true, () => ['FINDING-SCENE 1: NONE | no scene swaps the session']);
      const twice = await round('twice', true, intent => [...picks(intent), ...picks(intent).map(l => l.replace('swaps', 'exchanges'))]);
      const conflict = await round('conflict', true, intent => [...picks(intent), 'FINDING-SCENE 1: NONE | no scene swaps the session']);
      const lateValid = await round('late-valid', true, intent => ['FINDING-SCENE 1: NONE | no scene swaps the session', ...picks(intent)]);
      const noScenes = await round('no-scenes', false, () => []);
      ctx.recorder.event('review.finding-scene', { bound, twice, invented, noReason, none, conflict, lateValid, noScenes });
      const bad = (why: string) => ({ ok: false as const, diff: `${why}: ${JSON.stringify({ bound, twice, invented, noReason, none, conflict, lateValid, noScenes })}` });
      if (!bound.reviewed || bound.intent.includes('- C1\n') || !bound.intent.includes(`S1: ${CORE}`) || !bound.intent.includes(`- ${PROOF}`)) return bad('the reviewer was not asked');
      if (bound.core?.scene !== PROOF || bound.core.fixed !== true || !bound.clearWhenGreen) return bad('the chosen scene was not bound');
      if (bound.clearWhenRed) return bad('the finding cleared without its scene passing');
      if (twice.core?.scene !== PROOF || !twice.clearWhenGreen || twice.clearWhenRed) return bad('the same answer printed twice was not one answer');
      for (const r of [invented, noReason, none, conflict, lateValid]) if (r.core?.scene !== INVENTED || r.clearWhenGreen) return bad('an unlisted scene, a missing reason or NONE was accepted');
      if (noScenes.intent.includes('FINDING-SCENE')) return bad('asked although the PR has no scene');
      return { ok: true };
    } finally {
      if (configDir === undefined) resetElanousConfigDir(); else setElanousConfigDir(configDir, configSource);
      if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
    }
  },
}];
