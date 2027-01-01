import sharp from 'sharp';
import { handleDesignBoards, type DesignBoardsRouteDeps } from '../../../nexus/api/design-boards.js';
import type { SimWorldScenario } from '../types.js';

const path = '/v1/design/boards';
const colours = ['rgb(255, 0, 0)', 'rgb(0, 255, 0)', 'rgb(0, 0, 255)', 'rgb(255, 255, 255)', 'rgb(0, 0, 0)'];
const expected = ['#000000', '#0000FF', '#00FF00', '#FF0000', '#FFFFFF'];

function fakeBrowser(paints: string[]): DesignBoardsRouteDeps['screen'] {
  const elements = paints.map(backgroundColor => ({
    style: { display: 'block', visibility: 'visible', opacity: '1', backgroundColor, color: 'rgba(0, 0, 0, 0)', borderTopColor: 'rgba(0, 0, 0, 0)' },
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10 }),
  }));
  return async (tool, args) => {
    if (tool !== 'desktop_browser_evaluate' || typeof args.expression !== 'string') return { ok: false, error: 'Unexpected browser request' };
    const execute = new Function('document', 'getComputedStyle', 'innerWidth', 'innerHeight', `return ${args.expression}`);
    const value = execute({ querySelectorAll: () => elements }, (element: typeof elements[number]) => element.style, 10, 10);
    return { ok: true, value: JSON.stringify(value), truncated: false };
  };
}
async function extract(body: object, screen: DesignBoardsRouteDeps['screen']) {
  const request = new Request(`http://sim${path}`, { method: 'POST', body: JSON.stringify({ action: 'extract-palette', ...body }) });
  const response = await handleDesignBoards(request, path, { screen });
  return { status: response.status, body: await response.json() as { palette?: { hex: string; share: number }[]; system?: { provenance?: unknown[] }; reason?: string } };
}
const fail = (reason: string) => ({ ok: false as const, reason, diff: reason });
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-PALETTE-EXTRACT', title: 'Extract representative colours from pages and images',
  async run(ctx) {
    const screen = fakeBrowser(colours);
    const page = await extract({ source: 'page' }, screen);
    const pixels = Buffer.from([255,0,0, 0,255,0, 0,0,255, 255,255,255, 0,0,0]);
    const png = await sharp(pixels, { raw: { width: 5, height: 1, channels: 3 } }).png().toBuffer();
    const image = await extract({ source: 'image', imageBase64: png.toString('base64') }, screen);
    for (const [kind, result] of [['page', page], ['image', image]] as const) {
      if (result.status !== 200 || JSON.stringify(result.body.palette?.map(row => row.hex)) !== JSON.stringify(expected) || !result.body.palette?.every(row => row.share === 0.2) || !result.body.system?.provenance?.length) return fail(`${kind} extraction or role mapping failed: ${JSON.stringify(result)}`);
      ctx.recorder.event('design.palette', { kind, colours: result.body.palette.length });
    }
    // Colours in the same buckets as real backgrounds would not appear as new
    // HEX rows if mistakenly counted, but would still skew the painted shares.
    const ordinaryPage = await extract({ source: 'page' }, async (tool, args) => {
      if (tool !== 'desktop_browser_evaluate' || typeof args.expression !== 'string') return { ok: false, error: 'Unexpected browser request' };
      const elements = colours.map((backgroundColor, i) => ({
        style: {
          display: 'block', visibility: 'visible', opacity: '1', backgroundColor,
          color: colours[0], borderTopColor: colours[2],
          borderTopWidth: i === 0 ? '0px' : '2px', borderTopStyle: i === 1 ? 'hidden' : i === 0 ? 'solid' : 'none',
        },
        childNodes: i % 2 ? [] : [{ nodeType: 3, textContent: ' \n\t ' }],
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10 }),
      }));
      const execute = new Function('document', 'getComputedStyle', 'innerWidth', 'innerHeight', `return ${args.expression}`);
      return { ok: true, value: JSON.stringify(execute({ querySelectorAll: () => elements }, (el: typeof elements[number]) => el.style, 10, 10)), truncated: false };
    });
    if (ordinaryPage.status !== 200 || JSON.stringify(ordinaryPage.body.palette) !== JSON.stringify(page.body.palette)) return fail(`unpainted text or borders changed page colours or shares: ${JSON.stringify(ordinaryPage)}`);
    ctx.recorder.event('design.palette.unpainted', { colours: ordinaryPage.body.palette?.length });
    const one = await extract({ source: 'page' }, fakeBrowser(['rgb(255, 255, 255)']));
    if (one.status !== 422 || one.body.reason !== 'Not enough distinct colours to map roles.' || one.body.palette?.length !== 1) return fail(`single colour was not refused: ${JSON.stringify(one)}`);
    const unpaintedLeak = await extract({ source: 'page' }, async (tool, args) => {
      if (tool !== 'desktop_browser_evaluate' || typeof args.expression !== 'string') return { ok: false, error: 'Unexpected browser request' };
      const elements = [{
        style: { display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(17, 34, 51)', borderTopColor: 'rgb(68, 85, 102)', borderTopWidth: '0px', borderTopStyle: 'none' },
        childNodes: [{ nodeType: 3, textContent: '   ' }],
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10 }),
      }];
      const execute = new Function('document', 'getComputedStyle', 'innerWidth', 'innerHeight', `return ${args.expression}`);
      return { ok: true, value: JSON.stringify(execute({ querySelectorAll: () => elements }, (el: typeof elements[number]) => el.style, 10, 10)), truncated: false };
    });
    if (unpaintedLeak.status !== 422 || unpaintedLeak.body.reason !== 'Not enough distinct colours to map roles.' || unpaintedLeak.body.palette?.length !== 1) return fail(`unpainted text/border leaked into single-colour page: ${JSON.stringify(unpaintedLeak)}`);
    const failed = await extract({ source: 'page' }, async () => ({ ok: false, error: 'Browser unavailable' }));
    if (failed.status !== 422) return fail('failed browser read was accepted');
    ctx.recorder.event('design.palette.refused', { reason: one.body.reason });
    return { ok: true };
  },
}];
