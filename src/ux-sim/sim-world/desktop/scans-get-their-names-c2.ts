import { linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runAction } from '../../../win-actions/run.js';
import { setShellApprover } from '../../../shell-primitive/runtime.js';
import { withFakeModelScene, type FakeModelScene } from '../../fake-llm.js';
import { pdf } from './scans-get-their-names.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCANS-GET-THEIR-NAMES-C2', title: 'Approved names never overwrite and can be undone',
  async run(ctx) {
    const home = realpathSync(mkdtempSync(join(ctx.universeRoot, 'rename-'))), folder = join(home, 'Bills');
    mkdirSync(folder);
    const oldHome = process.env.HOME, oldProfile = process.env.USERPROFILE;
    const oldDir = getElanousConfigDirOverride(), oldSource = getElanousConfigDirOverrideSource();
    process.env.HOME = process.env.USERPROFILE = home;
    setElanousConfigDir(join(home, 'state'));
    try {
      writeFileSync(join(folder, 'first.pdf'), pdf('2026-12-03 Acme invoice'));
      writeFileSync(join(folder, 'second.pdf'), pdf('2026-12-03 Acme invoice'));
      writeFileSync(join(folder, 'third.pdf'), pdf('2026-12-03 Acme invoice'));
      writeFileSync(join(folder, '2026-12-03_Acme_invoice.pdf'), 'existing');
      const brain: FakeModelScene = { ordinaryTool: '', toolFree: true, requests: [], steps: [{ type: 'text', delta: '{"date":"2026-12-03","sender":"Acme","kind":"invoice"}' }] };
      setShellApprover(async () => 'allow-once');
      const plan = await withFakeModelScene(brain, () => runAction('files.name-plan', { path: folder }, { root: process.cwd(), log: () => {} }));
      if (!plan.ok) return { ok: false, diff: 'expected a displayed name plan' };
      const result = plan.result as { planId?: string };
      if (!result.planId) return { ok: false, diff: 'expected a persisted displayed rename plan with a planId' };
      let approvals = 0;
      setShellApprover(async () => ++approvals === 1 ? 'allow-once' : 'deny-once');
      const denied = await runAction('files.name-apply', { path: folder, planId: result.planId }, { root: process.cwd(), log: () => {} });
      if (denied.ok || JSON.stringify(readdirSync(folder).sort()) !== '["2026-12-03_Acme_invoice.pdf","first.pdf","second.pdf","third.pdf"]') return { ok: false, diff: 'expected refusal to leave every original file in place' };
      let shown: string[] = [];
      setShellApprover(async request => { shown = request.command; return 'allow-once'; });
      const blocked = await runAction('files.name-apply', { path: folder, planId: result.planId }, { root: process.cwd(), log: () => {} });
      if (!blocked.ok || readFileSync(join(folder, '2026-12-03_Acme_invoice.pdf'), 'utf8') !== 'existing' || JSON.stringify(readdirSync(folder).sort()) !== '["2026-12-03_Acme_invoice.pdf","first.pdf","second.pdf","third.pdf"]' || !JSON.stringify(shown).includes('first.pdf')) return { ok: false, diff: 'expected the shown plan to leave all colliding names and existing contents unchanged' };
      const reset = await runAction('files.name-undo', { path: folder }, { root: process.cwd(), log: () => {} });
      if (!reset.ok) return { ok: false, diff: 'expected the skipped operation to be undoable' };
      rmSync(join(folder, '2026-12-03_Acme_invoice.pdf'));
      const secondPlan = await withFakeModelScene(brain, () => runAction('files.name-plan', { path: folder }, { root: process.cwd(), log: () => {} }));
      const secondId = (secondPlan.result as { planId: string }).planId;
      const applied = await runAction('files.name-apply', { path: folder, planId: secondId }, { root: process.cwd(), log: () => {} });
      const appliedResult = applied.result as { moved: unknown[]; skipped: unknown[] };
      if (!applied.ok || appliedResult.moved.length !== 1 || appliedResult.skipped.length !== 2 || JSON.stringify(readdirSync(folder).sort()) !== '["2026-12-03_Acme_invoice.pdf","second.pdf","third.pdf"]') return { ok: false, diff: `expected exactly one safe rename and two collisions; observed ${JSON.stringify(applied)}` };
      const undone = await runAction('files.name-undo', { path: folder }, { root: process.cwd(), log: () => {} });
      if (!undone.ok || JSON.stringify(readdirSync(folder).sort()) !== '["first.pdf","second.pdf","third.pdf"]') return { ok: false, diff: 'expected undo to restore all original names' };
      const distinct = join(home, 'Distinct'); mkdirSync(distinct);
      writeFileSync(join(distinct, 'a.pdf'), pdf('2026-12-03 Acme invoice'));
      writeFileSync(join(distinct, 'b.pdf'), pdf('2026-12-03 Acme'));
      const distinctPlan = await withFakeModelScene(brain, () => runAction('files.name-plan', { path: distinct }, { root: process.cwd(), log: () => {} }));
      const distinctId = (distinctPlan.result as { planId: string }).planId;
      const both = await runAction('files.name-apply', { path: distinct, planId: distinctId }, { root: process.cwd(), log: () => {} });
      const repeat = await runAction('files.name-apply', { path: distinct, planId: distinctId }, { root: process.cwd(), log: () => {} }).catch(() => ({ ok: false }));
      if (!both.ok || (both.result as { moved: unknown[] }).moved.length !== 2 || JSON.stringify(readdirSync(distinct).sort()) !== '["2026-12-03_Acme.pdf","2026-12-03_Acme_invoice.pdf"]' || repeat.ok) return { ok: false, diff: `expected two distinct verified renames and refusal to repeat; observed ${JSON.stringify(both)}` };
      const distinctUndo = await runAction('files.name-undo', { path: distinct }, { root: process.cwd(), log: () => {} });
      if (!distinctUndo.ok || JSON.stringify((distinctUndo.result as { restored: string[] }).restored.sort()) !== '["a.pdf","b.pdf"]' || JSON.stringify(readdirSync(distinct).sort()) !== '["a.pdf","b.pdf"]' || !readFileSync(join(distinct, 'a.pdf')).equals(pdf('2026-12-03 Acme invoice')) || !readFileSync(join(distinct, 'b.pdf')).equals(pdf('2026-12-03 Acme'))) return { ok: false, diff: `expected undo to restore both original filenames and contents; observed ${JSON.stringify({ distinctUndo, names: readdirSync(distinct).sort() })}` };
      // Simulate a cut after the first unlink and after the second link: the real undo reads the persisted journal.
      const crashPlan = await withFakeModelScene(brain, () => runAction('files.name-plan', { path: distinct }, { root: process.cwd(), log: () => {} }));
      const crashId = (crashPlan.result as { planId: string }).planId;
      const journalPath = join(home, 'state', 'files-name', `${crashId}.json`);
      const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { state?: string; moves: Array<{ old: string; new: string }>; journal?: unknown[] };
      journal.state = 'applying'; journal.journal = journal.moves;
      writeFileSync(journalPath, JSON.stringify(journal));
      for (const entry of journal.moves) linkSync(join(distinct, entry.old), join(distinct, entry.new));
      unlinkSync(join(distinct, 'a.pdf'));
      // An old O_EXCL marker left by a crashed pre-upgrade process must not strand its journal.
      writeFileSync(join(home, 'state', 'files-name', 'running'), '99999999');
      const recovered = await runAction('files.name-undo', { path: distinct }, { root: process.cwd(), log: () => {} });
      if (!recovered.ok || JSON.stringify((recovered.result as { restored: string[] }).restored.sort()) !== '["a.pdf","b.pdf"]' || JSON.stringify(readdirSync(distinct).sort()) !== '["a.pdf","b.pdf"]') return { ok: false, diff: `expected interrupted journal to restore both files; observed ${JSON.stringify(recovered)}` };
      return { ok: true };
    } catch (error) { return { ok: false, diff: `expected approved rename and undo; observed ${String(error)}` }; }
    finally {
      setShellApprover(null);
      if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
      if (oldProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = oldProfile;
      if (oldDir) setElanousConfigDir(oldDir, oldSource); else resetElanousConfigDir();
      rmSync(home, { recursive: true, force: true });
    }
  },
}];
