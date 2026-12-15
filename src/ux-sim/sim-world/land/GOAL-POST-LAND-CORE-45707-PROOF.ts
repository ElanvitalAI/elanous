import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { loadSimKitPolicy } from '../../simkit/policy.js';
// GOAL-POST-LAND-CORE-45707-PROOF — post-land core cell for #45707 (DESIGN-COMPARE-ON-ALTERNATIVES).
//
// Review findings: (1) the comparison card and the pick were proven only by a function test, not on the real save path;
// (2) no per-slug SimKit scene / 3-seed run. This scene reuses the design scene's real driver
// (src/ux-sim/sim-world/design/design-compare-on-alternatives.ts: nexus route ⊕ PWA client ⊕ desktop store ⊕ SimKit verdict)
// and adds the inputs outside the reported failures.
//
//   C1/U1 — reported failure reproduced and corrected: 2 drafts → 1 card (A,B) · badge b-better · pick B → only B on disk.
//   E1    — outside inputs keep their results:
//             pick A → only A saved (symmetry) · unknown / duplicate label → refused, store untouched ·
//             a draft of another board → refused, 0 writes · stale revision (board changed after load) → 409, the other
//             write stays and no draft reaches disk · the workflow cards' `pickRequest` still sends one label and still
//             refuses a disabled card.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { designComparisonCard, pickDesignAlternative, pickRequest, type AlternativeCard } from '../../../../apps/pwa/src/components/workflows/alternatives.js';
import { saveDesignBoard } from '../../../../apps/pwa/src/lib/design/design-boards-client.js';
import {
  compareAndPick,
  designProject,
  draftMarker,
  filesUnder,
  measuredVerdict,
  pickMismatches,
  selectAndSave,
  storedBoard,
  twoDrafts,
} from '../design/design-compare-on-alternatives.js';
import type { SimWorldScenario } from '../types.js';

