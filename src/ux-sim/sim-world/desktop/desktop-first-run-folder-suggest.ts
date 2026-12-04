// Done when: agent histories for Claude, Codex and agy produce selectable recent-folder suggestions.
// Done when: finishing setup reaches Home, not an empty chat.
// Done when: an empty Working now offers two first tasks relevant to the chosen folder.
// The current setup view exposes no folder-suggestion or Home/task model. The proposed view fields below
// make that missing integration observable; their shape must be aligned when the product adds the feature.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FirstRunSetup, type SetupView } from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-FIRST-RUN-FOLDER-SUGGEST',
  title: 'First run suggests recent agent folders and opens Home with two first tasks',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home');
    const folder = join(home, 'projects', 'shop-app');
    mkdirSync(folder, { recursive: true });
    // Synthetic local history files, not the real user's history.
    for (const [path, contents] of [
      ['.claude/history.jsonl', JSON.stringify({ project: folder, timestamp: 1730000000000 })],
      ['.codex/history.jsonl', JSON.stringify({ cwd: folder, ts: 1730000001 })],
      ['.agy/history.jsonl', JSON.stringify({ cwd: folder, timestamp: 1730000002000 })],
    ] as const) {
      const file = join(home, path);
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, `${contents}\n`);
    }
    const views: SetupView[] = [];
    const opened: string[] = [];
    const setup = new FirstRunSetup({
      platform: 'linux', uid: 1000,
      detect: async () => ({ state: 'healthy', bin: join(home, 'bin', 'elanous'), baseUrl: 'http://127.0.0.1:7777' }),
      resolveBin: () => join(home, 'bin', 'elanous'), isRegistered: () => true,
      health: async () => ({ up: true, baseUrl: 'http://127.0.0.1:7777', setupMode: false }),
      httpGet: async () => { throw new Error('unexpected network'); },
      saveInstaller: () => { throw new Error('unexpected installer'); },
      run: async () => { throw new Error('unexpected process'); },
      spawnSignIn: () => { throw new Error('unexpected sign-in'); },
      openInPane: () => { throw new Error('unexpected sign-in pane'); },
      readConsent: () => null, writeConsent: () => {}, sleep: async () => {},
      openApp: (url) => { opened.push(url); },
    });
    setup.onChange((view) => views.push(view));
    const previousHome = process.env.HOME;
    try {
      process.env.HOME = home;
      await setup.start();
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
    }
    const final = setup.snapshot();
    // These fields are intentionally absent on main: do not manufacture product output in the fake.
    const model = final as SetupView & { folderSuggestions?: Array<{ path: string; source: string; selectable: boolean }>; page?: string; firstTasks?: Array<{ folder: string; title: string }> };
    ctx.recorder.event('desktop.first-run.observed', { views, opened, final });
    const suggestions = model.folderSuggestions ?? [];
    const checks: Array<[boolean, string, string]> = [
      [['claude', 'codex', 'agy'].every((source) => suggestions.some((item) => item.path === folder && item.source === source && item.selectable)), 'no selectable recent-folder suggestions from agent histories', `observed suggestions: ${JSON.stringify(suggestions)}`],
      [model.page === 'home', 'setup does not reach Home', `observed page: ${String(model.page)}`],
      [(model.firstTasks ?? []).length === 2 && (model.firstTasks ?? []).every((task) => task.folder === folder && !!task.title.trim()), 'Home does not offer two folder-specific first tasks', `observed tasks: ${JSON.stringify(model.firstTasks ?? [])}`],
    ];
    for (const [ok, reason, diff] of checks) {
      ctx.recorder.event('desktop.first-run.check', { ok, reason, diff });
    }
    const failure = checks.find(([ok]) => !ok);
    return failure ? { ok: false, reason: failure[1], diff: `${failure[1]}: ${failure[2]}` } : { ok: true };
  },
}];
