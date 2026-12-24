// Real design store and plugin lifecycle, isolated to the simulated person's project and instance.
import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { listDesignBoardRows } from '../../../nexus/api/design-boards.js';
import { writeMemberTierAtomic } from '../../../members/entitlement-sync.js';
import { installPlugin, removePlugin } from '../../../plugins/install/plugin-install.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-KEEPS-ITS-WORK',
  title: 'Studio work survives removal and reinstallation',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('studio.work.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const root = realpathSync(ctx.universeRoot);
    const source = join(root, 'source');
    const project = join(root, 'person-project');
    mkdirSync(source, { recursive: true });
    mkdirSync(project, { recursive: true });
    const manifest = (version: string) => writeFileSync(join(source, 'plugin.json'), JSON.stringify({ id: 'work-studio', name: 'Work Studio', version, category: 'studio' }));
    writeFileSync(join(source, 'plugin.ts'), 'export default {}');
    manifest('1.0.0');
    const first = await installPlugin(source, { root, yes: true });
    // Exercise the unsafe legacy case too: a studio wrote work under its own package directory.
    writeFileSync(join(first.path, 'person-work.bin'), Buffer.from([0, 1, 255, 42]));
    const store = createDesignStore({ projectRoot: project });
    store.saveBoard(createDesignBoard({ id: 'my-work', projectId: 'person', title: 'My work', updatedAt: '2026-01-01T00:00:00Z' }));
    const file = store.boardPath('my-work');
    const before = readFileSync(file, 'utf8');
    manifest('2.0.0');
    await installPlugin(source, { root, yes: true });
    check('update preserves bytes', readFileSync(file, 'utf8') === before, true);
    check('update preserves package work', [...readFileSync(join(first.path, 'person-work.bin'))], [0, 1, 255, 42]);
    writeMemberTierAtomic(join(root, 'member-tier.json'), 'pro');
    writeMemberTierAtomic(join(root, 'member-tier.json'), 'free');
    check('plan change preserves bytes', readFileSync(file, 'utf8') === before, true);
    check('plan change preserves package work', [...readFileSync(join(first.path, 'person-work.bin'))], [0, 1, 255, 42]);
    check('remove versions', removePlugin('work-studio', root), 2);
    check('removal preserves bytes', readFileSync(file, 'utf8') === before, true);
    const removedDir = join(root, 'plugins', '.removed');
    const batches = readdirSync(removedDir);
    check('one retained package batch', batches.length, 1);
    const retained = join(removedDir, batches[0]!, '0', 'person-work.bin');
    check('removal preserves package work', [...readFileSync(retained)], [0, 1, 255, 42]);
    check('repeated removal', removePlugin('work-studio', root), 0);
    check('repeated removal preserves package work', [...readFileSync(retained)], [0, 1, 255, 42]);
    await installPlugin(source, { root, yes: true });
    check('reinstalled studio reopens board', createDesignStore({ projectRoot: project }).loadBoard('my-work')?.title, 'My work');
    const unreadable = join(store.boardsDir, 'future format.json');
    writeFileSync(unreadable, '{future format');
    const list = listDesignBoardRows({ resolveRepository: () => ({ repoRoot: project, repoSource: 'project' }) });
    check('unreadable file named', [list.reason, list.detail?.includes('future format.json')], ['unreadable', true]);
    check('unreadable file unchanged', readFileSync(unreadable, 'utf8'), '{future format');
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
