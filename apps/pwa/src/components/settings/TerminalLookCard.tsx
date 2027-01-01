'use client';

// TERMINAL-LOOK — Settings → Screen: how the terminals look. One press takes over the look of the person's Ghostty, one press goes back
// (내부 문서 `TERMINAL-LOOK`). The picture is a real terminal, drawn by the same code as the others.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { GhosttyReading, LeftOut, LeftOutWhy, TerminalLook } from '../../../../../src/ghostty-look/look';
import { THEME_NAMES } from '../../../../../src/ghostty-look/themes';
import { GhosttyTerminal } from '@/components/terminal/ghostty/terminal';
import { Button } from '@/components/ui/button';
import { useKorean, useWords } from '@/lib/screen-words';
import { publishTermFontSize, subscribeTermFontSize, TERM_FONT_DEFAULT, TERM_FONT_MAX, TERM_FONT_MIN } from '@/lib/term-focus';
import { hasGlass, chooseFont, chooseOpacity, chooseTheme, followGhostty, keptLook, readGhosttyLook, subscribeKeptLook, takeOffLook, terminalLook, wearGhostty, type KeptLook } from '@/lib/terminal-look';
import { SELECT_CLASS, SettingsCard } from './SettingsCard';

const WHY: Readonly<Record<LeftOutWhy, string>> = {
  'not-yet': 'not there yet', partly: 'only in part', 'starts-programs': 'left out on purpose', clipboard: 'left out on purpose', 'own-app': 'only for Ghostty’s own window',
  unknown: 'not a key we know', 'bad-value': 'the value cannot be read', 'theme-missing': 'the theme was not found', 'file-missing': 'the file is not there', 'file-refused': 'the file cannot be read', 'file-loop': 'the file was read already',
};
/** The same key for the same reason is one row. */
export function leftOutRows(leftOut: readonly LeftOut[]): readonly { readonly key: string; readonly why: LeftOutWhy; readonly lines: readonly number[] }[] {
  const rows = new Map<string, { key: string; why: LeftOutWhy; lines: number[] }>();
  for (const { key, why, line } of leftOut) { const id = `${key} ${why}`, row = rows.get(id) ?? { key, why, lines: [] }; row.lines.push(line); rows.set(id, row); }
  return [...rows.values()];
}

