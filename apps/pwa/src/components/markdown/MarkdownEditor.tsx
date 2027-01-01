'use client';

// One Markdown document on one surface: it looks finished and is edited where it stands. The signs show only in the line of the cursor.
// `plain` shows the same text as it is in the file. What is written back differs from the file only in the edited lines.
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { ChangeSet, Compartment, EditorSelection, EditorState, Prec, type Text } from '@codemirror/state';
import { drawSelection, EditorView, keymap } from '@codemirror/view';
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { useWords } from '@/lib/screen-words';
import { activeWikilinkQuery } from '@/lib/vault-helpers';
import { blocksOf, drawnBlocks, headingsOf } from './live-blocks';
import { askPart, type AskAi } from './AskPart';
import { foundInBlocks } from './found-in-blocks';
import { liveText } from './live-text';
import type { MarkdownPorts } from './MarkdownView';
import { fileText, findHeading, openText, type Heading } from './markdown-rules';
import { markdownTheme } from './editor-theme';
import { phoneParagraphEdit } from '../design/docs/PhoneParagraphEdit';

export interface MarkdownEditorHandle {
  /** The text as it belongs in the file. */
  readonly file: () => string;
  readonly goToLine: (line: number) => void;
  /** False: the document has no such heading. */
  readonly goTo: (ref: string) => boolean;
  readonly find: () => void;
  readonly focus: () => void;
}
interface Notes { readonly start: number; readonly items: readonly { readonly name: string; readonly relPath: string }[]; readonly pick: number; readonly left: number; readonly top: number }

