'use client';

// 새 노트 생성 (OP3c · 2026-07-09) — 빈 노트 / 템플릿 적용 / 오늘 데일리노트.
// iPad 데일리노트·템플릿 이식. 백엔드 /v1/vault/{templates,template-expand,file}.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';
import { Button } from '@/components/ui/button';
import { VaultApi, type VaultTemplate } from '@/lib/vault-api';

function todayStamp(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function NewNoteDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (path: string) => void }) {
  const t = useWords();
  const { client } = useDaemon();
  const api = useMemo(() => new VaultApi(client), [client]);
  const [title, setTitle] = useState('');
  const [templates, setTemplates] = useState<VaultTemplate[]>([]);
  const [tpl, setTpl] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { void api.templates().then((r) => setTemplates(r.templates ?? [])).catch(() => {}); }, [api]);

  const create = useCallback(async (opts: { daily?: boolean } = {}) => {
    setBusy(true); setErr(null);
    try {
      const name = opts.daily ? todayStamp() : title.trim();
      if (!name) { setErr('Give the note a title.'); setBusy(false); return; }
      let markdown = `# ${name}\n\n`;
      if (tpl) {
        const ex = await api.templateExpand(tpl, name);
        if (ex.content) markdown = ex.content;
      } else if (opts.daily) {
        markdown = `# ${name}\n\n## 오늘\n\n- \n`;
      }
      const path = opts.daily ? `Daily/${name}.md` : `${name}.md`;
      const r = await api.writeNote({ path, content: markdown, createOnly: true });
      if (r.error) { setErr(r.error === 'file_exists' ? 'A note with this title is already there.' : 'The note could not be made. Try again in a moment.'); setBusy(false); return; }
      onCreated(path);
    } catch { setErr('The note could not be made. Try again in a moment.'); setBusy(false); }
  }, [api, title, tpl, onCreated]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={onClose}>
      <div className="w-full max-w-md rounded-lg border border-border bg-card p-4 shadow-xl" role="dialog" aria-modal="true" aria-label={t('New note')} onClick={(e) => e.stopPropagation()}>
        <h2 className="mb-3 text-sm font-semibold">{t('New note')}</h2>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void create(); }}
          aria-label={t('Title')}
          placeholder={t('Title')}
          autoFocus
          className="mb-3 h-8 w-full rounded-lg border border-input bg-card px-2.5 text-sm"
        />
        {templates.length > 0 && (
          <select value={tpl} onChange={(e) => setTpl(e.target.value)} aria-label={t('Template')} className="mb-3 h-8 w-full rounded-lg border border-input bg-card px-2.5 text-sm">
            <option value="">{t('No template')}</option>
            {templates.map((template) => <option key={template.relPath} value={template.relPath}>{template.name}</option>)}
          </select>
        )}
        {err && <p className="mb-2 text-xs text-destructive" role="alert">{t(err)}</p>}
        <div className="flex items-center gap-2">
          <Button onClick={() => void create()} disabled={busy || !title.trim()}>{t('Make')}</Button>
          <Button variant="outline" onClick={() => void create({ daily: true })} disabled={busy}>{t('Note for today')}</Button>
          <Button variant="ghost" className="ml-auto" onClick={onClose}>{t('Cancel')}</Button>
        </div>
      </div>
    </div>
  );
}
