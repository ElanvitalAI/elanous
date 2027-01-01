'use client';

// DOCS-MERMAID-FILE — a `.mmd` or `.mermaid` file: a large picture and its text beside it. The picture follows the text a moment after typing stops.
// A text that cannot be drawn keeps the last good picture, paler, and says which line is at fault.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { isDarkColorScheme, renderMermaidSvg } from '@/components/vault/MermaidDiagram';
import { MERMAID_THEME_CHANGE_EVENT, readMermaidThemePreference, selectMermaidTheme } from '@/components/vault/mermaid-theme';
import { faultOf, quietSource, themeFor, type Fault } from '@/lib/design/mermaid-file';
import type { DocViewProps } from '@/lib/design/design-docs-client';
import { DocBar, DocBarMore } from '@/lib/design/doc-bar';
import { useWords } from '@/lib/screen-words';
import { PictureStage } from './PictureStage';
import TextDoc from './TextDoc';
import { ToDrawingButton } from './ToDrawingButton';

const REDRAW_AFTER_MS = 400; // not-policy: typing has stopped
const BESIDE = 'elanous.pwa.mermaidText';
/** Whoever only reads presses «only the picture» once. */
const besideBefore = (): boolean => { try { return localStorage.getItem(BESIDE) !== 'off'; } catch { return true; } };
const keepBeside = (on: boolean): void => { try { localStorage.setItem(BESIDE, on ? 'on' : 'off'); } catch { /* storage is optional */ } };
const dark = (): boolean => typeof window !== 'undefined' && isDarkColorScheme(getComputedStyle(document.documentElement).colorScheme);

/** The letters of this text are here before a word is measured: a Korean label measured in another font would be cut. */
async function letters(text: string, family: string): Promise<void> {
  const used = [...new Set(text)].join('');
  await Promise.all(['400', '700'].map((weight) => document.fonts?.load(`${weight} 16px ${family}`, used))).catch(() => undefined);
}

export default function MermaidDoc(props: DocViewProps) {
  const t = useWords(), id = `doc-${useId().replace(/[^a-zA-Z0-9]/gu, '')}`, name = props.path.slice(props.path.lastIndexOf('/') + 1);
  const [text, setText] = useState<string | null>(null), [svg, setSvg] = useState(''), [fault, setFault] = useState<(Fault & { raw: string }) | null>(null);
  const [look, setLook] = useState(0), [beside, setBeside] = useState(besideBefore), [phone, setPhone] = useState<'picture' | 'text'>('picture');
  const drawn = useRef(0), side = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const again = (): void => setLook((n) => n + 1);
    window.addEventListener(MERMAID_THEME_CHANGE_EVENT, again);
    const seen = typeof MutationObserver === 'undefined' ? null : new MutationObserver(again);
    seen?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    return () => { window.removeEventListener(MERMAID_THEME_CHANGE_EVENT, again); seen?.disconnect(); };
  }, []);

  useEffect(() => {
    if (text === null || !text.trim()) { setSvg(''); setFault(null); return; }
    const mine = ++drawn.current;
    const timer = setTimeout(() => { // wait-reason: the person is still typing
      void (async () => {
        const family = getComputedStyle(document.body).fontFamily || 'sans-serif', preference = readMermaidThemePreference();
        try {
          await letters(text, family);
          const made = await renderMermaidSvg(`${id}-${mine}`, quietSource(text), themeFor(selectMermaidTheme(text, preference), text, preference, dark()), { fontFamily: family });
          if (mine === drawn.current) { setSvg(made); setFault(null); }
        } catch (error) {
          const raw = error instanceof Error ? error.message : String(error);
          if (mine === drawn.current) setFault({ ...faultOf(raw, text), raw });
        }
      })();
    }, mine === 1 ? 0 : REDRAW_AFTER_MS);
    return () => { clearTimeout(timer); };
  }, [id, text, look]);

  const toLine = useCallback((line: number): void => {
    setBeside(true); setPhone('text');
    requestAnimationFrame(() => {
      const area = side.current?.querySelector('textarea');
      if (!area) return;
      const lines = area.value.split('\n'), start = lines.slice(0, line - 1).reduce((sum, one) => sum + one.length + 1, 0);
      area.focus(); area.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
      area.scrollTop = Math.max(0, (line - 4) * (area.scrollHeight / Math.max(1, lines.length)));
    });
  }, []);

  const tab = (which: 'picture' | 'text', label: string) => (
    <button type="button" aria-pressed={phone === which} onClick={() => setPhone(which)} className={`h-11 flex-1 text-sm ${phone === which ? 'border-b-2 border-primary font-medium' : 'text-muted-foreground'}`}>{label}</button>
  );
  return (
    <div data-el="design.docs.mermaid" className="flex h-full min-h-0 flex-col">
      {svg && <DocBar>{text && !fault && <DocBarMore><ToDrawingButton client={props.client} path={props.path} source={text} onOpen={props.onOpen} /></DocBarMore>}<button type="button" data-el="design.docs.mermaid.beside" aria-pressed={beside} onClick={() => { keepBeside(!beside); setBeside(!beside); }} className="h-8 shrink-0 rounded-md border border-input px-3 text-[13px] max-sm:hidden">{t(beside ? 'Only the picture' : 'Text beside it')}</button></DocBar>}
      {text !== null && <div className="flex shrink-0 border-b border-border sm:hidden">{tab('picture', t('Picture'))}{tab('text', t('Written text'))}</div>}
      {fault && <div role="alert" data-el="design.docs.mermaid.fault" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted px-3 py-2 text-sm">
        <div className="min-w-0 flex-1 basis-60">{fault.line === null ? t('This text cannot be drawn yet.') : t('Line {line} cannot be drawn.', { line: fault.line })}{fault.text && <code className="ml-2 break-all text-xs">{fault.text}</code>}
          <details className="text-xs text-muted-foreground"><summary>{t('Details')}</summary><pre className="whitespace-pre-wrap">{fault.raw}</pre></details></div>
        {fault.line !== null && <button type="button" data-el="design.docs.mermaid.to-line" onClick={() => toLine(fault.line!)}>{t('Go to the line')}</button>}
      </div>}
      <div className="flex min-h-0 flex-1">
        <div ref={side} className={`min-h-0 min-w-0 ${svg && !beside ? 'sm:hidden' : ''} ${svg ? 'sm:w-[28%] sm:min-w-60 sm:max-w-lg sm:border-r sm:border-border' : 'sm:flex-1'} ${phone === 'text' || text === null || !svg ? 'max-sm:w-full' : 'max-sm:hidden'}`}>
          <TextDoc {...props} onText={setText} />
        </div>
        {svg && <div className={`min-h-0 min-w-0 flex-1 ${phone === 'text' ? 'max-sm:hidden' : ''}`}><PictureStage svg={svg} name={name} faded={fault !== null} /></div>}
      </div>
    </div>
  );
}
