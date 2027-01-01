'use client';

/** DESIGN-CLOUD-SYNC — nothing of Design leaves this computer before the person said yes: the one question on the Design home, and the switch in the settings. */
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { SettingsCard } from '@/components/settings/SettingsCard';
import { chooseDesignCloud, readDesignCloud, type DesignCloudState } from '@/lib/design/design-boards-client';
import { useWords } from '@/lib/screen-words';
import { roomText } from './CloudLines';

export type DesignCloudAccount = NonNullable<DesignCloudState['account']>;

function useWhere(account: DesignCloudAccount): { readonly question: string; readonly where: string } {
  const t = useWords();
  return account.company
    ? { question: t('Keep your designs in your company’s Elanous cloud too?'), where: t('In the company only you can open them: no colleague and no administrator sees them. The files belong to the company and stay there when you leave it.') }
    : { question: t('Keep your designs in your Elanous cloud too?'), where: account.limitBytes
      ? t('{size} free. The same designs open on your other computers.', { size: roomText(account.limitBytes) }) : t('The same designs open on your other computers.') };
}

export function CloudQuestion({ account, onChoose }: { readonly account: DesignCloudAccount; readonly onChoose: (on: boolean) => void }) {
  const t = useWords(), { question, where } = useWhere(account);
  return (
    <div role="group" aria-label={question} data-el="design.home.cloud-question" className="space-y-2 rounded-lg border border-border bg-card p-4">
      <p className="text-sm font-semibold">{question}</p>
      <p className="text-sm text-muted-foreground">{where} {t('Nothing is sent before you say yes. You can change this in the settings.')}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => onChoose(true)} data-el="design.home.cloud-yes">{t('Yes, keep them there too')}</Button>
        <Button type="button" variant="outline" onClick={() => onChoose(false)} data-el="design.home.cloud-no">{t('No, only on this computer')}</Button>
      </div>
    </div>
  );
}

export function DesignCloudCard() {
  const t = useWords(), client = useOptionalDaemon()?.client ?? null;
  const [cloud, setCloud] = useState<DesignCloudState | null>(null), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const read = useCallback(async () => { if (client) setCloud(await readDesignCloud(client)); }, [client]);
  useEffect(() => {
    const look = (): void => { void read(); };
    look(); window.addEventListener('elanous:design-synced', look);
    return () => window.removeEventListener('elanous:design-synced', look);
  }, [read]);
  const account = cloud?.account;
  if (!client || !account) return null; // no sign-in, or a server that keeps no designs
  const on = account.choice === 'on';
  const choose = async (): Promise<void> => {
    setBusy(true); setFailed(!await chooseDesignCloud(client, account.id, !on)); await read(); setBusy(false);
  };
  return (
    <SettingsCard title={t('Designs in the cloud')} data-el="settings.design-cloud"
      lead={account.company ? t('Keep a copy of your designs in the company’s storage. Only you can open them.') : t('Keep a copy of your designs in your Elanous cloud.')}
      actions={<input type="checkbox" role="switch" className="size-5" checked={on} disabled={busy} aria-label={t('Designs in the cloud')} onChange={() => void choose()} />}>
      <p className="text-xs text-muted-foreground">{on ? t('New and changed designs go there within a few minutes.') : account.choice === 'ask' ? t('Nothing is sent until you turn this on.') : t('Nothing more is sent. Designs that are already in the cloud stay there.')}</p>
      {failed && <p role="alert" className="text-xs text-error">{t('This could not be changed. Try again.')}</p>}
    </SettingsCard>
  );
}
