'use client';

// WIN-NATIVE-FALLBACK · limited mode (대표 12-14 17:0x): a daemon on Windows itself (WSL blocked by an outside cause) says so in
// /v1/health `limitedMode`. Every screen shows one banner «제한 모드 — WSL 을 켜면 전체 기능 · [켜는 법]» (ko/en, a guide per
// reason); the screens that need WSL show «WSL 필요» instead of their content — a guide, never an error. Words, routes and
// guides: src/ui/windows-limited-mode.ts (shared with the daemon).
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import {
  limitedModeFromHealth, limitedModeText, limitedModeUnreachableText, needsWsl, WSL_SETUP_URL, type LimitedMode,
} from '../../../../../src/ui/windows-limited-mode';

/** Health tries before the gate says the daemon is not answering (a WSL-only page stays held, with [Try again]). */
const HEALTH_TRIES = 3;
const HEALTH_RETRY_MS = 3000;

/** `pending` until /v1/health answers · `known` once it did · `unreachable` after the tries (retry() asks again). */
export type LimitedModeState = 'pending' | 'known' | 'unreachable';

interface LimitedModeSnapshot {
  mode: LimitedMode | null;
  state: LimitedModeState;
  retry: () => void;
  locale: string;
}

const LimitedModeContext = createContext<LimitedModeSnapshot>({ mode: null, state: 'pending', retry: () => {}, locale: 'ko' });

export function useLimitedMode(): LimitedModeSnapshot {
  return useContext(LimitedModeContext);
}

export function LimitedModeProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const client = useOptionalNexusClient();
  const [mode, setMode] = useState<LimitedMode | null>(null);
  const [state, setState] = useState<LimitedModeState>('pending');
  const [round, setRound] = useState(0);
  const [locale, setLocale] = useState('ko');
  useEffect(() => { if (typeof navigator !== 'undefined' && navigator.language) setLocale(navigator.language); }, []);
  useEffect(() => {
    if (!client) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = (tries: number): void => {
      client.getHealth()
        .then((h) => { if (live) { setMode(limitedModeFromHealth(h)); setState('known'); } })
        .catch(() => {
          if (!live) return;
          if (tries > 1) timer = setTimeout(() => ask(tries - 1), HEALTH_RETRY_MS);
          else setState((previous) => previous === 'known' ? previous : 'unreachable');
        });
    };
    const refresh = () => setRound((r) => r + 1);
    ask(HEALTH_TRIES);
    globalThis.window?.addEventListener?.('focus', refresh);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      globalThis.window?.removeEventListener?.('focus', refresh);
    };
  }, [client, pathname, round]);
  const retry = () => { setState('pending'); setRound((r) => r + 1); };
  return <LimitedModeContext.Provider value={{ mode, state, retry, locale }}>{children}</LimitedModeContext.Provider>;
}

export function wslBadgeText(mode: LimitedMode | null, locale: string, route: string, capability?: string): string | undefined {
  if (!mode) return undefined;
  // An action can share the route of a screen that works without WSL.
  const blocked = capability && mode.needsWslCapabilities
    ? mode.needsWslCapabilities.includes(capability)
    : needsWsl(route, mode.needsWslRoutes);
  return blocked ? limitedModeText(mode, locale).needsTitle : undefined;
}

export function WslBadge({ label, compact = false }: { label: string; compact?: boolean }) {
  return <span data-needs-wsl-badge title={label} className={compact
    ? 'absolute right-0 top-0 rounded bg-amber-100 px-0.5 text-[11px] text-amber-950'
    : 'ml-auto shrink-0 rounded bg-amber-100 px-1 text-[11px] text-amber-950'}>
    {compact ? <><span aria-hidden>!</span><span className="sr-only">{label}</span></> : label}
  </span>;
}

function WslSetupLink({ text, desktop }: { text: ReturnType<typeof limitedModeText>; desktop: boolean }) {
  return desktop
    ? <a href={WSL_SETUP_URL} target="_blank" rel="noreferrer" className="underline">{text.setup}</a>
    : <><a href={text.guide} target="_blank" rel="noreferrer" className="underline">{text.how}</a><span> · {text.setupHint}</span></>;
}

export function LimitedModeBannerView({ mode, locale, desktop = false }: { mode: LimitedMode | null; locale: string; desktop?: boolean }) {
  if (!mode) return null;
  const t = limitedModeText(mode, locale);
  return (
    <div role="status" data-limited-mode={mode.reasons.join(',')} className="border-b border-border bg-amber-50 px-4 py-2 text-sm text-foreground dark:bg-amber-950/40">
      <strong>{t.banner}</strong>
      <span className="text-muted-foreground"> · {t.why} · </span>
      <WslSetupLink text={t} desktop={desktop} />
    </div>
  );
}

/** A WSL-only page is mounted only once the daemon said it is not in limited mode (review): held while `pending`, a [Try
 *  again] card while `unreachable`, «WSL 필요» in limited mode. Every other page renders at once, whatever the state. */
export function WslRequiredView({ mode, state = 'known', retry, locale, pathname, children, desktop = false }: {
  mode: LimitedMode | null; state?: LimitedModeState; retry?: () => void; locale: string; pathname: string; children: ReactNode; desktop?: boolean;
}) {
  if (!needsWsl(pathname, mode?.needsWslRoutes)) return <>{children}</>;
  if (state === 'pending') return <div role="status" aria-busy="true" className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (state === 'unreachable') {
    const t = limitedModeUnreachableText(locale);
    return (
      <section role="alert" data-needs-wsl="unknown" className="mx-auto mt-10 max-w-lg rounded-lg border border-border p-6 text-sm">
        <p className="mb-3 text-muted-foreground">{t.body}</p>
        <button type="button" onClick={retry} className="underline">{t.retry}</button>
      </section>
    );
  }
  if (!mode) return <>{children}</>;
  const t = limitedModeText(mode, locale);
  return (
    <section role="note" data-needs-wsl="true" className="mx-auto mt-10 max-w-lg rounded-lg border border-border p-6 text-sm">
      <h2 className="mb-2 text-base font-semibold">{t.needsTitle}</h2>
      <p className="mb-3 text-muted-foreground">{t.needsBody}</p>
      <p className="mb-3 text-muted-foreground">{t.why}</p>
      <WslSetupLink text={t} desktop={desktop} />
    </section>
  );
}

/** The banner (above every screen) and the «WSL 필요» gate (around the page). */
export function LimitedModeBanner() {
  const { mode, locale } = useLimitedMode();
  const { desktop } = useDesktopShell();
  return <LimitedModeBannerView mode={mode} locale={locale} desktop={desktop} />;
}

export function WslRequiredGate({ children }: { children: ReactNode }) {
  const { mode, state, retry, locale } = useLimitedMode();
  const { desktop } = useDesktopShell();
  const pathname = usePathname() ?? '';
  return <WslRequiredView mode={mode} state={state} retry={retry} locale={locale} pathname={pathname} desktop={desktop}>{children}</WslRequiredView>;
}
