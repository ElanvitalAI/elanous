import type { ScreenView } from '../graph-runner/capability-providers/computer-use-recipe.js';
import type { DesignFrame, DesignLayerKind } from '../design/design-model.js';
import { redactSecretText } from '../debug/secret-redaction.js';

/** Mask private identifiers before any model or store sees them. */
export function maskText(text: string): string {
  return redactSecretText(text)
    .replace(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/gi, '•••')
    .replace(/(?<!\d)\+?\d[\d ().-]{4,}\d(?!\d)/g, (match) =>
      (match.match(/\d/g)?.length ?? 0) >= 6 ? '•••' : match);
}

/** A window root supplies the origin; without it relative coordinates are unknowable. */
export function frameFromWindow(view: ScreenView, input: { frameId: string; name: string }): { frame: DesignFrame; leftOut: number } {
  const root = view.elements.find((element) => element.layer === 'ax' && element.role.toLowerCase() === 'window');
  if (!root || !Number.isFinite(root.box.x) || !Number.isFinite(root.box.y) || !Number.isFinite(root.box.w) || !Number.isFinite(root.box.h) || root.box.w <= 0 || root.box.h <= 0) throw new Error('Window bounds unavailable');
  const controls = view.elements.filter((element) => element !== root && element.layer === 'ax');
  const layers = controls.slice(0, 400).map((element, index) => {
    const role = element.role.toLowerCase();
    const kind: DesignLayerKind = role === 'button' ? 'button' : role === 'edit' ? 'input' : role === 'text' ? 'text' : 'container';
    const name = maskText(element.name).trim() || (kind === 'input' ? 'Input' : 'Control');
    return {
      id: `${input.frameId}-layer-${index + 1}`, name, kind, tokenRefs: {},
      ...(kind === 'input' || kind === 'button' ? { dataEl: `${input.frameId}-layer-${index + 1}` } : {}),
      ...(kind === 'text' || kind === 'button' ? { text: name } : {}),
      bounds: { x: element.box.x - root.box.x, y: element.box.y - root.box.y, width: element.box.w, height: element.box.h },
    };
  });
  return { frame: { id: input.frameId, title: maskText(input.name), stepId: null, device: 'desktop', width: root.box.w, height: root.box.h, layers }, leftOut: Math.max(0, controls.length - 400) };
}
