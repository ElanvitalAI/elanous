import { JSDOM } from 'jsdom';
import { assertPickToLayerDom } from './pick-to-layer-dom-assertion.js';
import {
  PICK_DESCRIBE_FUNCTION,
  pickAttachmentText,
  type PickedElement,
} from '../../../browser-shared/browser-agent-actions.js';
import {
  isDevServerUrl,
  PICK_SOURCE_FUNCTION,
  PICK_STYLES_FUNCTION,
  resolvePickSource,
  type PickSource,
  type PickStyles,
  type RawSourceSignals,
} from '../../../browser-shared/browser-element-pick.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const CELL = 'SIMKIT-DESIGN-WORLD-2';

export interface DesignLayerNode {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly selector: string;
  readonly url: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly text: string;
  readonly styles: PickStyles;
  readonly source: PickSource | null;
}

export interface PickToLayerObservation {
  readonly picked: PickedElement | null;
  readonly layer: DesignLayerNode | null;
  readonly attachmentText: string | null;
  readonly layerDomCount: number;
  readonly propertyLabels: readonly string[];
  readonly statusText: string;
  readonly refusedEmptyPick: boolean;
}

const styleProps = ['color', 'background-color', 'font-size', 'border-radius', 'padding'] as const;
const sourceRules = {
  devHosts: ['localhost', '127.0.0.1', '0.0.0.0'],
  sourceAttributes: ['data-inspector-relative-path', 'data-sentry-source-file', 'data-source'],
  sourceLineAttributes: ['data-inspector-line', 'data-inspector-column'],
  sourceAncestorDepth: 3,
} as const;

export function pickedElementToDesignLayer(picked: PickedElement | null): DesignLayerNode | null {
  if (!picked || !picked.selector.trim() || picked.rect.width <= 0 || picked.rect.height <= 0) return null;
  const tag = /^([a-z][a-z0-9-]*)/iu.exec(picked.selector.trim())?.[1]?.toLowerCase() ?? 'element';
  const id = `layer-${picked.selector.replace(/[^a-zA-Z0-9_-]+/gu, '-').replace(/^-|-$/gu, '').toLowerCase()}`;
  return {
    id,
    name: picked.text ? `${tag} (${picked.text})` : picked.selector,
    type: tag === 'button' ? 'BUTTON' : 'FRAME',
    selector: picked.selector,
    url: picked.url,
    x: Math.round(picked.rect.x),
    y: Math.round(picked.rect.y),
    width: Math.round(picked.rect.width),
    height: Math.round(picked.rect.height),
    text: picked.text,
    styles: picked.styles ?? {},
    source: picked.source ?? null,
  };
}

function runBrowserDomPick(html: string, pageUrl: string, selector: string): PickedElement | null {
  const dom = new JSDOM(html, { url: pageUrl, runScripts: 'outside-only' });
  try {
    const win = dom.window as unknown as {
      document: Document;
      Function: FunctionConstructor;
    };
    const target = win.document.querySelector(selector) as (Element & { innerText?: string }) | null;
    if (!target) return null;

    // Seed JSDOM layout and innerText explicitly without network or real Chromium.
    Object.defineProperty(target, 'innerText', { configurable: true, value: target.textContent ?? '' });
    target.getBoundingClientRect = () => ({
      x: 24, y: 180, left: 24, top: 180, width: 144, height: 44, right: 168, bottom: 224, toJSON: () => ({}),
    });

    const evalInPage = <T>(fnBody: string, args: unknown[]): T => {
      const fn = new win.Function(`return (${fnBody});`)() as (...fnArgs: unknown[]) => T;
      return fn.apply(target, args);
    };

    const described = evalInPage<Omit<PickedElement, 'url' | 'title'> | null>(PICK_DESCRIBE_FUNCTION, [500]);
    if (!described) return null;

    const styles = evalInPage<PickStyles>(PICK_STYLES_FUNCTION, [styleProps]);
    const source = isDevServerUrl(pageUrl, sourceRules)
      ? resolvePickSource(
          evalInPage<RawSourceSignals>(PICK_SOURCE_FUNCTION, [
            sourceRules.sourceAttributes,
            sourceRules.sourceLineAttributes,
            sourceRules.sourceAncestorDepth,
          ]),
        )
      : null;

    return {
      ...described,
      url: pageUrl,
      title: win.document.title,
      styles,
      source,
    };
  } finally {
    dom.window.close();
  }
}

