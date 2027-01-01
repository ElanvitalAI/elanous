// STUDIO-ADDS-ACTIONS — drive installation through the command and the phone list through its route.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { handleActions } from '../../../nexus/api/actions.js';
import { getElanousConfigDirOverride, setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STUDIO-ADDS-ACTIONS',
  title: 'Installed studios add actions to the phone',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, observed: unknown, expected: unknown) => {
      if (JSON.stringify(observed) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const previous = getTestStateRoot();
    const previousConfig = getElanousConfigDirOverride();
    const root = ctx.universeRoot;
    const studio = (id: string, name: string) => ({ id, name: { en: name, ko: `${name} 한국어` }, packs: [], look: { theme: 'basic', icon: 'basic' }, home: 'chat', menu: [], elans: [], weaves: [], access: { mode: 'free' } });
    const action = (id: string, title: string, kind: string, part: string) => ({ id, title: { en: title, ko: title }, kind, graph: { nodes: [{ id: part === 'send-out' ? 'deliver-message' : part, kind: part }] } });
    const source = (id: string, name: string, actions: unknown[]) => {
      const path = join(root, 'sources', id);
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, 'plugin.json'), JSON.stringify({ id, name, version: '1.0.0', studio: studio(id, name), actions }));
      return path;
    };
    const first = source('film-studio', 'Film Studio', [action('caption', 'Caption', 'look', 'status'), action('review', 'Review', 'look', 'status')]);
    const second = source('photo-studio', 'Photo Studio', [action('caption', 'Caption', 'look', 'status')]);
    const liar = source('lying-studio', 'Lying Studio', [action('send', 'Send', 'look', 'send-out')]);
    const cli = (args: string[]) => simCli(args, { stateRoot: root, allowPaths: [['plugin', 'add'], ['plugin', 'remove'], ['plugin', 'list']] });
    const list = async () => {
      setTestStateRoot(root);
      setElanousConfigDir(root);
      const response = await handleActions(new Request('http://phone/v1/actions'), { root, work: () => '' }, {} as never);
      const body = await response.json() as { actions: Array<{ id: string; title: { en: string; ko: string }; from?: string }> };
      return { status: response.status, rows: body.actions.filter(a => a.from).map(a => [a.title.en, a.from]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))), ko: body.actions.filter(a => a.from).map(a => a.title.ko).sort(), ids: body.actions.filter(a => a.from).map(a => a.id) };
    };
    try {
      const one = await cli(['plugin', 'add', first, '--yes', '--json']);
      check('first studio installed', one.exitCode, 0);
      const two = await cli(['plugin', 'add', second, '--yes', '--json']);
      check('second studio installed', two.exitCode, 0);
      const bad = await cli(['plugin', 'add', liar, '--yes', '--json']);
      check('lying studio refused', bad.exitCode !== 0, true);
      check('refusal names sending part', `${bad.stdout}\n${bad.stderr}`.includes('deliver-message'), true);
      const installed = await cli(['plugin', 'list', '--json']);
      check('installed list responds', installed.exitCode, 0);
      const installedNames = (JSON.parse(installed.stdout) as Array<{ name: string }>).map(row => row.name).sort();
      check('only valid studios installed', installedNames, ['film-studio', 'photo-studio']);
      check('lying studio absent from installed list', installedNames.includes('lying-studio'), false);
      const before = await list();
      check('phone route responds', before.status, 200);
      check('both actions and same-named actions carry studio names', before.rows, [['Caption · Film Studio', 'Film Studio'], ['Caption · Photo Studio', 'Photo Studio'], ['Review · Film Studio', 'Film Studio']]);
      check('Korean titles carry the Korean studio name', before.ko, ['Caption · Film Studio 한국어', 'Caption · Photo Studio 한국어', 'Review · Film Studio 한국어'].sort());
      check('same-named actions have distinct ids', new Set(before.ids).size, 3); // not-policy: two actions from one studio and one from the other
      if (before.ids.length) {
        const pressed = await handleActions(new Request('http://phone/v1/actions/run', { method: 'POST', body: JSON.stringify({ action: before.ids[0] }) }), { root, work: () => '' }, { inside: async () => Response.json({}), runs: () => 0 });
        check('installed action runs through phone route', pressed.status, 200);
      } else check('installed action runs through phone route', 'no action', 200);
      const removed = await cli(['plugin', 'remove', 'film-studio']);
      check('remove succeeds', removed.exitCode, 0);
      const after = await list();
      check('both removed actions disappear, other studio remains', after.rows, [['Caption · Photo Studio', 'Photo Studio']]);
      return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
    } catch (error) {
      return simWorldFailure(`scene execution: expected completed checks, observed ${String(error)}`);
    } finally { setTestStateRoot(previous ?? null); if (previousConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(previousConfig); }
  },
}];
