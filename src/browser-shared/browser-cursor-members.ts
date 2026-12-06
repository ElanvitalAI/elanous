// ELANOUS-BROWSER-AGENT-CURSOR · per-Elan colour. Policy = graphs/policies/desktop-browser.yaml spaces.cursor
// (member_colors = fixed colours · member_palette = the rest, first come first served · color = no member named).
// One assignment per process (the desktop app and the companion hub each draw their own pages), so two Elans that drive at
// the same time get different colours until the palette runs out; after that a stable hash picks one.
import desktopPolicy from '../../graphs/policies/desktop-browser.yaml';

interface CursorColorPolicy { color: string; member_colors: Record<string, string>; member_palette: string[] }

export function memberColorBook(policy: CursorColorPolicy = desktopPolicy.spaces.cursor) {
  const fixed = new Map(Object.entries(policy.member_colors ?? {}));
  const palette = (policy.member_palette ?? []).filter((c) => c !== policy.color && ![...fixed.values()].includes(c));
  const assigned = new Map<string, string>();
  return (member?: string): string => {
    const id = member?.trim();
    if (!id) return policy.color;
    const pinned = fixed.get(id) ?? assigned.get(id);
    if (pinned) return pinned;
    if (palette.length === 0) return policy.color;
    const used = new Set(assigned.values());
    let color = palette.find((c) => !used.has(c));
    if (!color) {
      let h = 0;
      for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      color = palette[h % palette.length]!;
    }
    assigned.set(id, color);
    return color;
  };
}

const book = memberColorBook();
/** The marker colour for this Elan or member in this app run. */
export function cursorColorFor(member?: string): string { return book(member); }
