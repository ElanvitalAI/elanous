'use client';

// WEB-FIRST-CONNECT-ONBOARDING (대표 11-17 «최초 연결 새너타이징도 안 되어 있음»): the app asks «is this device connected?»
// once, first. Until the answer the screens are not mounted, so a device without a token sends no other request; when
// the answer is «not connected» (or a later call says the token expired) one connect screen takes their place.
//   • a phone link opened in this browser (/phone/open → /app/#connect=…) is changed for a key of its own, once;
//   • the one-time connect link (`eln nexus pwa connect-link` → /live-run#t=els_…) and /setup pass straight through,
//     because they are how a token arrives, and so does /hq (the company sign-in's one-time ticket);
//   • an unreachable Nexus (offline, down) is not an auth answer: the screens mount and keep their own retry.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { probeDeviceAuth, type DeviceAuth } from '@/lib/device-auth';
import { isBareWebChatOrigin, loadDaemonConfig } from '@/lib/daemon-config';
import { clearAuthRequired, onAuthRequiredEvent, setDeviceConnected } from '@/lib/auth-required';
import { readSetupLinkToken } from '@/lib/setup-link';
import { cameInByTicket, comeBack } from '@/lib/hq-entry';
import { markStarted } from '@/lib/boot-watch';
import { CONNECT_WORDS, connectWithCode, connectWords, markConnected, phoneLinkCode, takePhoneLink } from '@/lib/device-connect';
import { useWords } from '@/lib/screen-words';
import { HqEntry } from './HqEntry';

type GateState = 'checking' | DeviceAuth;

// 출처: polling screens ask every 15 s (ACTIVITY_POLL_MS); one re-check per 30 s keeps a screen whose own API keeps
// answering 401 from turning every poll into a probe.
const REPROBE_MIN_GAP_MS = 30_000;

/** Routes and links that bring a token in — never held back by the gate. */
export function passesGate(pathname: string | null, hash: string): boolean {
  if (readSetupLinkToken(hash)) return true;
  return !!pathname && /^\/(setup|hq)(\/|$)/.test(pathname);
}

