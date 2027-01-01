'use client';

// DOCS-BROKEN-FILE-HEALS — shows why a document could not be opened, where the fault is, the raw text folded,
// and one fitting action: last kept copy, JSON repair proposal with diff before writing, or asking AI for mermaid.
import { useEffect, useMemo, useState } from 'react';
import { create, write, type DocKind, type DocsClient } from '@/lib/design/design-docs-client';
import { readDraft } from '@/lib/design/doc-drafts';
import { drawingDrafts } from '@/lib/design/doc-drafts-idb';
import { brokenBackupPath, diffLines, type DocDiagnosis } from '@/lib/design/doc-repair';
import { readDrawing } from '@/lib/design/excalidraw-file';
import { readCanvas } from '@/lib/design/json-canvas';
import { useWords } from '@/lib/screen-words';

interface BrokenDocProps {
  readonly client: DocsClient;
  readonly path: string;
  readonly kind: DocKind;
  readonly rawText: string | null;
  readonly version: string | null;
  readonly diagnosis: DocDiagnosis;
  readonly onRepaired: () => void;
  readonly onAskAi?: (path: string, rawText: string, diagnosis: DocDiagnosis) => void;
}

export function BrokenDoc({ client, path, kind, rawText, version, diagnosis, onRepaired, onAskAi }: BrokenDocProps) {
  const t = useWords();
  const [keptText, setKeptText] = useState<string | null>(null);
  const [proposing, setProposing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aiNote, setAiNote] = useState(false);

  useEffect(() => {
    let live = true;
    setKeptText(null);
    if (client.lookOnly || diagnosis.binary) return;
    if (kind === 'excalidraw') {
      void drawingDrafts(path).then((drafts) => {
        if (!live) return;
        const valid = drafts.find((one) => one.text !== rawText && readDrawing(one.text) !== null);
        if (valid) setKeptText(valid.text);
      }).catch(() => undefined);
    } else if (kind === 'canvas') {
      const draft = readDraft(path);
      if (draft && draft.text !== rawText && readCanvas(draft.text) !== null) setKeptText(draft.text);
    }
    return () => { live = false; };
  }, [client.lookOnly, diagnosis.binary, kind, path, rawText]);

  const proposed = useMemo(() => {
    if (keptText !== null) return { text: keptText, summary: 'Last kept copy in this browser' };
    if (diagnosis.repair) return diagnosis.repair;
    return null;
  }, [diagnosis.repair, keptText]);

  const diff = useMemo(() => {
    if (!proposing || !proposed || rawText === null) return [];
    return diffLines(rawText, proposed.text);
  }, [proposing, proposed, rawText]);

  const applyRepair = async (): Promise<void> => {
    if (!proposed || rawText === null || version === null || saving || client.lookOnly) return;
    setSaving(true);
    setError(null);
    try {
      let backup = brokenBackupPath(path);
      let backedUp = await create(client, backup, rawText);
      if (!backedUp.ok && backedUp.reason === 'exists') {
        backup = `${brokenBackupPath(path)}-${Date.now().toString(36)}`;
        backedUp = await create(client, backup, rawText);
      }
      if (!backedUp.ok) {
        setError('The repaired file could not be saved. Try again.');
        return;
      }
      const written = await write(client, path, proposed.text, version);
      if (!written.ok) {
        setError('The repaired file could not be saved. Try again.');
        return;
      }
      onRepaired();
    } catch {
      setError('The repaired file could not be saved. Try again.');
    } finally {
      setSaving(false);
    }
  };

  const canFix = !client.lookOnly && !diagnosis.binary;
  const secondaryBtn = 'h-8 rounded-lg border border-input bg-card px-3 text-[13px] font-medium disabled:opacity-40 max-sm:h-11';
  const primaryBtn = 'h-8 rounded-lg bg-primary px-3 text-[13px] font-medium text-primary-foreground disabled:opacity-40 max-sm:h-11';

  return (
    <div data-el="design.docs.broken" role="alert" className="mx-auto max-w-2xl space-y-4 p-6 text-sm">
      <div className="space-y-1">
        <p data-el="design.docs.broken.reason" className="font-semibold text-foreground">{t(diagnosis.reason)}</p>
        {diagnosis.line !== null && (
          <p data-el="design.docs.broken.place" className="text-xs text-muted-foreground">
            {diagnosis.column !== null
              ? t('Line {line}, column {column}', { line: diagnosis.line, column: diagnosis.column })
              : t('Line {line}', { line: diagnosis.line })}
          </p>
        )}
      </div>

      {canFix && keptText !== null && !proposing && (
        <div>
          <button type="button" data-el="design.docs.broken.propose" onClick={() => setProposing(true)} className={primaryBtn}>
            {t('View last kept copy')}
          </button>
        </div>
      )}

      {canFix && keptText === null && diagnosis.repair !== null && !proposing && (
        <div>
          <button type="button" data-el="design.docs.broken.propose" onClick={() => setProposing(true)} className={primaryBtn}>
            {t('Try to fix')}
          </button>
        </div>
      )}

      {canFix && keptText === null && diagnosis.repair === null && kind === 'mermaid' && (
        <div className="space-y-2">
          <button type="button" data-el="design.docs.broken.propose" onClick={() => {
            if (onAskAi && rawText !== null) onAskAi(path, rawText, diagnosis);
            else setAiNote(true);
          }} className={primaryBtn}>
            {t('Ask AI to fix')}
          </button>
          {aiNote && <p className="text-xs text-muted-foreground">{t('AI repair request was prepared for this diagram.')}</p>}
        </div>
      )}

      {proposing && proposed && (
        <div data-el="design.docs.broken.diff" className="space-y-3 rounded-lg border border-border bg-card p-4">
          <p className="font-medium">{t('Proposed repair')}</p>
          <p className="text-xs text-muted-foreground">{t(proposed.summary)}</p>
          <p className="text-xs text-muted-foreground">{t('The broken file will be kept beside it.')}</p>
          <pre className="max-h-60 overflow-auto rounded-md border border-border bg-muted p-2 font-mono text-xs leading-relaxed">
            {diff.map((line, index) => (
              <div key={index} className={
                line.kind === 'add' ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : line.kind === 'remove' ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                    : 'text-muted-foreground'
              }>
                {line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '- ' : '  '}{line.text}
              </div>
            ))}
          </pre>
          {error && <p data-el="design.docs.broken.error" className="text-xs text-destructive">{t(error)}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" data-el="design.docs.broken.apply" disabled={saving || version === null} onClick={() => void applyRepair()} className={primaryBtn}>
              {t(saving ? 'Saving repair…' : 'Save repaired file')}
            </button>
            <button type="button" data-el="design.docs.broken.cancel" disabled={saving} onClick={() => { setProposing(false); setError(null); }} className={secondaryBtn}>
              {t('Cancel')}
            </button>
          </div>
        </div>
      )}

      {diagnosis.binary && (
        <p className="text-xs text-muted-foreground">{t('No repair is available for this file.')}</p>
      )}

      {rawText !== null && !diagnosis.binary && (
        <details data-el="design.docs.broken.raw" className="rounded-lg border border-border bg-card p-3 text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground">{t('Original file')}</summary>
          <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-all font-mono text-xs">{rawText}</pre>
        </details>
      )}
    </div>
  );
}
