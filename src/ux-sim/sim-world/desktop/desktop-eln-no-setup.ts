// DESKTOP-ELN-NO-SETUP (대표 12-06 15:5x «왜 물어보나 · 브라우저 때문에 영향받으면 안 됨 · 바로 eln CLI 로 들어가야죠») — sim scene over the
// REAL first-run chooser (src/onboarding/web-first.ts runWebFirstSetup) and the REAL desktop pane env (live-panes.ts).
// Done-when: an `eln` in a desktop pane (ELANOUS_DESKTOP_TERMINAL=1) asks nothing and prints nothing before its chat screen.
// Done-when: an `eln` first run in a plain terminal keeps the existing «Choose setup» flow.
// Done-when: every desktop pane shell carries the marker, with or without the pane-event wire.
import { runWebFirstSetup } from '../../../onboarding/web-first.js';
import { ENV_DESKTOP_TERMINAL, insideDesktopTerminal } from '../../../onboarding/desktop-terminal.js';
import { withDesktopMarker } from '../../../desktop-overview/live-panes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-ELN-NO-SETUP',
  title: 'eln in a desktop pane goes straight to its chat screen; a plain terminal keeps the first-run chooser',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const config = { onboarding: { webFirst: true } } as never;
    const firstRun = async (env: Record<string, string>) => {
      const printed: string[] = [];
      let asked = 0;
      const result = await runWebFirstSetup({
        config, locale: 'en', print: (line) => printed.push(line), browserEnv: env as NodeJS.ProcessEnv, browserPlatform: 'darwin', isHeadless: () => false, isTty: true,
        chooseSetupMode: async () => { asked += 1; return '1'; }, rememberTerminalChoice: () => undefined,
      });
      return { result, printed, asked };
    };

    const desktop = await firstRun({ [ENV_DESKTOP_TERMINAL]: '1' });
    check('desktop pane: no question, nothing printed, straight on', desktop, { result: 'fallback', printed: [], asked: 0 });
    const plain = await firstRun({});
    check('plain terminal first run: the «Choose setup» flow as before', { asked: plain.asked, chooser: plain.printed.includes('Choose setup: 1) Terminal  2) Web (browser) (recommended)') }, { asked: 1, chooser: true });
    check('every desktop pane shell carries the marker (with or without the event wire)', [withDesktopMarker(null), withDesktopMarker({ ELANOUS_EVENT_PANE: 'split-a' })],
      [{ [ENV_DESKTOP_TERMINAL]: '1' }, { ELANOUS_EVENT_PANE: 'split-a', [ENV_DESKTOP_TERMINAL]: '1' }]);
    check('the marker is read exactly (1 only)', [insideDesktopTerminal({ [ENV_DESKTOP_TERMINAL]: '1' }), insideDesktopTerminal({ [ENV_DESKTOP_TERMINAL]: '0' }), insideDesktopTerminal({})], [true, false, false]);

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
