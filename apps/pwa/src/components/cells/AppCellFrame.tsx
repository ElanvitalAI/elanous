'use client';

import { useEffect, useState } from 'react';
import { parse as parseYaml } from 'yaml';
import personalSpaceYaml from '../../../../../graphs/policies/member-personal-space.yaml';
import { appFrameAllow, appFrameName, appFrameSandbox, type CellSpec } from '@/lib/cell-layout';

const personalSpacePack = typeof personalSpaceYaml === 'string' ? parseYaml(personalSpaceYaml) : personalSpaceYaml;
const { public_domain: appDomain, app_separator: appSeparator, handle_min: handleMin, handle_max: handleMax } = personalSpacePack.space;
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

function hostedAppOrigin(entry: string, shellOrigin: string): boolean {
  try {
    const url = new URL(entry);
    const suffix = `.${appDomain}`;
    if (url.protocol !== 'https:' || url.port || url.username || url.password
      || url.origin === shellOrigin || !url.hostname.endsWith(suffix)) return false;
    const parts = url.hostname.slice(0, -suffix.length).split(appSeparator);
    const [app, handle] = parts;
    return parts.length === 2 && !!app && !!handle && dnsLabel.test(app) && dnsLabel.test(handle)
      && handle.length >= handleMin && handle.length <= handleMax;
  } catch {
    return false;
  }
}

/** A previous service worker can serve shell HTML cached before it had frame protection. */
function useBrowserAppFrameGuard(): boolean {
  const [guardedBy, setGuardedBy] = useState<ServiceWorker | null>();
  useEffect(() => {
    if (!window.isSecureContext || !document.querySelector('meta[name="elanous-app-frame-guard"]')) return;
    const workers = navigator.serviceWorker;
    let probe: MessagePort | undefined;
    const check = () => {
      probe?.close();
      const controller = workers?.controller ?? null;
      setGuardedBy(controller ? undefined : null);
      if (!controller) return;
      const channel = new MessageChannel();
      probe = channel.port1;
      probe.onmessage = ({ data }) => {
        if (workers.controller === controller && data === 'elanous-app-frame-guard') setGuardedBy(controller);
        channel.port1.close();
      };
      controller.postMessage('elanous-app-frame-guard', [channel.port2]);
    };
    check();
    workers?.addEventListener('controllerchange', check);
    return () => {
      probe?.close();
      workers?.removeEventListener('controllerchange', check);
    };
  }, []);
  return guardedBy !== undefined && guardedBy === (navigator.serviceWorker?.controller ?? null);
}

/** The app cell delegates consented devices only, under the desktop or browser navigation guard. */
export function AppCellFrame({ app }: { app: NonNullable<CellSpec['app']> }) {
  const browserGuarded = useBrowserAppFrameGuard();
  const desktopGuarded = typeof navigator !== 'undefined' && /\bElectron\//.test(navigator.userAgent ?? '');
  const shellOrigin = typeof window !== 'undefined' ? window.location.origin : null;
  const guarded = desktopGuarded || (browserGuarded && shellOrigin !== null && hostedAppOrigin(app.entry, shellOrigin));
  if (!guarded) {
    return <div data-elanous-app-cell={app.id} data-elanous-app-outside className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm">
      <p className="text-muted-foreground">In a browser, {app.name} opens in its own tab.</p>
      <a href={app.entry} target="_blank" rel="noopener noreferrer" className="rounded-md bg-primary px-3 py-1.5 font-medium text-primary-foreground">Open {app.name}</a>
    </div>;
  }
  return <iframe src={app.entry} title={app.name} name={appFrameName(app.id)} data-elanous-app-cell={app.id}
    sandbox={appFrameSandbox(app.entry, shellOrigin, guarded)}
    allow={appFrameAllow(app.allow)}
    referrerPolicy="no-referrer" className="h-full w-full border-0 bg-background" />;
}
