// The parts of a document that are drawn as a whole while it is edited: tables, diagrams, callouts. A table stays a table and is edited in
// its cells; a diagram or a callout shows its source when the cursor goes into it, a diagram with its picture kept below.
import { EditorSelection, type EditorState, type Extension, Facet, type Range, StateEffect, StateField, type TransactionSpec } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, keymap, WidgetType } from '@codemirror/view';
import { createRoot, type Root } from 'react-dom/client';
import { MarkdownView, type MarkdownPorts } from './MarkdownView';
import { factsOf, firstWord, readOutline, type Block, type Heading, type Outline } from './markdown-rules';
import { FactsEditor } from './FactsEditor';
import { TableEditor, type TableSpot } from './TableEditor';

export interface LiveBlock { readonly kind: Block['kind']; readonly from: number; readonly to: number; /** Drawn as a whole now. */ readonly shown: boolean }
interface Live { readonly outline: Outline; readonly blocks: readonly LiveBlock[]; readonly deco: DecorationSet; readonly focus: boolean; readonly stale: boolean }
export interface LiveBlockOptions { readonly ports: () => MarkdownPorts; readonly words: (text: string) => string }

const setFocus = StateEffect.define<boolean>();
const optionsOf = Facet.define<LiveBlockOptions, LiveBlockOptions>({ combine: (all) => all[0] ?? { ports: () => ({}), words: (text) => text } });
const TALL = { table: 34, mermaid: 280, callout: 26 } as const;

/** One React part inside the editor's text. */
abstract class Drawn extends WidgetType {
  protected abstract draw(view: EditorView, dom: HTMLElement): React.ReactNode;
  toDOM(view: EditorView) {
    const dom = document.createElement('div') as HTMLDivElement & { root?: Root; seen?: ResizeObserver };
    dom.className = 'md-drawn'; dom.contentEditable = 'false';
    dom.root = createRoot(dom);
    dom.root.render(this.draw(view, dom));
    // Its height comes later than the editor's own measuring.
    if (typeof ResizeObserver !== 'undefined') { dom.seen = new ResizeObserver(() => view.requestMeasure()); dom.seen.observe(dom); }
    return dom;
  }
  updateDOM(dom: HTMLElement, view: EditorView) {
    const root = (dom as HTMLElement & { root?: Root }).root;
    root?.render(this.draw(view, dom));
    return !!root;
  }
  destroy(dom: HTMLElement) {
    const { root, seen } = dom as HTMLElement & { root?: Root; seen?: ResizeObserver };
    seen?.disconnect(); setTimeout(() => root?.unmount(), 0);
  }
  /** What happens in it is its own, but a picture may be dropped anywhere. */
  ignoreEvent(event: Event) { return event.type !== 'drop' && event.type !== 'dragover'; }
}

class Rendered extends Drawn {
  constructor(readonly source: string, readonly kind: 'mermaid' | 'callout', readonly options: LiveBlockOptions, readonly below: boolean) { super(); }
  eq(other: Rendered) { return other.source === this.source && other.kind === this.kind && other.below === this.below; }
  get estimatedHeight() { return this.kind === 'mermaid' ? TALL.mermaid : TALL.callout * (this.source.split('\n').length + 1); }
  protected draw(view: EditorView, dom: HTMLElement) {
    const open = () => {
      if (this.below || view.state.readOnly) return;
      const at = view.posAtDOM(dom), first = view.state.doc.lineAt(at);
      view.dispatch({ selection: { anchor: this.kind === 'mermaid' && first.number < view.state.doc.lines ? view.state.doc.line(first.number + 1).from : first.to } });
      view.focus();
    };
    return <div className={this.below ? 'md-below' : undefined} data-el={`md-${this.kind}`} onClick={(event) => { if (!(event.target as Element).closest('a, button')) open(); }}>
      <MarkdownView markdown={this.source} {...this.options.ports()} />
    </div>;
  }
}

