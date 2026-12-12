// ELS-RIGHT-SIDETAB — the right slot's view registry. A new view = ONE provider file (a RightViewDef's `create`) + ONE row
// here. Order = the ctrl+b E cycle order; the first row is the default unless config `els.rightView` names another id.

import type { RightViewDef } from '../right-panel.js';
import { createFileExplorerView } from './file-explorer.js';
import { createObsidianView } from './obsidian.js';
import { createShellView } from './shell.js';
import { createSimView } from './sim.js';

export const RIGHT_VIEWS: readonly RightViewDef[] = [
  { id: 'shell', title: 'Shell', create: createShellView },
  { id: 'files', title: 'Files', create: createFileExplorerView },
  { id: 'obsidian', title: 'Obsidian', create: createObsidianView },   // fixed vault: no cwdChange
  { id: 'sim', title: 'Sim', create: createSimView },                  // ELAN-SIM-ELS-SURFACE: YAML screen elan-sim@1 · test universe
];

/** config `els.rightView` → a registered id (anything else = the default, the first row). */
export function rightViewOf(raw: unknown, defs: readonly RightViewDef[] = RIGHT_VIEWS): string | undefined {
  return typeof raw === 'string' && defs.some((def) => def.id === raw) ? raw : defs[0]?.id;
}