/** A listing and a change in a file: the colours a person knows from their own terminal. */
export const sample = (korean: boolean) => [
  '\x1b[1;32m~/work\x1b[0m \x1b[34mmain\x1b[0m $ ls', '\x1b[1;34mdocs\x1b[0m  \x1b[1;34msrc\x1b[0m  \x1b[1;32mbuild.sh\x1b[0m  \x1b[33mpackage.json\x1b[0m  \x1b[2m.env\x1b[0m',
  '$ git diff', '\x1b[36m@@ -1,2 +1,2 @@\x1b[0m', korean ? '\x1b[31m-const 인사 = () => "안녕";\x1b[0m' : '\x1b[31m-const greet = () => "Hello";\x1b[0m', korean ? '\x1b[32m+const 인사 = (a) => a !== 0;\x1b[0m' : '\x1b[32m+const greet = (a) => a !== 0;\x1b[0m',
  `${Array.from({ length: 8 }, (_, n) => `\x1b[4${n}m  `).join('')}\x1b[0m ${Array.from({ length: 8 }, (_, n) => `\x1b[10${n}m  `).join('')}\x1b[0m`, '$ ',
].join('\r\n');

function Preview({ look, size }: { readonly look: TerminalLook | null; readonly size: number }) {
  const host = useRef<HTMLDivElement>(null);
  const korean = useKorean();
  useEffect(() => {
    if (!host.current) return undefined;
    const terminal = new GhosttyTerminal({ look, fontSize: size, disableStdin: true, theme: { background: '#0d0c08', foreground: '#e9e3d4' } });
    terminal.open(host.current);
    terminal.write(sample(korean));
    const watcher = typeof ResizeObserver === 'function' ? new ResizeObserver(() => terminal.fit()) : null;
    watcher?.observe(host.current);
    return () => { watcher?.disconnect(); terminal.dispose(); };
  }, [look, size, korean]);
  return <div ref={host} data-el="terminal-look-preview" aria-hidden className="h-48 overflow-hidden rounded-lg border border-border" style={{ background: look?.background ?? '#0d0c08' }} />;
}

export function TerminalLookCard() {
  const t = useWords();
  const [kept, setKept] = useState<KeptLook | null>(null);
  const [reading, setReading] = useState<GhosttyReading | null>(null);
  const [size, setSize] = useState(TERM_FONT_DEFAULT);
  const [font, setFont] = useState('');
  const [badFont, setBadFont] = useState(false);
  useEffect(() => {
    const read = () => { const next = keptLook(); setKept(next); setFont(next?.font ?? ''); };
    read();
    void readGhosttyLook().then(setReading);
    const offLook = subscribeKeptLook(read), offSize = subscribeTermFontSize(setSize);
    return () => { offLook(); offSize(); };
  }, []);
  const offered = reading?.found && kept?.from !== 'ghostty' ? reading : null;
  // `kept` is named so that the picture changes with it.
  const look = useMemo(() => (offered && !kept ? offered.dark : kept && terminalLook()), [offered, kept]);
  const rows = useMemo(() => leftOutRows(reading?.leftOut ?? []), [reading]);
  const theme = kept?.dark.theme ?? '';
  const field = 'flex min-w-0 flex-col gap-1 text-xs text-muted-foreground';
  return (
    <SettingsCard title={t('Terminal look')} data-el="terminal-look-card"
      lead={offered ? t('A Ghostty config is on this computer. Your terminals can look the same.') : kept?.from === 'ghostty' ? t('Your terminals look like your Ghostty.') : undefined}>
      <Preview look={look} size={offered && !kept ? Math.round(offered.dark.fontSize) : size} />
      {look && look.backgroundOpacity < 1 && !hasGlass() && <p className="text-xs text-muted-foreground">{t('Seeing through the window is not there yet. The background stays solid.')}</p>}
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {offered && <Button data-el="terminal-look-take" onClick={() => wearGhostty(offered, true)}>{t('Take over the Ghostty look')}</Button>}
        {kept?.from === 'ghostty' && (
          <label className="flex items-center gap-2"><input type="checkbox" data-el="terminal-look-follow" checked={kept.follow} onChange={(event) => followGhostty(event.target.checked)} />{t('Follow Ghostty')}</label>
        )}
        {kept && <Button variant="outline" data-el="terminal-look-back" onClick={takeOffLook}>{t('Back to how it was')}</Button>}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className={field}>{t('Theme')}
          <select data-el="terminal-look-theme" className={SELECT_CLASS} value={kept?.from === 'ghostty' ? '' : theme} onChange={(event) => (event.target.value ? chooseTheme(event.target.value) : takeOffLook())}>
            <option value="">{kept?.from === 'ghostty' ? t('From Ghostty') : 'Elanous'}</option>
            {THEME_NAMES.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <label className={field}>{t('Letter size')}
          <input type="number" data-el="terminal-look-size" className={SELECT_CLASS} min={TERM_FONT_MIN} max={TERM_FONT_MAX} value={size} onChange={(event) => { if (event.target.value) publishTermFontSize(Number(event.target.value)); }} />
        </label>
        {kept && <label className={field}>{t('Font')}
          <input data-el="terminal-look-font" className={SELECT_CLASS} value={font} aria-invalid={badFont} placeholder={kept.dark.fontFamily[0] ?? 'JetBrains Mono'} onChange={(event) => setFont(event.target.value)}
            onBlur={() => setBadFont(!chooseFont(font))} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
        </label>}
        {kept && hasGlass() && <label className={field}>{t('Background strength')} {Math.round((look?.backgroundOpacity ?? 1) * 100)}%
          <input type="range" data-el="terminal-look-opacity" min={20} max={100} value={Math.round((look?.backgroundOpacity ?? 1) * 100)} onChange={(event) => chooseOpacity(Number(event.target.value) / 100)} />
        </label>}
      </div>
      {reading?.found && rows.length > 0 && (
        <details data-el="terminal-look-left-out" className="text-xs text-muted-foreground">
          <summary>{t('Lines that are not taken over: {count}', { count: rows.length })}</summary>
          <p className="mt-2">{t('Lines that start programs, change the environment or open the clipboard are never taken over. Your Ghostty files are only read.')}</p>
          <ul className="mt-2 max-h-48 divide-y divide-border overflow-auto">
            {rows.map((row) => <li key={`${row.key} ${row.why}`} className="flex justify-between gap-3 py-1"><code className="truncate">{row.key}</code><span className="shrink-0">{t(WHY[row.why])}</span></li>)}
          </ul>
        </details>
      )}
    </SettingsCard>
  );
}