class Table extends Drawn {
  constructor(readonly source: string, readonly options: LiveBlockOptions, readonly fixed: boolean, readonly kind: 'table' | 'front') { super(); }
  eq(other: Table) { return other.source === this.source && other.fixed === this.fixed && other.kind === this.kind; }
  get estimatedHeight() { return TALL.table * this.source.split('\n').length; }
  protected draw(view: EditorView, dom: HTMLElement) {
    const Part = this.kind === 'table' ? TableEditor : FactsEditor;
    return <Part lines={this.source.split('\n')} fixed={this.fixed} ports={this.options.ports()} words={this.options.words} hold={(spot) => { (dom as HTMLElement & { spot?: TableSpot }).spot = spot; }}
      change={(build, event) => {
        const first = view.state.doc.lineAt(view.posAtDOM(dom)).number, own = view.state.field(liveBlocks).outline.blocks.find((one) => one.kind === this.kind && one.from === first);
        if (!own) return;
        const lines = Array.from({ length: own.to - own.from + 1 }, (_one, i) => view.state.doc.line(own.from + i));
        const changes = build(lines.map((line) => line.text)).map((one) => ({ from: lines[one.line]!.from + one.from, to: lines[one.line]!.from + one.to, insert: one.text }));
        if (changes.length) view.dispatch({ changes, userEvent: event });
      }}
      history={(step) => { step(view); }}
      leave={(side) => {
        const at = view.posAtDOM(dom), end = at + this.source.length, { doc } = view.state;
        if (side === 'before') view.dispatch({ selection: { anchor: Math.max(0, at - 1) }, scrollIntoView: true });
        else if (end >= doc.length || (this.kind === 'front' && end + 1 >= doc.length)) view.dispatch({ changes: { from: end, insert: '\n\n' }, selection: { anchor: end + 2 }, scrollIntoView: true, userEvent: 'input' });
        else view.dispatch({ selection: { anchor: end + 1 + firstWord(doc.lineAt(end + 1).text) }, scrollIntoView: true });
        view.focus();
      }} />;
  }
}

function build(state: EditorState, outline: Outline, focus: boolean): Pick<Live, 'blocks' | 'deco'> {
  const { doc } = state, options = state.facet(optionsOf), out: Range<Decoration>[] = [];
  const blocks = outline.blocks.map((one): LiveBlock => {
    const from = doc.line(one.from).from, to = doc.line(one.to).to;
    const inUse = focus && !state.readOnly && state.selection.ranges.some((range) => range.from <= to && range.to >= from);
    const facts = one.kind === 'front' && !!factsOf(state.sliceDoc(from, to).split('\n'));
    const shown = one.kind === 'table' || facts || ((one.kind === 'mermaid' || one.kind === 'callout') && !inUse);
    const source = shown || one.kind === 'mermaid' ? state.sliceDoc(from, to) : '';
    if (one.kind === 'table' || (one.kind === 'front' && facts)) out.push(Decoration.replace({ widget: new Table(source, options, state.readOnly, one.kind), block: true }).range(from, to));
    else if (shown) out.push(Decoration.replace({ widget: new Rendered(source, one.kind as 'mermaid' | 'callout', options, false), block: true }).range(from, to));
    else if (one.kind === 'mermaid') out.push(Decoration.widget({ widget: new Rendered(source, 'mermaid', options, true), block: true, side: 1 }).range(to));
    return { kind: one.kind, from, to, shown };
  });
  return { blocks, deco: Decoration.set(out, true) };
}
const inUseKey = (blocks: readonly LiveBlock[]) => blocks.map((one) => (one.shown ? 1 : 0)).join('');

export const liveBlocks = StateField.define<Live>({
  create(state) { const outline = readOutline(state.doc.iterLines()); return { outline, focus: false, stale: false, ...build(state, outline, false) }; },
  update(old, tr) {
    let focus = old.focus;
    for (const effect of tr.effects) if (effect.is(setFocus)) focus = effect.value;
    // While a letter is being composed nothing around it is drawn anew.
    if (tr.docChanged && tr.isUserEvent('input.type.compose')) {
      return { ...old, focus, stale: true, deco: old.deco.map(tr.changes), blocks: old.blocks.map((one) => ({ ...one, from: tr.changes.mapPos(one.from, -1), to: tr.changes.mapPos(one.to, 1) })) };
    }
    if (!tr.docChanged && !old.stale && focus === old.focus && !tr.selection && tr.startState.readOnly === tr.state.readOnly) return old;
    const outline = tr.docChanged || old.stale ? readOutline(tr.state.doc.iterLines()) : old.outline;
    const next = build(tr.state, outline, focus);
    // The cursor moved, but in and out of nothing: the drawn parts stay the same.
    if (!tr.docChanged && !old.stale && tr.startState.readOnly === tr.state.readOnly && inUseKey(next.blocks) === inUseKey(old.blocks)) return { ...old, focus };
    return { outline, focus, stale: false, ...next };
  },
  provide: (field) => [EditorView.decorations.from(field, (live) => live.deco), EditorView.atomicRanges.of((view) => view.state.field(field).deco)],
});

