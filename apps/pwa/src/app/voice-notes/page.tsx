'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { PageFrame } from '@/components/shell/PageFrame';
import { PlainError } from '@/components/shell/PlainError';
import { ProblemLine } from '@/components/shell/ProblemLine';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useWords, type Words } from '@/lib/screen-words';
import { groupVoiceNotes, memberMediaStorageKey, type VoiceNote, type VoiceTimelineEntry } from '@/lib/voice-note-library';

interface Folder { id: string; name: string; parentId: string | null }
type MediaEntry = Exclude<VoiceTimelineEntry, { kind: 'marker' }>;

const FIELD = 'flex flex-col gap-1 text-xs';
const BOX = 'h-8 rounded-lg border border-input bg-card px-2.5 text-sm';

function timelineLabel(entry: VoiceTimelineEntry, t: Words): string {
  switch (entry.kind) {
    case 'voice': return t('Voice');
    case 'photo': return t('Photo');
    case 'video': return t('Video');
    case 'marker': return `${t('Mark')}: ${entry.label}`;
  }
}

function MediaPreview({ entry, base, token, appSlug, memberId }: {
  entry: MediaEntry; base: string; token: string; appSlug: string; memberId: string;
}) {
  const t = useWords();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    setError('');
    const key = memberMediaStorageKey(entry.mediaRef, memberId);
    if (!key || !appSlug) { setError('The recording is not connected.'); return; }
    const target = new URL(`/v1/apps/${encodeURIComponent(appSlug)}/storage`, base || window.location.origin);
    target.searchParams.set('key', key);
    let active = true;
    let objectUrl = '';
    void fetch(target, { credentials: 'include', headers: token ? { authorization: `Bearer ${token}` } : {} }).then(async (response) => {
      if (!response.ok) throw new Error('The recording could not be opened. Try again in a moment.');
      objectUrl = URL.createObjectURL(await response.blob());
      if (active) setUrl(objectUrl);
    }).catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [appSlug, base, entry.mediaRef, memberId, open, token]);
  return <span className="block">
    {!open && <button type="button" className="text-link underline underline-offset-4" onClick={() => setOpen(true)}>{t('Open the recording')}</button>}
    {error && <ProblemLine said={t(error) === error ? 'The recording could not be opened. Try again in a moment.' : error} raw={t(error) === error ? error : null} />}
    {url && (entry.kind === 'voice' ? <audio controls src={url} aria-label={t('Recording')} />
      : entry.kind === 'photo' ? <img src={url} alt={t('Photo taken while recording')} className="max-h-64 rounded-lg" />
        : <video controls src={url} className="max-h-64" aria-label={t('Video taken while recording')} />)}
  </span>;
}

function ClassDateEditor({ note, onSave }: { note: VoiceNote; onSave: (value: string) => void }) {
  const t = useWords();
  const [value, setValue] = useState(note.raw.classDate ?? note.raw.recordedDate ?? '');
  return <label className="flex flex-col gap-1 text-xs"><span className="font-medium">{t('Class day')}</span>
    <span className="flex gap-2"><input type="date" className="h-8 rounded-lg border border-input bg-card px-2.5 text-sm" value={value}
      onChange={(event) => setValue(event.target.value)} />
      <Button type="button" variant="outline" disabled={!value || value === note.raw.classDate}
        onClick={() => onSave(value)}>{t('Save')}</Button></span>
  </label>;
}

export default function VoiceNotesPage() {
  const { sessionId } = useDaemon();
  return <VoiceNotesContent key={sessionId} />;
}

