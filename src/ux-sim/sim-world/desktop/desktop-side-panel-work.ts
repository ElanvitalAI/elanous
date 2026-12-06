// DESKTOP-SIDE-PANEL-WORK (대표 12-06 18:0x «오른쪽이 작업대인가?» — a real mission from the chat ran, the right side stayed on
// Browser·Files). Terms: centre = the Workbench (cell grid) · right = the Side panel (Browser · Files · Work).
// Cause: the side panel's Work tab only moved on the chat stage's «live» link, and the stage watched organs only for the chat's
// own project — a chat with no project (the first screen's «What do you want to do?» opens one) never read the organs at all.
// Now the desktop chat reads the organs list (the REAL daemon route over the REAL organ-event store here) and every organ start
// / end goes out as a «live» / «dissolved» console line (the REAL PWA helpers) that the REAL RightPanel relays.
// Done when: a chat with no project sees organ A start → the side panel switches to Work and the Work tab shows «Organ live».
// Done when: the person picks Files → a later «live» for A (the bloom repeating it) keeps Files.
// Done when: a new organ B starts while A runs → Work again, once; repeated lives for A and B after the person picked Files keep Files.
// Done when: B ends first → «Organ live» stays (A runs); A ends → «Artifacts ready» once; a repeated dissolve line is dropped (the
//            Work page hears each run's end once); opening Work clears the mark; A running again (gen 2) switches and emphasises again.
// Scope: RightPanel with fake Electron views (no display); the pages are not rendered.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { panelsLayoutPolicy } from '../../../../apps/desktop/src/panels-layout.js';
import { RightPanel, type RightPanelBrowser, type RightPanelElectron, type RightPanelWindow } from '../../../../apps/desktop/src/right-panel.js';
import { workPageUrl } from '../../../../apps/desktop/src/work-pane-model.js';
import { organMoves } from '../../../../apps/pwa/src/lib/elan-stage-client.js';
import { stageLinkLine } from '../../../../apps/pwa/src/lib/stage-link.js';
import type { OrganSummary } from '../../../../apps/pwa/src/lib/work-canvas.js';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { createOrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { handleWorkCanvas } from '../../../work-canvas/work-canvas-api.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import type { SimWorldScenario } from '../types.js';

type Listener = (...args: any[]) => void;

class FakeContents {
  readonly listeners = new Map<string, Listener[]>();
  readonly loaded: string[] = [];
  readonly scripts: string[] = [];
  on(event: string, listener: Listener): this { this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]); return this; }
  async loadFile(path: string): Promise<void> { this.loaded.push(`file:${path}`); }
  async loadURL(url: string): Promise<void> { this.loaded.push(url); }
  async executeJavaScript(code: string): Promise<unknown> { this.scripts.push(code); return undefined; }
  setWindowOpenHandler(): void {}
  isDestroyed(): boolean { return false; }
}

class FakeView {
  static all: FakeView[] = [];
  readonly webContents = new FakeContents();
  constructor() { FakeView.all.push(this); }
  setBounds(): void {}
  setBackgroundColor(): void {}
}

