// DESKTOP-TERM-SPLIT — the rendered pane area: a new pane asks what to run (not-installed greyed with its install line),
// a pick starts the pane's shell with the command typed in, a 2×2 shows four panes, the header splits and closes.
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { TerminalPaneGrid } from './TerminalPaneGrid';
import * as tree$ from '@/lib/terminal-pane-tree';

const xterms: Array<Record<string, unknown>> = [];
const FakeTerminal = (props: { sessionId: string; terminalId: string; cwd?: string; startLine?: string }) => { xterms.push({ ...props }); return null; };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; xterms.length = 0; });

const policy = tree$.terminalLaunchers();
const statuses = tree$.unknownLauncherStatuses(policy).map((s) => (s.id === 'agy' ? { ...s, installed: false } : s));
function mint(): tree$.IdMint {
  let p = 0; let t = 0;
  return { pane: () => `p${++p}`, terminal: () => `split-t${++t}` };
}

async function mount(layout: tree$.PaneLayout) {
  const seen: { layouts: tree$.PaneLayout[]; splits: string[]; closes: string[]; picked: string[] } = { layouts: [], splits: [], closes: [], picked: [] };
  const render = (current: tree$.PaneLayout) => (
    <TerminalPaneGrid layout={current} onLayout={(next) => { seen.layouts.push(next); }}
      onSplit={(id, dir) => seen.splits.push(`${id}:${dir}`)} onClose={(id) => seen.closes.push(id)}
      policy={policy} launchers={statuses} sessionId="s1" cwd="/work/alpha" ready canSplit Terminal={FakeTerminal}
      defaultLauncher="codex" onPicked={(id) => seen.picked.push(id)} />
  );
  await act(async () => { tree = create(render(layout)); });
  const rerender = async (next: tree$.PaneLayout) => { await act(async () => tree!.update(render(next))); };
  return Object.assign(seen, { rerender });
}

const options = () => tree!.root.findAll((n) => n.type === 'button' && n.props['data-terminal-launcher-option'] !== undefined);

test('a new pane asks what to run: five choices, agy greyed with its install line, no terminal yet', async () => {
  await mount(tree$.initialPaneLayout(mint()));
  expect(options().map((b) => [b.props['data-terminal-launcher-option'], b.props.disabled])).toEqual([
    ['claude', false], ['codex', false], ['agy', true], ['eln', false], ['shell', false],
  ]);
  expect(options().filter((b) => b.props['data-terminal-launcher-default'] === 'true').map((b) => b.props['data-terminal-launcher-option'])).toEqual(['codex']);
  expect(tree!.root.findAll((n) => n.props['data-terminal-install-hints'] !== undefined)).toHaveLength(1);
  expect(JSON.stringify(tree!.toJSON())).toContain('curl -fsSL https://antigravity.google/cli/install.sh | bash');
  expect(xterms).toHaveLength(0);
});

test('picking codex (key 2) starts the pane shell in the project folder with «codex⏎» typed; key 3 (agy) does nothing', async () => {
  const seen = await mount(tree$.initialPaneLayout(mint()));
  const picker = tree!.root.find((n) => n.props['data-terminal-picker'] !== undefined);
  await act(async () => picker.props.onKeyDown({ key: '3', metaKey: false, ctrlKey: false, altKey: false, preventDefault() {} }));
  expect(seen.layouts).toHaveLength(0);
  await act(async () => picker.props.onKeyDown({ key: '2', metaKey: false, ctrlKey: false, altKey: false, preventDefault() {} }));
  expect(tree$.paneLeaves(seen.layouts[0]!.root).map((p) => p.launcher)).toEqual(['codex']);
  await seen.rerender(seen.layouts[0]!);
  expect(xterms.at(-1)).toEqual({ sessionId: 's1', terminalId: 'split-t1', cwd: '/work/alpha', startLine: 'codex\r' });
  expect(seen.picked).toEqual(['codex']);
});

test('Enter in the picker opens the default', async () => {
  const seen = await mount(tree$.initialPaneLayout(mint()));
  const picker = tree!.root.find((n) => n.props['data-terminal-picker'] !== undefined);
  expect(picker.props['aria-label']).toBe('Open in new pane');
  await act(async () => picker.props.onKeyDown({ key: 'Enter', metaKey: false, ctrlKey: false, altKey: false, preventDefault() {} }));
  expect(tree$.paneLeaves(seen.layouts[0]!.root).map((p) => p.launcher)).toEqual(['codex']);
});

test('a 2×2 of codex · claude · agy · eln shows four terminals in quarters, each with its own start line', async () => {
  const m = mint();
  let layout = tree$.initialPaneLayout(m);
  layout = tree$.splitPane(layout, 'p1', 'right', m, 9);
  layout = tree$.splitPane(layout, 'p1', 'down', m, 9);
  layout = tree$.splitPane(layout, 'p2', 'down', m, 9);
  for (const [id, launcher] of [['p1', 'codex'], ['p2', 'claude'], ['p3', 'agy'], ['p4', 'eln']] as const) layout = tree$.chooseLauncher(layout, id, launcher);
  await mount(layout);
  const panes = tree!.root.findAll((n) => n.type === 'section' && n.props['data-terminal-pane'] !== undefined);
  expect(panes.map((p) => [p.props['data-terminal-launcher'], p.props.style.left, p.props.style.top, p.props.style.width])).toEqual([
    ['codex', '0.0000%', '0.0000%', '50.0000%'],
    ['agy', '0.0000%', '50.0000%', '50.0000%'],
    ['claude', '50.0000%', '0.0000%', '50.0000%'],
    ['eln', '50.0000%', '50.0000%', '50.0000%'],
  ]);
  expect(xterms.map((x) => x.startLine)).toEqual(['codex\r', 'agy\r', 'claude\r', 'eln\r']);
  expect(tree!.root.findAll((n) => n.props.role === 'separator')).toHaveLength(3);
});

test('a pane header splits right/down and closes that pane', async () => {
  const seen = await mount(tree$.initialPaneLayout(mint()));
  const button = (label: string) => tree!.root.find((n) => n.type === 'button' && n.props['aria-label'] === label);
  await act(async () => button('Split right').props.onClick());
  await act(async () => button('Split down').props.onClick());
  await act(async () => button('Close pane').props.onClick());
  expect(seen.splits).toEqual(['p1:right', 'p1:down']);
  expect(seen.closes).toEqual(['p1']);
});
