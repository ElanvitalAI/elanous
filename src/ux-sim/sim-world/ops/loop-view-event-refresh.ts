// Synthetic file events through the production ELS attach and board-refresh paths.
// The assertions count refresh and paint work. CPU percentages require live measurement.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { attachEls, type Attached } from '../../../els/attach-client.js';
import { LOOP_VIEW_VISIBILITY_DIR, loopViewVisibility } from '../../../els/loop-view-visibility.js';
import { elsSocketPath, startElsServer } from '../../../els/server.js';
import { startBoardRefresh } from '../../../tui/board-terminal.js';
import { simWorldUnixSocketDir } from '../../world.js';
import type { SimWorldScenario } from '../types.js';

async function until(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 4000;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOOP-VIEW-EVENT-REFRESH',
  title: 'Twelve hidden loop views stay idle and one attached view follows file events',
  async run(ctx) {
    const dir = simWorldUnixSocketDir('loop-view');
    const stateRoot = join(dir, 'e');
    const data = join(ctx.universeRoot, 'loop-view-events');
    mkdirSync(data, { recursive: true });
    const event = join(data, 'state');
    writeFileSync(event, 'initial');
    const views: Array<{ board: ReturnType<typeof startBoardRefresh>; paints: string[]; visible: boolean }> = [];
    const viewers: Attached[] = [];
    try {
      const server = await startElsServer({ stateRoot, stall: false, spawn: (_command, _cwd, _title, env) => {
        const markerDir = env?.[LOOP_VIEW_VISIBILITY_DIR];
        if (!markerDir) throw new Error('ELS did not wire visibility into the loop view');
        const paints: string[] = [];
        const state = { visible: false };
        let value = '';
        const visibility = loopViewVisibility(markerDir);
        const board = startBoardRefresh(() => { value = readFileSync(event, 'utf8'); }, () => paints.push(value), {
          tickMs: 60_000,
          debounceMs: 5,
          watch: () => [data],
          visibility: { subscribe: report => visibility.subscribe(visible => { state.visible = visible; report(visible); }) },
        });
        views.push({ board, paints, get visible() { return state.visible; } });
        return { id: `view-${views.length}`, isAlive: () => true, write() {}, resize() {}, kill() {}, onExit() {},
          async renderScreen() { return paints.at(-1) ?? ''; } };
      } });
      if ('exitCode' in server) throw new Error(server.message);
      try {
        const panes = Array.from({ length: 12 }, (_, index) => {
          const created = server.core.newPane({ ws: 'SIM', cwd: ctx.universeRoot, command: ['eln', 'loop', 'view', `agent-${index}`] });
          if (created.exitCode !== 0) throw new Error(created.message);
          return (JSON.parse(created.message) as { pane: string }).pane;
        });
        const view = views[0]!;
        const attach = () => {
          let ready = false;
          const client = attachEls(elsSocketPath(stateRoot), panes[0]!, { cols: 80, rows: 24 },
            { onFrame: () => { ready = true; }, onEnd: () => {} });
          viewers.push(client);
          return { client, ready: () => ready };
        };

        writeFileSync(event, 'changed while hidden');
        const initialPaints = views.reduce((sum, one) => sum + one.paints.length, 0);
        const first = attach();
        await until(() => first.ready() && view.paints.at(-1) === 'changed while hidden', 'first attach to catch up');
        const second = attach();
        await until(second.ready, 'second viewer');
        first.client.detach();
        writeFileSync(event, 'changed while visible');
        await until(() => view.paints.at(-1) === 'changed while visible', 'file event with one viewer left');
        second.client.detach();
        await until(() => !view.visible, 'last viewer to leave');

        const beforeHiddenEvent = view.paints.length;
        writeFileSync(event, 'changed after detach');
        view.board.refresh();
        view.board.paint();
        const afterHiddenEvent = view.paints.length;
        const reopened = attach();
        await until(() => reopened.ready() && view.paints.at(-1) === 'changed after detach', 'reopened view to catch up');
        const otherPaints = views.slice(1).reduce((sum, one) => sum + one.paints.length, 0);
        const facts = { hiddenViews: views.length, initialPaints, beforeHiddenEvent, afterHiddenEvent, otherPaints, visiblePaints: view.paints };
        ctx.recorder.event('loop-view-event-refresh', facts);
        return initialPaints === 0 && otherPaints === 0 && beforeHiddenEvent === afterHiddenEvent
          ? { ok: true }
          : { ok: false, reason: 'A hidden loop view painted', diff: JSON.stringify(facts) };
      } finally {
        for (const viewer of viewers) viewer.detach();
        await server.close();
      }
    } finally {
      for (const view of views) view.board.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