export function MarkdownEditor({ raw, label, plain = false, readOnly = false, ports = {}, ask, onChange, onHeadings, phoneSave, ref }: {
  /** The file as it was read. Another file (or a newer one) needs a new `key`. */
  raw: string; label: string; plain?: boolean; readOnly?: boolean; ports?: MarkdownPorts; /** Given: a chosen part can be handed to the person's AI. */ ask?: AskAi;
  onChange?: () => void; onHeadings?: (headings: readonly Heading[]) => void; phoneSave?: () => void; ref?: Ref<MarkdownEditorHandle>;
}) {
  const t = useWords();
  const box = useRef<HTMLDivElement>(null), view = useRef<EditorView | null>(null);
  const [notes, setNotes] = useState<Notes | null>(null);
  const open = useRef<Notes | null>(null); open.current = notes;
  const live = useRef({ ports, ask, onChange, onHeadings, phoneSave, t }); live.current = { ports, ask, onChange, onHeadings, phoneSave, t };
  const [look] = useState(() => new Compartment()), [fixed] = useState(() => new Compartment());
  const kept = useRef<{ before: Text; changes: ChangeSet; shape: ReturnType<typeof openText>['shape'] } | null>(null);
  const asked = useRef(0), waiting = useRef(new Set<{ at: number }>());

  const dressed = (asText: boolean) => asText ? EditorView.editorAttributes.of({ class: 'md-plain' })
    : [drawnBlocks({ ports: () => live.current.ports, words: (word) => live.current.t(word) }), liveText({ ports: () => live.current.ports, words: (word) => live.current.t(word) }), foundInBlocks];

  const suggest = (editor: EditorView) => {
    const { head, empty } = editor.state.selection.main, line = editor.state.doc.lineAt(head), find = live.current.ports.findNotes;
    const query = empty && find && !editor.composing && editor.hasFocus ? activeWikilinkQuery(line.text, head - line.from) : null, turn = ++asked.current;
    if (!query) { if (open.current) setNotes(null); return; }
    void find!(query.query).then((items) => {
      if (turn !== asked.current || view.current !== editor) return;
      const at = editor.coordsAtPos(line.from + query.start), frame = box.current?.getBoundingClientRect();
      setNotes(items.length && at && frame ? { start: line.from + query.start, items: items.slice(0, 8), pick: 0, left: Math.max(0, Math.min(at.left - frame.left, frame.width - 300)), top: at.bottom - frame.top + 4 } : null);
    }).catch(() => setNotes(null));
  };
  const take = (item: Notes['items'][number]) => {
    const editor = view.current, list = open.current;
    if (!editor || !list) return;
    const { head } = editor.state.selection.main, closed = editor.state.sliceDoc(head, head + 2) === ']]';
    asked.current++; setNotes(null);
    editor.dispatch({ changes: { from: list.start, to: head, insert: closed ? item.name : `${item.name}]]` }, selection: { anchor: list.start + item.name.length + 2 }, userEvent: 'input.complete' });
    editor.focus();
  };
  /** Pictures from the clipboard or dropped in: kept in the folder first, then named where they fell. */
  const pictures = (editor: EditorView, data: DataTransfer | null, at: number): boolean => {
    const add = live.current.ports.addPicture, files = [...(data?.files ?? [])].filter((one) => one.type.startsWith('image/'));
    if (!add || !files.length || editor.state.readOnly) return false;
    const table = blocksOf(editor.state).find((one) => one.kind === 'table' && one.from <= at && at <= one.to); // not into a row
    const place = { at: table?.to ?? at }, apart = table ? '\n\n' : '';
    waiting.current.add(place);
    void (async () => {
      for (const file of files) {
        const name = await add(file);
        if (!name || view.current !== editor) continue;
        const from = Math.min(place.at, editor.state.doc.length), text = `${apart}![](${/[\s()<>]/u.test(name) ? `<${name}>` : name})`;
        editor.dispatch({ changes: { from, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.paste', scrollIntoView: true });
        place.at = from + text.length;
      }
    })().finally(() => { waiting.current.delete(place); });
    return true;
  };
  const adding = useRef(pictures); adding.current = pictures;
  const taking = useRef(take); taking.current = take;

  useEffect(() => {
    const { text, shape } = openText(raw), say = live.current.t;
    const move = (step: number) => () => { const list = open.current; if (!list) return false; setNotes({ ...list, pick: (list.pick + step + list.items.length) % list.items.length }); return true; };
    const editor = new EditorView({
      parent: box.current!,
      state: EditorState.create({ doc: text, extensions: [
        Prec.highest(keymap.of([
          { key: 'ArrowDown', run: move(1) }, { key: 'ArrowUp', run: move(-1) },
          { key: 'Enter', run: () => { const list = open.current; if (!list) return false; taking.current(list.items[list.pick]!); return true; } },
          { key: 'Escape', run: () => { if (!open.current) return false; asked.current++; setNotes(null); return true; } },
        ])),
        look.of(dressed(plain)), fixed.of(EditorState.readOnly.of(readOnly)),
        history(), drawSelection(), EditorView.lineWrapping, highlightSelectionMatches({ minSelectionLength: 2 }), search({ top: true }),
        markdown({ base: markdownLanguage, completeHTMLTags: false }),
        keymap.of([...searchKeymap, ...historyKeymap, indentWithTab, ...defaultKeymap]),
        EditorState.phrases.of({ Find: say('Find'), Replace: say('Replace with'), next: say('Next one'), previous: say('Previous one'), all: say('Select all of them'), 'match case': say('Same capitals'), 'by word': say('Whole words'), regexp: say('Pattern'), replace: say('Replace it'), 'replace all': say('Replace all'), close: say('Close'), 'current match': say('Found here'), 'on line': say('in line'), 'replaced $ matches': say('$ replaced'), 'replaced match on line $': say('Replaced in line $') }),
        EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false', autocorrect: 'off' }),
        markdownTheme,
        ...(phoneSave ? [phoneParagraphEdit((word) => live.current.t(word), () => live.current.phoneSave?.())] : []),
        askPart({ ask: () => live.current.ask, words: (word) => live.current.t(word), name: label }),
        EditorView.domEventHandlers({
          paste: (event, one) => { if (event.clipboardData?.getData('text/plain')) return false; const taken = adding.current(one, event.clipboardData, one.state.selection.main.head); if (taken) event.preventDefault(); return taken; },
          dragover: (event) => { if (live.current.ports.addPicture && event.dataTransfer?.types.includes('Files')) event.preventDefault(); return false; },
          drop: (event, one) => { const taken = adding.current(one, event.dataTransfer, one.posAtCoords({ x: event.clientX, y: event.clientY }) ?? one.state.doc.length); if (taken) event.preventDefault(); return taken; },
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            if (kept.current) kept.current.changes = kept.current.changes.compose(update.changes);
            // The words may move while a picture is on its way.
            for (const place of waiting.current) place.at = update.changes.mapPos(place.at, 1);
            live.current.onChange?.();
          }
          if ((update.docChanged || update.transactions.length) && !update.view.composing) live.current.onHeadings?.(headingsOf(update.state));
          if (update.docChanged || update.selectionSet || update.focusChanged) suggest(update.view);
        }),
      ] }),
    });
    view.current = editor;
    kept.current = { before: editor.state.doc, changes: ChangeSet.empty(editor.state.doc.length), shape };
    live.current.onHeadings?.(headingsOf(editor.state));
    return () => { view.current = null; editor.destroy(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one editor for one opened file; a newer file comes with a new key
  }, []);
  useEffect(() => { view.current?.dispatch({ effects: look.reconfigure(dressed(plain)) }); }, [plain]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { view.current?.dispatch({ effects: fixed.reconfigure(EditorState.readOnly.of(readOnly)) }); }, [readOnly, fixed]);

  useImperativeHandle(ref, () => {
    const goToLine = (line: number) => {
      const editor = view.current;
      if (!editor) return;
      const { from } = editor.state.doc.line(Math.min(editor.state.doc.lines, Math.max(1, line + 1)));
      editor.dispatch({ effects: EditorView.scrollIntoView(EditorSelection.cursor(from), { y: 'start', yMargin: 16 }) });
    };
    return {
      goToLine,
      file: () => { const editor = view.current, one = kept.current; return editor && one ? fileText(one.shape, one.before, one.changes, editor.state.doc) : raw; },
      goTo: (place) => { const found = view.current && findHeading(headingsOf(view.current.state), place); if (found) goToLine(found.line); return !!found; },
      find: () => { if (view.current) openSearchPanel(view.current); },
      focus: () => view.current?.focus(),
    };
  }, [raw]);

  return <div ref={box} data-el="md-editor" className="relative h-full min-h-0">
    {notes && <ul role="listbox" aria-label={t('Notes to link to')} data-el="md-notes" className="absolute z-20 max-h-64 w-72 overflow-auto rounded-lg border border-border bg-popover p-1 shadow-lg" style={{ left: notes.left, top: notes.top }}>
      {notes.items.map((note, i) => <li key={note.relPath} role="option" aria-selected={i === notes.pick}>
        <button type="button" onMouseDown={(event) => { event.preventDefault(); take(note); }} className={`block w-full truncate rounded-md px-2 py-1 text-left text-[13px] max-sm:min-h-12 ${i === notes.pick ? 'bg-muted' : 'hover:bg-muted'}`}>
          <span className="font-semibold">{note.name}</span> <span className="text-muted-foreground">{note.relPath}</span>
        </button>
      </li>)}
    </ul>}
  </div>;
}
export default MarkdownEditor;
