// DESKTOP-BROWSER-ELEMENT-PICK v1 (0.4.5 · 대표 «디자인에서 많이 쓸 것 · PPT/웹 디자인 요소 편집») — what a picked element is
// beyond its selector: the computed styles that matter for design (the list is in graphs/policies/desktop-browser.yaml
// pick.style_properties) and, on a local dev server, the source file that rendered it — so «make this button blue» edits
// the right file. Source lookup, nearest first: explicit data attributes (react-dev-inspector, Sentry's babel plugin,
// data-source …) → React ≤18 fiber `_debugSource` → Vue 3 `__file` → Svelte `__svelte_meta` → React 19 fiber `_debugStack`
// (the JSX call site). Page functions run in the page's own world (framework expandos live there) and only read.

export interface PickStyles { [property: string]: string }

export interface PickSource {
  file: string;
  line?: number;
  column?: number;
  /** Which signal found it: attribute name, react-source, vue-file, svelte-meta, react-stack. */
  via: string;
  /** Line/column may point at transformed code (React 19 stack on a bundler URL). */
  approximate?: boolean;
}

export interface SourceRules {
  readonly devHosts: readonly string[];
  readonly sourceAttributes: readonly string[];
  readonly sourceLineAttributes: readonly string[];
  readonly sourceAncestorDepth: number;
}

/** Function on the picked node: the computed value of each listed property (empty values dropped). */
export const PICK_STYLES_FUNCTION = `function (props) {
  const el = this.nodeType === 1 ? this : this.parentElement;
  if (!el) return {};
  const cs = getComputedStyle(el);
  const out = {};
  for (const p of props) { const v = cs.getPropertyValue(p); if (v !== '' && v !== undefined) out[p] = v.trim(); }
  return out;
}`;

/**
 * DESIGN-BROWSER-ELEMENT-PICK — can the picked node become a Design layer? Facts only (the refusal is decided in
 * TypeScript): inside a frame (not the top document), itself a frame, or not painted (display/visibility/opacity/zero box).
 */
export interface PickGuard {
  inFrame: boolean;
  frameElement: boolean;
  hidden: 'display-none' | 'visibility-hidden' | 'opacity-zero' | 'zero-size' | 'detached' | null;
}

/** Function on the picked node: the PickGuard facts. Reads only. */
export const PICK_GUARD_FUNCTION = `function () {
  const el = this.nodeType === 1 ? this : this.parentElement;
  const out = { inFrame: false, frameElement: false, hidden: null };
  if (!el) { out.hidden = 'detached'; return out; }
  const view = el.ownerDocument && el.ownerDocument.defaultView;
  try { out.inFrame = !!view && view !== view.top; } catch (e) { out.inFrame = true; }
  const tag = el.tagName.toLowerCase();
  out.frameElement = tag === 'iframe' || tag === 'frame' || tag === 'object' || tag === 'embed';
  if (!el.isConnected) { out.hidden = 'detached'; return out; }
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    const cs = getComputedStyle(n);
    if (cs.display === 'none') { out.hidden = 'display-none'; return out; }
    if (n === el && (cs.visibility === 'hidden' || cs.visibility === 'collapse')) { out.hidden = 'visibility-hidden'; return out; }
    if (Number.parseFloat(cs.opacity) === 0) { out.hidden = 'opacity-zero'; return out; }
  }
  const r = el.getBoundingClientRect();
  if (!(r.width > 0) || !(r.height > 0)) out.hidden = 'zero-size';
  return out;
}`;

/** Raw source signals gathered in the page (resolved in TypeScript by resolvePickSource). */
export interface RawSourceSignals {
  attr?: { name: string; value: string; line?: string; column?: string } | null;
  reactSource?: { fileName?: string; lineNumber?: number; columnNumber?: number } | null;
  reactStack?: string | null;
  vueFile?: string | null;
  svelte?: { file?: string; line?: number; column?: number } | null;
}

