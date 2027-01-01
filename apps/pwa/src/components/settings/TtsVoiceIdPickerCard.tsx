'use client';

// M2-2b-v2 (PLAN-friction-free-model-selection-ux-2026-05-12 · Phase 2) —
// TTS Voice ID per-context picker with ElevenLabs library browser.
//
// Builds on the M2-2b MVP text-input card. Adds:
//   - Search box that filters the daemon-provided voice library
//   - Voice catalog row with metadata (accent · gender · category)
//   - 1-click preview (▶) playing previewUrl via HTML5 audio
//   - Recently-used voices shortcut (top 5 across all contexts)
//   - "Configure API key" hint when daemon reports configured:false
//
// Per-context mapping (default · chat · digest · alert · discord) is
// unchanged from M2-2b — each context row now shows the chosen voice
// as a name+badge (instead of raw id) when the library is loaded.

import { useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useWords } from '@/lib/screen-words';
import { SettingsCard, SyncNote } from './SettingsCard';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { debugLog } from '@/lib/debug';
import {
  fetchVoiceLibrary,
  filterVoices,
  loadRecentVoiceIds,
  rememberRecentVoiceId,
  type VoiceLibrary,
  type VoiceLibraryEntry,
} from '@/lib/elevenlabs-voices';
import {
  pushTtsVoiceMappingToDaemon,
  type DaemonHttpConfig,
  type SyncStatus,
  type TtsVoiceMappingPatch,
} from '@/lib/model-tier-sync';

interface ContextRow {
  key: 'default' | 'chat' | 'digest' | 'alert' | 'discord';
  label: string;
  hint: string;
}

const CONTEXT_ROWS: readonly ContextRow[] = [
  { key: 'default', label: 'Default',       hint: 'When nothing else is chosen' },
  { key: 'chat',    label: 'Chat reply',    hint: 'Answers read aloud in chat' },
  { key: 'digest',  label: 'Morning digest', hint: 'The daily summary' },
  { key: 'alert',   label: 'Push alerts',   hint: 'Alerts that speak' },
  { key: 'discord', label: 'Discord bot',   hint: 'Voice channels and voice replies in Discord' },
] as const;

type Mapping = Partial<Record<ContextRow['key'], string>>;

const STORAGE_KEY = 'elanous.tts-voice-map';

function loadLocalMapping(): Mapping {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Mapping;
    const out: Mapping = {};
    for (const row of CONTEXT_ROWS) {
      const v = parsed[row.key];
      if (typeof v === 'string' && v.trim().length > 0) out[row.key] = v.trim();
    }
    return out;
  } catch { return {}; }
}

function saveLocalMapping(map: Mapping): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(map)); }
  catch { /* quota / private mode */ }
}

function clearLocalMapping(): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try { localStorage.removeItem(STORAGE_KEY); }
  catch { /* ignore */ }
}

function describeVoice(v: VoiceLibraryEntry): string {
  const tags = [v.gender, v.accent, v.category].filter(Boolean).join(' · ');
  return tags || 'voice';
}

