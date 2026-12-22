// DESKTOP-PACKAGED-POLICY-FILES — shared modules in the desktop main bundle find their graphs/policies files inside the built app.
// 12-22 real Mac (synthetic replay): the installed interim app drew its window, but eln browser open / snapshot / type / click all
// answered ENOENT …/Contents/Resources/graphs/policies/actor-contract.yaml. Tests run from the source tree, where the file exists.
// C1 a bundle moved away from the checkout reads its policy · C2 the same bundle without module locations is RED (mutation) ·
// C3 with the side browser closed, an agent's input reaches its tab (the window drops input to a page it does not hold; Windows drops the press when the page is covered) ·
// C4 the gated app gets no host ELANOUS_* folder, and one row of its session in the real state is RED ·
// C5 files Windows still holds do not decide the gate, and the bridge follows the test home there ·
// C6 the build gate's browser drive is RED on that bridge answer, RED when a click never arrives, and green when all four steps work.
// C7 a drawn page passes behind a locked screen, an empty one does not, and a hidden page on an unlocked screen is RED.
// C8 an app that lacks a policy file its code names, or carries an old copy, leaves no installer; the full one passes.
// 🔗 내부 문서 `DESKTOP-APP`
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { bunBuiltinStubPlugin, copyBundledRepoData, desktopMainPlugins } from '../../../../apps/desktop/scripts/build-main.js';
import { browserHome } from '../../../../apps/desktop/src/browser-bridge.js';
import { packedDataFailure } from '../../../../apps/desktop/scripts/packed-data.js';
import { browserStepFailure, pageDrew, readWhenFree, removeFolder, screenLocked, throwawayEnv, watchRealState } from '../../../../apps/desktop/scripts/first-window.js';
import { holdForInput } from '../../../../apps/desktop/src/browser-pane-drive-epoch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const reader = resolve(import.meta.dir, '../../../worker/actor-register.ts');
const ENOENT = "ENOENT: no such file or directory, open '/Applications/Elanous.app/Contents/Resources/graphs/policies/actor-contract.yaml'";

async function readsPolicy(dist: string, plugins: typeof desktopMainPlugins): Promise<{ ok: boolean; detail: string }> {
  const built = await Bun.build({ entrypoints: [reader], outdir: dist, naming: 'main.js', target: 'node', plugins });
  if (!built.success) throw new AggregateError(built.logs);
  copyBundledRepoData(dist);
  const run = spawnSync('node', ['--input-type=module', '-e',
    `const m = await import(${JSON.stringify(Bun.pathToFileURL(join(dist, 'main.js')).href)}); if (!(m.loadActorContractPolicy().stallAfterMin > 0)) process.exit(2);`],
  { encoding: 'utf8' });
  return { ok: run.status === 0, detail: run.stderr.trim().slice(0, 600) };
}

/** Synthetic app: a bridge that answers like the built app did (or should). */
async function driveBridge(home: string, answer: 'enoent' | 'lost-click' | 'works'): Promise<string | null> {
  const folder = join(home, '.elanous', 'desktop');
  mkdirSync(folder, { recursive: true });
  let arrived = false;
  let typed = '';
  const bridge = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    if (answer === 'enoent') return Response.json({ ok: false, code: 'error', error: ENOENT }, { status: 500 });
    const args = await request.json() as { text?: string };
    typed = args.text ?? typed;
    if (request.url.endsWith('/click') && answer === 'works') arrived = true;
    return Response.json({ ok: true, text: `Practice form ${typed}` });
  } });
  writeFileSync(join(folder, 'browser-bridge-1.json'), JSON.stringify({ port: bridge.port, token: 'sim' }));
  try { return await browserStepFailure(home, 'http://127.0.0.1/practice', () => arrived, Date.now() + 2_000); }
  finally { bridge.stop(true); }
}

