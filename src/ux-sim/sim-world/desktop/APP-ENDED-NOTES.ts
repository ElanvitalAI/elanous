// APP-ENDED-NOTES — the desktop feature as shipped, run in real programs of their own that are ended in the middle or close as they should.
// Made up: the window, Electron's events (with an address, a name and a page title in every place where they could come in) and the folder.
import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SimWorldScenario } from '../types.js';

const PAGE = 7;
const PRIVATE = ['https://private.invalid/letter', 'Kim Private', 'My secret page', 'typed-by-hand'];
const from = (path: string): string => JSON.stringify(fileURLToPath(new URL(`../../../../${path}`, import.meta.url)));

/** One run of the app: the feature on a made-up shell. `end` = what happens after its first steps. */
const program = (userData: string, end: 'waits' | 'closes' | 'asks', act = ''): string => `
import { crashNotesFeature, CRASH_NOTES_IPC } from ${from('apps/desktop/src/features/crash-notes/index.ts')};
import { appStep } from ${from('apps/desktop/src/crash-notes.ts')};
const app = {}, power = {}, hooks = { ready: [], made: [], closed: [], quit: [] }; let channels = {}; const opened = [];
const on = (all) => (name, run) => { (all[name] ??= []).push(run); };
crashNotesFeature.register({ platform: process.platform, paths: { userData: ${JSON.stringify(userData)} }, state: { appView: { webContents: { id: ${PAGE} } } },
  electron: { app: { getVersion: () => '9.9.9', on: on(app) }, powerMonitor: { on: on(power) }, shell: { openPath: async (path) => { opened.push(path); return ''; } } },
  hooks: { onReady: (run) => hooks.ready.push(run), onWindowCreated: (_area, run) => hooks.made.push(run), onWindowClosed: (run) => hooks.closed.push(run), onBeforeQuit: (run) => hooks.quit.push(run), ipc: (bundle) => { channels = bundle.channels; } } });
const secret = ${JSON.stringify(PRIVATE)};
for (const run of [...hooks.ready, ...hooks.made]) run();
for (const run of power.suspend) run();
for (const run of app['render-process-gone']) run({}, { getURL: () => secret[0], getTitle: () => secret[2] }, { reason: 'crashed', exitCode: 5 });
for (const run of app['child-process-gone']) run({}, { type: 'GPU', reason: secret[0], exitCode: 3, name: secret[1], serviceName: secret[2] });
appStep(secret[3]); appStep('error in the app', secret[1], secret[3]);
if (${end === 'asks'}) {
  const ask = (name, id) => channels[CRASH_NOTES_IPC[name]]({ sender: { id } });
  const said = { stranger: [await ask('state', 8), await ask('open', 8), await ask('clear', 8)], before: await ask('state', ${PAGE}) };
  ${act}
  console.log(JSON.stringify({ ...said, opened, after: await ask('state', ${PAGE}) }));
}
if (${end === 'waits'}) { console.log('up'); setInterval(() => {}, 1000); } else { for (const run of hooks.quit) run(); process.exit(0); }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-ENDED-NOTES',
  title: 'A sudden end of the app leaves its last steps on this computer, without an address, a name or a title; Settings opens and deletes them',
  async run(ctx) {
    const userData = join(ctx.universeRoot, 'app'), folder = join(userData, 'ended-notes');
    mkdirSync(folder, { recursive: true });
    let n = 0;
    const run = (end: 'waits' | 'closes' | 'asks', act = ''): Promise<string> => new Promise((done, fail) => {
      const file = join(ctx.universeRoot, `run-${++n}.ts`);
      writeFileSync(file, program(userData, end, act));
      const child = spawn(process.execPath, [file], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '', wrong = '';
      child.stderr.on('data', (text) => { wrong += text; });
      child.stdout.on('data', (text) => { out += text; if (end === 'waits' && out.includes('up')) child.kill('SIGKILL'); });
      child.once('error', fail);
      child.once('close', (code) => (end !== 'waits' && code !== 0 ? fail(new Error(wrong.slice(-800))) : done(out)));
    });
    const files = (): string[] => readdirSync(folder).sort();
    try {
      await run('closes');
      assert.deepEqual(files(), [], 'a run that closed as it should left a file');

      await run('waits');
      assert.equal(files().length, 1, 'a sudden end left no record');
      const text = readFileSync(join(folder, files()[0]!), 'utf8');
      for (const step of ['Elanous 9.9.9', 'window opened', 'computer sleeps', 'page process ended: crashed 5', 'helper process ended: GPU', 'helper process ended: other 3', 'error in the app: other']) assert.ok(text.includes(step), `«${step}» is not in the record:\n${text}`);
      for (const word of PRIVATE) assert.ok(!text.includes(word), `the record holds «${word}»`);
      if (process.platform !== 'win32') assert.equal(statSync(join(folder, files()[0]!)).mode & 0o077, 0, 'others on this computer can read the record');

      // Older than two weeks, and more than ten: gone at the next start. A file that is not ours stays.
      const day = 86_400_000, dead = 4_000_000; // no program has this number here
      for (let i = 0; i < 12; i++) writeFileSync(join(folder, `elanous-${Date.now() - day * (i + 1)}-${dead}.txt`), 'x');
      writeFileSync(join(folder, `elanous-${Date.now() - day * 15}-${dead}.txt`), 'x');
      writeFileSync(join(folder, 'mine.txt'), 'x'); utimesSync(join(folder, 'mine.txt'), 1, 1);
      const seen = JSON.parse(await run('asks', `await ask('open', ${PAGE});`)) as { stranger: unknown[]; before: { count: number; last: number }; opened: string[] };
      assert.deepEqual(seen.stranger, [null, false, null], 'another page may ask');
      assert.equal(seen.before.count, 10);
      assert.ok(Math.abs(Date.now() - seen.before.last) < 120_000, 'the newest record is not the one named');
      assert.deepEqual(seen.opened, [folder]);
      assert.equal(files().length, 11);

      const cleared = JSON.parse(await run('asks', `await ask('clear', ${PAGE});`)) as { after: unknown };
      assert.deepEqual(cleared.after, { count: 0, last: null });
      assert.deepEqual(files(), ['mine.txt'], 'the press deleted too much or too little');
      assert.ok(existsSync(userData));
      ctx.recorder.event('desktop.ended-notes', { kept: seen.before.count, lines: text.split('\n').length });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    }
  },
}];
