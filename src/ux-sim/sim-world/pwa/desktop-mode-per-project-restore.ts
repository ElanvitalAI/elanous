import { chatSwitchFor } from '../../../../apps/pwa/src/lib/project-chat-list';
import { desktopModeEntry, initialDesktopMode, projectDesktopUrl, saveDesktopSpace } from '../../../../apps/pwa/src/lib/desktop-space';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-MODE-PER-PROJECT-RESTORE',
  title: 'Project switches restore the target desktop mode',
  async run({ recorder }) {
    const entries = new Map<string, string>();
    const storage = { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value); } };
    saveDesktopSpace(storage, 'alpha', 'terminal');
    saveDesktopSpace(storage, 'beta', 'chat');
    const move = chatSwitchFor('alpha', 'beta', 'session');
    if (move.kind !== 'load') return { ok: false, diff: 'project switch did not load the target' };
    const url = projectDesktopUrl(new URL(move.url, 'http://device'));
    const restored = initialDesktopMode(storage, 'beta', desktopModeEntry(url.searchParams.get('mode')));
    const explicit = projectDesktopUrl(new URL(move.url, 'http://device'), false, 'terminal');
    const terminal = initialDesktopMode(storage, 'beta', desktopModeEntry(explicit.searchParams.get('mode')));
    const sameProject = chatSwitchFor('alpha', 'alpha', 'session').kind;
    const newChat = projectDesktopUrl(new URL(move.url, 'http://device'), true).searchParams.has('new-chat');
    const observed = { restored, terminal, sameProject, newChat };
    recorder.event('pwa.desktop-mode-per-project-restore', observed);
    return restored === 'chat' && terminal === 'terminal' && sameProject === 'switch' && newChat
      ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
}];
