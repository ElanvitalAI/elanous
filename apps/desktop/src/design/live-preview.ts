import type { DesignLayer } from '../../../../src/design/design-model.js';

export interface StylePatch {
  selector: string;
  properties: Readonly<Record<string, string>>;
}

export type PreviewState = 'original' | 'preview';

type InlineChange = { element: HTMLElement | SVGElement; original: string | null; applied: string | null; properties: Map<string, { value: string; priority: string }> };
type ValidatedPatch = { selector: string; declarations: CSSStyleDeclaration };

/** A removable page-style overlay with reversible inline-important overrides. */
export class LivePreview {
  private overlay: HTMLStyleElement | null = null;
  private patches: ValidatedPatch[] = [];
  private inline: InlineChange[] = [];
  private current: PreviewState = 'original';
  private observer: MutationObserver | null = null;

  constructor(private readonly document: Document) {}

  get state(): PreviewState { return this.current; }

  apply(patches: readonly StylePatch[]): { unmatched: string[] } {
    const style = this.document.createElement('style');
    const rules: string[] = [];
    const validated: ValidatedPatch[] = [];
    const unmatched: string[] = [];
    for (const patch of patches) {
      if (!patch.selector.trim() || /[{}\\]|::|:(?:before|after|first-line|first-letter|hover|focus|focus-within|focus-visible|active|visited|target|checked)\b/iu.test(patch.selector)) throw new Error('Invalid selector');
      try { if (!this.document.querySelector(patch.selector)) unmatched.push(patch.selector); } catch { throw new Error('Invalid selector'); }
      const declarations = this.document.createElement('div').style;
      for (const [property, value] of Object.entries(patch.properties)) {
        if (!/^--[a-zA-Z0-9_-]+$|^[a-zA-Z][a-zA-Z0-9-]*$/u.test(property) ||
            /[{};\\]|(?:url|image|image-set|cross-fade|element|expression|paint)\s*\(|@import|[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
          throw new Error('Unsafe style declaration');
        }
        declarations.setProperty(property, value, 'important');
        if (!declarations.getPropertyValue(property)) throw new Error('Invalid style declaration');
      }
      validated.push({ selector: patch.selector, declarations });
      rules.push(`:is(${patch.selector}):not(${Array.from({ length: 32 }, (_, i) => `#elanous-preview-${i}`).join('')}) { ${declarations.cssText} }`);
    }
    // Refuse the whole batch without changing the document or an existing preview.
    if (unmatched.length) return { unmatched };
    style.textContent = rules.join('\n');
    const parent = this.document.head;
    if (!parent) throw new Error('Document has no head');
    this.showOriginal();
    this.overlay = style;
    this.patches = validated;
    this.showPreview();
    return { unmatched: [] };
  }

  showOriginal(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.overlay?.remove();
    for (const change of this.inline) {
      if (change.element.getAttribute('style') === change.applied) {
        if (change.original === null) change.element.removeAttribute('style');
        else change.element.setAttribute('style', change.original);
      } else {
        const applied = this.document.createElement('div').style;
        applied.cssText = change.applied ?? '';
        for (const [property, original] of change.properties) {
          if (change.element.style.getPropertyValue(property) !== applied.getPropertyValue(property) ||
              change.element.style.getPropertyPriority(property) !== applied.getPropertyPriority(property)) continue;
          if (original.value) change.element.style.setProperty(property, original.value, original.priority);
          else change.element.style.removeProperty(property);
        }
      }
    }
    this.inline = [];
    this.current = 'original';
  }

  showPreview(): void {
    if (!this.overlay || this.current === 'preview') return;
    const parent = this.document.head;
    if (!parent) throw new Error('Document has no head');
    const changes = new Map<Element, InlineChange>();
    for (const patch of this.patches) {
      for (const element of this.document.querySelectorAll(patch.selector)) {
        if (!('style' in element)) continue;
        const target = element as HTMLElement | SVGElement;
        let change = changes.get(element);
        if (!change && !Array.from(target.style).some(name => target.style.getPropertyPriority(name) === 'important')) continue;
        if (!change) {
          change = { element: target, original: target.getAttribute('style'), applied: null, properties: new Map() };
          changes.set(element, change);
        }
        for (const property of Array.from(patch.declarations)) {
          if (!change.properties.has(property)) change.properties.set(property, { value: target.style.getPropertyValue(property), priority: target.style.getPropertyPriority(property) });
          target.style.setProperty(property, patch.declarations.getPropertyValue(property), 'important');
        }
      }
    }
    this.inline = [...changes.values()];
    for (const change of this.inline) change.applied = change.element.getAttribute('style');
    parent.appendChild(this.overlay);
    this.current = 'preview';
    const Observer = this.document.defaultView?.MutationObserver;
    if (Observer) {
      this.observer = new Observer(() => {
        this.showOriginal();
        this.showPreview();
      });
      this.observer.observe(this.document.documentElement, { subtree: true, childList: true, attributes: true });
    }
  }

  revert(): void {
    this.showOriginal();
    this.overlay = null;
    this.patches = [];
  }
}

export type DevWindow = { id: string; url: string; focused?: boolean };
export type DevPreviewTarget = { windowId: string; url: string; projectRef: string };
export type DevWindowPreviewRequest = {
  designLink: { ref: string } | null;
  devServerUrl: string | null;
  windows: readonly DevWindow[];
  patches: readonly StylePatch[];
};
export type DevWindowPreviewResult = {
  status: 'preview' | 'refused'; reason: string; nextAction: string;
  previewTarget: DevPreviewTarget | null; preview: LivePreview | null;
};

function originOf(url: string): string | null {
  try { return new URL(url).origin; } catch { return null; }
}

/** Opens a live preview inside the running dev window served by the linked project's dev server. */
export function openLivePreview(request: DevWindowPreviewRequest, getDocument: (windowId: string) => Document | undefined): DevWindowPreviewResult {
  const refuse = (reason: string, nextAction: string, previewTarget: DevPreviewTarget | null = null): DevWindowPreviewResult =>
    ({ status: 'refused', reason, nextAction, previewTarget, preview: null });
  if (!request.designLink) return refuse('No Design project link', 'Link the project with Elanous Design first');
  if (!request.devServerUrl) return refuse('No dev server address', 'Start the dev server and pass its address');
  let server: URL;
  try { server = new URL(request.devServerUrl); } catch { return refuse('Invalid dev server address', 'Pass the dev server address as a URL'); }
  if (server.protocol !== 'http:' && server.protocol !== 'https:') return refuse('Dev server address must be http or https', 'Pass the http address of the dev server');
  const running = request.windows.filter(window => originOf(window.url) === server.origin);
  const chosen = running.find(window => window.focused) ?? running[0];
  if (!chosen) return refuse('Dev window not running', 'Open the dev window on the dev server address');
  const previewTarget = { windowId: chosen.id, url: chosen.url, projectRef: request.designLink.ref };
  const document = getDocument(chosen.id);
  if (!document) return refuse('Dev window document unavailable', 'Reload the dev window and retry', previewTarget);
  const preview = new LivePreview(document);
  const result = preview.apply(request.patches);
  if (result.unmatched.length) return refuse(`Unmatched selectors: ${result.unmatched.join(', ')}`, 'Check the selectors and retry', previewTarget);
  return { status: 'preview', reason: 'Previewing in the running dev window', nextAction: 'Toggle original or revert when done', previewTarget, preview };
}

export const DESIGN_BROWSER_LAYOUTS = ['canvas', 'split', 'browser'] as const;
export type DesignBrowserLayout = typeof DESIGN_BROWSER_LAYOUTS[number];

type LayoutStorage = Pick<Storage, 'getItem' | 'setItem'>;
const layoutKey = (projectId: string) => `elanous:design-browser-layout:${projectId}`;

export function readDesignBrowserLayout(storage: LayoutStorage, projectId: string): DesignBrowserLayout {
  try {
    const value = storage.getItem(layoutKey(projectId));
    if (value === 'split' || value === 'browser') return value;
  } catch { /* Storage can be disabled. The current session still has a layout. */ }
  return 'canvas';
}

export function writeDesignBrowserLayout(storage: LayoutStorage, projectId: string, layout: DesignBrowserLayout): void {
  try { storage.setItem(layoutKey(projectId), layout); }
  catch { /* Keep the current session's layout if storage is unavailable. */ }
}

export interface DesignBrowserTarget {
  readonly selector: string;
  readonly url?: string;
}

export function designBrowserTarget(layer: DesignLayer | null): DesignBrowserTarget | null {
  if (!layer) return null;
  if (layer.pickedFrom) return layer.pickedFrom;
  if (layer.dataEl) return { selector: `[data-el=${JSON.stringify(layer.dataEl)}]` };
  return layer.source ? { selector: layer.source.selector } : null;
}

export interface DesignBrowserPick {
  readonly url: string;
  readonly selector: string;
  readonly matches?: readonly string[];
}

export function designBrowserTargets(layers: readonly DesignLayer[]): { id: string; target: DesignBrowserTarget }[] {
  const targets: { id: string; target: DesignBrowserTarget }[] = [];
  const visit = (items: readonly DesignLayer[]) => {
    for (const layer of items) {
      const target = designBrowserTarget(layer);
      if (target) targets.push({ id: layer.id, target });
      if (layer.children) visit(layer.children);
    }
  };
  visit(layers);
  return targets;
}

export function designLayerForBrowserPick(layers: readonly DesignLayer[], pick: DesignBrowserPick): string | null {
  const matches = designBrowserTargets(layers).filter(({ target }) =>
    (target.url === undefined || target.url === pick.url) &&
    (pick.matches ? pick.matches.includes(target.selector) : target.selector === pick.selector));
  return matches.length === 1 ? matches[0]!.id : null;
}