/** Synthetic window, like Chromium on Windows: a press reaches a view it holds only where the view shows (not covered, not outside). */
function hiddenTabClick(hold: boolean): { delivered: boolean; shown: number; left: number; back: boolean } {
  type Box = { x: number; y: number; width: number; height: number };
  const screen: Box = { x: 0, y: 0, width: 948, height: 503 };
  const start: Box = { x: 0, y: 0, width: 427, height: 459 };
  let box = start;
  const app = {}, children: object[] = [app];
  const view = { webContents: { isDestroyed: () => false }, getBounds: () => box, setBounds: (next: Box) => { box = next; } };
  const root = { addChildView: (v: object, index = children.length) => { children.splice(index, 0, v); },
    removeChildView: (v: object) => { children.splice(children.indexOf(v), 1); } };
  const pane = { tab: () => ({ view }), attached: null, ensureRoot() {}, root, window: { getContentSize: () => [screen.width, screen.height] } } as unknown as ThisParameterType<typeof holdForInput>;
  const release = hold ? holdForInput.call(pane, 'agent', 'click') : () => {};
  const overlap = (at: number, size: number, limit: number) => Math.max(0, Math.min(at + size, limit) - Math.max(at, 0));
  // The app view fills the window, so a tab under it shows nothing.
  const shown = children.at(-1) === view ? overlap(box.x, box.width, screen.width) * overlap(box.y, box.height, screen.height) : 0;
  release();
  return { delivered: shown > 0, shown, left: children.length, back: box.x === start.x && box.y === start.y };
}

