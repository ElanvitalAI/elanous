'use client';

// PR #2 — page-agnostic settings panel.
//
// 기존 `/settings` page.tsx 의 본문 전체를 컴포넌트로 추출.

import { SentenceWithCode } from '@/components/ui/SentenceWithCode';
import Link from 'next/link';
import { useKorean, useWords } from '@/lib/screen-words';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { useDesktopView } from '@/lib/use-desktop-view';
import { PageFrame, PageSection } from '@/components/shell/PageFrame';
import { PlainError } from '@/components/shell/PlainError';
import { PwaRolePicker } from '@/components/shell/PwaRolePicker';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useTheme, PWA_THEMES, THEME_LABELS } from '@/components/providers/ThemeProvider';
import {
  MERMAID_THEME_PREFERENCES,
  readMermaidThemePreference,
  writeMermaidThemePreference,
  type MermaidThemePreference,
} from '@/components/vault/mermaid-theme';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';
import {
  rotatePushcutSecret,
  listPushcutBindings,
  upsertPushcutBinding,
  deletePushcutBinding,
  generatePushcutToken,
  PUSHCUT_BINDING_CHANNEL,
  PUSHCUT_SECRET_ID,
  type PushcutBinding,
} from '@/lib/pushcut-runtime';
import { NoticeSettingsCard } from '@/components/notices/NoticeSettingsCard';
import { SELECT_CLASS, SettingsCard } from './SettingsCard';
import { DesktopAccountCard } from './DesktopAccountCard';
import { CrashNotesCard } from './CrashNotesCard';
import { SettingsBrokenNote } from './SettingsBrokenNote';
import { DesktopAdvancedCard } from './DesktopAdvancedCard';
import { DesignCloudCard } from '@/components/design/CloudChoice';
import { ChatCopyCard } from './ChatCopyCard';
import { MissingChatsCard } from './MissingChatsCard';
import { DesktopViewCard } from './DesktopViewCard';
import { ScreenSettingsCards } from './ScreenSettingsCards';
import { StageEffectsCard } from './StageEffectsCard';
import { TerminalLookCard } from './TerminalLookCard';
import { UiScaleCard } from './UiScaleCard';
import { WorkingPlaceCard } from './WorkingPlaceCard';
import { QuickSetupCard } from './QuickSetupCard';
import { LiveTalkCard } from './LiveTalkCard';
import { ObsidianSkillsCard } from './ObsidianSkillsCard';
import { ChildLlmPreferenceCard } from './ChildLlmPreferenceCard';
import { AnswerDepthCard } from './AnswerDepthCard';
import { WelcomeCard } from './WelcomeCard';
import { PhoneDiaryCard } from '../diary/PhoneDiaryPage';
import { AdvancedSetupMap } from './AdvancedSetupMap';
import { ConnectTokenCard } from './ConnectTokenCard';
import { PlatformConnectionsCard } from './PlatformConnectionsCard';
import { ChannelBotSetupCard } from './ChannelBotSetupCard';
import { OwnToolServersCard } from './OwnToolServers';
import { HouseDevicesCard } from './HouseDevicesCard';
import { GuestDayCard } from './GuestDayCard';
import { HOUSE_DEVICES_PATH } from '../../../../../src/device-door/house-devices-contract';
import { surfaceForwards } from '@/lib/daemon-config';
import { PushcutSettingsCard } from './PushcutSettingsCard';
import { IntentPanelSettingsCard } from './IntentPanelSettingsCard';
import { ChatRoutingCard } from './ChatRoutingCard';
import { FastReplyCard } from './FastReplyCard';
import { NotesMetricsCard } from './NotesMetricsCard';
import { OcrPrefsCard } from './OcrPrefsCard';
import { LlmHostsCard } from './LlmHostsCard';
import { SpokenAnswersCard } from './SpokenAnswersCard';
import { VoicePrefsCard } from './VoicePrefsCard';
import { LiveEyesLimitCard } from './LiveEyesLimitCard';
import { VoiceModelTierCard } from './VoiceModelTierCard';
import { LlmModelTierCard } from './LlmModelTierCard';
import { TtsModelTierCard } from './TtsModelTierCard';
import { TtsVoiceIdPickerCard } from './TtsVoiceIdPickerCard';
import { PresetCardGrid } from './PresetCardGrid';
import { LlmCatalogCard } from './LlmCatalogCard';
import { ProviderCatalogCard } from './ProviderCatalogCard';
import { BudgetGuardWatcher } from './BudgetGuardWatcher';
import { PersonaCard } from './PersonaCard';
import { WritingStyleCard } from './WritingStyleCard';
import { BuildInfoCard } from './BuildInfoCard';
import { VirtualPcsCard } from './VirtualPcsCard';

const PROVIDER_OPTIONS = ['', 'claude', 'gemini', 'grok', 'codex'];

