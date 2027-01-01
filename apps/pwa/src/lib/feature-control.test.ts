// CHAT-OPENS-EVERY-SCREEN — the page's rules the scene does not reach: an idle terminal, a stored screen, the card's Close.
import { expect, test } from 'bun:test';
import { withFeatureControl, type FeatureControlDeps } from '../../../../src/boot/daemon-tools/feature-control';
import type { DaemonToolSurface } from '../../../../src/boot/daemon-tools/types';
import { FEATURE_CLOSE_LINE, FEATURE_CLOSED_EVENT, PAGE_FEATURES_GLOBAL, parseFeatureCloseLine } from '../../../../src/maturity/desktop-features';
import { readCellState, writeCellState } from '../../../../src/maturity/desktop-cell-layout';
import { cellLayoutPolicy, defaultCellState, openCell, type CellPaneStatus } from './cell-layout';
import { closeFeatureFromCard, featureCardFromOutput } from './feature-card';
import { pageFeatureStep, type PageFeatureContext } from './feature-control';

const policy = cellLayoutPolicy();
const settings = { id: 'settings', label: 'Settings', route: '/settings', edits: 'own' } as const;
const context = (over: Partial<PageFeatureContext> = {}): PageFeatureContext => ({
  policy, space: 'terminal', screens: [settings], launchers: [], statuses: new Map(), mint: (kind) => `${kind}-x`,
  mintTerminalId: () => 'split-x', label: (cell) => cell.kind, unsaved: () => false, ...over,
});
const one = openCell(defaultCellState(policy, (kind) => `${kind}-main`), { id: 't1', kind: 'terminal', terminalId: 'split-1', launcher: 'shell' }, policy);

test('an idle terminal closes at once; a working or unknown one asks', () => {
  const close = (state?: CellPaneStatus['state']) => pageFeatureStep(one, { feature: 'terminal', verb: 'close' },
    context({ statuses: new Map(state ? [['split-1', { state, reason: '', commandRunning: false }]] : []) }));
  expect(close('idle')).toMatchObject({ result: { ok: true, closed: 1 }, end: ['split-1'], space: 'chat' });
  expect(close('running' as CellPaneStatus['state']).result).toMatchObject({ ok: false, code: 'needs-confirm' });
  expect(close().result).toMatchObject({ ok: false, code: 'needs-confirm' });
});

test('a screen nobody described asks before it closes; a described one closes when it has no edit', () => {
  const opened = pageFeatureStep(one, { feature: 'settings', verb: 'open' }, context()).next!;
  const close = (screens: PageFeatureContext['screens'], args = {}) => pageFeatureStep(opened, { feature: 'settings', verb: 'close', args }, context({ screens })).result;
  const { edits: _edits, ...unknown } = settings;
  expect(close([unknown])).toMatchObject({ ok: false, code: 'needs-confirm', loss: 'unsaved' });
  expect(close([unknown], { confirm: true })).toMatchObject({ ok: true, closed: 1 });
  expect(close([settings])).toMatchObject({ ok: true, closed: 1 });
});

test('an agent that is not installed is said, not replaced by a shell', () => {
  expect(pageFeatureStep(one, { feature: 'terminal', verb: 'open', args: { agent: 'codex' } }, context()).result).toMatchObject({ ok: false, code: 'not-installed' });
});

test('a screen survives a restart; a stored address outside the app is dropped', () => {
  const opened = pageFeatureStep(one, { feature: 'settings', verb: 'open' }, context()).next!;
  const text = writeCellState(opened);
  expect(readCellState(text, policy, (kind) => `${kind}-m`).cells.find((cell) => cell.kind === 'screen')?.screen).toEqual({ id: 'settings', label: 'Settings', route: '/settings' });
  expect(readCellState(text.replace('"/settings"', '"//evil.example"'), policy, (kind) => `${kind}-m`).cells.some((cell) => cell.kind === 'screen')).toBe(false);
});

