// Done when: an Elanous pane reports «waiting for approval» with the real eln emitter into the daemon's pane-event store (the sim
// world has no sockets — the emitter's send seam hands each frame to the store; the socket hop is pane-events-host.test.ts),
// and other CLIs are read off their screens (approval screen · repeated error · a question · idle · ended).
// Done when: the strip lists approval panes first, then the error loop, then the question; idle and ended panes stay out.
// Done when: Approve from the strip writes eln's approve key to that pane; a typed reply reaches the asking pane with Enter.
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { createAgentEventEmitter } from '../../../agent-events/emit.js';
import { DESKTOP_PANE_WS, DesktopPaneEventStore } from '../../../desktop-overview/pane-events-host.js';
import { handleDesktopOverview, handleDesktopOverviewInput, loadDesktopOverviewPolicy, type DesktopPaneSource } from '../../../nexus/api/desktop-overview-route.js';
import type { SimWorldScenario } from '../types.js';
import { renderPwa } from './overview-render.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-NEEDS-YOU-STRIP',
  title: 'Overview «Needs you» strip reads each pane (Elanous events first, screens for other CLIs) and answers from the strip',
  async run(ctx) {
    const now = Date.now();
    const policy = loadDesktopOverviewPolicy();
    const store = new DesktopPaneEventStore(policy.panes.childrenKept);
    {
      const emitter = createAgentEventEmitter({
        ws: DESKTOP_PANE_WS, socketPath: 'sim://desktop-pane-events', pane: 'split-eln',
        send: async (_socket, frame) => (store.apply(frame) ? { exitCode: 0, message: 'ok' } : { exitCode: 0, message: 'ignored' }),
      });
      emitter.seatState({ state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', detail: 'Run bun test in shop-app?' });
      emitter.child.start({ id: 'sub-1', source: 'subagent', label: 'review the diff' });
      await emitter.flush();
      const panes: DesktopPaneSource[] = [
        // The eln pane's screen says idle; its own event says it waits for approval — the event wins.
        { terminalId: 'split-eln', cwd: '/w/shop', alive: true, lastOutputAt: now - 3_000, lines: ['❯ '] },
        { terminalId: 'split-loop', cwd: '/w/shop', alive: true, lastOutputAt: now - 1_000, lines: Array.from({ length: 12 }, () => 'Error: connect ECONNREFUSED 127.0.0.1:5432 — retrying') },
        { terminalId: 'split-ask', cwd: '/w/notes', alive: true, lastOutputAt: now - 2_000, lines: ['I drafted two outlines.', 'Which one should I expand — the short one or the long one?', '', '│ > '] },
        { terminalId: 'split-cc', cwd: '/w/notes', alive: true, lastOutputAt: now - 4_000, lines: ['Bash(rm -rf build)', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'] },
        { terminalId: 'split-idle', cwd: '/w/notes', alive: true, lastOutputAt: now - 90_000, lines: ['$ '] },
        { terminalId: 'split-gone', cwd: '/w/notes', alive: false, lastOutputAt: now - 90_000, lines: ['logout'] },
      ];
      const overview = await (await handleDesktopOverview(new Request('http://device/v1/desktop/overview'), {
        authorize: () => true, policy: () => policy, listPanes: () => panes, now: () => now,
        paneEvents: (id) => store.get(id), listElans: () => [],
      })).json() as { panes: Array<{ terminalId: string; state: string; source: string; children: unknown[] }> };
      const writes: Array<[string, string]> = [];
      const inputDeps = { authorize: () => true, paneEvents: (id: string) => store.get(id), writePane: async (id: string, bytes: string) => { writes.push([id, bytes]); return true; } };
      const page = await renderPwa('../../../../apps/pwa/src/components/overview/DesktopOverview.tsx', 'DesktopOverview', (path, method, body) => {
        if (path === '/v1/desktop/overview') return overview;
        if (path === '/v1/projects') return { projects: [{ id: 'p1', name: 'shop-app', primaryFolder: '/w/shop' }, { id: 'p2', name: 'notes', primaryFolder: '/w/notes' }] };
        if (path === '/v1/sessions/store') return { sessions: [] };
        if (path === '/v1/desktop/overview/input' && method === 'POST') return { pending: body };
        return new Error(`unexpected fake request ${method} ${path}`);
      });
      try {
        const doc = page.doc;
        const strip = [...doc.querySelectorAll('[data-elanous-strip-item]')].map((li) => `${li.getAttribute('data-elanous-strip-item')}:${li.getAttribute('data-pane-state')}:${li.getAttribute('data-pane-source')}`);
        await page.act(() => { (doc.querySelector('[data-elanous-strip-item="split-eln"] [data-elanous-strip-approve]') as HTMLButtonElement).click(); });
        await page.settle();
        const input = doc.querySelector('[data-elanous-strip-item="split-ask"] [data-elanous-strip-reply]') as HTMLInputElement;
        await page.act(() => {
          const setter = Object.getOwnPropertyDescriptor(page.window.HTMLInputElement.prototype, 'value')!.set!;
          setter.call(input, 'the long one');
          input.dispatchEvent(new page.window.Event('input', { bubbles: true }));
        });
        await page.act(() => { (input.form as HTMLFormElement).dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true })); });
        await page.settle();
        // The page's requests go to the real input handler (pane-event store decides who gets approval keys).
        for (const r of page.requests.filter((q) => q.path === '/v1/desktop/overview/input')) {
          await handleDesktopOverviewInput(new Request('http://device/v1/desktop/overview/input', { method: 'POST', body: JSON.stringify(r.body) }), inputDeps);
        }
        const ccApprove = await handleDesktopOverviewInput(new Request('http://device', { method: 'POST', body: JSON.stringify({ terminalId: 'split-cc', kind: 'approve' }) }), inputDeps);
        const elnTile = overview.panes.find((p) => p.terminalId === 'split-eln');
        const checks: Array<{ name: string; ok: boolean; observed: unknown }> = [
          { name: 'the Elanous pane is judged by its own event, not its screen', ok: elnTile?.state === 'needs-approval' && elnTile.source === 'events' && elnTile.children.length === 1, observed: elnTile },
          { name: 'strip order: approvals, then the error loop, then the question; idle and ended panes are out', ok: JSON.stringify(strip) === JSON.stringify(['split-eln:needs-approval:events', 'split-cc:needs-approval:screen', 'split-loop:error-loop:screen', 'split-ask:needs-reply:screen']), observed: strip },
          { name: 'Approve writes eln\'s approve key; a reply reaches the asking pane with Enter', ok: JSON.stringify(writes) === JSON.stringify([['split-eln', 'y'], ['split-ask', 'the long one\r']]), observed: { writes, typed: input?.value ?? null, posted: page.requests.filter((r) => r.method === 'POST').map((r) => r.body) } },
          { name: 'approval keys are refused for a CLI that did not report itself (it is opened instead)', ok: ccApprove.status === 400, observed: ccApprove.status },
        ];
        for (const check of checks) ctx.recorder.event('desktop.needs-you-strip.check', check);
        const failed = checks.find((check) => !check.ok);
        if (failed) return { ok: false, reason: failed.name, diff: `${failed.name}: ${JSON.stringify(failed.observed)}` };
        return { ok: true };
      } finally {
        await page.close();
      }
    }
  },
}];