const REPO_ROOT = join(import.meta.dir, '../../../..');
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const AT = '2026-12-06T09:00:00.000Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SIDE-PANEL-WORK',
  title: 'Side panel follows real organs: start → Work + «Organ live» · the person\'s pick is kept · a new organ switches once · dissolve → «Artifacts ready» once',
  async run(ctx) {
    FakeView.all = [];
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      const ok = JSON.stringify(actual) === JSON.stringify(expected);
      ctx.recorder.event('desktop.side-panel.check', { name, ok, actual, expected });
      if (!ok) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };

    // The daemon: the real organs route over the real organ-event store.
    const wpolicy = workCanvasPolicy();
    const root = join(ctx.universeRoot, 'daemon');
    mkdirSync(root, { recursive: true });
    const ledger = createArtifactsLedger(join(root, 'artifacts'), wpolicy);
    const store = createOrganEventStore({ dir: join(root, 'organs'), policy: wpolicy, ledger });
    const deps = { authorize: () => true, store, ledger, policy: wpolicy, graphRunsDir: join(root, 'graph-runs') };
    const post = async (organ: string, events: Record<string, unknown>[], reset: boolean): Promise<void> => {
      const res = await handleWorkCanvas(new Request(`http://sim/v1/organs/${organ}/events`, { method: 'POST', body: JSON.stringify({ events, project: organ, reset }) }), deps);
      if (!res || res.status !== 200) throw new Error(`POST ${organ} → ${res?.status ?? 'unhandled'}`);
    };
    const form = (organ: string, gen = 1) => post(organ, [
      { v: 1, type: 'goal.received', at: AT, organ, gen, goal: `${organ} goal`, project: organ, files: [] },
      { v: 1, type: 'organ.formed', at: AT, organ, gen, title: organ, depts: {}, nodes: [] },
    ], gen === 1);
    const dissolve = (organ: string, gen = 1) => post(organ, [{ v: 1, type: 'organ.dissolved', at: AT, organ, gen, reason: 'done' }], false);

    // The desktop: the real RightPanel with fake views; the app page = the chat with NO project.
    const policy = panelsLayoutPolicy();
    const electron = { WebContentsView: FakeView, shell: { showItemInFolder: () => undefined, openPath: async () => '' } } as unknown as RightPanelElectron;
    const win: RightPanelWindow = { contentView: { addChildView: () => undefined, removeChildView: () => undefined }, getContentSize: () => [1440, 900], on: () => undefined, isDestroyed: () => false };
    let browserOpen = false;
    const browser: RightPanelBrowser = { isOpen: () => browserOpen, show: () => { browserOpen = true; }, hide: () => { browserOpen = false; }, attachHost: () => undefined, layout: () => undefined };
    const stateDir = join(ctx.universeRoot, 'desktop-user-data');
    mkdirSync(stateDir, { recursive: true });
    const logs: string[] = [];
    const workUrl = workPageUrl('http://127.0.0.1:7777', policy.work);
    const panel = new RightPanel({
      electron, window: win, appView: { setBounds: () => undefined }, appPage: { executeJavaScript: async () => undefined },
      browser, stateDir, log: (line) => logs.push(line), htmlDir: join(ctx.universeRoot, 'html'), workUrl: () => workUrl,
    });
    // 대표's picture: Browser · Files open on the right.
    panel.command({ cmd: 'show', pane: 'browser' });
    panel.command({ cmd: 'show', pane: 'files' });
    await tick();

    // The chat page's organs read (ElanStage useStageFeed on the desktop): organMoves → console lines → appConsole.
    let seen: Map<string, boolean> | null = null;
    const chatReadsOrgans = async (): Promise<string[]> => {
      const res = await handleWorkCanvas(new Request('http://sim/v1/organs'), deps);
      const list = (await res!.json()) as { organs: OrganSummary[] };
      const moves = organMoves(seen, list.organs);
      seen = moves.seen;
      const lines = [
        ...moves.started.map((organ) => stageLinkLine({ kind: 'live', organ })),
        ...moves.dissolved.map((organ) => stageLinkLine({ kind: 'dissolved', organ })),
      ];
      for (const line of lines) panel.appConsole(line);
      await tick();
      return lines;
    };
    const strip = () => FakeView.all.find((view) => view.webContents.loaded.some((one) => one.endsWith('right-panel-strip.html')));
    const lastStrip = (): Record<string, unknown> | null => {
      const code = [...(strip()?.webContents.scripts ?? [])].reverse().find((one) => one.includes('__elnPanel.set('));
      return code ? JSON.parse(code.slice(code.indexOf('set(') + 4, code.lastIndexOf(')'))) as Record<string, unknown> : null;
    };
    const workView = () => FakeView.all.find((view) => view.webContents.loaded.some((one) => one.startsWith(workUrl ?? '\0')));
    const workHeard = (kind: string, organ: string) => (workView()?.webContents.scripts ?? []).filter((one) => one.includes(`"kind":"${kind}","organ":"${organ}"`)).length;

    // 0. The chat opened: the organs already there are the past (no switch).
    await chatReadsOrgans();
    check('before any organ: the side panel stays on Files', panel.currentPanels().active, 'files');

    // 1. Organ A starts → Work + «Organ live».
    await form('organ-a');
    const startA = await chatReadsOrgans();
    check('organ A start → one «live» line', startA, [stageLinkLine({ kind: 'live', organ: 'organ-a' })]);
    check('organ A start → the side panel is on Work', [panel.currentPanels().work, panel.currentPanels().active], [true, 'work']);
    check('organ A start → the Work tab shows «Organ live»', [panel.currentWorkMark(), lastStrip()?.workMark], ['live', 'live']);
    check('organ A start → the Work page opens on A', workView()?.webContents.loaded.at(-1), `${workUrl}&organ=organ-a`);

    // 2. The person picks Files → a repeated «live» for A (the bloom says it too) keeps Files.
    panel.command({ cmd: 'tab', pane: 'files' });
    panel.appConsole(stageLinkLine({ kind: 'live', organ: 'organ-a' }));
    await chatReadsOrgans();
    check('the person picked Files → it stays on Files for organ A', panel.currentPanels().active, 'files');

    // 3. A new organ B while A still runs → switches once again.
    await form('organ-b');
    await chatReadsOrgans();
    check('organ B start → the side panel is on Work again', panel.currentPanels().active, 'work');
    panel.command({ cmd: 'tab', pane: 'files' });
    panel.appConsole(stageLinkLine({ kind: 'live', organ: 'organ-a' }));
    panel.appConsole(stageLinkLine({ kind: 'live', organ: 'organ-b' }));
    check('A and B both opened before, the person picked Files → repeated lives for A and B keep Files', panel.currentPanels().active, 'files');

    // 4. B ends first: A still runs → the dot stays; the Work page hears B's end once.
    await dissolve('organ-b');
    const endB = await chatReadsOrgans();
    check('B dissolves → one «dissolved» line', endB, [stageLinkLine({ kind: 'dissolved', organ: 'organ-b' })]);
    check('B ended while A runs → still «Organ live», Files kept', [panel.currentWorkMark(), lastStrip()?.workMark, panel.currentPanels().active], ['live', 'live', 'files']);

    // 5. A ends → «Artifacts ready» once; a repeated dissolve line is dropped (the Work page is not re-emphasised).
    await dissolve('organ-a');
    await chatReadsOrgans();
    panel.appConsole(stageLinkLine({ kind: 'dissolved', organ: 'organ-a' }));
    check('A dissolves → «Artifacts ready» on the Work tab, Files kept', [panel.currentWorkMark(), lastStrip()?.workMark, panel.currentPanels().active], ['artifacts', 'artifacts', 'files']);
    check('the Work page heard each run\'s end exactly once', [workHeard('dissolved', 'organ-a'), workHeard('dissolved', 'organ-b')], [1, 1]);
    panel.command({ cmd: 'tab', pane: 'work' });
    check('the person opens Work → the mark is cleared', [panel.currentWorkMark(), lastStrip()?.workMark], [null, null]);

    // 6. A runs again (gen 2) → Work once more, and its end is emphasised again.
    panel.command({ cmd: 'tab', pane: 'files' });
    await form('organ-a', 2);
    await chatReadsOrgans();
    check('A gen 2 starts → Work + «Organ live» again', [panel.currentPanels().active, panel.currentWorkMark()], ['work', 'live']);
    panel.command({ cmd: 'tab', pane: 'files' });
    await dissolve('organ-a', 2);
    await chatReadsOrgans();
    check('A gen 2 ends → «Artifacts ready» again · the Work page heard it', [panel.currentWorkMark(), workHeard('dissolved', 'organ-a')], ['artifacts', 2]);

    // 7. The words: the shipped strip says «Side panel» and carries the Work tab mark; the log names the marks.
    const html = readFileSync(join(REPO_ROOT, 'apps/desktop/src/right-panel-strip.html'), 'utf8');
    check('the strip is the «Side panel» with a Work tab mark', ['aria-label="Side panel"', 'id="work-mark"', "'Organ live'", "'Artifacts ready'"].map((w) => html.includes(w)), [true, true, true, true]);
    check('the log names the marks', logs.filter((one) => one.startsWith('[desktop] side panel work mark=')), [
      '[desktop] side panel work mark=live organ=organ-a',
      '[desktop] side panel work mark=artifacts organ=organ-a',
      '[desktop] side panel work mark=none',
      '[desktop] side panel work mark=live organ=organ-a',
      '[desktop] side panel work mark=artifacts organ=organ-a',
    ]);

    return failures.length ? { ok: false, reason: failures[0]!, diff: failures.join('\n') } : { ok: true };
  },
}];
