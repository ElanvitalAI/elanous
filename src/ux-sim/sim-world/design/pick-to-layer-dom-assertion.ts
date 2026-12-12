import { JSDOM } from 'jsdom';

/** Independently inspect the serialized Design view, not the renderer's observations. */
export function assertPickToLayerDom(html: string, expectedLayerId: string): { ok: boolean; failures: string[] } {
  const dom = new JSDOM(html); // No external resources or scripts are enabled.
  try {
    const doc = dom.window.document;
    const layers = doc.querySelectorAll('#layers [data-layer-id]');
    const failures: string[] = [];
    if (layers.length !== 1) failures.push('expected exactly one layer');
    const layer = layers[0];
    if (!expectedLayerId || layer?.getAttribute('data-layer-id') !== expectedLayerId) failures.push('layer id does not match the picked layer');
    if (layer?.getAttribute('aria-pressed') !== 'true') failures.push('layer is not selected');
    if (!layer?.textContent?.includes('Pay Now')) failures.push('picked text missing');
    for (const [name, expected] of [
      ['selector', 'selector=button.cta'],
      ['bounds', 'bounds=24,180 144x44'],
      ['color', 'color=rgb(255, 255, 255)'],
      ['source', 'source=src/components/CheckoutButton.tsx:42:5'],
    ]) {
      if (doc.querySelector(`#properties [data-prop="${name}"]`)?.textContent !== expected) {
        failures.push(`incorrect ${name}`);
      }
    }
    return { ok: failures.length === 0, failures };
  } finally {
    dom.window.close();
  }
}
