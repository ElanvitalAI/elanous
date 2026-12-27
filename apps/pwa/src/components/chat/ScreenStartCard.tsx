'use client';

// SKYDIVE-APP-ENTRY — Start Card and Stop button while running.
import type { ScreenStartPrompt } from '@/lib/chat-screen-entry';
import { useWords } from '@/lib/screen-words';

export interface ScreenStartCardProps {
  readonly prompt: ScreenStartPrompt | null;
  readonly running: boolean;
  readonly planning?: boolean;
  readonly onApprove: () => void;
  readonly onDecline: () => void;
  readonly onStop: () => void;
}

/** Renders the screen run approval card before start, or a Stop control while active. */
export function ScreenStartCard({ prompt, running, planning = false, onApprove, onDecline, onStop }: ScreenStartCardProps) {
  const t = useWords();
  const disclosureLine = (line: string) => {
    const screen = /^Screen frames of the target app are sent to (.*)\.$/u.exec(line);
    if (screen) return t('Screen frames of the target app are sent to {provider}.', { provider: t(screen[1]!) });
    const voice = /^Voice is recognized on this device when possible; otherwise audio goes to (.*)\.$/u.exec(line);
    if (voice) return t('Voice is recognized on this device when possible; otherwise audio goes to {provider}.', { provider: t(voice[1]!) });
    return t(line);
  };
  if (planning && !prompt) return <div role="status" data-elanous-screen-planning className="mx-4 mb-2 px-3 py-2 text-xs text-muted-foreground">{t('Preparing the list for you to check… Nothing is typed yet.')}</div>;
  if (!prompt && !running) return null;
  if (running && !prompt) return (
    <div data-elanous-screen-running className="mx-4 mb-2 flex items-center justify-between rounded-lg border border-border bg-card px-3 py-2 text-xs text-card-foreground">
      <span>{t('Screen task running… Press Esc twice or Stop to cancel.')}</span>
      <button type="button" onClick={onStop} data-elanous-action="screen-stop" className="rounded border border-destructive/40 bg-destructive/10 px-2.5 py-1 font-medium text-destructive hover:bg-destructive/20">{t('Stop')}</button>
    </div>
  );
  if (!prompt) return null;
  return (
    <section data-elanous-screen-start-card className="mx-4 mb-2 rounded-lg border border-border bg-card p-3 text-sm text-card-foreground">
      <div className="font-semibold">{t('Run on screen: {app}', { app: prompt.app })}</div>
      <div className="mt-1 space-y-1 text-xs text-muted-foreground">
        {prompt.window && <div>{t('Window:')} <span data-elanous-screen-window className="text-foreground">{prompt.window}</span></div>}
        {prompt.text !== null && <div>{t('Type:')} <span className="font-mono text-foreground">{prompt.text}</span></div>}
        {prompt.cells && (
          <div>
            <div>{t(prompt.cells.file ? '{count} rows, starting at {start} of a new file.' : '{count} rows, starting at {start} of the open worksheet. Only empty cells are filled.', { count: prompt.cells.rows.length, start: prompt.cells.start })}</div>
            {prompt.cells.file ? <div>{t('New file:')} <span data-elanous-screen-file className="break-all text-foreground">{prompt.cells.file}</span>. {t('An existing file is never replaced.')}</div>
              : <div data-elanous-screen-method>{t('Elanous writes the cells directly, or types them if Excel does not allow it. Undo in Excel may not take them back.')}</div>}
            {prompt.cells.saved && <div data-elanous-screen-saved>{t('Same list as last time in this file.')}</div>}
            <table data-elanous-screen-cells className="mt-1 border-collapse font-mono text-foreground">
              <tbody>{prompt.cells.rows.map((row, r) => <tr key={r}>{row.map((text, c) => {
                const added = prompt.cells?.added.includes(`${String.fromCharCode(65 + c)}${r + 1}`);
                return <td key={c} data-added={added || undefined} className={`border border-border px-2 py-0.5 ${added ? 'bg-primary/10 font-semibold' : ''}`}>{text}</td>;
              })}</tr>)}</tbody>
            </table>
            {prompt.cells.added.length > 0 && <div className="mt-1">{t('Highlighted cells are not in your message. Elanous added them.')}</div>}
          </div>
        )}
        {prompt.sites && prompt.sites.length > 0 && <div>{t('Sites:')} {prompt.sites.map(site => site.startsWith('https://') ? new URL(site).host : site).join(', ')}</div>}
        {!prompt.cells?.file && <div>{t('Save:')} {t(prompt.save ? 'Yes (Ctrl+S)' : 'No')}</div>}
        <div>{t(prompt.cells?.file ? 'This approval covers this one file, once.' : 'This approval covers this window, once. Elanous asks again if the window or the list changes.')}</div>
        {prompt.disclosure && (
          <div className="mt-2 rounded border border-border/60 bg-muted/40 p-2">
            <div className="font-medium text-foreground">{t(prompt.disclosure.title)}</div>
            {prompt.disclosure.lines.map((line, i) => <div key={i}>{disclosureLine(line)}</div>)}
          </div>
        )}
      </div>
      <div className="mt-3 flex items-center gap-2">
        <button type="button" onClick={onApprove} data-elanous-action="screen-approve" className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90">{t('Approve once')}</button>
        <button type="button" onClick={onDecline} data-elanous-action="screen-decline" className="rounded-md border border-border px-3 py-1 text-xs hover:bg-muted">{t('Cancel')}</button>
      </div>
    </section>
  );
}
