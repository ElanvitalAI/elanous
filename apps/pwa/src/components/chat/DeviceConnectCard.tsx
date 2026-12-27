'use client';

// WEB-CHAT-ACTIVITY-ERROR (대표 11-17): on a device the Nexus does not know (no token: every /v1 call is 401 under
// nexus.auth default-deny) the chat showed several red errors at once (activity, projects, the first reply). One card
// says what is wrong and how to fix it instead.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { authRequiredNow, onAuthRequiredEvent } from '@/lib/auth-required';
import { useWords } from '@/lib/screen-words';

/** True once any request was answered 401 (this device is not connected). */
export function useAuthRequired(): boolean {
  // Read after mount (static export hydration).
  const [required, setRequired] = useState(false);
  useEffect(() => {
    setRequired(authRequiredNow());
    return onAuthRequiredEvent(() => setRequired(true));
  }, []);
  return required;
}

export function DeviceConnectCard() {
  const t = useWords();
  return (
    <section role="alert" data-elanous-device-connect className="mx-auto w-full max-w-md space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-left text-sm text-foreground">
      <h2 className="font-semibold">{t('This device is not connected yet')}</h2>
      <p className="text-muted-foreground">{t('It is not connected to Elanous, so messages cannot be sent from here.')}</p>
      <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
        <li>{t('In a terminal on the computer that runs Elanous, run this:')} <code className="rounded bg-muted px-1 font-mono text-xs">eln nexus pwa connect-link</code></li>
        <li>{t('Open the link it prints on this device.')}</li>
      </ol>
      <p className="text-xs text-muted-foreground">
        {t('No link? Make a connection token on a connected device and paste it here:')} <Link href="/settings" className="underline underline-offset-2">{t('Settings')}</Link>
      </p>
    </section>
  );
}
