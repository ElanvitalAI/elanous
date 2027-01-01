import { type Extension, StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import { blocksOf } from '../../markdown/live-blocks';

type Paragraph = { from: number; to: number; text: string };
const show = StateEffect.define<Paragraph | null>();

class ParagraphSheet extends WidgetType {
  constructor(readonly paragraph: Paragraph, readonly words: (text: string) => string, readonly save: () => void) { super(); }
  toDOM(view: EditorView) {
    const sheet = document.createElement('div');
    sheet.contentEditable = 'false';
    sheet.dataset.el = 'phone-paragraph-edit';
    sheet.className = 'flex flex-col gap-2 p-3';
    const input = document.createElement('textarea');
    input.value = this.paragraph.text;
    input.setAttribute('aria-label', this.words('Edit'));
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.textContent = this.words('Save');
    apply.addEventListener('click', () => {
      const { from, to, text } = this.paragraph;
      if (view.state.sliceDoc(from, to) !== text) { view.dispatch({ effects: show.of(null) }); return; }
      view.dispatch({ changes: { from, to, insert: input.value }, effects: show.of(null), userEvent: 'input' });
      this.save();
    });
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = this.words('Cancel');
    cancel.addEventListener('click', () => view.dispatch({ effects: show.of(null) }));
    sheet.append(input, apply, cancel);
    return sheet;
  }
  ignoreEvent() { return true; }
}

/** A paragraph sheet is a CodeMirror block, so it stays below the text it edits. */
export function phoneParagraphEdit(words: (text: string) => string, save: () => void): Extension {
  const sheet = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(old, transaction) {
      if (transaction.docChanged) old = Decoration.none;
      for (const effect of transaction.effects) if (effect.is(show)) {
        const paragraph = effect.value;
        old = paragraph ? Decoration.set([Decoration.widget({ widget: new ParagraphSheet(paragraph, words, save), block: true, side: 1 }).range(paragraph.to)]) : Decoration.none;
      }
      return old;
    },
    provide: (field) => EditorView.decorations.from(field),
  });
  let down: { at: number; x: number; y: number } | undefined;
  return [sheet, EditorView.domEventHandlers({
    pointerdown(event) {
      if (event.pointerType !== 'touch' || window.innerWidth >= 640) return false;
      down = { at: event.timeStamp, x: event.clientX, y: event.clientY };
      return false;
    },
    pointermove(event) {
      if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 8) down = undefined;
      return false;
    },
    pointercancel() { down = undefined; return false; },
    pointerup(event, view) {
      const start = down; down = undefined;
      // source: 내부 문서 `PROJECT-DOCUMENTS-IN-DESIGN` — a deliberate long press rather than a tap.
      if (!start || event.timeStamp - start.at < 500 || view.state.readOnly) return false;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos === null) return false;
      const { doc } = view.state, line = doc.lineAt(pos);
      if (!line.text.trim() || blocksOf(view.state).some((block) => block.from <= pos && pos <= block.to)) return false;
      const special = (text: string) => /^\s*(?:#{1,6}\s|>|[-*+]\s|\d+[.)]\s|`{3,}|~{3,})/u.test(text);
      if (special(line.text)) return false;
      let first = line.number, last = line.number;
      while (first > 1 && doc.line(first - 1).text.trim() && !special(doc.line(first - 1).text)) first--;
      while (last < doc.lines && doc.line(last + 1).text.trim() && !special(doc.line(last + 1).text)) last++;
      const from = doc.line(first).from, to = doc.line(last).to;
      if (blocksOf(view.state).some((block) => block.from <= to && block.to >= from)) return false;
      view.dispatch({ effects: show.of({ from, to, text: view.state.sliceDoc(from, to) }) });
      return true;
    },
  })];
}
