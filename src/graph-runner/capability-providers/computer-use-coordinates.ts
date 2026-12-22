import type { ScreenFrame } from '../../../apps/desktop/src/computer-use-ledger.js';
import type { NativeInputCommand } from './computer-use-host-native.js';

const pointer = new Set(['click', 'double_click', 'right_click', 'mouse_move', 'move', 'drag', 'scroll']);
const numeric = /^-?\d+(?:\.\d+)?$/;

/** Translate screenshot pixels once, before native admission/injection. AX references stay native. */
export function nativeFrameCommand(input: NativeInputCommand, frame?: ScreenFrame): NativeInputCommand | string {
  if (!frame?.inputGeometry) return input;
  const { scale, origin } = frame.inputGeometry;
  if (!Number.isFinite(scale) || scale <= 0 || !Array.isArray(origin) || origin.length !== 2
    || !origin.every(Number.isFinite) || !Number.isFinite(frame.width) || frame.width <= 0
    || !Number.isFinite(frame.height) || frame.height <= 0) return 'invalid capture geometry';
  const point = (x: number, y: number): [number, number] | null => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= frame.width || y >= frame.height) return null;
    const mapped: [number, number] = [origin[0] + x / scale, origin[1] + y / scale];
    return mapped.every(Number.isFinite) ? mapped : null;
  };
  let target = input.target;
  if (target) {
    const mapped = point(target.x, target.y);
    if (!mapped) return 'point outside captured frame';
    target = { ...target, x: mapped[0], y: mapped[1] };
  }
  const words = input.line.trim().split(/\s+/);
  const positions = words.slice(1).flatMap((word, i) => numeric.test(word) ? [i + 1] : []);
  let line = input.line;
  if (pointer.has(input.verb) || (input.verb === 'press' && positions.length >= 2)) {
    // With an explicit target or AX reference, drag numbers are the destination; scroll numbers are deltas.
    const anchored = !!(input.target || input.element);
    const pairs = input.verb === 'drag' ? (anchored ? 1 : 2)
      : input.verb === 'scroll' && anchored ? 0 : positions.length || !anchored ? 1 : 0;
    if (positions.length < pairs * 2) return 'missing frame coordinates';
    for (let i = 0; i < pairs * 2; i += 2) {
      const xi = positions[i]!, yi = positions[i + 1]!;
      const mapped = point(Number(words[xi]), Number(words[yi]));
      if (!mapped) return 'point outside captured frame';
      words[xi] = String(mapped[0]); words[yi] = String(mapped[1]);
    }
    line = words.join(' ');
  }
  return { ...input, line, ...(target && { target }) };
}