test('the card closes page views itself; for a desktop window it says what the desktop main answered', async () => {
  const info = console.info;
  const page = Object.assign(new EventTarget(), { [PAGE_FEATURES_GLOBAL]: ({ feature }: { feature?: string }) => (feature === 'settings' ? { ok: true } : { ok: false, code: 'unknown-feature', message: '' }) });
  const lines: string[] = [];
  // The main: refuses while something is not saved, closes on «Close anyway», and says nothing for the third.
  console.info = (line: string) => {
    lines.push(line);
    const asked = parseFeatureCloseLine(line);
    if (!asked || asked.feature === 'silent') return;
    const result = asked.confirm ? { ok: true, closed: 1 } : { ok: false, code: 'needs-confirm', message: 'x', loss: 'unsaved' };
    page.dispatchEvent(new CustomEvent(FEATURE_CLOSED_EVENT, { detail: { n: asked.n + 1, result: { ok: true } } }));
    page.dispatchEvent(new CustomEvent(FEATURE_CLOSED_EVENT, { detail: { n: asked.n, result } }));
  };
  const atelier = { feature: 'atelier', label: 'Atelier', count: 1, where: 'own-window' } as const;
  try {
    expect(await closeFeatureFromCard(page, { feature: 'settings', label: 'Settings', count: 1 }, false)).toEqual({ ok: true });
    expect(lines).toEqual([]);
    expect(await closeFeatureFromCard(page, atelier, false)).toMatchObject({ ok: false, code: 'needs-confirm', loss: 'unsaved' });
    expect(await closeFeatureFromCard(page, atelier, true)).toMatchObject({ ok: true, closed: 1 });
    expect(await closeFeatureFromCard(page, { ...atelier, feature: 'silent' }, false, 5)).toMatchObject({ ok: false, code: 'failed' });
    expect(await closeFeatureFromCard(new EventTarget(), atelier, false)).toBeNull();
  } finally { console.info = info; }
  expect([parseFeatureCloseLine(`${FEATURE_CLOSE_LINE} atelier 7 confirm`), parseFeatureCloseLine(`${FEATURE_CLOSE_LINE} atelier 7 && x`)]).toEqual([{ feature: 'atelier', n: 7, confirm: true }, null]);
});

test('no card for a close, a refusal or another tool; a card from an MCP-wrapped answer', () => {
  const opened = { ok: true, feature: 'settings', label: 'Settings', open: [{ feature: 'settings', label: 'Settings', where: 'beside-chat' }] };
  expect(featureCardFromOutput('mcp__elanous__feature_control', [{ type: 'text', text: JSON.stringify(opened) }])).toEqual({ feature: 'settings', label: 'Settings', count: 1, where: 'beside-chat' });
  expect(featureCardFromOutput('feature_control', { ...opened, closed: 1, open: [] })).toBeNull();
  expect(featureCardFromOutput('feature_control', { ok: false, code: 'no-room', message: '' })).toBeNull();
  expect(featureCardFromOutput('shell', opened)).toBeNull();
});

test('with no desktop app, or one too old to know the command, the chat keeps exactly its tools', async () => {
  const surface = { specs: [], dispatch: async () => null } as unknown as DaemonToolSurface;
  const deps = (present: boolean): FeatureControlDeps => ({ present: () => present, send: async () => ({ ok: false, code: 'unknown-action' }) });
  expect(await withFeatureControl(surface, async () => true, deps(false))).toBe(surface);
  expect(await withFeatureControl(surface, async () => true, deps(true))).toBe(surface);
});

test('a silent command in a shell that looks idle is not closed without a question; an idle agent pane still is', () => {
  const step = (launcher: string, commandRunning?: boolean) => pageFeatureStep(
    { ...one, cells: one.cells.map((cell) => (cell.id === 't1' ? { ...cell, launcher } : cell)) },
    { verb: 'close', feature: 'all' },
    context({ statuses: new Map([['split-1', { state: 'idle', reason: '', commandRunning }]]) }));
  expect(step('shell', true).result).toMatchObject({ ok: false, code: 'needs-confirm', loss: 'running' });
  expect(step('shell', false).result.ok).toBe(true);
  // CLOSE-ASKS-WHEN-UNSURE — nobody told (Windows): it asks, and does not claim that a command runs.
  expect(step('shell').result).toMatchObject({ ok: false, code: 'needs-confirm', loss: 'unknown' });
  expect(step('claude', true).result.ok).toBe(true);
});