export function DeviceConnectGate({ children, probe = probeDeviceAuth, reprobeGapMs = REPROBE_MIN_GAP_MS }: {
  children: ReactNode; probe?: typeof probeDeviceAuth; reprobeGapMs?: number;
}) {
  const pathname = usePathname();
  const { config, setConfig } = useDaemon();
  const [state, setState] = useState<GateState>('checking');
  const [bypass, setBypass] = useState(false);
  const [round, setRound] = useState(0);
  // A link that did not work is said on the screen instead of silently showing it again.
  const [refused, setRefused] = useState<'link' | 'unlisted' | 'busy' | null>(null);
  const pastedRef = useRef(false);
  const linkRef = useRef<string | null>(null);
  const join = useCallback(async (code: string) => {
    setState('checking');
    const got = await connectWithCode(code);
    setRefused('why' in got ? got.why : null);
    if ('why' in got && got.why === 'busy') linkRef.current = code; // still good: «Look again» uses it
    if ('key' in got) setConfig({ baseUrl: window.location.origin, token: got.key }); else setState('unconnected');
  }, [setConfig]);

  // «Started» = something other than the empty «checking» page is on the screen. A screen whose file was lost on the way is never
  // shown: React keeps the empty page and waits two minutes for that file, and only the page's own watch can open it again (12-25).
  const shown = bypass || state !== 'checking';
  useEffect(() => { if (shown) markStarted(); }, [shown]);
  useEffect(() => {
    setBypass(typeof window !== 'undefined' && passesGate(pathname, window.location.hash));
  }, [pathname]);

  // Read the stored connection directly: this effect runs before the provider's own mount effect, whose state
  // still holds the empty pre-mount config at that point.
  useEffect(() => {
    let alive = true;
    lastProbeAt.current = Date.now();
    // Kept until the answer: a device that is connected already keeps its key, and the code stays unused.
    linkRef.current ??= takePhoneLink(window.location, window.history);
    const before = loadDaemonConfig();
    void probe(before).then(async (answer) => {
      // One of the owner's own devices comes back in by itself; the screens that are open stay as they are.
      if (alive && answer === 'unconnected' && !linkRef.current && cameInByTicket() && await comeBack() === 'in') {
        setConfig(loadDaemonConfig());
        return;
      }
      if (!alive) return;
      const code = linkRef.current;
      linkRef.current = null;
      if (answer === 'unconnected' && code) { void join(code); return; }
      if (answer === 'connected') setRefused(null);
      // A key it holds and that is refused now was good once; one just pasted here never was.
      if (answer === 'connected' || (answer === 'unconnected' && before.token && !pastedRef.current)) markConnected();
      // Any answer but «refused» re-arms the one-shot 401 notice (#38209 REVIEW-1): after an «unreachable» re-check
      // the next 401 must ask again — otherwise the connect screen never comes and the debug queue stays held.
      if (answer !== 'unconnected') clearAuthRequired();
      // The public chat address is let in without asking, so there the answer says nothing about this device.
      if (answer !== 'unreachable') setDeviceConnected(answer === 'connected' && !isBareWebChatOrigin());
      setState(answer);
    });
    return () => { alive = false; };
  // Asked again only when the token changes (pasted, claimed, another tab) or on «다시 확인» — the provider filling
  // in the stored base URL on mount is not a new question.
  }, [probe, config.token, round, join, setConfig]);

  // A call answered 401 later on: ask the device question again instead of taking the app down — only «this device's
  // token is refused» (the probe says unconnected) brings the connect screen; another API's 401 stays that screen's
  // own error. The screens stay mounted while the probe runs.
  const lastProbeAt = useRef(0);
  useEffect(() => {
    let pending: ReturnType<typeof setTimeout> | undefined;
    const off = onAuthRequiredEvent(() => {
      if (pending) return;
      // Too soon after the last probe: postponed, not dropped (the 401 notice fires once until a fresh connection).
      const wait = Math.max(0, reprobeGapMs - (Date.now() - lastProbeAt.current));
      pending = setTimeout(() => { pending = undefined; setRound((value) => value + 1); }, wait);
    });
    return () => { off(); if (pending) clearTimeout(pending); };
  }, [reprobeGapMs]);

  const retry = useCallback(() => { setState('checking'); setRound((value) => value + 1); }, []);

  if (bypass || state === 'connected' || state === 'unreachable') return <>{children}</>;
  if (state === 'checking') return <div data-elanous-connect-gate="checking" className="min-h-screen bg-background" aria-busy="true" />;
  // A device that came in with the company account goes back that way: it never had a link or a token to paste.
  if (cameInByTicket()) return <HqEntry ended />;
  return <DeviceConnectScreen refused={refused} onLink={(text) => {
    const code = phoneLinkCode(text, window.location.hostname);
    if (code) { void join(code); return; }
    setRefused('link');
    pastedRef.current = true;
    if (/^[a-z]+:/i.test(text)) return; // another computer's link, or none of ours
    setConfig({ token: text }); retry();
  }} onRetry={retry} />;
}

export function DeviceConnectScreen({ onLink, onRetry, refused = null }: { onLink: (text: string) => void; onRetry: () => void; refused?: 'link' | 'unlisted' | 'busy' | null }) {
  const t = useWords();
  const [link, setLink] = useState('');
  const [what, how] = refused === 'unlisted' ? CONNECT_WORDS.unlisted : connectWords();
  return (
    <main data-elanous-connect-gate="unconnected" className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
      <section role="alert" className="w-full max-w-md space-y-5 break-keep">
        <div className="space-y-2">
          <h1 className="text-xl font-semibold">{t(what)}</h1>
          <p className="text-base text-muted-foreground">{t(how)}</p>
        </div>
        {refused === 'link' && <p role="status" className="text-sm text-destructive">{t('That link did not work. It is good once, for ten minutes: ask the computer for a new one.')}</p>}
        {refused === 'busy' && <p role="status" className="text-sm">{t('The computer was busy for a moment. Press «Look again»: the same link still works.')}</p>}
        <button type="button" onClick={onRetry} className="min-h-11 w-full rounded-lg bg-primary px-4 text-base font-medium text-primary-foreground">{t('Look again')}</button>
        <p className="text-sm text-muted-foreground">{t('The QR is for the Elanous app. Without the app, press the link and choose «Use it in this browser».')}</p>
        <details className="text-sm">
          <summary className="cursor-pointer py-2 text-muted-foreground">{t('Paste a link')}</summary>
          <form className="flex gap-2 pt-2" onSubmit={(event) => { event.preventDefault(); const value = link.trim(); if (value) onLink(value); }}>
            <input
              type="password" autoComplete="off" aria-label={t('Paste a link')} value={link} onChange={(event) => setLink(event.target.value)}
              className="min-h-11 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-base"
            />
            <button type="submit" disabled={!link.trim()} className="min-h-11 shrink-0 rounded-lg border border-border px-4 font-medium disabled:opacity-50">{t('Connect')}</button>
          </form>
        </details>
      </section>
    </main>
  );
}