export function MermaidThemeSelector() {
  const t = useWords();
  const [mermaidTheme, setMermaidTheme] = useState<MermaidThemePreference>(readMermaidThemePreference);
  const chooseMermaidTheme = (value: MermaidThemePreference) => {
    setMermaidTheme(value);
    writeMermaidThemePreference(value);
  };
  return (
    <SettingsCard title={t('Mermaid theme')} lead={t('Auto uses the light default diagram theme. A note’s init theme directive takes precedence.')}>
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('Mermaid theme')}>
        {MERMAID_THEME_PREFERENCES.map((choice) => (
          <Button
            key={choice}
            type="button"
            variant={mermaidTheme === choice ? 'default' : 'outline'}
            aria-pressed={mermaidTheme === choice}
            onClick={() => chooseMermaidTheme(choice)}
          >
            {choice === 'auto' ? t('Auto') : t(choice)}
          </Button>
        ))}
      </div>
    </SettingsCard>
  );
}

interface HealthState {
  status: 'idle' | 'loading' | 'ok' | 'error';
  sessions?: number;
  latencyMs?: number;
  error?: string;
  checkedAt?: number;
}

interface ToolSpec {
  name: string;
  description: string;
}

interface ToolsState {
  status: 'idle' | 'loading' | 'ok' | 'error';
  kind?: 'none' | 'readonly' | 'webterm';
  specs?: ToolSpec[];
  error?: string;
}

interface AuthTraceEntry {
  ts: number;
  method: string;
  path: string;
  ok: boolean;
  reason: string;
  sfs: string | null;
  origin: string | null;
  host: string | null;
  referer: string | null;
  hasBearer: boolean;
}

interface AuthTraceState {
  status: 'idle' | 'loading' | 'ok' | 'error';
  entries?: AuthTraceEntry[];
  error?: string;
  fetchedAt?: number;
}

interface ScreenshotState {
  status: 'idle' | 'loading' | 'ok' | 'none' | 'error';
  objectUrl?: string;
  error?: string;
  fetchedAt?: number;
}

interface PushcutState {
  /** `idle` until first list call · `loading` during refresh ·
   *  `ok` once list resolved · `nexus-missing` on 404 (NEXUS HTTP
   *  not running — `elanous serve` standalone case) · `error` for
   *  other failures (e.g. wrong token). */
  status: 'idle' | 'loading' | 'ok' | 'nexus-missing' | 'error';
  bindings?: PushcutBinding[];
  error?: string;
  /** Last secret-rotate result so the UI can show the redacted ref. */
  secretRef?: string;
  /** Server-side token shown ONCE right after rotate so the user
   *  can copy it into the iPhone Pushcut Shortcut. Cleared on next
   *  refresh — never re-fetched (server returns `[redacted]`). */
  pendingSecretValue?: string;
}

/** Opens the closed part of the page that holds `id`, if there is one. */
function openPart(id: string): void {
  const part = document.getElementById(id)?.closest('details');
  if (part) part.open = true;
}

/** Two small cards beside each other; one that is not there leaves no hole. */
const PAIR = 'grid items-start gap-3 md:grid-cols-2';

function Group({ id, title, children }: { readonly id: string; readonly title: string; readonly children: ReactNode }) {
  return (
    <div id={id} className="scroll-mt-4">
      <PageSection title={<span className="text-base">{title}</span>}><div className="space-y-3">{children}</div></PageSection>
    </div>
  );
}