export function TtsVoiceIdPickerCard(): React.ReactNode {
  const t = useWords();
  const { config } = useDaemon();
  const httpCfg: DaemonHttpConfig = useMemo(() => ({
    baseUrl: config.baseUrl,
    ...(config.token ? { token: config.token } : {}),
  }), [config.baseUrl, config.token]);

  const [mapping, setMapping] = useState<Mapping>(loadLocalMapping);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('idle');

  // Library state — populated from daemon. Null = not yet fetched
  // (or PWA is offline / daemon unreachable).
  const [library, setLibrary] = useState<VoiceLibrary | null>(null);

  // Search + per-context catalog visibility.
  const [search, setSearch] = useState('');
  const [browsingFor, setBrowsingFor] = useState<ContextRow['key'] | null>(null);

  // Recently-used voice ids (top of catalog list).
  const [recent, setRecent] = useState<string[]>(loadRecentVoiceIds);

  // Preview audio — single shared element so playing one auto-stops
  // the previous.
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [previewing, setPreviewing] = useState<string | null>(null);

  useEffect(() => {
    setMapping(loadLocalMapping());
    setRecent(loadRecentVoiceIds());
    let cancelled = false;
    void (async () => {
      const lib = await fetchVoiceLibrary(httpCfg);
      if (cancelled) return;
      setLibrary(lib);
      setSyncStatus(lib === null ? 'offline' : 'synced');
    })();
    return () => { cancelled = true; };
  }, [httpCfg]);

  const voiceById = useMemo(() => {
    const map = new Map<string, VoiceLibraryEntry>();
    if (library) for (const v of library.voices) map.set(v.id, v);
    return map;
  }, [library]);

  const filteredVoices = useMemo(() => {
    if (!library) return [];
    return filterVoices(library.voices, search);
  }, [library, search]);

  const applyVoiceToContext = async (ctx: ContextRow['key'], voiceId: string | null) => {
    const trimmed = (voiceId ?? '').trim();
    const next: Mapping = { ...mapping };
    if (trimmed) next[ctx] = trimmed;
    else delete next[ctx];
    setMapping(next);
    saveLocalMapping(next);
    if (trimmed) {
      rememberRecentVoiceId(trimmed);
      setRecent(loadRecentVoiceIds());
    }
    setSyncStatus('syncing');
    debugLog('settings.tts-voice.apply', { context: ctx, voiceId: trimmed || null });
    const patch: TtsVoiceMappingPatch = { [ctx]: trimmed || null };
    const status = await pushTtsVoiceMappingToDaemon(httpCfg, patch);
    setSyncStatus(status);
  };

  const resetAll = async () => {
    setMapping({});
    clearLocalMapping();
    setSyncStatus('syncing');
    debugLog('settings.tts-voice.reset-all');
    const status = await pushTtsVoiceMappingToDaemon(httpCfg, {
      default: null, chat: null, digest: null, alert: null, discord: null,
    });
    setSyncStatus(status);
  };

  const playPreview = (voice: VoiceLibraryEntry) => {
    if (!voice.previewUrl) return;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
    }
    const a = new Audio(voice.previewUrl);
    audioRef.current = a;
    setPreviewing(voice.id);
    a.addEventListener('ended', () => setPreviewing((cur) => cur === voice.id ? null : cur));
    a.addEventListener('error', () => setPreviewing((cur) => cur === voice.id ? null : cur));
    void a.play().catch(() => setPreviewing((cur) => cur === voice.id ? null : cur));
    debugLog('settings.tts-voice.preview', { voiceId: voice.id });
  };

  const stopPreview = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
      audioRef.current = null;
    }
    setPreviewing(null);
  };

  const anyMapped = Object.keys(mapping).length > 0;
  const showCatalog = browsingFor !== null;
  const libraryReady = library !== null && library.voices.length > 0;

  return (
    <SettingsCard
      data-testid="tts-voice-id-picker-card"
      title={t('Whose voice speaks')}
      lead={t('A different voice for each place. Choose one from the ElevenLabs library, or paste its id.')}
      actions={(
        <>
          <SyncNote status={syncStatus} testId="tts-voice-sync-status" />
          <Button type="button" variant="ghost" onClick={resetAll} disabled={!anyMapped} data-testid="tts-voice-reset-all">
            {t('Reset all')}
          </Button>
        </>
      )}
    >

      {library && !library.configured && (
        <p className="text-xs text-amber-700 dark:text-amber-400" data-testid="tts-voice-library-unconfigured">
          {t('To choose from the library, save an ElevenLabs key first:')} <code className="font-mono">elanous config set-secret elevenlabs.apiKey &lt;key&gt;</code>
        </p>
      )}

      <div className="divide-y divide-border" data-testid="tts-voice-rows">
        {CONTEXT_ROWS.map((row) => {
          const current = mapping[row.key];
          const currentVoice = current ? voiceById.get(current) : undefined;
          return (
            <div key={row.key} className="py-3 first:pt-0 last:pb-0">
              <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
                <span className="font-medium" data-testid={`tts-voice-row-${row.key}-label`}>
                  {t(row.label)}
                  <span className="ml-2 text-xs font-normal text-muted-foreground">{t(row.hint)}</span>
                </span>
                {currentVoice && (
                  <span className="text-[11px] text-muted-foreground" data-testid={`tts-voice-row-${row.key}-current-name`}>
                    {currentVoice.name}
                    {' '}<span className="opacity-60">· {describeVoice(currentVoice)}</span>
                  </span>
                )}
                {current && !currentVoice && (
                  <span className="font-mono text-[11px] text-muted-foreground" data-testid={`tts-voice-row-${row.key}-current`}>
                    {current}
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <Input
                  defaultValue={current ?? ''}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v !== (current ?? '')) void applyVoiceToContext(row.key, v || null);
                  }}
                  aria-label={t('Voice id for {name}', { name: t(row.label) })}
                  placeholder={t('Voice id')}
                  data-testid={`tts-voice-row-${row.key}-input`}
                />
                <Button
                  type="button"
                  variant={browsingFor === row.key ? 'default' : 'outline'}
                  onClick={() => setBrowsingFor(browsingFor === row.key ? null : row.key)}
                  disabled={!libraryReady}
                  data-testid={`tts-voice-row-${row.key}-browse`}
                  title={libraryReady ? undefined : t('The library is not loaded')}
                >
                  {t('Browse')}
                </Button>
                {currentVoice?.previewUrl && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => previewing === currentVoice.id ? stopPreview() : playPreview(currentVoice)}
                    data-testid={`tts-voice-row-${row.key}-preview`}
                  >
                    {previewing === currentVoice.id ? t('Stop') : t('Listen')}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => applyVoiceToContext(row.key, null)}
                  disabled={!current}
                  data-testid={`tts-voice-row-${row.key}-clear`}
                >
                  {t('Clear')}
                </Button>
              </div>
            </div>
          );
        })}
      </div>

      {showCatalog && libraryReady && (
        <div
          className="border-t border-border pt-3"
          data-testid="tts-voice-library-catalog"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label={t('Search voices')}
              placeholder={t('Search voices')}
              data-testid="tts-voice-library-search"
            />
            <Button
              type="button"
              variant="ghost"
              onClick={() => setBrowsingFor(null)}
              data-testid="tts-voice-library-close"
            >
              {t('Close')}
            </Button>
          </div>

          {recent.length > 0 && !search && (
            <div className="mb-2" data-testid="tts-voice-recent-row">
              <p className="mb-1 text-xs text-muted-foreground">{t('Recently used')}</p>
              <div className="flex flex-wrap gap-1">
                {recent.map((id) => {
                  const v = voiceById.get(id);
                  if (!v) return null;
                  return (
                    <button
                      key={id}
                      type="button"
                      className="rounded-full border border-border px-2.5 py-0.5 text-xs hover:bg-muted"
                      onClick={() => browsingFor && applyVoiceToContext(browsingFor, id)}
                      data-testid={`tts-voice-recent-${id}`}
                    >
                      {v.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <p className="mb-1 text-xs text-muted-foreground">
            {t('{count} voices', { count: filteredVoices.length })}
          </p>
          <div
            className="max-h-64 divide-y divide-border overflow-y-auto pr-1"
            data-testid="tts-voice-library-list"
          >
            {filteredVoices.slice(0, 50).map((v) => {
              const isPreviewingThis = previewing === v.id;
              return (
                <div
                  key={v.id}
                  className="flex items-center justify-between gap-2 py-1.5 text-sm"
                  data-testid={`tts-voice-library-row-${v.id}`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{v.name}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {describeVoice(v)}
                      {v.description && <span> · {v.description}</span>}
                    </div>
                  </div>
                  {v.previewUrl && (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => isPreviewingThis ? stopPreview() : playPreview(v)}
                      data-testid={`tts-voice-library-preview-${v.id}`}
                    >
                      {isPreviewingThis ? t('Stop') : t('Listen')}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => browsingFor && applyVoiceToContext(browsingFor, v.id)}
                    data-testid={`tts-voice-library-apply-${v.id}`}
                  >
                    {t('Use this voice')}
                  </Button>
                </div>
              );
            })}
            {filteredVoices.length > 50 && (
              <p className="text-center text-[11px] text-muted-foreground">
                {t('The first 50 of {count}. Search to see others.', { count: filteredVoices.length })}
              </p>
            )}
            {filteredVoices.length === 0 && (
              <p className="px-2 py-4 text-center text-[11px] text-muted-foreground">
                {t('No voice matches «{search}».', { search })}
              </p>
            )}
          </div>
        </div>
      )}

      {!libraryReady && (
        <p className="text-xs text-muted-foreground">{t('The voice library cannot be reached now. You can still paste a voice id.')}</p>
      )}
    </SettingsCard>
  );
}
