import policy from '../../graphs/policies/computer-use.yaml';

const printDialogRows: readonly { platform: 'macos' | 'windows'; title: string; button: string }[] = policy.print_dialog;

export interface PrintRect { x: number; y: number; width: number; height: number }
export interface PrintButton { name: string; enabled: boolean; rect: PrintRect }
export interface PrintWindow { platform: 'macos' | 'windows'; title: string; rect: PrintRect; buttons: readonly PrintButton[] }

// Windows accessibility names may expose mnemonic markers, not extra words.
const label = (s: string) => s.replace(/&(?=\S)/g, '').replace(/\s*\([A-Za-z]\)\s*$/, '').trim();
const valid = (r: PrintRect | undefined | null) => !!r && [r.x, r.y, r.width, r.height, r.x + r.width, r.y + r.height].every(Number.isSafeInteger) && r.width > 0 && r.height > 0;

/** Return only a unique, enabled, wholly visible matching button. Never guess a point. */
export function printButton(window: PrintWindow): PrintButton | null {
  if (!window || !valid(window.rect) || !Array.isArray(window.buttons) ||
      window.buttons.some(b => !b || typeof b.name !== 'string' || typeof b.enabled !== 'boolean' || !valid(b.rect))) return null;
  const rows = printDialogRows.filter(row => row.platform === window.platform && row.title === window.title);
  const matches = window.buttons.filter(b => rows.some(row => (window.platform === 'windows' ? label(b.name) : b.name) === row.button));
  if (matches.length !== 1) return null;
  const button = matches[0]!;
  const a = window.rect, b = button.rect;
  if (button.enabled !== true || !valid(b) || b.x < a.x || b.y < a.y || b.x + b.width > a.x + a.width || b.y + b.height > a.y + a.height) return null;
  return button;
}

interface AccessibleElement { role: string; title?: string; enabled?: boolean; active?: boolean; node?: number; parent?: number; x: number; y: number; w: number; h: number }
/** An incomplete or ambiguous accessibility walk is not a measurement. */
export async function readPrintDialog(helper: { platform: string; elements(limit: number, options?: { requireComplete: boolean }): Promise<readonly AccessibleElement[] | { error: string }> }, title?: string): Promise<{ button: PrintButton; window: PrintRect; title: string } | { error: string }> {
  if (helper.platform !== 'macos' && helper.platform !== 'windows') return { error: 'Cannot read this window.' };
  let elements: readonly AccessibleElement[] | { error: string };
  try { elements = await helper.elements(policy.print_element_limit, { requireComplete: true }); } catch { return { error: 'Cannot read this window.' }; }
  if (!Array.isArray(elements)) return { error: 'Cannot read this window.' };
  const rows = elements as readonly AccessibleElement[];
  const roots = rows.filter(e => e && (helper.platform === 'macos' ? (e.role === 'AXWindow' || e.role === 'AXSheet') && e.active === true : e.role === 'window') &&
    typeof e.title === 'string' && (title === undefined || e.title === title) &&
    printDialogRows.some(row => row.platform === helper.platform && row.title === e.title));
  if (roots.length !== 1) return { error: 'Cannot identify one print window.' };
  const root = roots[0]!;
  const rect = { x: root.x, y: root.y, width: root.w, height: root.h };
  if (!valid(rect)) return { error: 'Cannot measure this window.' };
  if (!rows.every(e => e && Number.isSafeInteger(e.node) && e.node! >= 0 && (e.parent === undefined || (Number.isSafeInteger(e.parent) && e.parent >= 0)))) return { error: 'Cannot read this window.' };
  const byNode = new Map(rows.map(e => [e.node!, e]));
  if (byNode.size !== rows.length) return { error: 'Cannot read this window.' };
  const belongs = (element: AccessibleElement) => {
    const visited = new Set<number>();
    let node: AccessibleElement | undefined = element;
    while (node && node.node !== root.node) {
      if (visited.has(node.node!) || node.parent === undefined) return false;
      visited.add(node.node!);
      node = byNode.get(node.parent);
    }
    return node === root;
  };
  const buttonRows = rows.filter(e => (helper.platform === 'macos' ? e.role === 'AXButton' : e.role === 'button') && belongs(e));
  // A malformed row cannot safely be classified as outside the dialog: it might be a second print button.
  if (buttonRows.some(e => !valid({ x: e.x, y: e.y, width: e.w, height: e.h }))) return { error: 'Cannot measure this window.' };
  const buttons = buttonRows.filter(e => e.x >= rect.x && e.y >= rect.y && e.x + e.w <= rect.x + rect.width && e.y + e.h <= rect.y + rect.height)
    .map(e => ({ name: e.title as string, enabled: e.enabled as boolean, rect: { x: e.x, y: e.y, width: e.w, height: e.h } }));
  const button = printButton({ platform: helper.platform, title: root.title!, rect, buttons });
  return button ? { button, window: rect, title: root.title! } : { error: 'Cannot identify one enabled print button.' };
}
