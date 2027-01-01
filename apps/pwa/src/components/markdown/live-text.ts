// The finished look of the text itself while it is edited: headings, bold, lists, links. The signs of a line show only where the cursor
// stands. Nothing here changes the document; while a letter is being composed (Korean, Japanese) the drawn text is left alone.
import { syntaxTree } from '@codemirror/language';
import type { EditorState, Extension, Range } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, keymap, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view';
import type { MarkdownPorts } from './MarkdownView';
import { blocksOf } from './live-blocks';
import { firstWord } from './markdown-rules';

export interface LiveOptions { readonly ports: () => MarkdownPorts; readonly words: (text: string) => string }

const hide = Decoration.replace({});
const mark = (cls: string, attributes?: Record<string, string>) => Decoration.mark({ class: cls, ...(attributes ? { attributes } : {}) });
const line = (cls: string, style?: string) => Decoration.line({ class: cls, ...(style ? { attributes: { style } } : {}) });
const PICTURE = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif)$/iu;
const DRAWING = /\.excalidraw$/iu;
const STEP = 22;

class Sign extends WidgetType {
  constructor(readonly text: string) { super(); }
  eq(other: Sign) { return other.text === this.text; }
  toDOM() { const el = document.createElement('span'); el.className = 'md-sign'; el.textContent = this.text; return el; }
}
class Check extends WidgetType {
  constructor(readonly on: boolean, readonly label: string) { super(); }
  eq(other: Check) { return other.on === this.on; }
  toDOM(view: EditorView) {
    const box = document.createElement('input');
    box.type = 'checkbox'; box.checked = this.on; box.className = 'md-check'; box.setAttribute('aria-label', this.label);
    box.disabled = view.state.readOnly;
    // Pressed without moving the cursor into the line.
    box.addEventListener('mousedown', (event) => event.preventDefault());
    box.addEventListener('click', (event) => {
      event.preventDefault();
      const at = view.posAtDOM(box), said = view.state.sliceDoc(at, at + 3);
      if (/^\[[ xX]\]$/u.test(said)) view.dispatch({ changes: { from: at + 1, to: at + 2, insert: said[1] === ' ' ? 'x' : ' ' }, userEvent: 'input.check' });
    });
    return box;
  }
  ignoreEvent() { return true; }
}
class Picture extends WidgetType {
  constructor(readonly src: string, readonly alt: string, readonly options: LiveOptions) { super(); }
  eq(other: Picture) { return other.src === this.src && other.alt === this.alt; }
  toDOM(view: EditorView) {
    const box = document.createElement('span');
    box.className = 'md-picture'; box.textContent = this.alt || this.src;
    const show = (url: string | undefined) => {
      if (!url) return;
      const picture = document.createElement('img');
      picture.alt = this.alt; picture.onload = () => { box.replaceChildren(picture); box.classList.add('is-there'); view.requestMeasure(); };
      picture.src = url;
    };
    const given = this.options.ports().imageSrc?.(this.src) ?? this.src;
    if (typeof given === 'string') show(given); else given.then(show).catch(() => undefined);
    return box;
  }
  ignoreEvent() { return false; }
}

/** The lines where the person works: their signs are shown. None while the editor is not in use. */
function linesInUse(state: EditorState, focused: boolean): Set<number> {
  const out = new Set<number>();
  if (!focused || state.readOnly) return out;
  for (const range of state.selection.ranges) {
    const last = state.doc.lineAt(range.to).number;
    for (let n = state.doc.lineAt(range.from).number; n <= last; n++) out.add(n);
  }
  return out;
}

