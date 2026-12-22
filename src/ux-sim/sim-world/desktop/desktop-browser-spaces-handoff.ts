// Done-when: Opening the agent tab leaves the person's tab unnavigated and unattached.
// Done-when: A login or 2FA wall hands the agent tab to the person and blocks agent reads, writes and early takeover.
// Done-when: Authentication handoff exits element picking, and a background handoff leaves the shown space's picker active.
// Done-when: After Done and explicit takeover, the agent snapshots the same tab without reopening it.
// Done-when: Both driving member spaces offer Stop, and pressing it cancels only the selected space's work.
// Done-when: Handoff and person takeover discard late CDP replies and preserve the person's page.
// Done-when: Handoff and person takeover stop a pending agent load in its space and ignore its late navigation.
// Done-when: Stop discards a late relay code. A new command fills only the matching space and reports metadata.
import { BrowserPane, type BrowserPaneElectron, type BrowserPaneWindow, type PaneImage } from '../../../../apps/desktop/src/browser-pane.js';
import type { RelayOtpFeed } from '../../../../apps/desktop/src/browser-otp-relay.js';
import { BrowserActionError, type Cdp } from '../../../browser-shared/browser-agent-actions.js';
import desktopPolicy from '../../../../graphs/policies/desktop-browser.yaml';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

type Listener = (...args: any[]) => void;
class FakeWebContents {
  url = 'about:blank';
  loads: string[] = [];
  attached = false;
  inspectMode = 'none';
  inspectModeChanges = 0;
  capturePage?: () => Promise<PaneImage>;
  toolbarStates: Record<string, unknown>[] = [];
  frame = '';
  reads = 0;
  otpFillArgs: unknown;
  stops = 0;
  beforeLoad?: Promise<void>;
  private pendingLoad?: { stopped: boolean };
  beforeRead?: () => Promise<void>;
  wall = { passwordFields: 0, otpFields: 0, frameUrls: [] as string[] };
  listeners = new Map<string, Listener[]>();
  private entries: Array<{ url: string; title: string }> = [];
  private activeIndex = -1;
  readonly navigationHistory = {
    canGoBack: () => this.activeIndex > 0,
    canGoForward: () => this.activeIndex < this.entries.length - 1,
    goBack: () => { this.url = this.entries[--this.activeIndex]!.url; },
    goForward: () => { this.url = this.entries[++this.activeIndex]!.url; },
    getAllEntries: () => this.entries.slice(),
    getActiveIndex: () => this.activeIndex,
    restore: async ({ entries, index }: { entries: Array<{ url: string; title: string }>; index: number }) => {
      if (this.entries.length > 0) throw new Error('History restoration requires a fresh view');
      this.entries = entries.slice();
      this.activeIndex = index;
      this.url = this.entries[index]!.url;
      this.emit('did-navigate', {}, this.url);
      this.emit('did-finish-load');
    },
  };
  readonly session = {};
  readonly debugger = {
    isAttached: () => this.attached,
    attach: () => { this.attached = true; },
    sendCommand: (async (method, params) => {
      if (method === 'Overlay.setInspectMode') {
        this.inspectMode = String(params?.mode);
        this.inspectModeChanges++;
      }
      if (method === 'Runtime.evaluate' && String(params?.expression).includes('input[type=password]')) {
        return { result: { value: { ...this.wall, url: this.url } } };
      }
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'Runtime.evaluate' && String(params?.expression).includes('return { kind: found.kind')) {
        return { result: { value: { kind: 'single', count: 1, host: new URL(this.url).hostname } } };
      }
      if (method === 'Runtime.callFunctionOn' && String(params?.functionDeclaration).startsWith('function (code, mask)')) {
        this.otpFillArgs = params?.arguments;
        return { result: { value: { filled: 1, kind: 'single', length: 6, boxes: 1 } } };
      }
      if (method === 'Accessibility.getFullAXTree') {
        this.reads++;
        await this.beforeRead?.();
        return { nodes: [{ nodeId: String(this.loads.length), role: { value: 'heading' }, name: { value: 'Account' } }] };
      }
      if (method === 'Page.captureScreenshot') {
        await this.beforeRead?.();
        return { data: btoa('page image') };
      }
      return {};
    }) satisfies Cdp as Cdp,
    on() {},
  };
  async loadURL(url: string) {
    this.loads.push(url);
    const beforeLoad = this.beforeLoad;
    this.beforeLoad = undefined;
    this.emit('did-start-navigation', {}, url, false, true);
    if (beforeLoad) {
      const load = { stopped: false };
      this.pendingLoad = load;
      await beforeLoad;
      if (this.pendingLoad === load) this.pendingLoad = undefined;
      if (!load.stopped) this.url = url;
    } else {
      this.url = url;
    }
    if (this.url === url) {
      this.entries.splice(++this.activeIndex, this.entries.length, { url, title: this.getTitle() });
    }
    // A queued notification can still reach the pane after Stop.
    this.emit('did-navigate', {}, url);
    this.emit('did-finish-load');
  }
  async loadFile() {}
  getURL() { return this.url; }
  getTitle() { return 'Account'; }
  isLoading() { return false; }
  stop() {
    this.stops++;
    if (this.pendingLoad) this.pendingLoad.stopped = true;
  }
  reload() {}
  focus() {}
  async executeJavaScript(script: string) {
    const state = script.match(/^window\.__eln && window\.__eln\.set\((.*)\)$/)?.[1];
    if (state) this.toolbarStates.push(JSON.parse(state));
    return true;
  }
  setWindowOpenHandler() {}
  on(event: string, listener: Listener) { this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]); }
  once(event: string, listener: Listener) { this.on(event, listener); }
  removeListener() {}
  isDestroyed() { return false; }
  emit(event: string, ...args: unknown[]) { for (const listener of this.listeners.get(event) ?? []) listener(...args); }
}

