/** DRAW-TOGETHER — what the chat keeps of a wish for a drawing. Pure: the page reads it too. */
export interface SketchWish { readonly wish: string }

/** The tool result, however the brain's transport wrapped it (object, JSON text, MCP content list). */
export function sketchFromOutput(toolName: string, raw: unknown, depth = 0): SketchWish | null {
  if (!/(^|[._])draw_sketch$/.test(toolName) || depth > 5 || raw == null) return null;
  if (typeof raw === 'string') { try { return sketchFromOutput(toolName, JSON.parse(raw), depth + 1); } catch { return null; } }
  if (typeof raw !== 'object') return null;
  const wish = Array.isArray(raw) ? undefined : (raw as { sketch?: { wish?: unknown } }).sketch?.wish;
  if (typeof wish === 'string' && wish.trim()) return { wish };
  for (const item of Object.values(raw)) { const found = sketchFromOutput(toolName, item, depth + 1); if (found) return found; }
  return null;
}
