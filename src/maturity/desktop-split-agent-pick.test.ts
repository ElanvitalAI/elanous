// DESKTOP-SPLIT-AGENT-PICK (DESKTOP-SHELL-REDESIGN §4b · §5 0.4.5 ②): one list everywhere — the Overview «New pane» chooser
// carries the split picker's facts (key · installed · signed in), a not-installed agent cannot be picked and shows its
// install line, a signed-out one says it opens on its sign-in, digits pick, Enter = the recommended one.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { pickerChoiceForKey, pickerChoices, pickerSupply } from './desktop-picker-supply';
import { parseDesktopOverviewPolicy } from './desktop-overview';
import { launcherFixLine, launcherSignIn, launcherStatuses, parseDesktopTerminalLaunchers } from './desktop-terminal-launchers';

const launchers = parseDesktopTerminalLaunchers(parse(readFileSync(new URL('../../graphs/policies/desktop-terminal-launchers.yaml', import.meta.url), 'utf8')));
const overview = parseDesktopOverviewPolicy(parse(readFileSync(new URL('../../graphs/policies/desktop-overview.yaml', import.meta.url), 'utf8')));

test('provider detection → signed in per launcher (claude by its own auth status · codex only «yes or not known»)', () => {
  expect(launcherSignIn([])).toEqual({ claude: null, agy: null, codex: null });
  expect(launcherSignIn([
    { provider: 'claude-code', available: false, agent: { loggedIn: false } },
    { provider: 'antigravity', available: true, agent: { loggedIn: null } },
    { provider: 'openai-codex', available: true },
  ])).toEqual({ claude: false, agy: null, codex: true });
  expect(launcherSignIn([{ provider: 'openai-codex', available: false }]).codex).toBeNull();
});

test('the fix line: not installed → its install line · signed out → opens on its sign-in · fine → none', () => {
  const statuses = launcherStatuses(launchers, (command) => command !== 'agy', { claude: false, codex: true });
  const by = (id: string) => statuses.find((s) => s.id === id)!;
  expect(launcherFixLine(by('agy'))).toBe('Not installed — curl -fsSL https://antigravity.google/cli/install.sh | bash');
  expect(launcherFixLine(by('claude'))).toBe("Not signed in — opens on Claude Code's sign-in");
  expect(launcherFixLine(by('codex'))).toBeNull();
  expect(launcherFixLine(by('shell'))).toBeNull();
});

test('every Overview chooser launcher is a split-picker launcher (one list · the same ids)', () => {
  const split = new Set(launchers.launchers.map((l) => l.id));
  expect(overview.picker.launchers.map((l) => l.id).filter((id) => !split.has(id))).toEqual([]);
});

test('the Overview chooser with the split facts: keys, greyed not-installed, signed-out note; before the daemon answers all stay pickable', () => {
  const supply = pickerSupply([], overview);
  const before = pickerChoices(supply, null);
  expect(before.every((c) => c.installed && c.key === null && c.fix === null)).toBe(true);
  const statuses = launcherStatuses(launchers, (command) => command !== 'agy', { claude: false });
  const choices = pickerChoices(supply, statuses);
  const by = (id: string) => choices.find((c) => c.id === id)!;
  expect(choices.map((c) => [c.id, c.key])).toEqual([['eln', '4'], ['claude', '1'], ['codex', '2'], ['agy', '3'], ['shell', '5']]);
  expect(by('agy')).toMatchObject({ installed: false, fix: expect.stringContaining('Not installed') });
  expect(by('claude')).toMatchObject({ installed: true, signedIn: false, fix: expect.stringContaining('Not signed in') });
  expect(by('eln')).toMatchObject({ installed: true, recommended: true, fix: null });
});

test('keyboard: a digit picks its launcher (installed only) · Enter = the recommended one, else the first installed', () => {
  const supply = pickerSupply([], overview);
  const all = pickerChoices(supply, launcherStatuses(launchers, () => true));
  expect(pickerChoiceForKey(all, '1')).toBe('claude');
  expect(pickerChoiceForKey(all, 'Enter')).toBe('eln');
  expect(pickerChoiceForKey(all, '9')).toBeNull();
  const noAgyNoEln = pickerChoices(supply, launcherStatuses(launchers, (command) => command !== 'agy' && command !== 'eln'));
  expect(pickerChoiceForKey(noAgyNoEln, '3')).toBeNull();
  expect(pickerChoiceForKey(noAgyNoEln, 'Enter')).toBe('claude');
});

test('the daemon could not say what is installed: only the plain shell can be picked, every agent says why', () => {
  const failed = pickerChoices(pickerSupply([], overview), 'failed');
  expect(failed.filter((c) => c.installed).map((c) => c.id)).toEqual(['shell']);
  expect(failed.filter((c) => !c.installed).every((c) => (c.fix ?? '').startsWith('Could not check'))).toBe(true);
  expect(pickerChoiceForKey(failed, 'Enter')).toBe('shell');
});