export function browserSpacesRig(home: string, relayFeed?: RelayOtpFeed) {
  const views: FakeWebContents[] = [];
  const appScripts: string[] = [];
  const logs: string[] = [];
  const electron = {
    WebContentsView: class { webContents = new FakeWebContents(); constructor() { views.push(this.webContents); } setBounds() {} },
    View: class { addChildView() {} removeChildView() {} setBounds() {} setBackgroundColor() {} },
    session: { fromPartition: () => ({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {} }) },
    clipboard: { writeText() {} }, shell: { showItemInFolder() {} },
    dialog: { showMessageBox: async () => ({ response: relayFeed ? 0 : 2 }) },
  } as unknown as BrowserPaneElectron;
  const win = {
    webContents: { executeJavaScript: async (script: string) => { appScripts.push(script); return true; } },
    contentView: { addChildView() {}, removeChildView() {}, setBounds() {} },
    setContentView() {}, getContentSize: () => [1200, 800], on() {}, isDestroyed: () => false,
  } as unknown as BrowserPaneWindow;
  const vault = { has: async () => ({ username: false, password: false }), read: async () => ({}) };
  // No Messages provider in this fixture. A 2FA wall exercises the human handoff on every host.
  const otp = { platform: 'linux' as const, home, relayFeed, exists: () => false, exec: async () => '', nowMs: Date.now, sleep: Bun.sleep };
  return { pane: new BrowserPane(win, electron, (line) => logs.push(line), home, undefined, vault, undefined, undefined, otp), views, appScripts, logs };
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try { await promise; return 'none'; } catch (err) { return err instanceof BrowserActionError ? err.code : String(err); }
}

