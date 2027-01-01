import { expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { terminalLaunchers, unknownLauncherStatuses } from '@/lib/terminal-pane-tree';
import { LauncherPicker, launcherLabel } from './LauncherPicker';

test('renders policy launchers and accepts only available keyboard choices', async () => {
  const launchers = unknownLauncherStatuses(terminalLaunchers())
    .map((launcher) => launcher.id === 'agy' ? { ...launcher, installed: false } : launcher);
  const unavailable = launchers.find((launcher) => !launcher.installed)!;
  const defaultLauncher = launchers.find((launcher) => launcher.id === 'codex')!;
  const picked: string[] = [];
  let tree!: ReactTestRenderer;

  await act(async () => {
    tree = create(<LauncherPicker launchers={launchers} defaultId={defaultLauncher.id} onPick={(id) => picked.push(id)} />);
  });
  try {
    const options = tree.root.findAll((node) => node.type === 'button');
    expect(options.map((option) => option.props['data-terminal-launcher-option'])).toEqual([...launchers.filter((l) => l.installed), unavailable].map(({ id }) => id)); // what is not installed waits behind one line
    expect(options.find((option) => option.props.disabled)?.props['data-terminal-launcher-option']).toBe(unavailable.id);
    expect(JSON.stringify(tree.toJSON())).toContain(unavailable.install);
    expect(launcherLabel(launchers, defaultLauncher.id)).toBe(defaultLauncher.label);

    const picker = tree.root.findByProps({ role: 'dialog' });
    // The numbers run from 1 with no gap: the one after the missing launcher takes its number.
    const shown = launchers.filter((launcher) => launcher.installed);
    expect(tree.root.findAllByType('kbd').map((kbd) => kbd.children.join(''))).toEqual(shown.map((_, index) => String(index + 1)));
    picker.props.onKeyDown({ key: String(shown.length + 1), preventDefault() {} });
    picker.props.onKeyDown({ key: String(shown.indexOf(defaultLauncher) + 1), preventDefault() {} });
    picker.props.onKeyDown({ key: 'Enter', preventDefault() {} });
    expect(picked).toEqual([defaultLauncher.id, defaultLauncher.id]);
  } finally {
    await act(async () => tree.unmount());
  }
});