/** Function on the picked node: source signals from the node and its ancestors (bounded). Reads only. */
export const PICK_SOURCE_FUNCTION = `function (attrs, lineAttrs, depth) {
  let el = this.nodeType === 1 ? this : this.parentElement;
  const out = { attr: null, reactSource: null, reactStack: null, vueFile: null, svelte: null };
  for (let i = 0; el && i <= depth; i++, el = el.parentElement) {
    if (!out.attr) {
      for (const name of attrs) {
        const value = el.getAttribute(name);
        if (value) {
          const pick = (names) => { for (const n of names) { const v = el.getAttribute(n); if (v) return v; } return undefined; };
          out.attr = { name, value, line: pick(lineAttrs.filter((n) => /line/i.test(n))), column: pick(lineAttrs.filter((n) => /col/i.test(n))) };
          break;
        }
      }
    }
    if (!out.reactSource || !out.reactStack) {
      const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      let fiber = key ? el[key] : null;
      for (let j = 0; fiber && j < 20 && (!out.reactSource || !out.reactStack); j++, fiber = fiber.return) {
        if (!out.reactSource && fiber._debugSource && fiber._debugSource.fileName) {
          const s = fiber._debugSource;
          out.reactSource = { fileName: String(s.fileName), lineNumber: Number(s.lineNumber) || undefined, columnNumber: Number(s.columnNumber) || undefined };
        }
        if (!out.reactStack && fiber._debugStack && typeof fiber._debugStack.stack === 'string') out.reactStack = fiber._debugStack.stack.slice(0, 4000);
      }
    }
    if (!out.vueFile) {
      let inst = el.__vueParentComponent;
      for (let j = 0; inst && j < 20 && !out.vueFile; j++, inst = inst.parent) if (inst.type && inst.type.__file) out.vueFile = String(inst.type.__file);
    }
    if (!out.svelte && el.__svelte_meta && el.__svelte_meta.loc) {
      const l = el.__svelte_meta.loc;
      out.svelte = { file: String(l.file), line: Number(l.line) + 1, column: Number(l.column) + 1 };
    }
    if (out.attr && (out.reactSource || out.reactStack) && out.vueFile && out.svelte) break;
  }
  return out;
}`;

/** Is `url` a local dev server (where a source location is worth looking up)? */
export function isDevServerUrl(url: string, rules: Pick<SourceRules, 'devHosts'>): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && rules.devHosts.includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/** «path», «path:line» or «path:line:col» → parts. */
export function splitLocation(value: string): { file: string; line?: number; column?: number } {
  const m = /^(.*?):(\d+)(?::(\d+))?$/.exec(value.trim());
  if (!m || !m[1]) return { file: value.trim() };
  return { file: m[1], line: num(m[2]), ...(m[3] ? { column: num(m[3]) } : {}) };
}

