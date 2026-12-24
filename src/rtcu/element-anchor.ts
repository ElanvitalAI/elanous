import type { ScreenElement, ScreenTarget, ScreenView } from '../graph-runner/capability-providers/computer-use-recipe.js';

export interface ElementAnchor {
  readonly reference: Pick<ScreenTarget, 'layer' | 'role' | 'name'>;
  readonly side: 'left' | 'right' | 'above' | 'below';
}
const label = (text: string) => text.trim().replace(/\s+/g, ' ');
export const sameElementLabel = (a: ScreenTarget, b: ScreenTarget) =>
  a.layer === b.layer && a.role === b.role && label(a.name) === label(b.name);
const identity = (e: ScreenTarget) => ({ layer: e.layer, role: e.role, name: e.name });
const validBox = ({ box: b }: ScreenElement) =>
  [b.x, b.y, b.w, b.h].every(Number.isFinite) && b.w > 0 && b.h > 0;
const onSide = (e: ScreenElement, ref: ScreenElement, side: ElementAnchor['side']) => {
  if (!validBox(e) || !validBox(ref)) return false;
  if (side === 'left') return e.box.x + e.box.w <= ref.box.x;
  if (side === 'right') return e.box.x >= ref.box.x + ref.box.w;
  if (side === 'above') return e.box.y + e.box.h <= ref.box.y;
  return e.box.y >= ref.box.y + ref.box.h;
};

/** Keep semantics strict; a relative landmark only narrows same-role, same-text candidates. */
export function anchoredElements(view: ScreenView, target: ScreenTarget): ScreenElement[] {
  const candidates = view.elements.filter(e => sameElementLabel(e, target));
  if (candidates.some(e => !validBox(e))) return [];
  if (!target.anchor) return candidates;
  const { reference, side } = target.anchor;
  const refs = view.elements.filter(e => sameElementLabel(e, reference));
  return refs.length === 1 ? candidates.filter(e => e !== refs[0] && onSide(e, refs[0]!, side)) : [];
}

/** Capture only a landmark that uniquely separates the selected duplicate now; never save an ordinal or old pixels. */
export function captureElementAnchor(view: ScreenView, selected: ScreenElement): ScreenTarget {
  const target = identity(selected);
  if (anchoredElements(view, target).length === 1) return target;
  const distance = (e: ScreenElement) => Math.hypot(e.box.x - selected.box.x, e.box.y - selected.box.y);
  const refs = view.elements.filter(e => e !== selected && e.layer === selected.layer && label(e.name))
    .sort((a, b) => distance(a) - distance(b));
  for (const ref of refs) {
    for (const side of ['left', 'right', 'above', 'below'] as const) {
      const anchored = { ...target, anchor: { reference: identity(ref), side } };
      if (!parseElementAnchor(anchored.anchor)) continue;
      const found = anchoredElements(view, anchored);
      if (found.length === 1 && found[0] === selected) return anchored;
    }
  }
  return target; // Existing ambiguity/re-plan reporting remains the recovery path.
}

export function parseElementAnchor(value: unknown): ElementAnchor | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const a = value as ElementAnchor;
  const r = a.reference;
  if (!r || !['api', 'dom', 'ax', 'pixel'].includes(r.layer)
    || typeof r.role !== 'string' || !r.role.trim() || /[\r\n]/.test(r.role)
    || typeof r.name !== 'string' || !r.name.trim() || /[\r\n]/.test(r.name)
    || !['left', 'right', 'above', 'below'].includes(a.side)) return undefined;
  return { reference: identity(r), side: a.side };
}
