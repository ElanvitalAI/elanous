// Handwriting is data, not a prompt. Only validated coordinates become SVG geometry.
export type InkPoint = readonly [number, number];
export type InkStrokes = readonly (readonly InkPoint[])[];
export const INK_POINT_LIMIT = 4_000; // not-policy: maximum points in one ink message
export const INK_INVALID = 'Keep all strokes inside the sheet and use at most 4,000 points.';

/** Reject the entire sheet, rather than accepting a truncated or malformed drawing. */
export function validInk(value: unknown): value is InkStrokes {
  if (!Array.isArray(value)) return false;
  let count = 0;
  for (const stroke of value) {
    if (!Array.isArray(stroke) || !stroke.length) return false;
    count += stroke.length;
    if (count > INK_POINT_LIMIT) return false;
    for (const point of stroke) {
      if (!Array.isArray(point) || point.length !== 2 || point.some((v: unknown) => typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1)) return false;
    }
  }
  return true;
}

/** A scalable, self-contained image made exclusively from numeric path commands. */
export function inkSvg(value: unknown): string | undefined {
  if (!validInk(value) || value.length === 0) return undefined;
  const paths = value.map((stroke) => {
    const [first, ...rest] = stroke;
    const commands = [`M ${first![0]} ${first![1]}`, ...rest.map(([x, y]) => `L ${x} ${y}`)];
    // A zero-length round-capped line makes a single touch visible.
    if (!rest.length) commands.push(`L ${first![0]} ${first![1]}`);
    return `<path d="${commands.join(' ')}"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><g fill="none" stroke="black" stroke-width="0.005" stroke-linecap="round" stroke-linejoin="round">${paths}</g></svg>`;
}