/** A bundler/dev-server URL from a stack frame → a project path. Null = not a source file (bundled chunk, library). */
export function sourcePathFromUrl(url: string): string | null {
  let path = url.trim();
  if (/node_modules|react-dom|react-jsx|jsx-dev-runtime|\/_next\/static\/|\/@vite\/|\/@react-refresh/.test(path)) return null;
  path = path.replace(/^webpack-internal:\/\/\/(\([^)]*\)\/)?/, '').replace(/^webpack:\/\/[^/]*\//, '').replace(/^\.\//, '');
  if (/^https?:\/\//.test(path)) {
    try { path = decodeURIComponent(new URL(path).pathname); } catch { return null; }
    if (path.startsWith('/@fs/')) path = path.slice(4);
    else path = path.replace(/^\//, '');
  }
  path = path.replace(/\?.*$/, '');
  if (!/\.(jsx?|tsx?|mjs|vue|svelte|astro|html|css|scss)$/.test(path)) return null;
  return path;
}

/** React 19 `_debugStack`: the first frame that is project code (the JSX call site). */
export function sourceFromReactStack(stack: string): PickSource | null {
  for (const line of stack.split('\n').slice(1)) {
    const m = /\(?((?:webpack-internal:|webpack:|https?:|file:|\/)\S*?):(\d+):(\d+)\)?\s*$/.exec(line.trim());
    if (!m) continue;
    const file = sourcePathFromUrl(m[1]!);
    if (!file) continue;
    return { file, line: num(m[2]), column: num(m[3]), via: 'react-stack', approximate: !m[1]!.startsWith('webpack') };
  }
  return null;
}

/** The best source location from the page's signals (explicit attributes first). */
export function resolvePickSource(raw: RawSourceSignals | null | undefined): PickSource | null {
  if (!raw) return null;
  if (raw.attr?.value) {
    const loc = splitLocation(raw.attr.value);
    const line = num(raw.attr.line) ?? loc.line;
    const column = num(raw.attr.column) ?? loc.column;
    return { file: loc.file, ...(line ? { line } : {}), ...(column ? { column } : {}), via: raw.attr.name };
  }
  if (raw.reactSource?.fileName) {
    const line = num(raw.reactSource.lineNumber);
    const column = num(raw.reactSource.columnNumber);
    return { file: raw.reactSource.fileName, ...(line ? { line } : {}), ...(column ? { column } : {}), via: 'react-source' };
  }
  if (raw.vueFile) return { file: raw.vueFile, via: 'vue-file' };
  if (raw.svelte?.file) {
    const line = num(raw.svelte.line);
    const column = num(raw.svelte.column);
    return { file: raw.svelte.file, ...(line ? { line } : {}), ...(column ? { column } : {}), via: 'svelte-meta' };
  }
  if (raw.reactStack) return sourceFromReactStack(raw.reactStack);
  return null;
}

/** Attachment lines for styles and source (appended to the pick text). */
export function pickDesignLines(styles: PickStyles | undefined, source: PickSource | null | undefined): string[] {
  const lines: string[] = [];
  if (source) {
    const at = `${source.file}${source.line ? `:${source.line}${source.column ? `:${source.column}` : ''}` : ''}`;
    lines.push(`source: ${at} (via ${source.via}${source.approximate ? ', line approximate' : ''})`);
  }
  const entries = Object.entries(styles ?? {});
  if (entries.length) lines.push(`styles: ${entries.map(([k, v]) => `${k}: ${v}`).join('; ')}`);
  return lines;
}

/** Run before reading HTML, text, or a screenshot of a picked element. */
export const PICK_PASSWORD_FUNCTION = `function () {
  const el = this.nodeType === 1 ? this : this.parentElement;
  if (!el) return true;
  const selector = 'input[type="password"]';
  return el.matches(selector) || !!el.querySelector(selector);
}`;

/** DESIGN-BROWSER-SPLIT-TOGGLE: the picked element's `data-el` id, or its nearest ancestor's (a click on a label inside a button is the button). */
export const PICK_DATA_EL_FUNCTION = `function () {
  const el = this.nodeType === 1 ? this : this.parentElement;
  const hit = el ? el.closest('[data-el]') : null;
  const id = hit ? hit.getAttribute('data-el') : null;
  return typeof id === 'string' && id.length > 0 && id.length <= 200 ? id : null;
}`;

/**
 * Page-side guard for "Ask about selection": true when the selection (or the focused element) touches a password field —
 * the field itself focused, a selection range that intersects one (ancestor selections included), or a same-origin frame's.
 * Runs in the page; the caller treats any error or non-false answer as "refuse".
 */
export const SELECTION_PASSWORD_EXPRESSION = `(() => {
  const pw = 'input[type="password" i], input[autocomplete~="current-password"], input[autocomplete~="new-password"], input[autocomplete~="one-time-code" i]';
  const inShadow = (root, depth) => {
    if (depth > 5) return true;
    if (root.querySelector(pw)) return true;
    for (const e of root.querySelectorAll('*')) if (e.shadowRoot && inShadow(e.shadowRoot, depth + 1)) return true;
    return false;
  };
  const focusPw = (doc) => {
    let a = doc.activeElement;
    for (let i = 0; a && i < 6; i++) {
      if (a.matches(pw)) return true;
      // Child documents are screened separately in their own isolated worlds.
      a = a.shadowRoot ? a.shadowRoot.activeElement : null;
    }
    return false;
  };
  const scan = (doc, depth) => {
    if (focusPw(doc)) return true;
    const sel = doc.defaultView.getSelection();
    for (let i = 0; sel && i < sel.rangeCount; i++) {
      const r = sel.getRangeAt(i);
      const root = r.commonAncestorContainer;
      const scope = root.nodeType === 1 ? root : root.parentElement;
      if (!scope) continue;
      if (scope.matches(pw) || scope.closest(pw)) return true;
      for (const p of scope.querySelectorAll(pw)) { if (r.intersectsNode(p)) return true; }
      for (const e of scope.querySelectorAll('*')) { if (e.shadowRoot && r.intersectsNode(e) && inShadow(e.shadowRoot, 0)) return true; }
    }
    // Never traverse contentDocument: a child has a different, page-controlled realm.
    return false;
  };
  try { return scan(document, 0); } catch { return true; }
})()`;
