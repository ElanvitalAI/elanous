import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { DesignBoardView } from '../../../../apps/pwa/src/components/design/DesignBoardView.js';
import { createDesignBoard } from '../../../design/design-model.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react');
const { renderToStaticMarkup } = requirePwa('react-dom/server');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49773',
  title: 'Identify nested container and omitted layer mismatches on the design board',
  async run(ctx) {
    const layers = Array.from({ length: 7 }, (_, i) => ({ id: `text-${i}`, dataEl: `app.text-${i}`, name: `Text ${i}`, kind: 'text' as const, tokenRefs: {} }));
    const board = createDesignBoard({ id: 'board', projectId: 'demo', title: 'Demo', activeDevice: 'mobile',
      steps: [{ id: 'step', title: 'Screen', kind: 'screen', frameId: 'frame', nextStepIds: [] }],
      frames: [{ id: 'frame', title: 'Screen', stepId: 'step', device: 'mobile', width: 390, height: 844,
        layers: [{ id: 'outer', name: 'Outer', kind: 'container', tokenRefs: {}, children: [
          { id: 'container', name: 'Container', dataEl: 'app.container', kind: 'container', tokenRefs: {}, children: layers },
        ] }],
        verification: { runId: 'run', recipeId: 'review', outside: [], screenshot: 'data:image/png;base64,c2NyZWVu', cards: [
          { dataEl: 'app.container', detail: 'Container differs' }, { dataEl: 'app.text-6', detail: 'Seventh differs' },
          { dataEl: 'app.text-0', detail: 'First differs' },
        ] },
      }],
    });
    const html = renderToStaticMarkup(createElement(DesignBoardView, { board, onSave: async () => {}, onOpenFrame: () => {}, locale: 'en' }));
    const doc = new JSDOM(html).window.document;
    const thumb = doc.querySelector('[data-el="design.board.thumb"]');
    const observed = (target: string) => {
      const node = Array.from(thumb?.querySelectorAll('[data-screen-mismatch]') ?? []).find(el => el.getAttribute('data-screen-mismatch') === target);
      return node && (node as HTMLElement).style.outline ? 1 : 0;
    };
    const checks = [
      ['C1-container', 'app.container'], ['C1-seventh', 'app.text-6'],
      ['E1-container', 'app.container'], ['E1-seventh', 'app.text-6'], ['E1-normal', 'app.text-0'],
      ['U1-container', 'app.container'], ['U1-seventh', 'app.text-6'],
    ].map(([part, target]) => ({ part, target, actual: observed(target!), expected: 1 }));
    const omitted = thumb?.querySelector('[data-part="omitted"] [data-screen-mismatch="app.text-6"]');
    checks.push({ part: 'E1-omitted-indicator', target: 'app.text-6', actual: omitted ? 1 : 0, expected: 1 });
    const clean = { ...board, frames: board.frames.map(frame => ({ ...frame, verification: { ...frame.verification!, cards: [] } })) };
    const cleanDoc = new JSDOM(renderToStaticMarkup(createElement(DesignBoardView, { board: clean, onSave: async () => {}, onOpenFrame: () => {} }))).window.document;
    checks.push({ part: 'E1-clean', target: 'mismatch markers', actual: cleanDoc.querySelectorAll('[data-el="design.board.thumb"] [data-screen-mismatch]').length, expected: 0 });
    const failures = checks.filter(c => c.actual !== c.expected).map(c => `${c.part}: expected visible mismatch ${c.target}=${c.expected}, observed ${c.actual}`);
    ctx.recorder.event('board-mismatch-dom', { checks });
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];