test('a shell the service started already is joined by its id, and nothing else counts as one', () => {
  let made = 0;
  const ids = (terminalIds: unknown[]) => pageFeatureStep(one, { feature: 'terminal', verb: 'open', args: { terminalIds } }, { ...context(), mint: (kind) => `${kind}-${++made}` }).next!.cells
    .filter((cell) => !one.cells.some((old) => old.id === cell.id)).map((cell) => (cell.kind === 'terminal' ? cell.terminalId : '')).sort();
  expect(ids(['split-a1', 'split-b2'])).toEqual(['split-a1', 'split-b2']);
  expect(ids(['../x', 7])).not.toContain('../x');
  // and it goes away by the same id, alone
  expect(pageFeatureStep(one, { feature: 'terminal', verb: 'close', args: { ids: ['split-1'], confirm: true } }, context())).toMatchObject({ end: ['split-1'], result: { ok: true, closed: 1 } });
});

test('Close on a card ends the terminals that answer opened, not the ones before or after', async () => {
  let n = 0;
  const idle = { get: () => ({ state: 'done', reason: '', commandRunning: false }) } as unknown as ReturnType<typeof context>['statuses'];
  const ctx = context({ mint: (kind) => `${kind}-new-${++n}`, statuses: idle });
  const opened = pageFeatureStep(one, { feature: 'terminal', verb: 'open' }, ctx);
  const later = pageFeatureStep(opened.next!, { feature: 'terminal', verb: 'open' }, ctx).next!;
  const card = featureCardFromOutput('feature_control', opened.result)!;
  let left = later;
  const page = Object.assign(new EventTarget(), { [PAGE_FEATURES_GLOBAL]: (request: Parameters<typeof pageFeatureStep>[1]) => { const step = pageFeatureStep(left, request, ctx); left = step.next ?? left; return step.result; } });
  expect(await closeFeatureFromCard(page, card, false)).toMatchObject({ ok: true, closed: 1 });
  expect(later.cells.filter((cell) => !left.cells.includes(cell) && !left.cells.some((kept) => kept.id === cell.id)).map((cell) => cell.id)).toEqual([...card.ids!]);
  expect(await closeFeatureFromCard(page, card, false)).toMatchObject({ ok: false, code: 'not-open' });
});

test('chat opens, comes forward, reports its state, and closes back to terminal workspace', () => {
  const opened = pageFeatureStep(one, { feature: 'chat', verb: 'open' }, context({ space: 'terminal' }));
  expect(opened).toMatchObject({ space: 'chat', result: { ok: true, feature: 'chat' } });
  expect(opened.result.ok && opened.result.open).toContainEqual({ feature: 'chat', label: 'Chat', focused: true });
  const stateOpen = pageFeatureStep(one, { feature: 'chat', verb: 'state' }, context({ space: 'chat' }));
  expect(stateOpen.result).toMatchObject({ ok: true, feature: 'chat', open: [{ feature: 'chat', label: 'Chat', focused: true }] });
  const focused = pageFeatureStep(one, { feature: 'chat', verb: 'focus' }, context({ space: 'terminal' }));
  expect(focused).toMatchObject({ space: 'chat', result: { ok: true, feature: 'chat' } });
  const closed = pageFeatureStep(one, { feature: 'chat', verb: 'close' }, context({ space: 'chat' }));
  expect(closed).toMatchObject({ space: 'terminal', result: { ok: true, feature: 'chat', closed: 1 } });
  const stateClosed = pageFeatureStep(one, { feature: 'chat', verb: 'state' }, context({ space: 'terminal' }));
  expect(stateClosed.result).toMatchObject({ ok: true, feature: 'chat', open: [] });
  const alreadyClosed = pageFeatureStep(one, { feature: 'chat', verb: 'close' }, context({ space: 'terminal' }));
  expect(alreadyClosed.result).toMatchObject({ ok: false, code: 'not-open' });
});