export const blocksOf = (state: EditorState): readonly LiveBlock[] => state.field(liveBlocks, false)?.blocks ?? [];
const plainOutlines = new WeakMap<object, Outline>();
/** The headings of the document, also while it is shown as plain text. */
export function headingsOf(state: EditorState): readonly Heading[] {
  const live = state.field(liveBlocks, false);
  if (live) return live.outline.headings;
  let known = plainOutlines.get(state.doc);
  if (!known) plainOutlines.set(state.doc, known = readOutline(state.doc.iterLines()));
  return known.headings;
}

/** The cursor goes into a cell of the table that starts at `from`. */
function intoTable(view: EditorView, from: number, spot: 'first' | 'last'): boolean {
  for (const dom of view.contentDOM.querySelectorAll<HTMLElement & { spot?: TableSpot }>('.md-drawn')) if (dom.spot && view.posAtDOM(dom) === from) { dom.spot(spot); return true; }
  return false;
}
const inCells = (one: LiveBlock) => one.kind === 'table' || (one.kind === 'front' && one.shown);
const tableAt = (state: EditorState, line: number) => line < 1 || line > state.doc.lines ? undefined : blocksOf(state).find((one) => inCells(one) && one.from <= state.doc.line(line).from && state.doc.line(line).to <= one.to);

/** Words typed directly below a table would become a row of it: an empty line goes between them first. */
function below(state: EditorState): TransactionSpec | undefined {
  const { main } = state.selection, own = state.doc.lineAt(main.head);
  if (!main.empty || own.length > 0 || tableAt(state, own.number - 1)?.kind !== 'table') return;
  return { changes: { from: own.from, insert: '\n' }, selection: EditorSelection.cursor(own.from + 1), userEvent: 'input' };
}
const besideTable = (step: -1 | 1, edge: boolean) => (view: EditorView): boolean => {
  const { main } = view.state.selection;
  if (!main.empty) return false;
  const own = view.state.doc.lineAt(main.head);
  if (edge && main.head !== (step < 0 ? own.from : own.to)) return false;
  const table = tableAt(view.state, own.number + step);
  if (!table) return false;
  if (edge && own.length === 0 && own.number + step >= 1) {
    // An empty line beside a table may go, unless the words behind it would then become a row.
    const next = own.number + 1 <= view.state.doc.lines ? view.state.doc.line(own.number + 1) : undefined;
    if (!next || next.text.trim() === '') view.dispatch({ changes: next ? { from: own.from, to: next.from } : { from: own.from - 1, to: own.to }, userEvent: 'delete' });
  }
  return intoTable(view, table.from, step < 0 ? 'last' : 'first') || true;
};

export const drawnBlocks = (options: LiveBlockOptions): Extension => [
  optionsOf.of(options),
  liveBlocks,
  EditorView.focusChangeEffect.of((_state, focusing) => setFocus.of(focusing)),
  keymap.of([
    { key: 'ArrowUp', run: besideTable(-1, false) }, { key: 'ArrowDown', run: besideTable(1, false) },
    { key: 'Backspace', run: besideTable(-1, true) }, { key: 'Delete', run: besideTable(1, true) },
  ]),
  EditorView.inputHandler.of((view, from, to, text) => {
    const spot = from === to ? blocksOf(view.state).find((one) => inCells(one) && one.from <= from && from <= one.to) : undefined;
    if (spot) return intoTable(view, spot.from, from === spot.from ? 'first' : 'last');
    const spec = !view.composing && from === to && from === view.state.selection.main.head ? below(view.state) : undefined;
    if (!spec) return false;
    view.dispatch(spec); view.dispatch({ ...view.state.replaceSelection(text), userEvent: 'input.type' });
    return true;
  }),
  EditorView.domEventHandlers({
    // Before the first letter of a composition stands in the text.
    keydown(event, view) { if (event.keyCode === 229 && !view.composing) { const spec = below(view.state); if (spec) view.dispatch(spec); } return false; },
  }),
];