function Labelled({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return <label className="block space-y-1 text-xs"><span className="font-medium">{label}</span>{children}</label>;
}

const Dot = ({ tone }: { readonly tone: string }) => <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${tone}`} aria-hidden />;

/** Keep protocol diagnostics useful without putting daemon identifiers in the
 * person's screen language. Unknown failures intentionally collapse to a
 * stable sentence; the raw exception is not product copy. */
export function localizedDiagnostic(raw: string | undefined, t: ReturnType<typeof useWords>): string {
  if (!raw) return t('The service could not be reached.');
  const status = /\bHTTP\s+(\d{3})\b/u.exec(raw)?.[1];
  if (status) return t('The request failed with status {status}.', { status });
  if (raw === 'health.ok=false') return t('The service returned an unusable response.');
  return t('The service could not be reached.');
}

/** A tool's description is written for the AI, some of them in Korean: an English screen shows the name alone. */
export function inScreenLanguage(text: string, korean: boolean): string | undefined {
  return korean || !/[가-힣]/u.test(text) ? text : undefined;
}

export function localizedAuthReason(reason: string, t: ReturnType<typeof useWords>): string {
  const known = ['same-origin', 'bearer-match', 'temp-token', 'bearer-mismatch', 'bearer-length-mismatch',
    'missing-auth-header', 'no-bearer-configured', 'untrusted-same-origin-peer', 'setup-scope-denied'];
  return known.includes(reason) ? t(reason) : t('Unknown authentication reason');
}

/** The words of Sec-Fetch-Site. A word that is not in the list is shown as it came. */
export function localizedHeader(value: string | null, t: ReturnType<typeof useWords>): string {
  if (value === null || value === '') return t('Not provided');
  if (value === 'same-origin') return t('same-origin');
  if (value === 'cross-site') return t('cross-site');
  if (value === 'same-site') return t('same-site');
  if (value === 'none') return t('none');
  return value;
}

export function SettingsPanel() {
  const t = useWords();
  const korean = useKorean();
  const { config, setConfig, client, sessionId, daemonAvailable } = useDaemon();
  const { desktop } = useDesktopShell();
  const simple = useDesktopView()[0] === 'simple' && desktop;
  // A link to one place of this page (`/settings#voice`, `/settings#bearer-token`) opens the closed part it is in and goes there.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let timer: number | undefined;
    const go = () => {
      const id = window.location.hash.slice(1);
      if (!id) return;
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        openPart(id);
        const el = document.getElementById(id);
        el?.scrollIntoView({ block: id === 'bearer-token' ? 'center' : 'start' });
        if (id === 'bearer-token') (el as HTMLInputElement | null)?.focus();
      }, 50);
    };
    go();
    window.addEventListener('hashchange', go);
    return () => { clearTimeout(timer); window.removeEventListener('hashchange', go); };
  }, []);
  const { theme, setTheme } = useTheme();
  const [health, setHealth] = useState<HealthState>({ status: 'idle' });
  const [tools, setTools] = useState<ToolsState>({ status: 'idle' });
  const [authTrace, setAuthTrace] = useState<AuthTraceState>({ status: 'idle' });
  const [authTraceNonce, setAuthTraceNonce] = useState(0);
  const [screenshot, setScreenshot] = useState<ScreenshotState>({ status: 'idle' });
  const [screenshotNonce, setScreenshotNonce] = useState(0);
  const [pushcut, setPushcut] = useState<PushcutState>({ status: 'idle' });
  const [pushcutNonce, setPushcutNonce] = useState(0);
  // Add-binding form state
  const [newToken, setNewToken] = useState('');
  const [newSessionId, setNewSessionId] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [busyBinding, setBusyBinding] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);

  useEffect(() => {
    if (!config.baseUrl) {
      setHealth({ status: 'idle' });
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const t0 = Date.now();
    setHealth({ status: 'loading' });
    void (async () => {
      try {
        const res = await fetch(`${config.baseUrl.replace(/\/$/, '')}/v1/health`, {
          signal: controller.signal,
        });
        if (cancelled) return;
        const elapsed = Date.now() - t0;
        if (!res.ok) {
          setHealth({
            status: 'error',
            error: `HTTP ${res.status}`,
            latencyMs: elapsed,
            checkedAt: Date.now(),
          });
          return;
        }
        const body = (await res.json()) as { ok?: boolean; sessions?: number };
        setHealth({
          status: body.ok ? 'ok' : 'error',
          ...(typeof body.sessions === 'number' ? { sessions: body.sessions } : {}),
          latencyMs: elapsed,
          checkedAt: Date.now(),
          ...(body.ok ? {} : { error: 'health.ok=false' }),
        });
      } catch (e) {
        if (cancelled) return;
        const reason = e instanceof Error ? e.message : String(e);
        setHealth({ status: 'error', error: reason, latencyMs: Date.now() - t0, checkedAt: Date.now() });
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [config.baseUrl]);

  useEffect(() => {
    if (health.status !== 'ok' || !config.baseUrl) {
      setTools({ status: 'idle' });
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setTools({ status: 'loading' });
    void (async () => {
      try {
        const res = await fetch(`${config.baseUrl.replace(/\/$/, '')}/v1/tools`, {
          signal: controller.signal,
          // Explicit same-origin credentials/mode — Safari (esp. iOS PWA
          // installed as standalone) can omit Sec-Fetch-Site / Origin
          // when fetch lacks these. Setting them forces the browser to
          // send same-origin headers so the daemon's check-same-origin
          // tier-1 / tier-3 fallback fires.
          credentials: 'same-origin',
          mode: 'same-origin',
          ...(config.token ? { headers: { authorization: `Bearer ${config.token}` } } : {}),
        });
        if (cancelled) return;
        if (!res.ok) {
          setTools({ status: 'error', error: `HTTP ${res.status}` });
          return;
        }
        // Server returns `[{name, description}, ...]` since PR #1762
        // (was `string[]` before). Normalise both shapes for forward
        // compatibility — string entries get a synthetic empty
        // description so the UI never receives a non-ToolSpec item.
        const body = (await res.json()) as {
          kind?: ToolsState['kind'];
          specs?: Array<ToolSpec | string>;
        };
        const normalisedSpecs: ToolSpec[] = (body.specs ?? []).map((s) =>
          typeof s === 'string'
            ? { name: s, description: '' }
            : { name: s.name, description: s.description ?? '' },
        );
        setTools({
          status: 'ok',
          kind: body.kind ?? 'none',
          specs: normalisedSpecs,
        });
      } catch (e) {
        if (cancelled) return;
        const reason = e instanceof Error ? e.message : String(e);
        setTools({ status: 'error', error: reason });
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [health.status, health.checkedAt, config.baseUrl, config.token]);

  // Auth trace — fetched on health-OK + manual refresh. Surfaces the
  // daemon-side `auth-trace` ring buffer so the user can see WHY a
  // /v1/* call returned 401 without tailing nexus logs.
  useEffect(() => {
    if (health.status !== 'ok' || !config.baseUrl) {
      setAuthTrace({ status: 'idle' });
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setAuthTrace({ status: 'loading' });
    void (async () => {
      try {
        const res = await fetch(`${config.baseUrl.replace(/\/$/, '')}/v1/diag/auth-trace`, {
          signal: controller.signal,
          credentials: 'same-origin',
          mode: 'same-origin',
          ...(config.token ? { headers: { authorization: `Bearer ${config.token}` } } : {}),
        });
        if (cancelled) return;
        if (!res.ok) {
          setAuthTrace({ status: 'error', error: `HTTP ${res.status}` });
          return;
        }
        const body = (await res.json()) as { entries?: AuthTraceEntry[] };
        setAuthTrace({
          status: 'ok',
          entries: body.entries ?? [],
          fetchedAt: Date.now(),
        });
      } catch (e) {
        if (cancelled) return;
        setAuthTrace({ status: 'error', error: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [health.status, health.checkedAt, config.baseUrl, config.token, authTraceNonce]);

  useEffect(() => {
    if (health.status !== 'ok' || !config.baseUrl || !sessionId) {
      setScreenshot({ status: 'idle' });
      return;
    }
    let cancelled = false;
    let createdUrl: string | null = null;
    const controller = new AbortController();
    setScreenshot({ status: 'loading' });
    void (async () => {
      try {
        const url = `${config.baseUrl.replace(/\/$/, '')}/v1/turns/last/screenshot?session=${encodeURIComponent(sessionId)}`;
        const res = await fetch(url, {
          signal: controller.signal,
          ...(config.token ? { headers: { authorization: `Bearer ${config.token}` } } : {}),
        });
        if (cancelled) return;
        if (res.status === 404) {
          setScreenshot({ status: 'none', fetchedAt: Date.now() });
          return;
        }
        if (!res.ok) {
          setScreenshot({ status: 'error', error: `HTTP ${res.status}` });
          return;
        }
        const blob = await res.blob();
        if (cancelled) return;
        createdUrl = URL.createObjectURL(blob);
        setScreenshot({ status: 'ok', objectUrl: createdUrl, fetchedAt: Date.now() });
      } catch (e) {
        if (cancelled) return;
        const reason = e instanceof Error ? e.message : String(e);
        setScreenshot({ status: 'error', error: reason });
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [health.status, config.baseUrl, config.token, sessionId, screenshotNonce]);

  const recheck = (): void => {
    setConfig({ baseUrl: config.baseUrl });
  };

  // Pushcut bindings list — only probes when daemon health is OK so
  // we don't fire NEXUS calls before the user has configured baseUrl.
  // 404 responses (NEXUS endpoints absent · `elanous serve` standalone)
  // collapse to `nexus-missing` for clear UX.
  useEffect(() => {
    if (health.status !== 'ok' || !config.baseUrl) {
      setPushcut({ status: 'idle' });
      return;
    }
    let cancelled = false;
    setPushcut((prev) => ({ ...prev, status: 'loading' }));
    void (async () => {
      try {
        const res = await listPushcutBindings(client);
        if (cancelled) return;
        setPushcut((prev) => ({
          status: 'ok',
          bindings: res.bindings,
          ...(prev.secretRef ? { secretRef: prev.secretRef } : {}),
          ...(prev.pendingSecretValue ? { pendingSecretValue: prev.pendingSecretValue } : {}),
        }));
      } catch (e) {
        if (cancelled) return;
        const reason = e instanceof Error ? e.message : String(e);
        // fetchJson throws on non-OK; "404" in the message indicates
        // the NEXUS endpoint isn't mounted (daemon-only setup).
        if (reason.includes('404') || reason.includes('Not Found')) {
          setPushcut({ status: 'nexus-missing' });
        } else {
          setPushcut({ status: 'error', error: reason });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, health.status, config.baseUrl, pushcutNonce]);

  const refreshBindings = useCallback(() => {
    setPushcutNonce((n) => n + 1);
  }, []);

  const handleRotateSecret = useCallback(async (): Promise<void> => {
    setRotating(true);
    try {
      const newValue = generatePushcutToken();
      const res = await rotatePushcutSecret(client, newValue);
      setPushcut((prev) => ({
        ...prev,
        secretRef: res.ref,
        pendingSecretValue: newValue,
      }));
      toast.success(t('New secret made. Copy it into the iPhone Shortcut now.'));
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      toast.error(t('The secret was not changed.'), { description: reason });
    } finally {
      setRotating(false);
    }
  }, [client, t]);

  const handleAddBinding = useCallback(async (): Promise<void> => {
    if (!newToken.trim()) {
      toast.error(t('Enter a token.'));
      return;
    }
    const sid = newSessionId.trim() || sessionId;
    if (!sid) {
      toast.error(t('Enter a conversation id, or open the conversation first.'));
      return;
    }
    setBusyBinding('__new__');
    try {
      await upsertPushcutBinding(client, {
        token: newToken.trim(),
        sessionId: sid,
        ...(newLabel.trim() ? { label: newLabel.trim() } : {}),
      });
      toast.success(t('Saved.'));
      setNewToken('');
      setNewSessionId('');
      setNewLabel('');
      refreshBindings();
    } catch (e) {
      toast.error(t('Not saved. Try again in a moment.'), { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusyBinding(null);
    }
  }, [client, newToken, newSessionId, newLabel, sessionId, refreshBindings, t]);

  const handleDeleteBinding = useCallback(async (token: string): Promise<void> => {
    setBusyBinding(token);
    try {
      await deletePushcutBinding(client, token);
      toast.success(t('Removed {name}', { name: `${token.slice(0, 8)}…` }));
      refreshBindings();
    } catch (e) {
      toast.error(t('Not removed. Try again in a moment.'), { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusyBinding(null);
    }
  }, [client, refreshBindings, t]);

  const fmtTime = (ms?: number): string => {
    if (typeof ms !== 'number') return '—';
    return `${ms} ms`;
  };

  const fmtChecked = (ts?: number): string => {
    if (!ts) return '';
    const sec = Math.floor((Date.now() - ts) / 1000);
    if (sec < 5) return t('just now');
    if (sec < 60) return t('{n} sec ago', { n: sec });
    return t('{n} min ago', { n: Math.floor(sec / 60) });
  };

  // A web address that carries only the conversation has no door to the devices of the computer.
  const devicesHere = surfaceForwards(HOUSE_DEVICES_PATH);
  const parts = [
    { id: 'account', title: t('Account and vault') },
    { id: 'screen', title: t('Screen') },
    { id: 'ai', title: t('AI') },
    { id: 'voice', title: t('Voice and photos') },
    { id: 'channels', title: t('Connections and alerts') },
    { id: 'devices', title: t('Devices') },
    { id: 'permissions', title: t('Permissions') },
    { id: 'advanced', title: t('Advanced') },
  ].filter((part) => part.id === 'permissions' ? desktop : part.id !== 'devices' || devicesHere);

  return (
    <PageFrame title={t('Settings')}>
      {/* M3-1 (Phase 3) — BudgetGuard threshold modal. Polls
          /v1/budget/status every 60s; surfaces a 3-option fallback
          modal once the user crosses notifyAtPct of their monthly
          USD cap. Renders null when no cap is set or the status is
          'ok' — invisible to casual users. */}
      <BudgetGuardWatcher />

      <nav aria-label={t('Parts of the settings')} className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {parts.map((part) => (
          <a key={part.id} href={`#${part.id}`} onClick={() => openPart(part.id)} className="text-link hover:underline">{part.title}</a>
        ))}
      </nav>

      {/* PWA mirror PR 4 — first-boot welcome card. Auto-hides via the
          shared global.nexus.firstBootGuideShown switch (TUI's Esc-on-
          inert-chat dismiss writes the same flag). */}
      <SettingsBrokenNote />
      <WelcomeCard />
      <PhoneDiaryCard />

      <Group id="account" title={t('Account and vault')}>
        <DesktopAccountCard />
        <VirtualPcsCard />
        <WorkingPlaceCard />
        <DesignCloudCard />
        <ChatCopyCard />
        <MissingChatsCard />
        <SettingsCard title={t('Saved keys')} lead={t('Which keys Elanous holds and whether they still work. The keys themselves are never shown.')}>
          <Link className="text-sm text-link underline underline-offset-4" href="/credentials">{t('Open the key list')}</Link>
        </SettingsCard>
      </Group>

      <Group id="screen" title={t('Screen')}>
        <DesktopViewCard />
        <UiScaleCard />
        <TerminalLookCard />
        <div className={PAIR}>
          <SettingsCard title={t('Appearance')}>
            <div role="group" aria-label={t('Appearance')} className="flex flex-wrap gap-2">
              {PWA_THEMES.map((name) => (
                <Button
                  key={name}
                  variant={name === theme ? 'default' : 'outline'}
                  aria-pressed={name === theme}
                  onClick={() => setTheme(name)}
                >
                  {t(THEME_LABELS[name])}
                </Button>
              ))}
            </div>
          </SettingsCard>
          <MermaidThemeSelector />
        </div>
        <StageEffectsCard />
        <PwaRolePicker />
      </Group>

      <Group id="ai" title={t('AI')}>
        <QuickSetupCard />
        <LlmModelTierCard />
        <AnswerDepthCard />
        <div className={PAIR}>
          <FastReplyCard />
          <ChatRoutingCard />
        </div>
        <PersonaCard />
        <WritingStyleCard />
        <ProviderCatalogCard />
        <SettingsCard aria-label={t('Connect a TimelyRouter provider')} title={t('Connect a TimelyRouter provider')} lead={t('Verify the key after checking the account’s HTTPS address and model ID. The cost is unknown until pricing is checked.')}>
          <Link className="text-sm text-link underline underline-offset-4" href="/credentials">{t('View connection instructions')}</Link>
        </SettingsCard>
      </Group>

      <Group id="voice" title={t('Voice and photos')}>
        <LiveTalkCard />
        <PresetCardGrid />
        <VoiceModelTierCard />
        <TtsModelTierCard />
        <TtsVoiceIdPickerCard />
        <SpokenAnswersCard />
        <VoicePrefsCard />
        <LiveEyesLimitCard />
        <OcrPrefsCard />
      </Group>

      <Group id="channels" title={t('Connections and alerts')}>
        <PlatformConnectionsCard />
        <ChannelBotSetupCard />
        <OwnToolServersCard />
        <ObsidianSkillsCard />
        {/* `/setup/done` leads here (ios): notifications and Pushcut are the phone's part. */}
        <div id="ios" className="scroll-mt-4" aria-hidden />
        <NoticeSettingsCard />
        {/* Round 3 PR1 (β-3 · 2026-05-08) — Pushcut HITL channel card.
            Reads /v1/hitl/audit/recent for the "last delivery" snapshot
            and exposes a Test notification button via /v1/hitl/test-pushcut. */}
        <PushcutSettingsCard />
      </Group>

      {devicesHere && <Group id="devices" title={t('Devices')}><HouseDevicesCard /><GuestDayCard /></Group>}

      <ScreenSettingsCards desktop={desktop} daemonAvailable={daemonAvailable === true} />

      <details id="advanced" className="scroll-mt-4 border-t border-border pt-4">
        <summary className="text-base font-semibold">
          {t('Advanced')}
          <span className="ml-2 text-xs font-normal text-muted-foreground">{t('Connection, model lists, records for finding faults')}</span>
        </summary>
        <div className="mt-3 space-y-3">
          <DesktopAdvancedCard />
          {/* A token and a terminal line for another computer: for developers, and not in the Simple view (CEO 12-29: a device is connected with a QR). */}
          {!simple && <ConnectTokenCard />}
          <CrashNotesCard />


          <SettingsCard title={t('Daemon connection')} lead={t('Which Elanous this window talks to. Kept on this device.')}>
            <Labelled label={t('Address')}>
              <Input
                value={config.baseUrl}
                placeholder="http://localhost:31415"
                onChange={(e) => setConfig({ baseUrl: e.target.value })}
              />
            </Labelled>
            <Labelled label={t('Connect token')}>
              <Input
                id="bearer-token"
                type="password"
                value={config.token}
                placeholder={t('Paste a connect token created on another device')}
                onChange={(e) => setConfig({ token: e.target.value })}
              />
            </Labelled>
            <Labelled label={t('Default provider')}>
              <select
                value={config.provider}
                className={SELECT_CLASS}
                onChange={(e) => setConfig({ provider: e.target.value })}
              >
                {PROVIDER_OPTIONS.map((p) => (
                  <option key={p} value={p}>
                    {p || t('Let Elanous choose')}
                  </option>
                ))}
              </select>
            </Labelled>
          </SettingsCard>

          <SettingsCard
            title={t('Is it answering?')}
            actions={<Button variant="outline" onClick={recheck} disabled={!config.baseUrl}>{t('Check again')}</Button>}
          >
            {health.status === 'idle' && (
              <p className="text-sm text-muted-foreground">{t('Enter the address above first.')}</p>
            )}
            {health.status === 'loading' && (
              <p className="text-sm text-muted-foreground">{t('Checking…')}</p>
            )}
            {(health.status === 'ok' || health.status === 'error') && (
              <div className="flex items-center gap-2 text-sm">
                <Dot tone={health.status === 'ok' ? 'bg-emerald-500' : 'bg-rose-500'} />
                <span>{health.status === 'ok' ? t('It answers') : t('No answer')}</span>
                <span className="text-xs text-muted-foreground">
                  {fmtTime(health.latencyMs)}
                  {health.status === 'ok' && typeof health.sessions === 'number' && <> · {t('{count} conversations open', { count: health.sessions })}</>}
                </span>
                <span className="ml-auto text-xs text-muted-foreground">{fmtChecked(health.checkedAt)}</span>
              </div>
            )}
            {health.status === 'error' && (
              <PlainError>
                {localizedDiagnostic(health.error, t)}
              </PlainError>
            )}
          </SettingsCard>

          <ChildLlmPreferenceCard />
          {/* RFC #2161 Phase 7 (2026-05-11) — registry catalog (Layer A)
              card, driven by /v1/registry/catalog. */}
          <LlmCatalogCard />
          {/* §3.6 (post-DM-Stage-4 dogfood · 2026-05-10) — multi-host
              hot-reload GUI consumer for FU.A3 (#2118). */}
          <LlmHostsCard />
          {/* CV-3 dogfood follow-up (2026-05-09) — IntentPanel display
              mode (fixed/popup/off), a localStorage preference. */}
          <IntentPanelSettingsCard />

          {/* `/setup/done` leads here (tools). The card itself is there only
              when the health probe is OK, so the anchor stands outside it. */}
          <div id="tools" className="scroll-mt-4" aria-hidden />
          {(tools.status === 'ok' || tools.status === 'error') && (
            <SettingsCard title={t('Tools the AI may use')}>
              {tools.status === 'ok' && tools.kind === 'none' && (
                <p className="text-sm text-muted-foreground">
                  {t('Tools are not configured — enable them with `elanous serve --tools readonly` or `webterm`.')}
                </p>
              )}
              {tools.status === 'ok' && tools.kind && tools.kind !== 'none' && (
                <>
                  <p className="flex items-center gap-2 text-sm">
                    <Dot tone={tools.kind === 'webterm' ? 'bg-amber-500' : 'bg-emerald-500'} />
                    {tools.kind === 'webterm' ? t('Can read and change things') : t('Can only read')}
                    <code className="rounded bg-muted px-1 font-mono text-[11px]">{tools.kind}</code>
                  </p>
                  {tools.specs && tools.specs.length > 0 && (
                    <ul className="flex flex-wrap gap-x-3 gap-y-1">
                      {tools.specs.map((s) => (
                        <li key={s.name} title={inScreenLanguage(s.description, korean)} className="font-mono text-[11px] text-muted-foreground">
                          {s.name}
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
              {tools.status === 'error' && (
                <PlainError>{localizedDiagnostic(tools.error, t)}</PlainError>
              )}
            </SettingsCard>
          )}

          {/* Auth trace — diag ring buffer (in-memory, no file IO). Forensic
              tool for /v1/* 401 root-causing on user devices: shows the
              last N decisions with the headers that drove them. */}
          {(authTrace.status === 'ok' || authTrace.status === 'error') && (
            <SettingsCard
              title={t('Who was let in')}
              lead={t('The last requests to Elanous and why each was allowed or refused.')}
              actions={<Button variant="outline" onClick={() => setAuthTraceNonce((n) => n + 1)}>{t('Refresh')}</Button>}
            >
              {authTrace.status === 'error' && (
                <PlainError raw={authTrace.error}>{localizedDiagnostic(authTrace.error, t)}</PlainError>
              )}
              {authTrace.status === 'ok' && (authTrace.entries?.length ?? 0) === 0 && (
                <p className="text-sm text-muted-foreground">
                  {t('No auth decisions yet. No /v1/* calls have been made.')}
                </p>
              )}
              {authTrace.status === 'ok' && authTrace.entries && authTrace.entries.length > 0 && (
                <div className="max-h-64 overflow-auto font-mono text-[11px]">
                  <table className="w-full">
                    <thead className="sticky top-0 bg-card text-muted-foreground">
                      <tr>
                        <th className="px-1 text-left">{t('Time')}</th>
                        <th className="px-1 text-left">{t('Path')}</th>
                        <th className="px-1 text-left">{t('Let in')}</th>
                        <th className="px-1 text-left">{t('Reason')}</th>
                        <th className="px-1 text-left">{t('Fetch site')}</th>
                        <th className="px-1 text-left">{t('Origin')}</th>
                        <th className="px-1 text-left">{t('Host')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {authTrace.entries.slice().reverse().slice(0, 30).map((e, i) => (
                        <tr key={`${e.ts}-${i}`} className="border-t border-border/50">
                          <td className="px-1 whitespace-nowrap">{new Date(e.ts).toLocaleTimeString()}</td>
                          <td className="px-1 truncate max-w-32">{e.path}</td>
                          <td className={`px-1 ${e.ok ? 'text-emerald-500' : 'text-rose-500'}`}>{e.ok ? t('Yes') : t('No')}</td>
                          <td className="px-1 truncate max-w-36">{localizedAuthReason(e.reason, t)}</td>
                          <td className="px-1 truncate max-w-20">{localizedHeader(e.sfs, t)}</td>
                          <td className="px-1 truncate max-w-36">{e.origin || t('Not provided')}</td>
                          <td className="px-1 truncate max-w-36">{e.host || t('Not provided')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </SettingsCard>
          )}

          {sessionId && (tools.kind === 'webterm') && (
            <SettingsCard
              title={t('Last picture of a page')}
              actions={(
                <Button
                  variant="outline"
                  onClick={() => setScreenshotNonce((n) => n + 1)}
                  disabled={screenshot.status === 'loading' || !config.baseUrl}
                >
                  {t('Refresh')}
                </Button>
              )}
            >
              {screenshot.status === 'loading' && (
                <p className="text-sm text-muted-foreground">{t('Loading…')}</p>
              )}
              {screenshot.status === 'none' && (
                <p className="text-sm text-muted-foreground">
                  <SentenceWithCode text="The agent has not taken a screenshot yet. Run {code} and refresh." code="WebTerminalScreenshot" />
                </p>
              )}
              {screenshot.status === 'ok' && screenshot.objectUrl && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={screenshot.objectUrl}
                  alt={t('Last picture of a page')}
                  className="max-w-full rounded-lg border border-border bg-black"
                />
              )}
              {screenshot.status === 'error' && (
                <PlainError>{localizedDiagnostic(screenshot.error, t)}</PlainError>
              )}
            </SettingsCard>
          )}

          {/* WT-N-3+N-4 P2 — Pushcut webhook routing.
           *  Only renders once daemon is reachable so we don't probe NEXUS
           *  endpoints before the user has configured baseUrl. */}
          {(pushcut.status !== 'idle' || health.status === 'ok') && (
            <SettingsCard
              data-testid="pushcut-section"
              title={t('Photos from the iPhone Shortcut')}
              lead={<>{t('Which conversation a photo sent by the Pushcut Shortcut goes to.')} <code className="rounded bg-muted px-1">{PUSHCUT_BINDING_CHANNEL}</code></>}
              actions={(
                <Button
                  variant="outline"
                  onClick={refreshBindings}
                  disabled={pushcut.status === 'loading' || !config.baseUrl}
                  data-testid="pushcut-refresh"
                >
                  {t('Refresh')}
                </Button>
              )}
            >
              {pushcut.status === 'loading' && (
                <p className="text-sm text-muted-foreground">{t('Loading…')}</p>
              )}
              {pushcut.status === 'nexus-missing' && (
                <p className="text-sm text-muted-foreground">
                  <SentenceWithCode text="NEXUS endpoints are unreachable. Start {code} to enable secret and binding management." code="elanous nexus" />
                </p>
              )}
              {pushcut.status === 'error' && (
                <PlainError raw={pushcut.error}>{t('Could not read this. Press Refresh to try again.')}</PlainError>
              )}
              {(pushcut.status === 'ok' || pushcut.secretRef) && (
                <>
                  {/* Secret — rotate UX. The plaintext is only available
                    * right after rotate; subsequent loads show ref only. */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium">{t('Shared secret')}</span>
                      <Button
                        variant="outline"
                        onClick={() => { void handleRotateSecret(); }}
                        disabled={rotating || !config.baseUrl}
                        data-testid="pushcut-rotate-secret"
                      >
                        {rotating ? t('Making…') : t('Make a new secret')}
                      </Button>
                    </div>
                    {pushcut.secretRef && (
                      <p className="font-mono text-[11px] text-muted-foreground">
                        {pushcut.secretRef} · {PUSHCUT_SECRET_ID}
                      </p>
                    )}
                    {pushcut.pendingSecretValue && (
                      <div className="text-xs text-amber-700 dark:text-amber-300">
                        <p className="font-semibold">{t('Copy it now. It is shown only once.')}</p>
                        <code
                          className="my-1 block select-all break-all rounded-lg bg-muted p-2 font-mono text-[11px] text-foreground"
                          data-testid="pushcut-secret-value"
                        >
                          {pushcut.pendingSecretValue}
                        </code>
                        <p>{t('Paste it into the «elanous-camera» Shortcut on the iPhone, in the header')} <code className="rounded bg-muted px-1">X-Pushcut-Sig</code></p>
                      </div>
                    )}
                  </div>

                  {/* Bindings list — token → sessionId mapping. */}
                  <div className="space-y-2 border-t border-border pt-3">
                    <p className="text-sm font-medium">{t('Bindings (token → conversation)')}</p>
                    {(pushcut.bindings?.length ?? 0) === 0 && pushcut.status === 'ok' && (
                      <p className="text-xs text-muted-foreground">{t('None yet. Add one below.')}</p>
                    )}
                    {pushcut.bindings && pushcut.bindings.length > 0 && (
                      <ul className="divide-y divide-border" data-testid="pushcut-bindings-list">
                        {pushcut.bindings.map((b) => (
                          <li key={b.key} className="flex items-center gap-2 py-2">
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-sm">{b.label ?? t('No name')}</div>
                              <div className="truncate font-mono text-[11px] text-muted-foreground">
                                {b.key.length > 16 ? `${b.key.slice(0, 8)}…${b.key.slice(-4)}` : b.key} → {b.sessionId ?? t('not set')}
                              </div>
                            </div>
                            <Button
                              variant="outline"
                              onClick={() => { void handleDeleteBinding(b.key); }}
                              disabled={busyBinding === b.key}
                              data-testid={`pushcut-delete-${b.key}`}
                            >
                              {busyBinding === b.key ? t('Removing…') : t('Remove')}
                            </Button>
                          </li>
                        ))}
                      </ul>
                    )}

                    {/* Add-binding form */}
                    <div className="grid gap-2 sm:grid-cols-3">
                      <Labelled label={t('Token')}>
                        <Input
                          value={newToken}
                          onChange={(e) => setNewToken(e.target.value)}
                          data-testid="pushcut-add-token"
                        />
                      </Labelled>
                      <Labelled label={t('Conversation id')}>
                        <Input
                          value={newSessionId}
                          placeholder={sessionId ? `${sessionId.slice(0, 12)}…` : ''}
                          onChange={(e) => setNewSessionId(e.target.value)}
                          data-testid="pushcut-add-session"
                        />
                      </Labelled>
                      <Labelled label={t('Name')}>
                        <Input
                          value={newLabel}
                          placeholder="iPhone 15"
                          onChange={(e) => setNewLabel(e.target.value)}
                          data-testid="pushcut-add-label"
                        />
                      </Labelled>
                    </div>
                    <Button
                      variant="outline"
                      onClick={() => { void handleAddBinding(); }}
                      disabled={busyBinding === '__new__' || !newToken.trim()}
                      data-testid="pushcut-add-submit"
                    >
                      {busyBinding === '__new__' ? t('Saving…') : t('Add')}
                    </Button>
                  </div>
                </>
              )}
            </SettingsCard>
          )}

          {/* R-OCR.4.3 (2026-05-09) — camera-notes pipeline metrics. Polls
              GET /v1/metrics/notes-from-image every 10s; collector resets
              on daemon restart (no persistence at this phase). */}
          <NotesMetricsCard />
          {/* T1.B — Advanced setup map (NEXUS native vs wizard 분업 안내). Read-only reference. */}
          <AdvancedSetupMap />
          <BuildInfoCard />
        </div>
      </details>
    </PageFrame>
  );
}