/** Synthetic app.asar: main.js names two policy files the way the built app does. */
function packedApp(path: string, carried: Record<string, string>): string | null {
  const files: Record<string, string> = { 'dist/main.js': 'read("../../graphs/policies/actor-contract.yaml"); join(policies, "shell-profiles.yaml");',
    ...Object.fromEntries(Object.entries(carried).map(([name, text]) => [`dist/repo/graphs/policies/${name}`, text])) };
  type Dir = { files: Record<string, Dir | { size: number; offset: string }> };
  const top: Dir = { files: {} };
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const parts = name.split('/');
    let dir = top;
    for (const part of parts.slice(0, -1)) dir = (dir.files[part] ??= { files: {} }) as Dir;
    dir.files[parts.at(-1)!] = { size: Buffer.byteLength(text), offset: String(offset) };
    offset += Buffer.byteLength(text);
  }
  const table = Buffer.from(JSON.stringify(top));
  const padded = Math.ceil(table.length / 4) * 4;
  const head = Buffer.alloc(16);
  [4, padded + 8, padded + 4, table.length].forEach((value, i) => head.writeUInt32LE(value, i * 4));
  writeFileSync(path, Buffer.concat([head, table, Buffer.alloc(padded - table.length), Buffer.from(Object.values(files).join(''))]));
  return packedDataFailure(path).failure;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-PACKAGED-POLICY-FILES',
  title: 'The built desktop app carries the policy files its agent browser reads, and the build gate drives that browser',
  async run(ctx) {
    const work = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'desktop-policy-files-'));
    try {
      const packed = await readsPolicy(join(work, 'app.asar', 'dist'), desktopMainPlugins);
      const old = await readsPolicy(join(work, 'old.asar', 'dist'), [bunBuiltinStubPlugin]);
      ctx.recorder.event('desktop.packaged-policy', { packed: packed.ok, withoutLocations: old.ok });
      if (!packed.ok) return simWorldFailure(packed.detail, 'The moved bundle did not read its policy');
      if (old.ok || !old.detail.includes('ENOENT')) return simWorldFailure(old.detail, 'The old bundle was not RED');
      const source = (name: string) => readFileSync(resolve(import.meta.dir, '../../../../graphs/policies', name), 'utf8');
      const full = { 'actor-contract.yaml': source('actor-contract.yaml'), 'shell-profiles.yaml': source('shell-profiles.yaml') };
      const lists = { full: packedApp(join(work, 'full.asar'), full), none: packedApp(join(work, 'none.asar'), {}),
        stale: packedApp(join(work, 'stale.asar'), { ...full, 'shell-profiles.yaml': 'v: 0\n' }) };
      ctx.recorder.event('desktop.packed-data', lists);
      if (lists.full !== null || !/^not in the app: .*actor-contract.*shell-profiles/.test(lists.none ?? '') || lists.stale !== 'differs from the source: graphs/policies/shell-profiles.yaml') {
        return simWorldFailure(JSON.stringify(lists), 'The packed file list was misjudged');
      }
      const hidden = hiddenTabClick(true);
      const before = hiddenTabClick(false).delivered;
      ctx.recorder.event('desktop.hidden-tab-click', { hidden, before });
      // One pixel at most: the person must not see the agent's tab flash over the app.
      if (hidden.shown !== 1 || hidden.left !== 1 || !hidden.back || before) return simWorldFailure(JSON.stringify(hidden), 'A hidden agent tab did not get its click');
      const real = join(work, 'real-state');
      mkdirSync(join(real, 'resource-ledger'), { recursive: true });
      const ledger = join(real, 'resource-ledger', 'events.jsonl');
      writeFileSync(ledger, '{"actor":"run:browser-mine"}\n');
      const host = { ELANOUS_STATE_DIR: real, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_HOME: real, ELANOUS_RUN_ID: 'r1', HOME: work, PATH: '/opt/homebrew/bin:/usr/bin' } as unknown as NodeJS.ProcessEnv;
      const env = throwawayEnv(join(work, 'throwaway'), 'http://127.0.0.1:1', host);
      const leaked = Object.entries(env).filter(([name, value]) => name === 'ELANOUS_HOME' || name === 'ELANOUS_RUN_ID' || value === real || value?.includes('homebrew'));
      const strays = watchRealState(host);
      appendFileSync(ledger, '{"actor":"run:browser-other"}\n');
      const clean = strays(['browser-mine']).length;
      appendFileSync(ledger, '{"actor":"run:browser-mine"}\n');
      const dirty = strays(['browser-mine']).length;
      ctx.recorder.event('desktop.gate-isolation', { leaked: leaked.length, clean, dirty });
      if (leaked.length || clean !== 0 || dirty !== 1) return simWorldFailure(JSON.stringify({ leaked, clean, dirty }), 'The gate did not protect the real state');
      if (browserHome('/account', 'win32', '/test') !== '/test' || browserHome('/account', 'darwin', '/test') !== '/account') {
        return simWorldFailure('Windows bridge home', 'The browser bridge ignored the test home on Windows');
      }
      let held = 2;
      const freed = await removeFolder(work, () => { if (held-- > 0) throw new Error('EBUSY'); }, 5, 1);
      const stuck = await removeFolder(work, () => { throw new Error('EBUSY'); }, 2, 1);
      ctx.recorder.event('desktop.gate-cleanup', { freed, stuck });
      const locked = readWhenFree(join(work, 'not-written-yet'), text => text);
      if (locked !== null || !freed || stuck) return simWorldFailure(JSON.stringify({ freed, stuck }), 'A held temporary folder changed the gate result');
      const drawn = { ready: 'complete', visible: 'hidden', text: 305 };
      const lock = '<key>CGSSessionScreenIsLocked</key>\n\t\t\t<true/>';
      const judged = {
        locked: screenLocked('darwin', () => lock), unlocked: screenLocked('darwin', () => '<key>IOConsoleLocked</key><false/>'), windows: screenLocked('win32', () => lock),
        lockedDrawn: pageDrew(drawn, true, ''), lockedEmpty: pageDrew({ ...drawn, text: 0 }, true, ''),
        lockedError: pageDrew(drawn, true, 'Uncaught Exception: boom'), unlockedHidden: pageDrew(drawn, false, ''), unlockedShown: pageDrew({ ...drawn, visible: 'visible' }, false, ''),
      };
      ctx.recorder.event('desktop.gate-locked-screen', judged);
      const expected = { locked: true, unlocked: false, windows: false, lockedDrawn: true, lockedEmpty: false, lockedError: false, unlockedHidden: false, unlockedShown: true };
      if (JSON.stringify(judged) !== JSON.stringify(expected)) return simWorldFailure(JSON.stringify(judged), 'The gate misjudged a locked screen');
      const enoent = await driveBridge(join(work, 'enoent'), 'enoent');
      const lost = await driveBridge(join(work, 'lost'), 'lost-click');
      const works = await driveBridge(join(work, 'works'), 'works');
      ctx.recorder.event('desktop.browser-gate', { enoent, lost, works });
      return enoent?.includes('actor-contract.yaml') && lost?.startsWith('browser click') && works === null
        ? { ok: true } : simWorldFailure(JSON.stringify({ enoent, lost, works }), 'The build gate misjudged the agent browser');
    } finally { rmSync(work, { recursive: true, force: true }); }
  },
}];