async function multiSpaceScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const feedStarted = Promise.withResolvers<void>();
  const releaseFeed = Promise.withResolvers<void>();
  const code = '482913';
  const { pane, views, appScripts, logs } = browserSpacesRig(ctx.universeRoot, {
    async recent(_sinceMs, nowMs) {
      feedStarted.resolve();
      await releaseFeed.promise;
      return [{ source: 'mail', site: 'review.example', text: `Your verification code is ${code}`, receivedAt: nowMs }];
    },
  });
  const failures: string[] = [];
  const check = (name: string, pass: boolean) => {
    ctx.recorder.event('desktop.check', { name, actual: pass, expected: true });
    if (!pass) failures.push(name);
  };
  const research = { spaceMember: 'Research' };
  const review = { spaceMember: 'Review' };
  const researchUrl = 'https://research.example/';
  const reviewUrl = 'https://review.example/';
  pane.show(false);
  const [toolbar, person] = views;
  const command = (target: string) => toolbar!.emit('will-navigate', { preventDefault() {} }, `elanous-browser://${target}`);
  try {
    const opening = Promise.all([
      pane.agentAction('open', { ...research, url: researchUrl }),
      pane.agentAction('open', { ...review, url: reviewUrl }),
    ]);
    const [, , first, second] = views;
    check('concurrent opens allocate two views before either action returns', Boolean(first && second));
    if (!first || !second) return { ok: false, diff: failures.join('\n') };
    for (const [tab, frame] of [[first, 'research-1'], [second, 'review-1']] as const) {
      tab.frame = frame;
      tab.capturePage = async () => {
        const id = tab.frame;
        const image: PaneImage = {
          isEmpty: () => false, getSize: () => ({ width: 100, height: 50 }),
          resize: () => image, toDataURL: () => `data:image/png;base64,${btoa(id)}`,
        };
        return image;
      };
    }
    await opening;
    const thumbnails = () => (toolbar!.toolbarStates.filter((state) => state.spaces).at(-1)?.spaces ?? []) as
      { label: string; thumbnail?: string }[];
    const waitForThumbnails = () => Bun.sleep(desktopPolicy.spaces.thumbnail_refresh_ms + 100);
    await waitForThumbnails();
    check('toolbar receives two labelled thumbnails', JSON.stringify(thumbnails().map(({ label, thumbnail }) => [label, thumbnail])) ===
      JSON.stringify([['Research', `data:image/png;base64,${btoa('research-1')}`], ['Review', `data:image/png;base64,${btoa('review-1')}`]]));
    first.frame = 'research-2';
    await waitForThumbnails();
    check('toolbar updates the changed thumbnail', thumbnails()[0]?.thumbnail === `data:image/png;base64,${btoa('research-2')}`);
    await Promise.all([pane.agentAction('snapshot', research), pane.agentAction('snapshot', review)]);
    check('each action reads only its own view', first.loads.join() === researchUrl && second.loads.join() === reviewUrl && first.reads === 1 && second.reads === 1);
    const canStop = () => toolbar!.toolbarStates.filter((state) => 'canStopAgent' in state).at(-1)?.canStopAgent;
    command('space?u=member%3AReview');
    check('Review shows Stop while driving', canStop() === true);
    command('space?u=member%3AResearch');
    check('Research shows Stop while driving', canStop() === true);
    const readStarted = Promise.withResolvers<void>();
    const releaseRead = Promise.withResolvers<void>();
    first.beforeRead = () => { readStarted.resolve(); return releaseRead.promise; };
    second.beforeRead = () => releaseRead.promise;
    const pendingRead = refusal(pane.agentAction('snapshot', research));
    const continuingRead = pane.agentAction('snapshot', review);
    await readStarted.promise;
    await Bun.sleep(desktopPolicy.agent.banner_hold_ms);
    check('a step that outlives the driving banner still offers Stop', canStop() === true);
    command('stopagent?u=member%3AResearch');
    check('Stop updates Research chrome and stops only its page', canStop() === false && first.stops === 1 && second.stops === 0 &&
      !appScripts.some((script) => script.includes('elanous:chat-stop')));
    check('stopped Research refuses further work', await refusal(pane.agentAction('snapshot', research)) === 'refused');
    command('space?u=member%3AReview');
    check('Review still drives and offers Stop', canStop() === true);
    await pane.agentAction('takeover', research);
    releaseRead.resolve();
    check('resuming Research does not revive a stopped action', await pendingRead === 'refused');
    check('Review finishes its in-flight step', (await continuingRead).url === reviewUrl);
    first.beforeRead = undefined;
    second.beforeRead = undefined;
    command('pick');
    await Bun.sleep(0);
    check('the shown Review space enters element picking', second.inspectMode === 'searchForNode');
    await pane.agentAction('handoff', research);
    check('a background Research handoff preserves element picking in Review', second.inspectMode === 'searchForNode');
    check('handoff clears only its thumbnail', !thumbnails()[0]?.thumbnail && Boolean(thumbnails()[1]?.thumbnail));
    check('handoff blocks one reader while the other continues', await refusal(pane.agentAction('snapshot', research)) === 'handed-off' &&
      (await pane.agentAction('snapshot', review)).url === reviewUrl && second.reads === 3);
    command('space?u=member%3AResearch');
    command('done');
    check('Done requires explicit takeover', await refusal(pane.agentAction('snapshot', research)) === 'takeover-required');
    await pane.agentAction('takeover', research);
    for (const action of ['snapshot', 'screenshot'] as const) {
      command('space?u=member%3AReview');
      const started = Promise.withResolvers<void>();
      const lateReply = Promise.withResolvers<void>();
      second.beforeRead = () => { started.resolve(); return lateReply.promise; };
      const pending = refusal(pane.agentAction(action, review));
      await started.promise;
      if (action === 'snapshot') command('takeover');
      else {
        command('pick');
        await Bun.sleep(0);
        const researchInspectChanges = first.inspectModeChanges;
        await pane.agentAction('handoff', review);
        check('a shown Review handoff stops only its picker', second.inspectMode === 'none' &&
          first.inspectModeChanges === researchInspectChanges);
      }
      const personUrl = 'https://review.example/person';
      command(`go?u=${encodeURIComponent(personUrl)}`);
      const cancellations = () => logs.filter((line) => line.includes('drive-cancelled space=member:Review'));
      const previousCount = cancellations().length;
      lateReply.resolve();
      check(`${action} reply is discarded after handoff and its epoch is recorded`, await pending === 'handed-off' &&
        cancellations().length === previousCount + 1 && /epoch=\d+$/.test(cancellations().at(-1) ?? ''));
      const state = await pane.agentAction('state', review);
      check(`${action} reply leaves the person's page and ownership intact`, second.url === personUrl &&
        second.loads.at(-1) === personUrl && (state.handoff as { mode: string }).mode === 'handed-off' &&
        (await pane.agentAction('snapshot', research)).url === researchUrl);
      second.beforeRead = undefined;
      command('done');
      await pane.agentAction('takeover', review);
      check(`a new drive reads the same tab after the cancelled ${action}`,
        (await pane.agentAction('snapshot', review)).url === personUrl);
    }
    for (const transfer of ['takeover', 'handoff'] as const) {
      const lateLoad = Promise.withResolvers<void>();
      const agentUrl = 'https://review.example/pending';
      const personUrl = 'https://review.example/person';
      const stops = second.stops;
      second.beforeLoad = lateLoad.promise;
      const pending = refusal(pane.agentAction('open', { ...review, url: agentUrl }));
      check(`${transfer} has an uncommitted agent load`, second.loads.at(-1) === agentUrl && second.url !== agentUrl);
      if (transfer === 'takeover') command('takeover');
      else await pane.agentAction('handoff', review);
      check(`${transfer} stops only the space with the pending navigation`, second.stops === stops + 1 &&
        first.stops === 1 && person!.stops === 0);
      command(`go?u=${encodeURIComponent(personUrl)}`);
      const updates = toolbar!.toolbarStates.length;
      lateLoad.resolve();
      await lateLoad.promise;
      check(`${transfer} ignores the cancelled load's late events and preserves the person's URL`,
        toolbar!.toolbarStates.length === updates && await pending === 'handed-off' && second.url === personUrl);
      command('done');
      await pane.agentAction('takeover', review);
    }
    const pendingOtp = refusal(pane.agentAction('otp', review));
    await Promise.race([feedStarted.promise, pendingOtp]);
    command('stopagent?u=member%3AReview');
    releaseFeed.resolve();
    check('a code arriving after Stop is discarded', await pendingOtp === 'refused' && second.otpFillArgs === undefined);
    await pane.agentAction('takeover', review);
    const receipt = await pane.agentAction('otp', review);
    check('a fresh OTP command fills only Review and emits code-free metadata',
      receipt.filled === true && receipt.source === 'mail' && receipt.digits === code.length &&
      JSON.stringify(second.otpFillArgs) === JSON.stringify([{ value: code }, { value: true }, { value: 'review.example' }, { value: 'https://review.example' }]) &&
      first.otpFillArgs === undefined && !JSON.stringify(receipt).includes(code) && !logs.join('').includes(code) &&
      !JSON.stringify(toolbar!.toolbarStates).includes(code));

    check("person's tab stays untouched", await refusal(pane.agentAction('open', { ...research, space: 'human', url: researchUrl })) === 'human-space' &&
      person!.loads.join() === 'about:blank' && !person!.attached && person!.reads === 0);
    const spaces = Array.from({ length: desktopPolicy.spaces.max - 1 }, (_, i) =>
      refusal(pane.agentAction('open', { spaceMember: `extra-${i}`, url: reviewUrl })));
    const capacity = await Promise.all(spaces);
    check('policy capacity refuses overflow before creating a view', capacity.at(-1) === 'refused' &&
      capacity.slice(0, -1).every((result) => result === 'none') && views.length === desktopPolicy.spaces.max + 2);
  } finally {
    pane.hide();
  }
  return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BROWSER-SPACES-HANDOFF',
  title: 'Browser ownership and same-tab human authentication handoff',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const isolated = browserSpacesRig(ctx.universeRoot);
    isolated.pane.show(false);
    await isolated.pane.agentAction('open', { url: 'https://shop.example/' });
    check('separate spaces', { humanLoads: isolated.views[1]!.loads, humanAttached: isolated.views[1]!.attached, agentLoads: isolated.views[2]!.loads },
      { humanLoads: ['about:blank'], humanAttached: false, agentLoads: ['https://shop.example/'] });

    for (const reason of ['login', '2fa'] as const) {
      const { pane, views } = browserSpacesRig(ctx.universeRoot);
      pane.show(false);
      const opening = pane.agentAction('open', { url: 'https://account.example/' });
      const tab = views[2]!;
      tab.wall = { passwordFields: reason === 'login' ? 1 : 0, otpFields: reason === '2fa' ? 1 : 0, frameUrls: [] };
      const toolbar = views[0]!;
      toolbar.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://space?u=agent');
      toolbar.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://pick');
      await Bun.sleep(0);
      check(`${reason} starts with element picking active`, tab.inspectMode, 'searchForNode');
      const opened = await opening;
      check(`${reason} handoff exits element picking`, tab.inspectMode, 'none');
      const handoff = opened.handoff as { mode: string; reason: string };
      const blocked = [];
      for (const action of ['snapshot', 'click', 'type', 'takeover'] as const) {
        blocked.push(await refusal(pane.agentAction(action, { selector: 'a', text: 'x' })));
      }
      check(`${reason} handoff`, { mode: handoff?.mode, reason: handoff?.reason, blocked },
        { mode: 'handed-off', reason, blocked: ['handed-off', 'handed-off', 'handed-off', 'handed-off'] });
      // Inject a rejected human login/OTP: the wall remains, and no Done is emitted.
      // These are real pane actions, not a simulated policy result.
      const failedAuth = [];
      for (const action of ['open', 'snapshot', 'click', 'type', 'evaluate', 'fill', 'takeover'] as const) {
        failedAuth.push(await refusal(pane.agentAction(action, { url: 'https://account.example/private', selector: 'a', text: 'x', expression: 'document.title' })));
      }
      check(`${reason} rejected authentication blocks progression`, { blocked: failedAuth, loads: tab.loads },
        { blocked: Array(7).fill('handed-off'), loads: ['https://account.example/'] });
      // A mistaken Done is not proof of authentication. Probe the actual takeover path
      // separately so its failure cannot be concealed by the successful recovery below.
      const premature = browserSpacesRig(ctx.universeRoot);
      premature.pane.show(false);
      const pending = premature.pane.agentAction('open', { url: 'https://account.example/' });
      premature.views[2]!.wall = { ...tab.wall };
      await pending;
      premature.views[0]!.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://done');
      const earlyTakeover = await refusal(premature.pane.agentAction('takeover', {}));
      const earlyRead = await refusal(premature.pane.agentAction('snapshot', {}));
      check(`${reason} premature Done cannot bypass failed authentication`, { earlyTakeover, earlyRead },
        { earlyTakeover: 'handed-off', earlyRead: 'handed-off' });
      tab.wall = { passwordFields: 0, otpFields: 0, frameUrls: [] };
      views[0]!.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://done');
      const beforeTakeover = await refusal(pane.agentAction('snapshot', {}));
      const takeover = await pane.agentAction('takeover', {});
      const snapshot = await pane.agentAction('snapshot', {});
      check(`${reason} same-tab resume`, { beforeTakeover, mode: (takeover.handoff as { mode: string }).mode, snapshot: snapshot.snapshot, sameTab: views[2] === tab, loads: tab.loads },
        { beforeTakeover: 'takeover-required', mode: 'agent', snapshot: 'heading "Account"', sameTab: true, loads: ['https://account.example/'] });
    }
    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}, {
  id: 'ELANOUS-BROWSER-MULTI-SPACES',
  title: 'Two Elans drive independently while the person watches and takes over either space',
  run: multiSpaceScene,
}];
