/** The size a photographed screen has on the board: a phone as wide as a phone, a window or a page no wider than a large laptop. */
const PHONE = 390, WINDOW = 1440, PHONE_PIXELS = 1400; // not-policy: phones photograph at two or three times their size
export function asScreen({ width, height }: { readonly width: number; readonly height: number }): { readonly width: number; readonly height: number } {
  if (!(width > 0 && height > 0)) return { width: 240, height: 180 };
  const tall = height / width, phone = tall >= 1.6 && tall <= 2.4 && width <= PHONE_PIXELS; // a whole web page is taller than any phone
  const scale = Math.min(1, (phone ? PHONE : WINDOW) / width);
  return { width: Math.round(width * scale), height: Math.max(1, Math.round(height * scale)) };
}
