'use client';

// WEB-CHAT-ACTIVITY-ERROR (대표 11-17): on a device the Nexus does not know (no token: every /v1 call is 401 under
// nexus.auth default-deny) the chat showed several red errors at once (activity, projects, the first reply). One card
// says what is wrong and how to fix it instead.
import { useEffect, useState } from 'react';
import { connectAsked, onAuthRequiredEvent } from '@/lib/auth-required';
import { connectWords } from '@/lib/device-connect';
import { useWords } from '@/lib/screen-words';

/** True once a request was answered 401 on a device that is not known to be connected. */
export function useAuthRequired(): boolean {
  // Read after mount (static export hydration).
  const [required, setRequired] = useState(false);
  useEffect(() => {
    setRequired(connectAsked());
    return onAuthRequiredEvent(() => setRequired(connectAsked()));
  }, []);
  return required;
}

export function DeviceConnectCard() {
  const t = useWords();
  const [what, how] = connectWords();
  return (
    <section role="alert" data-elanous-device-connect className="mx-auto w-full max-w-md space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-left text-sm text-foreground">
      <h2 className="font-semibold">{t(what)}</h2>
      <p className="text-muted-foreground">{t(how)}</p>
    </section>
  );
}