const threw = (fn: () => unknown): boolean => { try { fn(); return false; } catch { return true; } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-45707-PROOF',
  title: 'Design comparison and selected save on real paths; outside inputs keep their results',
  async run(ctx) {
    const id = 'GOAL-POST-LAND-CORE-45707-PROOF';
    const pack = parse(readFileSync(new URL(`../../worlds/packs/land/${id}.yaml`, import.meta.url), 'utf8'));
    const { testFile, testName } = pack.proof as { testFile: string; testName: string };
    const result = spawnSync(process.execPath, ['test', testFile, '-t', testName], {
      cwd: fileURLToPath(new URL('../../../../', import.meta.url)),
      encoding: 'utf8',
      env: {
        ...process.env,
        DESIGN_COMPARISON_SEED: String(ctx.seed),
        DESIGN_COMPARISON_UNIVERSE: ctx.universeRoot,
      },
      timeout: loadSimKitPolicy().run.wallBudgetMs,
    });
    if (result.error || result.status !== 0 || !/^\s*1 pass\s*$/m.test(result.stderr) || !/^\s*0 fail\s*$/m.test(result.stderr)) {
      return { ok: false, diff: result.error?.message ?? `Design comparison proof did not pass:\n${result.stderr}` };
    }
    ctx.recorder.event('design.comparison.saved', { seed: ctx.seed, test: testName });
    const mismatches: string[] = [];
    const root = (name: string) => join(ctx.universeRoot, name);
    const snapshot = (dir: string) => filesUnder(dir).map((f) => `${f}\n${readFileSync(f, 'utf8')}`).join('\n');

    // C1 / U1 — the reported failure: card + B-only save, measured through SimKit.
    const measured = await measuredVerdict(ctx.random);
    const pickB = await compareAndPick(root('pick-b'), ctx, { verdict: measured.verdict }, 'B');
    ctx.recorder.event('land.post-land-core.45707', { case: 'pick-b', verdict: measured.verdict, ...pickB });
    mismatches.push(...pickMismatches('C1/U1 pick-b', pickB, 'b-better', 'B'));

    // E1 — pick A saves A only.
    const pickA = await compareAndPick(root('pick-a'), ctx, { verdict: measured.verdict }, 'A');
    ctx.recorder.event('land.post-land-core.45707', { case: 'pick-a', ...pickA });
    mismatches.push(...pickMismatches('E1 pick-a', pickA, 'b-better', 'A'));

    // E1 — unknown / duplicate label and another board's draft: refused, store byte-identical.
    {
      const project = designProject(root('refusals'));
      const loaded = await storedBoard(project.client, ctx.random);
      const drafts = twoDrafts(loaded, ctx.random, ctx.seed);
      const before = snapshot(project.designDir);
      const unknown = threw(() => pickDesignAlternative(drafts, 'C'));
      const duplicate = threw(() => pickDesignAlternative([drafts[0], { ...drafts[1], label: 'A' }], 'A'));
      const foreign = await selectAndSave(project.client, loaded, [drafts[0], { label: 'B', design: { ...drafts[1].design, id: 'other-board' } }], 'B');
      const untouched = snapshot(project.designDir) === before;
      ctx.recorder.event('land.post-land-core.45707', { case: 'refusals', unknown, duplicate, foreign: foreign.ok, untouched });
      if (!unknown) mismatches.push('E1 unknown label was accepted');
      if (!duplicate) mismatches.push('E1 duplicate label was accepted');
      if (foreign.ok) mismatches.push('E1 a draft of another board was saved');
      if (!untouched) mismatches.push('E1 a refused pick changed .elanous/design');
    }

    // E1 — stale revision: the board changed after the screen loaded it → the pick is refused, the other write stays.
    {
      const project = designProject(root('stale'));
      const loaded = await storedBoard(project.client, ctx.random);
      const drafts = twoDrafts(loaded, ctx.random, ctx.seed);
      const card = designComparisonCard(drafts, { verdict: measured.verdict });
      const concurrent = await saveDesignBoard(project.client, { ...loaded, title: 'edited elsewhere' });
      const picked = await selectAndSave(project.client, loaded, card.alternatives, 'B');
      const texts = filesUnder(project.designDir).map((f) => readFileSync(f, 'utf8'));
      const staleReason = picked.ok ? null : picked.reason;
      const draftsOnDisk = texts.filter((t) => drafts.some((d) => t.includes(draftMarker(d)))).length;
      const otherWriteKept = texts.some((t) => t.includes('edited elsewhere'));
      ctx.recorder.event('land.post-land-core.45707', { case: 'stale', concurrent: concurrent.ok, staleReason, draftsOnDisk, otherWriteKept });
      if (!concurrent.ok) mismatches.push('E1 stale: the concurrent save was refused');
      if (staleReason !== 'stale-revision') mismatches.push(`E1 stale: pick result ${picked.ok ? 'saved' : staleReason} ≠ stale-revision`);
      if (draftsOnDisk !== 0) mismatches.push(`E1 stale: ${draftsOnDisk} file(s) hold a draft`);
      if (!otherWriteKept) mismatches.push('E1 stale: the concurrent write was lost');
    }

    // E1 — workflow alternative cards (CANVAS-ALTERNATIVES) keep their one-label pick request and disabled refusal.
    {
      const card = (label: string, enabled: boolean): AlternativeCard => ({ label, nodeCount: 2, costLine: '', checks: [], enabled, diffLine: '+0 −0 ~0', ...(enabled ? {} : { disabledReason: 'lint' }) });
      const cards = [card('A', true), card('B', false)];
      const request = JSON.stringify(pickRequest(cards, 'A'));
      const disabledRefused = threw(() => pickRequest(cards, 'B'));
      ctx.recorder.event('land.post-land-core.45707', { case: 'workflow-cards', request, disabledRefused });
      if (request !== '{"label":"A"}') mismatches.push(`E1 workflow pickRequest ${request} ≠ {"label":"A"}`);
      if (!disabledRefused) mismatches.push('E1 workflow pickRequest accepted a disabled card');
    }

    return mismatches.length ? { ok: false, reason: 'post-land #45707 contract differs', diff: mismatches.join('\n') } : { ok: true };
  },
}];
