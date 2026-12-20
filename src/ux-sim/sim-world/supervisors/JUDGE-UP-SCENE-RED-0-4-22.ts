// JUDGE-UP-SCENE-RED-0-4-22 — the judge refused JUDGE-SIGN-ORDER-REASON-CODE with code:scene-red round after round.
// S: the cell's scene mail/JUDGE-SIGN-ORDER-REASON-CODE ran RED 0/5 «legacy=unlisted graph=unlisted» on main: #48481 registered it in
//    its pack but shipped no expect entry, and judgeSimWorldScenario grades a scene with no expectation `unlisted` (a RED verdict)
//    whatever it does — the producer of the evidence, not the judge's sign check, was wrong.
// Q: with the shipped expect entry does the judge's scene verdict turn pass (the sign check unchanged: a scene that fails is still a
//    regression) · and does the upstream guard name a changed pack scene that ships without its expect entry, so it cannot recur?
// REAL path: judgeSimWorldScenario (expect.ts) · the shipped expect shards under src/ux-sim/worlds/expect · the shipped pack
//   mail/judge-sign-order-reason-code.yaml · expectedSceneKeys · packScenesWithoutExpect (pack-expect-check.ts · the ratchet's check).
// Fakes: a pack copied into the universe with no shard (the #48481 shape). Literal expectations · no LLM · no shadow mode.
import { copyFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { judgeSimWorldScenario } from '../expect.js';
import { expectedSceneKeys, packScenesWithoutExpect } from '../pack-expect-check.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const WORLDS = resolve(import.meta.dir, '../../worlds');
const PACK = join(WORLDS, 'packs/mail/judge-sign-order-reason-code.yaml');
const KEY = 'mail/JUDGE-SIGN-ORDER-REASON-CODE';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-UP-SCENE-RED-0-4-22',
  title: '판사 scene-red 반복의 상류 수리 — 장면 기대값 누락(unlisted=RED)을 채우고 · 기대값 없이 바뀐 팩 장면을 래칫이 잡는다 · 서명 검사는 그대로',
  async run(ctx) {
    const expected = expectedSceneKeys(join(WORLDS, 'expect'));
    // ① the producer fixed: the shipped expect entry exists, so the judge's verdict on a passing run is pass (no longer unlisted)
    const verdict = (exp: 'green' | null, actual: 'pass' | 'fail') => judgeSimWorldScenario({ expected: exp, actual, previouslyGreen: false, promote: false,
      redReason: null, observedReason: actual === 'fail' ? 'scene failed' : null } as Parameters<typeof judgeSimWorldScenario>[0]);
    const before = verdict(null, 'pass'), after = verdict(expected.has(KEY) ? 'green' : null, 'pass'), stillChecked = verdict('green', 'fail');
    if (before !== 'unlisted' || after !== 'pass' || stillChecked !== 'regression')
      return simWorldFailure(JSON.stringify({ before, after, stillChecked, listed: expected.has(KEY) }), 'the shipped entry turns the judged scene pass · a failing scene stays a regression');
    // ② the upstream guard: the shipped pack passes · the #48481 shape (the same pack with no entry anywhere) is named
    const shipped = packScenesWithoutExpect([PACK], expected);
    const bare = join(ctx.universeRoot, `bare-${ctx.seed}`, 'packs/mail'); mkdirSync(bare, { recursive: true });
    copyFileSync(PACK, join(bare, 'judge-sign-order-reason-code.yaml'));
    const without = new Set([...expected].filter(k => k !== KEY));
    const caught = packScenesWithoutExpect([join(bare, 'judge-sign-order-reason-code.yaml')], without);
    if (shipped.length !== 0 || caught.length !== 1 || !caught[0]!.startsWith(`${KEY} `) || !caught[0]!.includes('unlisted'))
      return simWorldFailure(JSON.stringify({ shipped, caught }), 'the guard passes the shipped pack and names a pack scene with no expect entry');
    ctx.recorder.event('judge-up-scene-red', { before, after, caught: caught.length });
    return { ok: true };
  },
}];
