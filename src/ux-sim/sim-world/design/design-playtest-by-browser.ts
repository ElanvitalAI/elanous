// Exercise the real board action and preview route with an isolated store and a fake desktop browser.
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { DESIGN_BOARDS_PATH } from '../../../nexus/api/rest-route-paths.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-PLAYTEST-BY-BROWSER', title: 'Browser playtest pins design problems',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'playtest-project');
    const board = createDesignBoard({ id: 'playtest', projectId: 'p', title: 'Playtest', activeDevice: 'mobile',
      steps: [
        { id: 'start', title: 'Start', kind: 'screen', frameId: 'first', nextStepIds: ['next'] },
        { id: 'next', title: 'Next', kind: 'screen', frameId: 'second', nextStepIds: ['end'] },
        { id: 'end', title: 'End', kind: 'screen', frameId: 'third', nextStepIds: [] },
      ],
      frames: [
        { id: 'first', title: 'First', stepId: 'start', device: 'mobile', width: 390, height: 844, layers: [{ id: 'go', name: 'Go', kind: 'button', dataEl: 'go', tokenRefs: {} }] },
        { id: 'second', title: 'Second', stepId: 'next', device: 'mobile', width: 390, height: 844, layers: [{ id: 'continue', name: 'Continue', kind: 'button', dataEl: 'continue', flowTarget: 'end', tokenRefs: {} }] },
        { id: 'third', title: 'Third', stepId: 'end', device: 'mobile', width: 390, height: 844, layers: [] },
      ],
    });
    const store = createDesignStore({ projectRoot: root });
    store.saveBoard(board);
    const path = `${DESIGN_BOARDS_PATH}/${board.id}`;
    const address = new URL(path, `http://${randomUUID()}`);
    let url = '', html = '', unavailable = false, calls = 0;
    const trace: string[] = [];
    const deps = {
      resolveRepository: () => ({ repoRoot: root, repoSource: 'config' as const }), isDirectory: () => true,
      store: () => store, now: () => '2026-01-01T00:00:00.000Z',
      screen: async (tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
        calls++;
        if (unavailable) return { ok: false, error: 'Browser unavailable' };
        if (tool === 'desktop_browser_open') {
          url = String(args.url);
          trace.push(`open:${new URL(url).searchParams.get('playtest-frame')}`);
          const preview = await handleDesignBoards(new Request(url), path, deps);
          if (!preview.ok) return { ok: false, error: 'Preview unavailable' };
          html = await preview.text();
          return { ok: true };
        }
        if (tool === 'desktop_browser_click') {
          trace.push(`click:${new URL(url).searchParams.get('playtest-frame')}:${String(args.selector)}`);
          const href = html.match(/<a[^>]* href="([^"]+)"/)?.[1]?.replaceAll('&amp;', '&');
          if (href) {
            url = href;
            const preview = await handleDesignBoards(new Request(url), path, deps);
            if (!preview.ok) return { ok: false, error: 'Preview unavailable' };
            html = await preview.text();
          }
          return { ok: true };
        }
        if (tool === 'desktop_browser_evaluate') {
          const frameId = new URL(url).searchParams.get('playtest-frame');
          const boxes = Array.from(html.matchAll(/<(button|a)[^>]*data-playtest-index="(\d+)"([^>]*)>/g), (m) => ({
            index: Number(m[2]), dataEl: m[3]!.match(/data-el="([^"]+)"/)?.[1] ?? null,
            tag: m[1], w: 100, h: 48, textW: 30, textH: 20,
          }));
          return { ok: true, value: JSON.stringify({ frameId, url, boxes }) };
        }
        return { ok: false, error: 'Unexpected action' };
      },
    };
    const run = async () => {
      const response = await handleDesignBoards(new Request(address, { method: 'POST', body: JSON.stringify({ action: 'playtest' }) }), path, deps);
      return { status: response.status, body: await response.json() as { ok: boolean; reason?: string; pins?: Array<{ frameId: string; layerId: string | null; rule: string; step: string }> } };
    };
    unavailable = true;
    const failed = await run();
    if (failed.body.ok !== false || failed.status !== 502 || calls === 0) return simWorldFailure('Browser failure was reported as success', 'browser unavailable');
    unavailable = false;
    const expectedTrace = ['open:first', 'click:first:[data-playtest-index="0"]', 'open:second', 'click:second:[data-playtest-index="0"]', 'open:third'];
    trace.length = 0;
    const first = await run();
    if (JSON.stringify(trace) !== JSON.stringify(expectedTrace)) return simWorldFailure(`First walk trace: ${JSON.stringify(trace)}`, 'first walk');
    const pin = first.body.pins?.[0];
    if (!first.body.ok || first.body.pins?.length !== 1 || pin?.frameId !== 'first' || pin.layerId !== 'go' || pin.rule !== 'dead-button' || pin.step !== 'start')
      return simWorldFailure(`Expected one dead-button pin on go at start; got ${JSON.stringify(first)}`, 'dead button');
    const saved = store.loadBoard(board.id)!;
    if (saved.frames[0]?.playtestPins?.[0]?.layerId !== 'go') return simWorldFailure('Pin was not persisted on the layer', 'saved pin');
    store.saveBoard({ ...saved, frames: saved.frames.map((f) => f.id !== 'first' ? f : { ...f, layers: f.layers.map((l) => ({ ...l, flowTarget: 'next' })) }) });
    trace.length = 0;
    const fixed = await run();
    if (JSON.stringify(trace) !== JSON.stringify(expectedTrace)) return simWorldFailure(`Fixed walk trace: ${JSON.stringify(trace)}`, 'fixed walk');
    if (!fixed.body.ok || fixed.body.pins?.length !== 0 || store.loadBoard(board.id)?.frames[0]?.playtestPins?.length !== 0)
      return simWorldFailure(`Fixed screen did not clear its pin: ${JSON.stringify(fixed)}`, 'fixed screen');
    const clean = store.loadBoard(board.id)!;
    store.saveBoard({ ...clean, frames: clean.frames.map((f) => f.id === 'third' ? f : { ...f, layers: f.layers.map((l) => ({ ...l, flowTarget: undefined })) }) });
    const multiple = await run();
    const findings = multiple.body.pins?.map(({ frameId, layerId, rule, step }) => ({ frameId, layerId, rule, step }));
    const expectedFindings = [
      { frameId: 'first', layerId: 'go', rule: 'dead-button', step: 'start' },
      { frameId: 'second', layerId: 'continue', rule: 'dead-button', step: 'next' },
    ];
    if (!multiple.body.ok || JSON.stringify(findings) !== JSON.stringify(expectedFindings))
      return simWorldFailure(`Expected two separate dead-button pins: ${JSON.stringify(multiple)}`, 'multiple problems');
    const multiSaved = store.loadBoard(board.id)!;
    if (JSON.stringify(multiSaved.frames.map((f) => f.playtestPins?.map(({ frameId, layerId, rule, step }) => ({ frameId, layerId, rule, step })))) !== JSON.stringify([[expectedFindings[0]], [expectedFindings[1]], []]))
      return simWorldFailure('Both pins were not persisted on their respective frames and layers', 'multiple saved pins');
    store.saveBoard({ ...clean, frames: clean.frames.map((f) => f.id !== 'first' ? f : { ...f, layers: f.layers.map((l) => ({ ...l, dataEl: undefined, flowTarget: undefined })) }) });
    const unmapped = await run();
    if (!unmapped.body.ok || unmapped.body.pins?.length !== 1 || unmapped.body.pins[0]?.layerId !== null)
      return simWorldFailure(`Unmapped layer must pin the frame: ${JSON.stringify(unmapped)}`, 'unmapped layer');
    if (unmapped.body.pins[0]?.frameId !== 'first' || unmapped.body.pins[0]?.step !== 'start' || unmapped.body.pins[0]?.rule !== 'dead-button')
      return simWorldFailure(`Unmapped dead button must pin first frame at start: ${JSON.stringify(unmapped.body.pins)}`, 'unmapped frame');
    ctx.recorder.event('design.playtest.checked', { dead: 1, fixed: 0, unmapped: null, browserFailure: failed.status });
    return { ok: true };
  },
}];