function VoiceNotesContent() {
  const t = useWords();
  const { config, sessionId } = useDaemon();
  const [notes, setNotes] = useState<VoiceNote[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [selectedFolder, setSelectedFolder] = useState('all');
  const [newFolder, setNewFolder] = useState('');
  const [folderName, setFolderName] = useState('');
  const [parentFolder, setParentFolder] = useState('');
  const [vaultFolder, setVaultFolder] = useState('Voice Notes');
  const [appSlug, setAppSlug] = useState('');
  const [memberId, setMemberId] = useState('');
  const [loadedSession, setLoadedSession] = useState('');
  const [message, setMessage] = useState('Loading voice notes…');
  const [unread, setUnread] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const base = config.baseUrl;
  const request = useCallback(async (path: string, method = 'GET', body?: unknown, failed = 'The voice notes could not be read. Check that Elanous is running, then press Try again.') => {
    const response = await fetch(new URL(path, base || window.location.origin), {
      method, credentials: 'include', headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).catch(() => { throw new Error(failed); });
    const value = await response.json().catch(() => { if (response.status !== 401) throw new Error(failed); return {}; }) as Record<string, unknown>;
    if (!response.ok) {
      if (response.status === 401) throw new Error('Sign in as a member to see your voice notes.');
      if (value.error === 'obsidian-vault-unavailable') throw new Error('No Obsidian vault is connected. Connect its folder in Settings, then send it again.');
      if (value.error === 'file_exists') throw new Error('The vault already has this file. Look at it, or choose another folder.');
      throw new Error(failed);
    }
    return value;
  }, [base]);

  useEffect(() => {
    setLoadedSession('');
    setNotes([]);
    setFolders([]);
    setSelectedFolder('all');
    setNewFolder('');
    setFolderName('');
    setParentFolder('');
    setMemberId('');
    setAppSlug('');
    setUnread(false);
    if (!sessionId) { setMessage('Sign in as a member to see your voice notes.'); return; }
    setMessage('Loading voice notes…');
    let active = true;
    void Promise.all([request('/v1/members'), request('/v1/scraps'), request('/v1/scrap-folders')]).then(([profile, saved, directory]) => {
      if (!active) return;
      const member = profile.member as { id?: string } | undefined;
      if (!member?.id) throw new Error('Sign in as a member to see your voice notes.');
      const slot = profile.appSlot as { appSlug?: string } | undefined;
      setMemberId(member.id);
      setAppSlug(slot?.appSlug ?? '');
      setNotes((saved.scraps ?? []) as VoiceNote[]);
      setFolders((directory.folders ?? []) as Folder[]);
      setMessage('');
      setLoadedSession(sessionId);
    }).catch((error: unknown) => { if (active) {
      setNotes([]);
      setFolders([]);
      setMemberId('');
      setAppSlug('');
      setLoadedSession('');
      setUnread(true);
      setMessage(error instanceof Error ? error.message : String(error));
    } });
    return () => { active = false; };
  }, [request, refresh, sessionId]);

  const visibleNotes = useMemo(() => loadedSession === sessionId && sessionId ? notes : [], [loadedSession, notes, sessionId]);
  const visibleFolders = useMemo(() => loadedSession === sessionId && sessionId ? folders : [], [folders, loadedSession, sessionId]);
  const groups = useMemo(() => groupVoiceNotes(visibleNotes.filter((note) => selectedFolder === 'all'
    || (selectedFolder === 'unfiled' ? !note.folderId : note.folderId === selectedFolder))), [visibleNotes, selectedFolder]);

  useEffect(() => {
    const folder = visibleFolders.find((item) => item.id === selectedFolder);
    setFolderName(folder?.name ?? '');
    setParentFolder(folder?.parentId ?? '');
  }, [visibleFolders, selectedFolder]);

  const change = async (path: string, method: string, body: unknown, success: string, failed: string) => {
    try { await request(path, method, body, failed); setMessage(success); setRefresh((value) => value + 1); }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  };

  return <main><PageFrame title={t('Voice notes')} lead={t('Sorted by the day of the recording, with the photos taken at the time.')}>
    {message && <div className="flex flex-wrap items-center gap-3">
      <p role="status" className="text-sm text-muted-foreground">{t(message)}</p>
      {unread && <Button type="button" variant="outline" onClick={() => setRefresh((value) => value + 1)}>{t('Try again')}</Button>}
    </div>}
    <section className="flex flex-wrap items-end gap-3" aria-label={t('Folder')}>
      <label className={FIELD}><span className="font-medium">{t('Folder')}</span>
        <select className={BOX} value={selectedFolder} onChange={(event) => setSelectedFolder(event.target.value)}>
          <option value="all">{t('All notes')}</option><option value="unfiled">{t('No folder')}</option>
          {visibleFolders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
        </select>
      </label>
      <label className={FIELD}><span className="font-medium">{t('New folder')}</span>
        <Input value={newFolder} onChange={(event) => setNewFolder(event.target.value)} maxLength={80} />
      </label>
      <Button type="button" variant="outline" disabled={!newFolder.trim()}
        onClick={() => { void change('/v1/scrap-folders', 'POST', { name: newFolder.trim() }, 'Folder made.', 'The folder was not made. Try again in a moment.'); setNewFolder(''); }}>{t('Make')}</Button>
    </section>
    {visibleFolders.some((folder) => folder.id === selectedFolder) && <section className="flex flex-wrap items-end gap-3" aria-label={t('Change this folder')}>
      <label className={FIELD}><span className="font-medium">{t('Folder name')}</span>
        <Input value={folderName} onChange={(event) => setFolderName(event.target.value)} maxLength={80} />
      </label>
      <label className={FIELD}><span className="font-medium">{t('Inside the folder')}</span>
        <select className={BOX} value={parentFolder} onChange={(event) => setParentFolder(event.target.value)}>
          <option value="">{t('None')}</option>
          {visibleFolders.filter((folder) => folder.id !== selectedFolder).map((folder) =>
            <option key={folder.id} value={folder.id}>{folder.name}</option>)}
        </select>
      </label>
      <Button type="button" variant="outline" disabled={!folderName.trim()}
        onClick={() => { void change(`/v1/scrap-folders/${selectedFolder}`, 'PATCH', { name: folderName.trim(), parentId: parentFolder || null }, 'Folder changed.', 'The folder was not changed. Try again in a moment.'); }}>{t('Change this folder')}</Button>
    </section>}
    <section className="space-y-1 text-xs" aria-label={t('Folder in your Obsidian vault')}>
      <label htmlFor="vault-folder" className="font-medium">{t('Folder in your Obsidian vault')}</label>
      <Input id="vault-folder" value={vaultFolder} onChange={(event) => setVaultFolder(event.target.value)} />
      <p className="text-muted-foreground">{t('A file is made in the vault only when you press «Send to Obsidian».')}</p>
    </section>
    {groups.length === 0 && !message && <p className="text-sm text-muted-foreground">{t('No voice notes in this folder.')}</p>}
    {groups.map(({ day, notes: dayNotes }) => <section key={day} className="space-y-3" aria-label={day === 'unknown' ? t('Day not known') : day}>
      <h2 className="text-sm font-semibold">{day === 'unknown' ? t('Day not known') : day}</h2>
      {dayNotes.map((note) => <article key={note.id} className="space-y-3 rounded-lg border border-border bg-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div><h3 className="text-sm font-semibold">{note.raw.text?.split('\n')[0] || note.card?.title || t('Voice note')}</h3>
            <p className="text-xs text-muted-foreground">{note.raw.recordedTimeZone ?? t('Time zone not known')} · {t('Class day')} {note.raw.classDate ?? t('not set')}</p></div>
          <span className="text-xs text-muted-foreground">{note.status === 'failed' ? (note.failure?.stage === 'extract' ? t('Could not be written down') : t('Could not be summed up')) : note.status === 'absorbed' ? t('Saved') : t('Working on it')}</span>
        </div>
        {note.failure && <PlainError raw={note.failure.reason}>{t('This note was not finished. The recording is kept.')}</PlainError>}
        {note.raw.text && <section className="text-sm"><h4 className="text-xs font-medium text-muted-foreground">{t('Summary')}</h4><p className="whitespace-pre-wrap">{note.raw.text}</p></section>}
        <ol className="space-y-1 text-sm">{(note.raw.timeline ?? (note.raw.mediaRef ? [{ t: 0, kind: 'voice' as const, mediaRef: note.raw.mediaRef, mime: note.raw.mime ?? 'audio/mp4' }] : [])).map((entry, index) => <li key={`${entry.kind}-${entry.t}-${index}`}>
          {Math.floor(entry.t / 60_000)}:{String(Math.floor(entry.t / 1000) % 60).padStart(2, '0')} · {timelineLabel(entry, t)}
          {entry.kind !== 'marker' && <MediaPreview entry={entry} base={base} token={config.token} appSlug={appSlug} memberId={memberId} />}
        </li>)}</ol>
        <div className="flex flex-wrap items-end gap-2 text-sm">
          <ClassDateEditor note={note} onSave={(value) => { void change(`/v1/scraps/${note.id}/class-date`, 'PATCH', { classDate: value }, 'Class day changed. The day of the recording stays.', 'The class day was not saved. Try again in a moment.'); }} />
          <label className={FIELD}><span className="font-medium">{t('Folder')}</span>
            <select className={BOX} value={note.folderId ?? 'unfiled'}
              onChange={(event) => { void change(`/v1/scraps/${note.id}/folder`, 'PATCH', { folderId: event.target.value === 'unfiled' ? null : event.target.value }, 'Moved to the folder.', 'The note was not moved. Try again in a moment.'); }}>
              <option value="unfiled">{t('No folder')}</option>{visibleFolders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
            </select>
          </label>
          <Button type="button" variant="outline" disabled={note.status !== 'absorbed' || !vaultFolder.trim()}
            onClick={() => { void change(`/v1/scraps/${note.id}/export`, 'POST', { vaultId: 'configured', vaultRelativeFolder: vaultFolder.trim() }, 'Sent to Obsidian.', 'The note was not sent to Obsidian. Try again in a moment.'); }}>{t('Send to Obsidian')}</Button>
        </div>
        {note.exports?.map((receipt) => <p key={receipt.path} className="text-xs text-muted-foreground">{t('Sent to Obsidian:')} {receipt.path}</p>)}
      </article>)}
    </section>)}
  </PageFrame></main>;
}
