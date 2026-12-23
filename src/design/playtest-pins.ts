import type { DesignBoard, DesignLayer } from './design-model.js';

export interface PlaytestPin { frameId: string; layerId: string | null; rule: 'dead-button' | 'small-target' | 'cut-text'; step: string; say: string; at: string }
export interface SeenBox { dataEl: string | null; tag: string; w: number; h: number; textW: number; textH: number }

export function pinsFor(board: DesignBoard, frameId: string, boxes: readonly SeenBox[], moved: { stepId: string; to: string | null }[], at: string): PlaytestPin[] {
  const frame = board.frames.find((f) => f.id === frameId);
  if (!frame) throw new Error(`Unknown frame: ${frameId}`);
  const layers: DesignLayer[] = [];
  const visit = (items: readonly DesignLayer[]) => { for (const item of items) { layers.push(item); visit(item.children ?? []); } };
  visit(frame.layers);
  const layerId = (dataEl: string | null): string | null => {
    if (!dataEl) return null;
    const matches = layers.filter((layer) => layer.dataEl === dataEl);
    return matches.length === 1 ? matches[0]!.id : null;
  };
  const pins: PlaytestPin[] = [];
  const add = (rule: PlaytestPin['rule'], id: string | null, step: string, say: string) => {
    pins.push({ frameId, layerId: id, rule, step, say, at });
  };
  const step = board.steps.find((s) => s.frameId === frameId)?.id ?? frameId;
  for (const box of boxes) {
    if (frame.device === 'mobile' && ['button', 'a', 'input', 'select', 'textarea'].includes(box.tag.toLowerCase()) && (box.w < 44 || box.h < 44))
      add('small-target', layerId(box.dataEl), step, 'Target is smaller than 44 pixels.');
    if (box.textW > box.w || box.textH > box.h)
      add('cut-text', layerId(box.dataEl), step, 'Text is cut off.');
  }
  for (const move of moved) {
    const current = board.steps.find((s) => s.id === move.stepId && s.frameId === frameId);
    if (!current) continue;
    const expected = current.nextStepIds.map((id) => board.steps.find((s) => s.id === id)?.frameId).filter((id): id is string => !!id);
    if (expected.length && !expected.includes(move.to ?? '')) {
      const buttons = boxes.filter((box) => box.tag.toLowerCase() === 'button' || box.tag.toLowerCase() === 'a');
      add('dead-button', buttons.length === 1 ? layerId(buttons[0]!.dataEl) : null, current.id, 'Button did not open the next screen.');
    }
  }
  return pins;
}

export function mergePins(old: readonly PlaytestPin[], now: readonly PlaytestPin[], frameId: string): PlaytestPin[] {
  return [...old.filter((pin) => pin.frameId !== frameId), ...now.filter((pin) => pin.frameId === frameId)];
}
