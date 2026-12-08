// Pure measurements of supplied design fixtures; no browser or A/B decision is involved.
export interface Size { readonly width: number; readonly height: number }
export interface Bounds extends Size { readonly x: number; readonly y: number }

/** WCAG relative luminance contrast ratio for opaque #RRGGBB sRGB colors. */
export function contrastRatio(first: string, second: string): number {
  const luminance = (color: string): number => {
    if (!/^#[\da-f]{6}$/iu.test(color)) throw new Error(`Invalid sRGB color: ${color}`);
    const channel = (offset: number) => {
      const value = parseInt(color.slice(offset, offset + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  };
  const a = luminance(first); const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Number of targets whose width or height is below 44 CSS pixels. */
export function countSmallTargets(targets: readonly Size[]): number {
  return targets.filter(({ width, height }) => width < 44 || height < 44).length;
}

/** Number of rectangles extending beyond the container; touching its edge is not overflow. */
export function countOverflows(container: Bounds, elements: readonly Bounds[]): number {
  return elements.filter(({ x, y, width, height }) => x < container.x || y < container.y ||
    x + width > container.x + container.width || y + height > container.y + container.height).length;
}

/** Number of click actions in the supplied interaction trace. */
export function countClicks(actions: readonly string[]): number {
  return actions.filter((action) => action === 'click').length;
}
