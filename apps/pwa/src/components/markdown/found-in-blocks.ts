// The words of the search inside tables and callouts. Those are drawn by React, so the editor's own marks do not reach them: the browser
// marks the letters itself (CSS highlights), and nothing in the drawn part changes.
import { getSearchQuery, searchPanelOpen } from '@codemirror/search';
import { Text } from '@codemirror/state';
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';
import { blocksOf } from './live-blocks';

interface Marks { add(range: AbstractRange): unknown; delete(range: AbstractRange): unknown }
const FOUND = 'md-found', NOW = 'md-found-now', MOST = 2000; // not-policy: marks in what is drawn at one time
function marks(name: string): Marks | undefined {
  const all = (globalThis as { CSS?: { highlights?: Map<string, Marks> } }).CSS?.highlights, Make = (globalThis as { Highlight?: new () => Marks }).Highlight;
  if (!all || !Make) return undefined;
  if (!all.has(name)) all.set(name, new Make());
  return all.get(name);
}

/** Where the search finds something in a piece of text. */
export function foundIn(view: Pick<EditorView, 'state'>, text: string): { from: number; to: number }[] {
  const query = getSearchQuery(view.state), out: { from: number; to: number }[] = [];
  if (!query.valid || !text) return out;
  const cursor = query.getCursor(Text.of(text.split('\n')));
  for (let next = cursor.next(); !next.done && out.length < MOST; next = cursor.next()) if (next.value.to > next.value.from) out.push({ from: next.value.from, to: next.value.to });
  return out;
}

export const foundInBlocks = ViewPlugin.fromClass(class {
  shown: [string, Range][] = [];
  open = false; asked = 0;
  readonly seen = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(() => this.later());
  constructor(readonly view: EditorView) { this.seen?.observe(view.contentDOM, { childList: true, subtree: true, characterData: true }); view.dom.addEventListener('input', this.typed); }
  /** The search box listens to keys only: a word that arrives without one (dictation, some phone keyboards) would be searched without its last letter. */
  readonly typed = (event: Event) => { const box = event.target as Element; if (box.closest('.cm-search') && !(event as InputEvent).isComposing) box.dispatchEvent(new Event('change')); };
  update(update: ViewUpdate) {
    const open = searchPanelOpen(update.state);
    if (open || this.open) if (open !== this.open || update.docChanged || update.selectionSet || update.viewportChanged || !getSearchQuery(update.state).eq(getSearchQuery(update.startState))) { this.open = open; this.later(); }
  }
  later() { if (this.open || this.shown.length) { cancelAnimationFrame(this.asked); this.asked = requestAnimationFrame(() => this.mark()); } }
  clear() { for (const [name, range] of this.shown) marks(name)?.delete(range); this.shown = []; }
  mark() {
    this.clear();
    if (!this.open || !this.view.dom.isConnected) return;
    const { main } = this.view.state.selection;
    for (const dom of this.view.contentDOM.querySelectorAll<HTMLElement>('.md-drawn')) {
      const at = this.view.posAtDOM(dom), block = blocksOf(this.view.state).find((one) => one.from === at), ranges: Range[] = [];
      for (const part of dom.querySelectorAll('td, th, p, li, summary, .callout-title')) {
        if (part.querySelector('td, th, p, li')) continue;
        const nodes: { node: globalThis.Text; from: number }[] = [], walk = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
        let text = '';
        for (let node = walk.nextNode(); node; node = walk.nextNode()) { nodes.push({ node: node as globalThis.Text, from: text.length }); text += node.nodeValue ?? ''; }
        const place = (pos: number, end: boolean) => { const own = nodes.filter((one) => (end ? one.from < pos : one.from <= pos)).at(-1) ?? nodes[0]!; return [own.node, pos - own.from] as const; };
        for (const hit of foundIn(this.view, text)) { const range = document.createRange(); range.setStart(...place(hit.from, false)); range.setEnd(...place(hit.to, true)); ranges.push(range); }
      }
      // The one the search stands on now: the same count from the top of the block, when both see the same number of them.
      const hits = block && main.from >= block.from && main.to <= block.to && !main.empty ? foundIn(this.view, this.view.state.sliceDoc(block.from, block.to)) : [];
      const now = hits.length === ranges.length ? hits.findIndex((one) => block!.from + one.from === main.from && block!.from + one.to === main.to) : -1;
      ranges.forEach((range, i) => { const name = i === now ? NOW : FOUND; marks(name)?.add(range); this.shown.push([name, range]); });
    }
  }
  destroy() { this.view.dom.removeEventListener('input', this.typed); cancelAnimationFrame(this.asked); this.seen?.disconnect(); this.clear(); }
});
