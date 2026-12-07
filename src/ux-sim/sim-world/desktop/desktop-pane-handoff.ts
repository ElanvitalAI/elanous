import { Command } from 'commander';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { registerMissionOutCommand } from '../../../agent-mission/mission-out.js';
import { ENV_EVENT_PANE, ENV_EVENT_SOCKET, ENV_EVENT_WS } from '../../../agent-events/protocol.js';
import { __stopDesktopPaneEventHostForTest, desktopPaneEvents, ensureDesktopPaneEventHost } from '../../../desktop-overview/pane-events-host.js';
import type { DesktopPaneHandoffResult } from '../../../maturity/desktop-pane-handoff.js';
import { handleDesktopOverview, loadDesktopOverviewPolicy, type DesktopOverviewDeps } from '../../../nexus/api/desktop-overview-route.js';
import { simWorldUnixSocketDir } from '../../world.js';
import type { SimWorldScenario } from '../types.js';
import { renderPwa } from './overview-render.js';

const from = 'split-sender';
const to = 'split-receiver';
const message = 'Review the finished draft.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-PANE-HANDOFF',
  title: 'A mission handoff draws a directed arrow and displays the exact message in the receiving pane',
  async run(ctx) {
    let paneIds = [from, to];
    const socketRoot = simWorldUnixSocketDir('pane-handoff');
    let failWrite = true;
    const socketPath = ensureDesktopPaneEventHost(socketRoot, 0, () => {
      if (failWrite) throw new Error('Injected inbox write failure');
      return paneIds;
    }, join(socketRoot, 'pane.sock'));
    if (!socketPath) {
      rmSync(socketRoot, { recursive: true, force: true });
      return { ok: false, diff: 'Could not start the synthetic pane host' };
    }
    const env = { [ENV_EVENT_PANE]: from, [ENV_EVENT_SOCKET]: socketPath, [ENV_EVENT_WS]: 'desktop' };
    const deps: DesktopOverviewDeps = {
      authorize: () => true,
      policy: loadDesktopOverviewPolicy,
      listPanes: () => paneIds.map((terminalId) => ({ terminalId, cwd: null, alive: true, lastOutputAt: 0, lines: [] })),
      paneEvents: (id) => desktopPaneEvents().get(id),
      readHandoffs: (ids) => desktopPaneEvents().readHandoffs(ids),
    };
    const send = async (body: string): Promise<DesktopPaneHandoffResult & { exitCode: number }> => {
      let stdout = '';
      const previousExitCode = process.exitCode;
      const cli = new Command().exitOverride().configureOutput({ writeErr: () => {} });
      registerMissionOutCommand(cli, { write: (text) => { stdout += text; }, handoffEnv: env });
      try {
        await cli.parseAsync(['mission', 'handoff', to, body], { from: 'user' });
        return { ...JSON.parse(stdout), exitCode: Number(process.exitCode ?? 0) };
      } finally {
        process.exitCode = previousExitCode ?? 0;
      }
    };
    const read = async (readHandoffs = deps.readHandoffs) => (await handleDesktopOverview(
      new Request('http://device/v1/desktop/overview'), { ...deps, readHandoffs },
    )).json();

    try {
      const failed = await send(message);
      failWrite = false;
      const afterFailure = await read();
      const empty = await send('   ');
      const afterEmpty = await read();
      const sent = await send(message);
      paneIds = [to];
      const overview = await read();
      const unread = await read(() => { throw new Error('Injected inbox read failure'); });
      let response = afterFailure;
      const page = await renderPwa('../../../../apps/pwa/src/components/overview/DesktopOverview.tsx', 'DesktopOverview',
        (path) => path === '/v1/desktop/overview' ? response : {});
      try {
        await page.act(() => page.doc.querySelector<HTMLButtonElement>('[data-elanous-show-all]')!.click());
        const messageSelector = '[data-handoff-message]';
        const visibleAfterWriteFailure = !!page.doc.querySelector(messageSelector);
        const refresh = async (next: typeof response) => {
          response = next;
          await page.act(() => { page.window.dispatchEvent(new page.window.Event('focus')); });
        };
        await refresh(afterEmpty);
        const visibleAfterEmpty = !!page.doc.querySelector(messageSelector);
        await refresh(overview);
        const arrow = page.doc.querySelector('[data-handoff-from][data-handoff-to]');
        const receivingTile = page.doc.querySelector(`[data-elanous-overview-tile="${to}"]`);
        const displayedMessage = receivingTile?.querySelector('[data-handoff-message]')?.textContent;
        await refresh(unread);
        const readError = page.doc.querySelector('[role="status"]')?.textContent;
        const visibleAfterReadFailure = !!page.doc.querySelector(messageSelector);
        const facts = {
          from: arrow?.getAttribute('data-handoff-from'), to: arrow?.getAttribute('data-handoff-to'),
          arrow: arrow?.textContent, displayedMessage, failed, unread: unread.handoffs,
          afterFailure: afterFailure.handoffs, empty, afterEmpty: afterEmpty.handoffs, sent,
          visibleAfterWriteFailure, visibleAfterEmpty, visibleAfterReadFailure, readError,
        };
        ctx.recorder.event('desktop.pane-handoff', facts);
        const ok = failed.ok === false && failed.exitCode === 1 && failed.error === 'Injected inbox write failure'
          && afterFailure.handoffs?.items.length === 0
          && unread.handoffs?.ok === false && unread.handoffs?.items.length === 0
          && readError === 'Pane handoffs could not be loaded.'
          && !visibleAfterWriteFailure && !visibleAfterEmpty && !visibleAfterReadFailure
          && empty.ok === false && empty.exitCode === 1 && afterEmpty.handoffs?.items.length === 0
          && sent.ok === true && sent.exitCode === 0 && sent.from === from && sent.to === to
          && facts.from === from && facts.to === to && facts.arrow === `Handoff ${from} → ${to}` && displayedMessage === message;
        return ok ? { ok: true } : { ok: false, reason: 'Handoff result or Overview rendering differed', diff: JSON.stringify(facts) };
      } finally {
        await page.close();
      }
    } finally {
      __stopDesktopPaneEventHostForTest();
      rmSync(socketRoot, { recursive: true, force: true });
    }
  },
}];
