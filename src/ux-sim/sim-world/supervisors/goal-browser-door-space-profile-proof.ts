// Synthetic devices at the real Commander → runtime → pane/contract entry points.
import { Command } from 'commander';
import { registerDesktopVerbs, type BrowserDoorDeps } from '../../../cli/browser-door.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { setBrowserContract } from '../../../tool-runtime/browser-contract-runtimes.js';
import { browserSpacesRig } from '../desktop/desktop-browser-spaces-handoff.js';
import { profileSitesWorld } from '../desktop/browser-profile-sites.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-DOOR-SPACE-PROFILE-PROOF',
  title: 'The browser door reuses named spaces and isolates profile cookies',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('browser-door.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    };
    const rig = browserSpacesRig(ctx.universeRoot);
    const world = profileSitesWorld(ctx.universeRoot);
    const requests: Array<Record<string, unknown>> = [];
    let lastExit = 0;
    const run = async (args: string[], deps: BrowserDoorDeps = {}) => {
      const program = new Command();
      let line = '';
      lastExit = 0;
      registerDesktopVerbs(program.command('browser'), value => { line = value; }, code => { lastExit = code; }, deps);
      await program.parseAsync(['node', 'eln', 'browser', ...args, '--json']);
      return JSON.parse(line);
    };
    setBrowserContract(world.contract);
    setDesktopBrowserDeps({
      home: () => ctx.universeRoot, paneId: () => undefined,
      readDir: () => ['browser-bridge.json'],
      readText: () => JSON.stringify({ port: 1, token: 'synthetic' }),
      fetchImpl: async (url, init) => {
        const args = JSON.parse(String(init.body));
        requests.push(args);
        return Response.json({ ok: true, ...await rig.pane.agentAction(url.split('/').pop() as 'open', args) });
      },
    });
    try {
      rig.pane.show(false);
      const page = 'https://shop.example/';
      const open = ['open', '--args', JSON.stringify({ url: page })];
      check('first named open succeeds', (await run(['--space', 'Research', ...open])).ok, true);
      const firstTab = rig.views.at(-1)!;
      const count = rig.views.length;
      check('second named open succeeds', (await run([...open, '--space', 'Research'])).ok, true);
      check('same space retains the view and both navigations', [rig.views.length, rig.views.at(-1) === firstTab, firstTab.loads], [count, true, [page, page]]);
      await run([...open, '--space', 'Review']);
      check('different space allocates its own tab', rig.views.length, count + 1);
      const snapshot = await run(['snapshot', '--space', 'Research']);
      check('later reads return to the original space', [snapshot.ok, firstTab.reads, rig.views.at(-1)!.reads], [true, 1, 0]);
      const snap = DESKTOP_BROWSER_RUNTIMES.find(rt => rt.id === 'desktop_browser_snapshot')!;
      await snap.run({ spaceMember: 'Review' }, { surface: 'tui', verifiedOwner: { id: 'Research' } } as never);
      check('verified ownership still overrides supplied space', requests.at(-1)?.spaceMember, 'Research');
      const resumed = await run(['handoff', '--space', 'Research'], { notify: async () => {
        rig.views[0]!.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://space?u=member%3AResearch');
        rig.views[0]!.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://done');
        return true;
      } });
      check('handoff polls and resumes the named space', [resumed.ok, resumed.handoff?.mode, requests.slice(-3).map(r => r.spaceMember)], [true, 'agent', ['Research', 'Research', 'Research']]);

      const desktopRequests = requests.length;
      const remoteCalls: unknown[] = [];
      const remote: NonNullable<BrowserDoorDeps['remote']> = async (host, verb, args) => {
        remoteCalls.push([host, verb, args]);
        // The remote CLI receives the same JSON through the existing stdin transport.
        return run([verb, '--args', JSON.stringify(args), '--no-wait']);
      };
      const profileOpen = (profile: string) => run([...open, '--profile', profile]);
      const a = await profileOpen('shop-a');
      const b = await profileOpen('shop-b');
      check('profiles created by the real contract', [a.ok, a.created, b.ok, b.created], [true, true, true, true]);
      world.signIn(`aside:${a.asideProfile}`, new URL(page).hostname, 'account-a');
      world.signIn(`aside:${b.asideProfile}`, new URL(page).hostname, 'account-b');
      const again = await profileOpen('shop-a');
      const other = await run([...open, '--profile', 'shop-b', '--host', 'fixture-desktop'], { remote });
      check('profile cookie jars stay separate', world.loads.slice(-2).map(load => load.account), ['account-a', 'account-b']);
      check('same profile is reused locally and remotely', [again.created, other.created, world.book.list().length], [false, false, 2]);
      check('remote transport keeps profile selection', remoteCalls, [['fixture-desktop', 'open', { url: page, browserProfile: 'shop-b' }]]);
      check('profile calls never enter the shared desktop jar', requests.length, desktopRequests);
      // Never silently downgrade an unsupported combination to the shared desktop jar.
      for (const args of [
        [...open, '--profile', 'shop-a', '--space', 'Research'],
        [...open, '--space', ' '],
        ['open', '--args', JSON.stringify({ url: page, spaceMember: 'Review' }), '--space', 'Research'],
        [...open, '--profile', '../invalid'],
      ]) {
        check('invalid selection refuses', (await run(args)).ok, false);
        check('invalid selection exits nonzero', lastExit, 1);
      }
      world.aside.up = false;
      check('unavailable profile never falls back to shared cookies', (await profileOpen('shop-a')).ok, false);
      check('no desktop fallback after profile failure', requests.length, desktopRequests);
      // No processes are spawned by this wiring: setsid, double-fork, sync-busy, reaper,
      // Windows process lifecycle and inherited-fd edges are not applicable.
    } finally {
      rig.pane.hide();
      setDesktopBrowserDeps(null);
      setBrowserContract(null);
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
