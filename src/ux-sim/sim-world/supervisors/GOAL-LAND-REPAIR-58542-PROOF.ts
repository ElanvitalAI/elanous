import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as languageScenes } from '../desktop/DESIGN-SCREENS-SPEAK-BOTH-LANGUAGES.js';

// These are fixture inputs, not a claim that a live pregate has run.
const PR = 58542;
const OLD_HEAD = 'df867d897c2ac6741da5c527b607cf0b1c621079';
const REPAIRED_HEAD = '30b5e1992083698fac47c76bd0b878bfa5f2b8de';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58542-PROOF',
  title: 'Design language repair: landing rejects conflict and red, then accepts a same-head green receipt',
  async run(ctx) {
    const language = languageScenes.find(scene => scene.id === 'DESIGN-SCREENS-SPEAK-BOTH-LANGUAGES');
    if (!language) return simWorldFailure('Language scene missing', 'The repaired design screens must be exercised');
    const languageRoot = join(ctx.universeRoot, 'language');
    mkdirSync(languageRoot, { recursive: true });
    const languageResult = await language.run({ ...ctx, universeRoot: languageRoot });
    if (!languageResult.ok) return languageResult;

    const pr: PrInfo = { number: PR, head: REPAIRED_HEAD, base: 'main', state: 'OPEN', draft: false,
      title: 'Design screens speak both languages', author: 'fixture', files: ['apps/pwa/src/components/design/DesignCanvasEditor.tsx'] };
    const green: Receipt = { head: REPAIRED_HEAD, dir: ctx.universeRoot, rawDir: ctx.universeRoot,
      host: 'fixture', focused: ['apps/pwa/src/components/design/design-screen-language.test.tsx'], focusedExit: 0 };
    const attempts: string[] = [];
    async function tick(name: string, receipt: Receipt | null, older: string | null = null) {
      const stateRoot = join(ctx.universeRoot, name);
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-26T12:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, head) => number === PR && receipt?.head === head ? receipt : null,
        olderReceiptHead: () => older, focused: () => ({ pass: 3, fail: 0 }), security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      return { error: result.error, decision: result.decisions.find(row => row.pr === PR),
        landed: readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed') };
    }
    const missing = await tick('missing', null);
    const stale = await tick('stale', null, OLD_HEAD);
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } });
    const accepted = await tick('green', green);
    const repeated = await tick('green', green);
    const observed = { missing, stale, conflict, red, accepted, repeated, attempts };
    ctx.recorder.event('land.repair.58542.proof', observed);
    if (missing.error || missing.decision?.cls !== 'no-receipt' || stale.error || stale.decision?.cls !== 'stale-head'
      || conflict.error || conflict.decision?.cls !== 'merge-conflict' || red.error || red.decision?.cls !== 'pregate-red'
      || accepted.error || accepted.decision?.action !== 'land' || accepted.landed?.head !== REPAIRED_HEAD
      || repeated.error || repeated.decision !== undefined || attempts.join(',') !== 'green') {
      return simWorldFailure('Landing admission differs from the contract', JSON.stringify(observed));
    }
    return { ok: true };
  },
}];
