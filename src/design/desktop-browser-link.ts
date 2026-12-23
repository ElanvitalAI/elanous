// DESIGN-BROWSER-SPLIT-TOGGLE (ELANOUS-DESIGN.md §3 ED5) — the desktop end of the Design editor ⇄ Elanous browser link.
// The editor (the app page) shows the browser as a cell (cells wire · cell-host.ts places the native view at its rect) and
// speaks this link for the selection: its layer selection outlines the page element in the browser; a pick in the browser
// selects the layer. Wire = src/design/browser-link.ts. One link at a time (one app page).
// It lives here, not in apps/desktop: the canvas scenes of the public tree run it, and the public tree has no apps/desktop.
// Lifecycle: «hello» → on · «bye» · the page reloading · the window closing → off (highlight cleared, selection sink removed).
// Security: only the app page's own console lines reach here (app-window.ts drops lines from frames inside it); a selector is
// validated and handed to CDP as data (BrowserPane.highlightSelector); what goes back to the page is JSON data in an event.
import { designMainScript, parseDesignPageLine, parseDesignPreviewId, type DesignMainToPage } from './browser-link.js';

/** The slice of BrowserPane the link uses. */
export interface DesignLinkPane {
  refreshDesignComputed?(selector: string, property: string, url: string): Promise<string | null>;
  previewDesignStyles?(selector: string | null, properties: Record<string, string>, url?: string): Promise<boolean>;
  highlightSelector(selector: string | null, url?: string): Promise<boolean>;
  /** Is the browser open (side panel or cell) right now? Read at «hello», before the editor opens it into its column. */
  isOpen(): boolean;
  setDesignSelectionSink(sink: ((selected: { readonly selector: string; readonly dataEl: string | null; readonly url: string; readonly matches?: readonly string[] }) => void) | null): void;
}

export interface DesignBrowserLinkDeps {
  readonly pane: () => DesignLinkPane | null;
  /** Run a script in the app page (null = no page to tell). */
  readonly appPage: () => { executeJavaScript(code: string): Promise<unknown> } | null;
  readonly log?: (line: string) => void;
}

export class DesignBrowserLink {
  private on = false;
  constructor(private readonly deps: DesignBrowserLinkDeps) {}

  get active(): boolean { return this.on; }

  /** A console line of the app page. Returns true when it was this link's line (handled · malformed lines included). */
  handleConsole(line: string): boolean {
    if (!line.startsWith('elanous-design-browser ')) return false;
    const msg = parseDesignPageLine(line);
    if (!msg) {
      this.deps.log?.('[desktop] design link: refused a malformed line');
      if (this.on) {
        const previewId = parseDesignPreviewId(line);
        if (previewId !== null) this.tell({ kind: 'previewed', id: previewId, ok: false });
      }
      return true;
    }
    if (msg.kind === 'hello') { this.start(); return true; }
    if (!this.on) return true; // highlight / bye without a link: nothing to do
    if (msg.kind === 'refresh') {
      void Promise.resolve(this.deps.pane()?.refreshDesignComputed?.(msg.selector, msg.property, msg.url))
        .catch(() => null).then(value => { if (this.on) this.tell({ kind: 'refreshed', id: msg.id, value: typeof value === 'string' ? value : null }); });
      return true;
    }
    if (msg.kind === 'preview') {
      void Promise.resolve(this.deps.pane()?.previewDesignStyles?.(msg.selector, msg.properties, msg.url))
        .catch(() => false).then(ok => { if (this.on) this.tell({ kind: 'previewed', id: msg.id, ok: ok === true }); });
      return true;
    }
    if (msg.kind === 'bye') { this.stop(false); return true; }
    void this.deps.pane()?.highlightSelector(msg.selector, msg.url).catch(() => false);
    return true;
  }

  /** The page reloaded / the window closed: no editor is there any more. */
  end(): void { this.stop(true); }

  private start(): void {
    const pane = this.deps.pane();
    if (!pane) return;
    pane.setDesignSelectionSink((selected) => this.tell({ kind: 'selected', ...selected }));
    if (!this.on) this.deps.log?.('[desktop] design link on');
    this.on = true;
    this.tell({ kind: 'ready', browserOpen: pane.isOpen(), stylePreview: !!pane.previewDesignStyles });
  }

  private stop(tellPage: boolean): void {
    if (!this.on) return;
    this.on = false;
    const pane = this.deps.pane();
    pane?.setDesignSelectionSink(null);
    void pane?.previewDesignStyles?.(null, {}).catch(() => false);
    void pane?.highlightSelector(null).catch(() => false);
    if (tellPage) this.tell({ kind: 'gone' });
    this.deps.log?.('[desktop] design link off');
  }

  private tell(message: DesignMainToPage): void {
    try { void Promise.resolve(this.deps.appPage()?.executeJavaScript(designMainScript(message))).catch(() => undefined); }
    catch { /* a page that cannot run scripts misses the news */ }
  }
}