function renderDesignDom(layer: DesignLayerNode | null): {
  layerDomCount: number;
  selectedLayerText: string | null;
  selectedLayerPressed: string | null;
  propertyLabels: string[];
  statusText: string;
  html: string;
} {
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="status" role="status"></div><div id="layers" role="tree"></div><div id="properties"></div></body></html>',
    { runScripts: 'outside-only' },
  );
  try {
    const doc = dom.window.document;
    const status = doc.getElementById('status')!;
    const layers = doc.getElementById('layers')!;
    const properties = doc.getElementById('properties')!;

    if (!layer) {
      status.textContent = 'No layer imported: invalid Browser-tab selection.';
      return {
        layerDomCount: layers.querySelectorAll('[data-layer-id]').length,
        selectedLayerText: null,
        selectedLayerPressed: null,
        propertyLabels: [],
        statusText: status.textContent,
        html: dom.serialize(),
      };
    }

    const button = doc.createElement('button');
    button.type = 'button';
    button.dataset.layerId = layer.id;
    button.setAttribute('aria-pressed', 'true');
    button.textContent = `${layer.name} · ${layer.type} (${layer.id})`;
    layers.append(button);

    const fields: Array<[string, string]> = [
      ['selector', layer.selector],
      ['bounds', `${layer.x},${layer.y} ${layer.width}x${layer.height}`],
      ['color', layer.styles.color ?? ''],
      ['background-color', layer.styles['background-color'] ?? ''],
      ['source', layer.source ? `${layer.source.file}:${layer.source.line ?? ''}:${layer.source.column ?? ''}` : 'none'],
    ];
    for (const [key, val] of fields) {
      const row = doc.createElement('div');
      row.dataset.prop = key;
      row.textContent = `${key}=${val}`;
      properties.append(row);
    }
    status.textContent = `Imported ${layer.selector} -> ${layer.id}`;

    const renderedLayers = Array.from(layers.querySelectorAll('[data-layer-id]'));
    const propertyLabels = Array.from(properties.querySelectorAll('[data-prop]')).map((el) => el.textContent ?? '');
    return {
      layerDomCount: renderedLayers.length,
      selectedLayerText: renderedLayers[0]?.textContent ?? null,
      selectedLayerPressed: renderedLayers[0]?.getAttribute('aria-pressed') ?? null,
      propertyLabels,
      statusText: status.textContent,
      html: dom.serialize(),
    };
  } finally {
    dom.window.close();
  }
}

export async function runDesignPickToLayerScene(
  ctx: Pick<SimWorldScenarioContext, 'seed' | 'recorder'>,
): Promise<SimWorldScenarioOutcome & { readonly observation: PickToLayerObservation }> {
  const html = `<!doctype html>
    <html>
      <head>
        <title>Checkout App</title>
        <style>
          button.cta { color: rgb(255, 255, 255); background-color: rgb(47, 111, 235); font-size: 16px; border-radius: 8px; padding: 10px 18px; }
        </style>
      </head>
      <body>
        <main>
          <button
            class="cta"
            data-inspector-relative-path="src/components/CheckoutButton.tsx"
            data-inspector-line="42"
            data-inspector-column="5"
          >Pay Now</button>
        </main>
      </body>
    </html>`;

  const picked = runBrowserDomPick(html, 'http://127.0.0.1:5173/checkout', 'button.cta');
  const layer = pickedElementToDesignLayer(picked);
  const rendered = renderDesignDom(layer);
  const emptyRendered = renderDesignDom(pickedElementToDesignLayer(null));
  const attachmentText = picked ? pickAttachmentText(picked) : null;

  const observation: PickToLayerObservation = {
    picked,
    layer,
    attachmentText,
    layerDomCount: rendered.layerDomCount,
    propertyLabels: rendered.propertyLabels,
    statusText: rendered.statusText,
    refusedEmptyPick: emptyRendered.layerDomCount === 0,
  };

  ctx.recorder.event('design.pick-to-layer', {
    cell: CELL,
    seed: ctx.seed,
    selector: layer?.selector ?? null,
    layerId: layer?.id ?? null,
    layerDomCount: rendered.layerDomCount,
    refusedEmptyPick: observation.refusedEmptyPick,
  });

  const domAssertion = assertPickToLayerDom(rendered.html, layer?.id ?? '');
  const ok =
    domAssertion.ok &&
    Boolean(picked) &&
    Boolean(layer) &&
    rendered.layerDomCount === 1 &&
    rendered.selectedLayerPressed === 'true' &&
    Boolean(rendered.selectedLayerText?.includes('Pay Now')) &&
    rendered.propertyLabels.includes('selector=button.cta') &&
    rendered.propertyLabels.includes('bounds=24,180 144x44') &&
    rendered.propertyLabels.includes('color=rgb(255, 255, 255)') &&
    rendered.propertyLabels.includes('source=src/components/CheckoutButton.tsx:42:5') &&
    observation.refusedEmptyPick;

  return ok
    ? { ok: true, observation }
    : { ok: false, reason: 'browser-tab selection did not produce the expected Design layer DOM', diff: JSON.stringify({ domAssertion, rendered, observation }), observation };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-PICK-TO-LAYER',
  title: 'Browser selection becomes a Design layer',
  async run(ctx) {
    const result = await runDesignPickToLayerScene(ctx);
    return result.ok ? { ok: true } : { ok: false, reason: result.reason, diff: result.diff };
  },
}];
