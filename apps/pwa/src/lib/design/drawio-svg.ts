import type { DrawCell, DrawPage } from './drawio-read';
const known = new Set(['rectangle', 'rect', 'ellipse', 'rhombus', 'cylinder', 'swimlane', 'text', 'image']);
export function shapeOf(cell: DrawCell): string { return cell.style.shape || (cell.style.ellipse ? 'ellipse' : cell.style.rhombus ? 'rhombus' : cell.style.swimlane ? 'swimlane' : cell.style.text ? 'text' : 'rectangle'); }
export function unknownShapes(page: DrawPage): number { return page.cells.filter(c => c.vertex && !known.has(shapeOf(c))).length; }
export function position(cell: DrawCell, cells: DrawCell[]): { x: number; y: number } {
  let x = cell.x, y = cell.y, parent = cell.parent; const seen = new Set([cell.id]);
  while (parent && !seen.has(parent)) { seen.add(parent); const p = cells.find(c => c.id === parent); if (!p) break; x += p.x; y += p.y; parent = p.parent; }
  return { x, y };
}
export function center(cell: DrawCell, cells: DrawCell[]): { x: number; y: number } { const p = position(cell, cells); return { x: p.x + cell.width / 2, y: p.y + cell.height / 2 }; }
export function safeColor(value: string | undefined, fallback: string): string { return value && /^(#[0-9a-f]{3,8}|[a-z]{1,20})$/iu.test(value) ? value : fallback; }
export function knownShape(cell: DrawCell): boolean { return known.has(shapeOf(cell)); }
