// Done when: Overview keeps shell command echoes out of Needs you and shows the actual question until answered.
import { needsYouStrip } from '../../../maturity/desktop-overview.js';
import {
  handleDesktopOverview,
  loadDesktopOverviewPolicy,
  type DesktopOverviewBody,
} from '../../../nexus/api/desktop-overview-route.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EXT-CLI-PANE-STATE-HEURISTIC',
  title: 'Overview shows an external CLI question and ignores echoed commands',
  async run(ctx) {
    const policy = loadDesktopOverviewPolicy();
    const echo = '~/project ❯ setup-tool --prompt="Do you want to proceed?"';
    const question = 'Which destination?';
    const cases = [
      { phase: 'command echo', lines: [echo, '~/project ❯ '], state: 'idle', reasons: [] },
      { phase: 'waiting for input', lines: [echo, question, ''], state: 'needs-reply', reasons: ['screen: Which destination?'] },
      { phase: 'answered', lines: [echo, question, 'Destination saved.', '~/project ❯ '], state: 'idle', reasons: [] },
    ] as const;
    const now = 100_000;
    for (const frame of cases) {
      const pane = { terminalId: 'split-setup', cwd: null, alive: true, lastOutputAt: now, lines: frame.lines };
      ctx.recorder.event('external-cli.screen', { phase: frame.phase, ...pane });
      const response = await handleDesktopOverview(new Request('http://device/v1/desktop/overview'), {
        authorize: () => true, policy: () => policy, listPanes: () => [pane], now: () => now,
        paneEvents: () => ({ event: null, children: [] }), listElans: () => [],
      });
      const { panes } = await response.json() as DesktopOverviewBody;
      const observed = {
        state: panes[0]?.state,
        source: panes[0]?.source,
        reasons: needsYouStrip(panes, policy).map((item) => item.reason),
      };
      const expected = { state: frame.state, source: 'screen', reasons: frame.reasons };
      ctx.recorder.event('overview.pane-verdict', { phase: frame.phase, observed, expected });
      if (JSON.stringify(observed) !== JSON.stringify(expected)) {
        return { ok: false, reason: frame.phase, diff: JSON.stringify({ observed, expected }) };
      }
    }
    return { ok: true };
  },
}];