function draw(view: EditorView, options: LiveOptions): DecorationSet {
  const { state } = view, { doc } = state, out: Range<Decoration>[] = [], used = linesInUse(state, view.hasFocus);
  const inUse = (at: number) => used.has(doc.lineAt(at).number);
  const blocks = blocksOf(state).filter((one) => one.shown || one.kind === 'code' || one.kind === 'mermaid' || one.kind === 'front');
  for (const { from, to } of view.visibleRanges) {
    const plain: { from: number; to: number }[] = []; // code and signs: no [[links]] are looked for there
    const inside = (at: number) => blocks.find((one) => one.from <= at && at <= one.to);
    syntaxTree(state).iterate({ from, to, enter: (node) => {
      const block = inside(node.from);
      if (block && node.name !== 'Document' && block.from <= node.from && node.to <= block.to) return false;
      const name = node.name, active = () => inUse(node.from);
      const heading = /^(?:ATX|Setext)Heading(\d)$/u.exec(name);
      if (heading) { out.push(line(`md-h${heading[1]}`).range(doc.lineAt(node.from).from)); return; }
      if (name === 'HeaderMark') {
        if (active()) { out.push(mark('md-dim').range(node.from, node.to)); return; }
        const end = doc.lineAt(node.from), opens = node.from === end.from + (/^ */u.exec(end.text)?.[0].length ?? 0);
        if (node.node.parent?.name.startsWith('Setext')) out.push(mark('md-dim').range(node.from, node.to));
        else out.push(hide.range(opens ? node.from : Math.max(end.from, node.from - 1), opens ? Math.min(end.to, node.to + 1) : node.to));
        return;
      }
      if (name === 'StrongEmphasis') out.push(mark('md-strong').range(node.from, node.to));
      else if (name === 'Emphasis') out.push(mark('md-em').range(node.from, node.to));
      else if (name === 'Strikethrough') out.push(mark('md-del').range(node.from, node.to));
      else if (name === 'InlineCode') { out.push(mark('md-code').range(node.from, node.to)); plain.push({ from: node.from, to: node.to }); }
      else if (name === 'EmphasisMark' || name === 'StrikethroughMark' || (name === 'CodeMark' && node.node.parent?.name === 'InlineCode')) out.push((active() ? mark('md-dim') : hide).range(node.from, node.to));
      else if (name === 'Escape') { if (!active()) out.push(hide.range(node.from, node.from + 1)); }
      else if (name === 'QuoteMark') out.push((active() ? mark('md-dim') : hide).range(node.from, active() ? node.to : Math.min(doc.lineAt(node.from).to, node.to + (state.sliceDoc(node.to, node.to + 1) === ' ' ? 1 : 0))));
      else if (name === 'Blockquote') { for (let n = doc.lineAt(Math.max(from, node.from)).number; n <= doc.lineAt(Math.min(to, node.to)).number; n++) out.push(line('md-quote').range(doc.line(n).from)); }
      else if (name === 'HorizontalRule') { const own = doc.lineAt(node.from); if (!active()) { out.push(line('md-rule').range(own.from), hide.range(node.from, node.to)); } else out.push(mark('md-dim').range(node.from, node.to)); return false; }
      else if (name === 'HTMLTag' || name === 'HTMLBlock' || name === 'Comment' || name === 'CommentBlock') { if (node.to > node.from) out.push(mark('md-dim').range(node.from, node.to)); }
      else if (name === 'CodeBlock') { plain.push({ from: node.from, to: node.to }); for (let n = doc.lineAt(Math.max(from, node.from)).number; n <= doc.lineAt(Math.min(to, node.to)).number; n++) out.push(line('md-block').range(doc.line(n).from)); return false; }
      else if (name === 'ListItem') {
        let depth = 0;
        for (let up = node.node.parent; up; up = up.parent) if (up.name === 'BulletList' || up.name === 'OrderedList') depth++;
        const first = doc.lineAt(node.from), sign = node.node.getChild('ListMark');
        if (!sign) return;
        const start = Math.min(first.to, sign.to + (/^[ \t]/u.test(state.sliceDoc(sign.to, sign.to + 1)) ? 1 : 0));
        // Raw only while the cursor stands in the sign itself: typing behind it never makes the line jump.
        const raw = view.hasFocus && !state.readOnly && state.selection.ranges.some((one) => one.from >= first.from && one.from < start);
        out.push(line('md-item', `padding-left:${depth * STEP}px;text-indent:-${STEP}px`).range(first.from));
        if (raw) return;
        const task = node.node.getChild('Task')?.getChild('TaskMarker'), text = state.sliceDoc(sign.from, sign.to);
        const quiet = first.text.slice(0, sign.from - first.from).trim() === '' ? first.from : sign.from;
        out.push(Decoration.replace({ widget: new Sign(task ? '' : node.node.parent?.name === 'OrderedList' ? text : depth % 2 ? '•' : '◦') }).range(quiet, task ? task.from : start));
        if (task) {
          const on = /x/iu.test(state.sliceDoc(task.from, task.to));
          out.push(Decoration.replace({ widget: new Check(on, options.words('Done')) }).range(task.from, state.sliceDoc(task.to, task.to + 1) === ' ' ? task.to + 1 : task.to));
          if (on && first.to > task.to) out.push(mark('md-done').range(Math.min(first.to, task.to + 1), first.to));
        }
      }
      else if (name === 'Image') {
        const all = state.sliceDoc(node.from, node.to), said = /^!\[([^\]]*)\]\(\s*(?:<([^>]*)>|([^\s)]*))/u.exec(all);
        if (said && !active()) { out.push(Decoration.replace({ widget: new Picture(said[2] ?? said[3] ?? '', said[1]!, options) }).range(node.from, node.to)); }
        if (said) plain.push({ from: node.from, to: node.to }); // «![[x]]» is one of ours, below
        return false;
      }
      else if (name === 'Link') {
        const address = node.node.getChild('URL'), signs = node.node.getChildren('LinkMark');
        if (!address || signs.length < 2) return;
        const href = state.sliceDoc(address.from, address.to).replace(/^<|>$/gu, '');
        if (signs[0]!.to < signs[1]!.from) out.push(mark('md-link', { 'data-md-href': href, title: href }).range(signs[0]!.to, signs[1]!.from));
        if (!active()) out.push(hide.range(signs[0]!.from, signs[0]!.to), hide.range(signs[1]!.from, node.to));
        else out.push(mark('md-dim').range(signs[1]!.from, node.to));
        plain.push({ from: address.from, to: address.to });
      }
      else if ((name === 'URL' || name === 'Autolink') && node.node.parent?.name !== 'Link' && node.node.parent?.name !== 'Image') {
        const href = state.sliceDoc(node.from, node.to).replace(/^<|>$/gu, '');
        out.push(mark('md-link', { 'data-md-href': /^[^:/@]+@/u.test(href) ? `mailto:${href}` : /^www\./iu.test(href) ? `https://${href}` : href }).range(node.from, node.to));
        return false;
      }
    } });
    // What the parser does not know: [[links]], ![[pictures]], footnotes, and bold before a Korean particle.
    for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) {
      const own = doc.line(n), block = inside(own.from);
      if (block) {
        if (!block.shown) { out.push(line(block.kind === 'front' ? 'md-front' : 'md-block').range(own.from)); if (own.from === block.from || own.to === block.to) {
            out.push(line('md-fence').range(own.from));
            // The signs around a block show while somebody works in it.
            const signs = /^\s*(?:`{3,}|~{3,}|---)/u.exec(own.text)?.[0].length ?? 0, working = view.hasFocus && !state.readOnly && state.selection.ranges.some((one) => one.from <= block.to && one.to >= block.from);
            if (signs && !working) out.push(hide.range(own.from, own.from + signs));
          } }
        continue;
      }
      const free = (at: number) => !plain.some((one) => one.from <= at && at < one.to), raw = used.has(n);
      for (const found of own.text.matchAll(/(!?)\[\[([^\]\n|]+)(?:\|([^\]\n]*))?\]\]/gu)) {
        const at = own.from + found.index, end = at + found[0].length, target = found[2]!.trim();
        if (!free(at)) continue;
        if (found[1] && (PICTURE.test(target) || (options.ports().drawings && DRAWING.test(target)))) { if (!raw) out.push(Decoration.replace({ widget: new Picture(target, /^\d+(?:x\d+)?$/u.test(found[3] ?? '') ? target : found[3] || target, options) }).range(at, end)); continue; }
        const text = at + found[1]!.length + 2 + (found[3] !== undefined ? found[2]!.length + 1 : 0);
        if (text < end - 2) out.push(mark('md-link md-note', { 'data-md-note': target }).range(text, end - 2));
        if (!raw) out.push(hide.range(at, text), hide.range(end - 2, end)); else out.push(mark('md-dim').range(at, text), mark('md-dim').range(end - 2, end));
      }
      for (const found of own.text.matchAll(/\[\^([^\]\s]+)\](:?)/gu)) if (free(own.from + found.index)) out.push(mark(found[2] ? 'md-dim' : 'md-foot', { 'data-md-foot': found[1]! }).range(own.from + found.index, own.from + found.index + found[0].length));
      for (const found of own.text.matchAll(/\*\*(?=[^\s*])([^*\n]*?[^\s*])\*\*/gu)) {
        const at = own.from + found.index, end = at + found[0].length;
        if (!free(at)) continue;
        let known = false;
        for (let up = syntaxTree(state).resolveInner(at + 2, 1); up; up = up.parent!) { if (up.name === 'StrongEmphasis') known = true; if (!up.parent) break; }
        if (known) continue;
        out.push(mark('md-strong').range(at, end), (raw ? mark('md-dim') : hide).range(at, at + 2), (raw ? mark('md-dim') : hide).range(end - 2, end));
      }
    }
  }
  return Decoration.set(out.filter((one) => one.from < one.to || one.value.spec.attributes || one.value.spec.class), true);
}

/** A press on a link opens it; in a line that is being edited only with Ctrl or ⌘ held. */
function pressed(event: MouseEvent, view: EditorView, options: LiveOptions): boolean {
  const on = (event.target as Element | null)?.closest?.<HTMLElement>('[data-md-href], [data-md-note], [data-md-foot]');
  if (!on || event.button !== 0) return false;
  const held = event.metaKey || event.ctrlKey;
  if (!held && linesInUse(view.state, view.hasFocus).has(view.state.doc.lineAt(view.posAtDOM(on)).number)) return false;
  const { mdHref, mdNote, mdFoot } = on.dataset, ports = options.ports();
  event.preventDefault();
  if (mdNote !== undefined) ports.onWikilink?.(mdNote);
  else if (mdFoot !== undefined) {
    const text = view.state.doc.toString(), here = view.posAtDOM(on), defined = `[^${mdFoot}]:`, there = text.startsWith(defined, here) ? text.indexOf(`[^${mdFoot}]`) : text.indexOf(`\n${defined}`) + 1;
    if (there > 0) view.dispatch({ selection: { anchor: there }, effects: EditorView.scrollIntoView(there, { y: 'center' }) });
  } else openLink(mdHref ?? '', ports);
  return true;
}
/** A web address opens outside, in a window of its own; everything else is a place in the folder. Other schemes do nothing. */
export function openLink(href: string, ports: MarkdownPorts): void {
  if (/^(?:https?:|mailto:)/iu.test(href)) window.open(href, '_blank', 'noopener,noreferrer');
  else if (!/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(href)) ports.onLink?.(href);
}

/** Home goes to the first word, and to the signs in front of it when pressed again. */
const home = (extend: boolean) => (view: EditorView): boolean => {
  const { main } = view.state.selection, own = view.state.doc.lineAt(main.head), words = own.from + firstWord(own.text);
  if (words === own.from || main.head === words || (main.head > words && view.moveToLineBoundary(main, false).head > words)) return false;
  view.dispatch({ selection: { anchor: extend ? main.anchor : words, head: words }, scrollIntoView: true, userEvent: 'select' });
  return true;
};

export const liveText = (options: LiveOptions): Extension => [keymap.of([{ key: 'Home', run: home(false), shift: home(true) }, { mac: 'Cmd-ArrowLeft', run: home(false), shift: home(true) }]), dressing(options)];
const dressing = (options: LiveOptions) => ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  waiting = false;
  constructor(readonly view: EditorView) { this.decorations = draw(view, options); }
  update(update: ViewUpdate) {
    // A letter that is still being composed stands in the page's own text: redrawing around it doubles or loses it.
    if (update.view.composing) { this.decorations = this.decorations.map(update.changes); this.waiting = true; return; }
    if (this.waiting || update.docChanged || update.selectionSet || update.viewportChanged || update.focusChanged || syntaxTree(update.startState) !== syntaxTree(update.state) || blocksOf(update.startState) !== blocksOf(update.state)) {
      this.waiting = false;
      this.decorations = draw(update.view, options);
    }
  }
}, {
  decorations: (plugin) => plugin.decorations,
  eventHandlers: {
    mousedown(event, view) { return pressed(event, view, options); },
    compositionend(_event, view) { setTimeout(() => { if (!view.composing && view.dom.isConnected) view.dispatch({}); }, 0); return false; },
  },
});
