import { expect, test } from 'bun:test';
import { assertPickToLayerDom } from './pick-to-layer-dom-assertion.js';

const valid = `<div id="layers"><button data-layer-id="layer-button-cta" aria-pressed="true">button (Pay Now)</button></div>
<div id="properties"><div data-prop="selector">selector=button.cta</div><div data-prop="bounds">bounds=24,180 144x44</div><div data-prop="color">color=rgb(255, 255, 255)</div><div data-prop="source">source=src/components/CheckoutButton.tsx:42:5</div></div>`;

test('independent DOM oracle rejects missing, unselected and corrupted layers', () => {
  expect(assertPickToLayerDom(valid, 'layer-button-cta')).toEqual({ ok: true, failures: [] });
  for (const broken of [
    valid.replace('data-layer-id', 'data-not-layer'),
    valid.replace('layer-button-cta', 'layer-other'),
    valid.replace('aria-pressed="true"', 'aria-pressed="false"'),
    valid.replace('Pay Now', 'wrong'),
    valid.replace('bounds=24,180 144x44', 'bounds=0,0 0x0'),
    valid.replace('button.cta', 'button.other'),
    valid.replace('CheckoutButton.tsx:42:5', 'wrong.tsx:1:1'),
  ]) expect(assertPickToLayerDom(broken, 'layer-button-cta').ok).toBe(false);
  expect(assertPickToLayerDom(valid, 'layer-other').ok).toBe(false);
  expect(assertPickToLayerDom(valid, '').ok).toBe(false);
});
