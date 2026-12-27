import sharp from 'sharp';
import { handleDesignBoards, type DesignBoardsRouteDeps } from '../../../nexus/api/design-boards.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as existingPaletteScenarios } from './design-palette-extract.js';

const path = '/v1/design/boards';
const fail = (reason: string) => ({ ok: false as const, reason, diff: reason });

interface FakeElement {
  style: {
    display: string;
    visibility: string;
    opacity: string;
    backgroundColor: string;
    color: string;
    borderTopColor: string;
    borderTopWidth?: string;
    borderTopStyle?: string;
  };
  childNodes?: { nodeType: number; textContent: string }[];
  getBoundingClientRect: () => { left: number; top: number; right: number; bottom: number };
}

function fakeBrowser(elements: readonly FakeElement[]): DesignBoardsRouteDeps['screen'] {
  return async (tool, args) => {
    if (tool !== 'desktop_browser_evaluate' || typeof args.expression !== 'string') {
      return { ok: false, error: 'Unexpected browser request' };
    }
    const execute = new Function('document', 'getComputedStyle', 'innerWidth', 'innerHeight', `return ${args.expression}`);
    const value = execute({ querySelectorAll: () => elements }, (el: FakeElement) => el.style, 100, 100);
    return { ok: true, value: JSON.stringify(value), truncated: false };
  };
}

async function extract(body: object, screen: DesignBoardsRouteDeps['screen']) {
  const request = new Request(`http://sim${path}`, {
    method: 'POST',
    body: JSON.stringify({ action: 'extract-palette', ...body }),
  });
  const response = await handleDesignBoards(request, path, { screen });
  return {
    status: response.status,
    body: await response.json() as {
      ok?: boolean;
      palette?: { hex: string; share: number }[];
      system?: { provenance?: unknown[] };
      reason?: string;
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-DESIGN-PALETTE-EXTRACT',
  title: 'Page palette extraction excludes unpainted text and border colours through shipped entry',
  async run(ctx) {
    // E1: Everything that design/DESIGN-PALETTE-EXTRACT checks today still holds
    for (const existing of existingPaletteScenarios) {
      const outcome = await existing.run(ctx);
      if (!outcome.ok) return outcome;
    }

    // U1 + C1: Site fixture with painted background, painted text, painted top-border,
    // plus unpainted text/border and hidden/zero-area elements that must be excluded.
    const siteElements: FakeElement[] = [
      // Visible painted backgrounds (3 colours)
      {
        style: { display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'rgb(255, 0, 0)', color: 'rgb(17, 17, 17)', borderTopColor: 'rgb(34, 34, 34)', borderTopWidth: '0px', borderTopStyle: 'none' },
        childNodes: [{ nodeType: 3, textContent: '   \n  ' }],
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10 }),
      },
      {
        style: { display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'rgb(0, 255, 0)', color: 'rgb(51, 51, 51)', borderTopColor: 'rgb(68, 68, 68)', borderTopWidth: '2px', borderTopStyle: 'hidden' },
        childNodes: [],
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10 }),
      },
      {
        style: { display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'rgb(0, 0, 255)', color: 'rgb(85, 85, 85)', borderTopColor: 'rgb(102, 102, 102)', borderTopWidth: '2px', borderTopStyle: 'none' },
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10 }),
      },
      // Painted text (1 colour) + painted top-border (1 colour)
      {
        style: { display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(255, 255, 0)', borderTopColor: 'rgb(0, 255, 255)', borderTopWidth: '2px', borderTopStyle: 'solid' },
        childNodes: [{ nodeType: 3, textContent: 'Hero Title' }],
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10 }),
      },
      // Hidden / zero-area elements must be ignored
      {
        style: { display: 'none', visibility: 'visible', opacity: '1', backgroundColor: 'rgb(170, 0, 170)', color: 'rgb(170, 0, 170)', borderTopColor: 'rgb(170, 0, 170)', borderTopWidth: '2px', borderTopStyle: 'solid' },
        childNodes: [{ nodeType: 3, textContent: 'Hidden' }],
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10 }),
      },
      {
        style: { display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'rgb(187, 187, 0)', color: 'rgb(187, 187, 0)', borderTopColor: 'rgb(187, 187, 0)', borderTopWidth: '2px', borderTopStyle: 'solid' },
        childNodes: [{ nodeType: 3, textContent: 'Zero' }],
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 10 }),
      },
    ];

    const screen = fakeBrowser(siteElements);
    const first = await extract({ source: 'page' }, screen);
    const second = await extract({ source: 'page' }, screen);
    const expectedHex = ['#0000FF', '#00FF00', '#00FFFF', '#FF0000', '#FFFF00'];

    if (first.status !== 200 || !first.body.ok) {
      return fail(`site fixture extraction failed: ${JSON.stringify(first)}`);
    }
    const firstHex = first.body.palette?.map(row => row.hex) ?? [];
    const secondHex = second.body.palette?.map(row => row.hex) ?? [];
    if (firstHex.length < 5 || JSON.stringify(firstHex) !== JSON.stringify(expectedHex)) {
      return fail(`unexpected palette (unpainted colour leaked or missing painted colour): got ${JSON.stringify(firstHex)}, expected ${JSON.stringify(expectedHex)}`);
    }
    if (JSON.stringify(firstHex) !== JSON.stringify(secondHex)) {
      return fail(`palette extraction was not deterministic: ${JSON.stringify(firstHex)} vs ${JSON.stringify(secondHex)}`);
    }

    // Image input returns the same HEX-list format
    const pixels = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0, 0, 255, 255]);
    const png = await sharp(pixels, { raw: { width: 5, height: 1, channels: 3 } }).png().toBuffer();
    const image = await extract({ source: 'image', imageBase64: png.toString('base64') }, screen);
    const imageHex = image.body.palette?.map(row => row.hex) ?? [];
    if (image.status !== 200 || JSON.stringify(imageHex) !== JSON.stringify(expectedHex)) {
      return fail(`image palette did not match expected HEX list: ${JSON.stringify(image)}`);
    }

    // Single-colour page with unpainted text and unpainted border must still produce 1 colour and pinned refusal
    const singlePage = await extract({ source: 'page' }, fakeBrowser([{
      style: { display: 'block', visibility: 'visible', opacity: '1', backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(17, 34, 51)', borderTopColor: 'rgb(68, 85, 102)', borderTopWidth: '0px', borderTopStyle: 'none' },
      childNodes: [{ nodeType: 3, textContent: '   ' }],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10 }),
    }]));
    if (singlePage.status !== 422 || singlePage.body.reason !== 'Not enough distinct colours to map roles.' || singlePage.body.palette?.length !== 1) {
      return fail(`single-colour page with unpainted text/border was not refused cleanly: ${JSON.stringify(singlePage)}`);
    }

    ctx.recorder.event('design.palette.promise_kept', {
      pageColours: firstHex.length,
      imageColours: imageHex.length,
      refusedReason: singlePage.body.reason,
    });
    return { ok: true };
  },
}];
