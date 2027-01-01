import type { DocKind } from './doc-kinds.js';

export interface DocSearchHit { readonly path: string; readonly kind: DocKind; readonly text: string; readonly line?: number; readonly at?: string }
