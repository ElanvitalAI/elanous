import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  renderNewsletterForSim,
  renderNextStepsForSim,
  renderRecommendationsForSim,
  renderSetupForSim,
} from '../../../../apps/pwa/src/app/setup/setup-render-sim.js';
import { screenWords } from '../../../../apps/pwa/src/lib/screen-words.js';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Synthetic landing facts exercise the real admission path; live pregate is measured separately by HQ.
const PR = 56813;
const REPAIRED_HEAD = '7d89dee154355c6076a1e7cf8a0092fccb131960';
const OLD_HEAD = 'c4a433e562ea30ad6e3623be9967d178779c649e';
const CONFLICT_CHECK_FILES = [
  'apps/pwa/src/lib/words/setup.ts',
  'apps/pwa/src/lib/words/signup.ts',
  'apps/pwa/src/lib/screen-words.ts',
  'apps/pwa/src/app/setup/page.tsx',
  'apps/pwa/src/app/signup/page.tsx',
  'scripts/put-screen-words.ts',
];
const PR_FILES = [
  'apps/pwa/src/app/setup/speaks-the-screen.test.tsx',
  'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-56813-PROOF.ts',
  'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-56813-PROOF.json',
  'src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-56813-PROOF.yaml',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56813-PROOF',
  title: 'PR #56813 preserves sign-up/setup screen language on main and only a green same-head receipt lands once',
  async run(ctx) {
    for (const file of CONFLICT_CHECK_FILES) {
      const content = ctx.readProduct(file);
      if (/^(?:<{7} |={7}$|>{7} )/m.test(content)) {
        return simWorldFailure('unresolved merge conflict marker remains', file);
      }
    }

    const setupHtml = renderSetupForSim();
    const recommendationsHtml = renderRecommendationsForSim();
    const nextStepsHtml = renderNextStepsForSim();
    const newsletterHtml = renderNewsletterForSim();
    for (const [label, html] of [
      ['setup', setupHtml],
      ['recommendations', recommendationsHtml],
      ['nextSteps', nextStepsHtml],
      ['newsletter', newsletterHtml],
    ] as const) {
      if (/[가-힣]/u.test(html)) {
        return simWorldFailure('English setup/signup screen contains Korean text', label);
      }
    }

    if (
      !setupHtml.includes('Connect AI')
      || !recommendationsHtml.includes('Checking recommended settings…')
      || !nextStepsHtml.includes('Next setup steps (optional)')
      || !newsletterHtml.includes('Newsletter')
    ) {
      return simWorldFailure('setup/signup English render is missing expected lines', setupHtml);
    }

    const pairs: ReadonlyArray<readonly [string, string]> = [
      ['Connect AI', 'AI 연결'],
      ['Checking recommended settings…', '추천 설정 확인 중…'],
      ['Next setup steps (optional)', '다음 셋업(선택)'],
      ['I agree to the privacy policy and terms of service.', '개인정보 처리와 이용약관에 동의합니다.'],
    ];
    for (const [en, ko] of pairs) {
      if (screenWords(en, false) !== en || screenWords(en, true) !== ko) {
        return simWorldFailure('screenWords bilingual mapping failed', `${en} -> ${screenWords(en, true)}`);
      }
    }

    const pr: PrInfo = {
      number: PR, head: REPAIRED_HEAD, base: 'main', draft: false, state: 'OPEN',
      title: 'Repair PR #56813 merge-conflict preserving sign-up and setup screen language',
      author: 'fixture', files: PR_FILES,
    };
    const green: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: REPAIRED_HEAD, host: 'fixture',
      focused: [
        'apps/pwa/src/app/setup/speaks-the-screen.test.tsx',
      ],
      focusedExit: 0,
    };
    const attempts: string[] = [];

    async function tick(name: string, receipt: Receipt | null) {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-29T02:15:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === PR && receipt?.head === wanted ? receipt : null,
        olderReceiptHead: () => null,
        focused: row => row.focusedExit === 0 ? { pass: 2, fail: 0 } : { pass: 0, fail: 1 },
        security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; },
        post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      return {
        error: result.error,
        decision: result.decisions.find(row => row.pr === PR),
        landed: readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed'),
      };
    }

    const missing = await tick('missing', null);
    const stale = await tick('stale', { ...green, head: OLD_HEAD });
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } });
    const unchecked = await tick('unchecked', { ...green, contractScenes: 'absent' });
    const accepted = await tick('green', green);
    const repeated = await tick('green', green);
    const observed = { missing, stale, conflict, red, unchecked, accepted, repeated, attempts };
    ctx.recorder.event('land.repair.56813.proof', observed);

    if (missing.error || missing.decision?.cls !== 'no-receipt'
      || stale.error || stale.decision?.cls !== 'no-receipt'
      || conflict.error || conflict.decision?.cls !== 'merge-conflict'
      || red.error || red.decision?.cls !== 'pregate-red'
      || unchecked.error || unchecked.decision?.cls !== 'contract-scene-absent'
      || accepted.error || accepted.decision?.action !== 'land' || accepted.landed?.head !== REPAIRED_HEAD
      || repeated.error || repeated.decision !== undefined || attempts.join(',') !== 'green') {
      return simWorldFailure('landing admission differs from the PR #56813 repair contract', JSON.stringify(observed));
    }
    return { ok: true };
  },
}];
