// DESIGN-PICTURES-MANY — where pictures that come in together stand on a frame: one keeps its size as far as it fits, several stand in rows beside
// each other, each whole. The page and `eln design put` use the same places.
export interface Size { readonly width: number; readonly height: number }
export interface Spot { readonly x: number; readonly y: number; readonly w: number; readonly h: number }

const EDGE = 24, GAP = 16; // not-policy: the free edge of the frame and the space between two pictures

export function picturePlaces(frame: Size, pictures: readonly Size[], middle?: { readonly x: number; readonly y: number }): readonly Spot[] {
  if (pictures.length === 0) return [];
  const free = { w: Math.max(40, frame.width - EDGE * 2), h: Math.max(40, frame.height - EDGE * 2) };
  const across = Math.min(pictures.length, Math.max(1, Math.round(Math.sqrt(pictures.length * free.w / free.h)))), rows = Math.ceil(pictures.length / across);
  const cell = { w: Math.max(1, (free.w - GAP * (across - 1)) / across), h: Math.max(1, (free.h - GAP * (rows - 1)) / rows) };
  return pictures.map((p, i) => {
    const width = p.width > 0 ? p.width : 240, height = p.height > 0 ? p.height : 180, scale = Math.min(1, cell.w / width, cell.h / height);
    const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
    if (pictures.length === 1 && middle) { // let go over a place: there, but whole on the frame
      const inside = (at: number, size: number, whole: number): number => Math.round(Math.max(0, Math.min(whole - size, at - size / 2)));
      return { x: inside(middle.x, w, frame.width), y: inside(middle.y, h, frame.height), w, h };
    }
    return { x: Math.round(EDGE + (i % across) * (cell.w + GAP)), y: Math.round(EDGE + Math.floor(i / across) * (cell.h + GAP)), w, h };
  });
}
