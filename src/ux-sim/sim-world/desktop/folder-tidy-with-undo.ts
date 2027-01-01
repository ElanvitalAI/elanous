import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { setShellApprover } from '../../../shell-primitive/runtime.js';

import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FOLDER-TIDY-WITH-UNDO', title: 'Tidy Downloads shows a plan, moves approved files, and can undo',
  async run(ctx) {
    const root = realpathSync(mkdtempSync(join(ctx.universeRoot || tmpdir(), 'tidy-downloads-')));
    const downloads = join(root, 'Downloads');
    mkdirSync(downloads);
    // The person of this scene has a home folder of their own, and Elanous keeps its plans and records beside it.
    const oldHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    const oldDir = getElanousConfigDirOverride(), oldSource = getElanousConfigDirOverrideSource();
    process.env.HOME = process.env.USERPROFILE = root;
    setElanousConfigDir(join(root, 'state'));
    const out: string[] = [], err: string[] = [], oldLog = console.log, oldError = console.error, oldExit = process.exitCode;
    const run = async (action: string, input: object, yes = false) => {
      setShellApprover(async () => 'allow-once');
      const shippedDoor = new (await import('commander')).Command();
      registerWinDoCommands(shippedDoor, { root: process.cwd() });
      const descriptor = shippedDoor.commands.find(command => command.name() === 'win')?.commands.find(command => command.name() === 'do');
      if (!descriptor) throw new Error('expected the shipped win do entry');
      // The registered door resolves the same action executor used by the CLI; the outside PowerShell boundary is absent.
      const { runAction } = await import('../../../win-actions/run.js');
      return await runAction(action, input, { root: process.cwd(), yes, log: line => out.push(line) }) as { ok: boolean; result?: any };
    };
    try {
      console.log = (...values) => out.push(values.join(' '));
      console.error = (...values) => err.push(values.join(' '));
      for (let i = 0; i < 40; i++) writeFileSync(join(downloads, `sample-${i}.txt`), `made-up-${i % 4}`);
      writeFileSync(join(downloads, 'excluded.placeholder'), 'not hydrated');
      // What a person really has in Downloads: an unpacked program, a project, an album, and a download that is still running.
      const own = ['tool/app.exe', 'tool/lib/core.dll', 'site/.git/HEAD', 'site/index.html', 'Trip/1.jpg', 'film.mp4.crdownload'];
      for (const path of own) { mkdirSync(dirname(join(downloads, path)), { recursive: true }); writeFileSync(join(downloads, path), path); }
      const ownWhole = () => own.every(path => existsSync(join(downloads, path)));
      const planned = await run('files.tidy-plan', { path: downloads });
      if (!planned.ok || planned.result.count !== 40 || !planned.result.groups.some((g: any) => g.kind === 'Documents' && g.count === 40) || !planned.result.files.some((f: any) => f.duplicate === true)) {
        return { ok: false, diff: `expected a 40-file grouped plan with duplicate marking; observed ${JSON.stringify(planned.result)}` };
      }
      if (planned.result.stays?.folders?.count !== 3) return { ok: false, diff: `expected the three folders named as staying; observed ${JSON.stringify(planned.result.stays)}` };
      const files = planned.result.files;
      const changed = files.find((f: any) => f.name === 'sample-0.txt');
      writeFileSync(changed.path, 'changed after plan');
      const collision = files.find((f: any) => f.name === 'sample-1.txt');
      mkdirSync(join(downloads, 'Documents', collision.modified.slice(0, 7)), { recursive: true });
      writeFileSync(collision.destination, 'existing file');
      const moved = await run('files.tidy', { path: downloads, planId: planned.result.planId, files: files.slice().sort((a: any, b: any) => a.path.localeCompare(b.path)) }, true);
      const inside = (p: string) => p.startsWith(`${downloads}/`);
      if (!ownWhole()) return { ok: false, diff: 'expected the folders and the running download to stay whole' };
      const collisionMove = moved.result.moved.find((m: any) => m.from === collision.path);
      if (!moved.ok || moved.result.skipped.length !== 1 || !moved.result.skipped[0].path.endsWith('sample-0.txt') || moved.result.moved.some((m: any) => !inside(m.to)) || !collisionMove?.to.endsWith('sample-1 (2).txt') || readFileSync(collision.destination, 'utf8') !== 'existing file') {
        return { ok: false, diff: `expected changed-file skip, numbered collision and in-folder moves; observed ${JSON.stringify(moved.result)}` };
      }
      const undone = await run('files.tidy-undo', { path: downloads }, true);
      const names = readdirSync(downloads).sort();
      if (!undone.ok || undone.result.unsafe.length !== 0 || undone.result.restored.length !== 39 || !names.includes('sample-0.txt') || !names.includes('sample-39.txt')) {
        return { ok: false, diff: `expected one undo to restore 39 unchanged moved files and report no unsafe files; observed ${JSON.stringify(undone.result)}` };
      }
      // A halfway run leaves its durable record before each move; undo must recover it too.
      const secondPlan = await run('files.tidy-plan', { path: downloads });
      const half = await run('files.tidy', { path: downloads, planId: secondPlan.result.planId, files: secondPlan.result.files.slice(0, 20).sort((a: any, b: any) => a.path.localeCompare(b.path)) }, true);
      const interruptedUndo = await run('files.tidy-undo', { path: downloads }, true);
      if (!half.ok || !interruptedUndo.ok || interruptedUndo.result.unsafe.length !== 0 || interruptedUndo.result.restored.length !== 20) {
        return { ok: false, diff: `expected interrupted halfway record to undo 20 moves; observed ${JSON.stringify(interruptedUndo.result)}` };
      }
      // Two tidies in a row: nothing already in its place is renamed, and both can be taken back.
      const tidy = async () => run('files.tidy', { path: downloads, planId: (await run('files.tidy-plan', { path: downloads })).result.planId }, true);
      const firstTidy = await tidy();
      const again = await run('files.tidy-plan', { path: downloads });
      writeFileSync(join(downloads, 'late.pdf'), 'late');
      const secondTidy = await tidy();
      const takenBack = [await run('files.tidy-undo', { path: downloads }, true), await run('files.tidy-undo', { path: downloads }, true)].map(one => one.result.restored.length);
      if (again.result.count !== 0 || secondTidy.result.count !== 1 || takenBack[0] !== 1 || takenBack[1] !== firstTidy.result.count || !ownWhole()) {
        return { ok: false, diff: `expected an empty second plan and two undos; observed ${JSON.stringify({ again: again.result.count, second: secondTidy.result.count, first: firstTidy.result.count, takenBack })}` };
      }
      // A plan that was never shown moves nothing.
      const forged = await run('files.tidy', { path: downloads, planId: 'a'.repeat(64), files: [] }, true).then(() => 'moved', String);
      const wholeHome = await run('files.tidy-plan', { path: root }).then(() => 'planned', String);
      if (!forged.includes('not known here') || !wholeHome.includes('only a folder inside the home folder')) return { ok: false, diff: `expected two refusals; observed ${forged} and ${wholeHome}` };
      ctx.recorder.event('files.tidy.plan-move-undo', { ok: true, count: 40 });
      return { ok: true };
    } catch (error) { return { ok: false, diff: `expected tidy scene to complete; observed ${String(error)}` }; }
    finally {
      for (const [name, value] of Object.entries(oldHome)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
      if (oldDir) setElanousConfigDir(oldDir, oldSource); else resetElanousConfigDir();
      setShellApprover(null); console.log = oldLog; console.error = oldError; process.exitCode = oldExit; rmSync(root, { recursive: true, force: true }); }
  },
}];
