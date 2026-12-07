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
    expect(options.map((option) => option.props['data-terminal-launcher-option'])).toEqual(launchers.map(({ id }) => id));
    expect(options.find((option) => option.props.disabled)?.props['data-terminal-launcher-option']).toBe(unavailable.id);
    expect(JSON.stringify(tree.toJSON())).toContain(unavailable.install);
    expect(launcherLabel(launchers, defaultLauncher.id)).toBe(defaultLauncher.label);

    const picker = tree.root.findByProps({ role: 'dialog' });
    picker.props.onKeyDown({ key: unavailable.key, preventDefault() {} });
    picker.props.onKeyDown({ key: defaultLauncher.key, preventDefault() {} });
    picker.props.onKeyDown({ key: 'Enter', preventDefault() {} });
    expect(picked).toEqual([defaultLauncher.id, defaultLauncher.id]);
  } finally {
    await act(async () => tree.unmount());
  }
});
