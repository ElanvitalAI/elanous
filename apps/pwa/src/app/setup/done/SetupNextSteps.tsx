'use client';

import { useEffect, useState } from 'react';

import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import { ChannelBotSetupCard } from '@/components/settings/ChannelBotSetupCard';
import { ObsidianSkillsCard } from '@/components/settings/ObsidianSkillsCard';
import { Button } from '@/components/ui/button';
import { useKorean, useWords } from '@/lib/screen-words';
import { recommendedSetup } from '../../../../../../src/cli/setup-recommend';

export function SetupRecommendations() {
  const korean = useKorean();
  const t = useWords();
  const client = useOptionalNexusClient();
  const [fastPath, setFastPath] = useState<boolean | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!client) return;
    let active = true;
    setFastPath(null);
    setError(false);
    void client.getChatFastPath().then(({ enabled }) => {
      if (typeof enabled !== 'boolean') throw new Error('chat.fastPath is unavailable');
      if (active) setFastPath(enabled);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [client]);

  return (
    <section aria-label={t('Setup recommendations')} data-testid="setup-recommendations" className="flex flex-col gap-2 rounded border border-border bg-card p-3 text-sm">
      {fastPath === null ? (
        <p role="status">{error ? t('Could not read chat.fastPath. Reconnect and try again.') : t('Checking recommended settings…')}</p>
      ) : (korean ? recommendedSetup({ chat: { fastPath } }) : [
        'Fix what can be fixed — repair permissions, PATH, service files and Python environments (sign-in and service restarts are separate): `elanous doctor --fix --yes`',
        fastPath
          ? 'Fast answers to short questions — on (chat.fastPath=true): answer short questions without tools first. Turn off: `elanous config set chat.fastPath false`'
          : 'Fast answers to short questions — off (chat.fastPath=false): enable to answer short questions without tools first. Turn on: `elanous config set chat.fastPath true`',
      ]).map((line) => <p key={line}>{line}</p>)}
    </section>
  );
}

export function SetupNextSteps() {
  const t = useWords();
  const [botsOpen, setBotsOpen] = useState(false);
  const [vaultOpen, setVaultOpen] = useState(false);

  return (
    <section className="flex flex-col gap-3" aria-labelledby="setup-next-steps-title" data-testid="setup-next-steps">
      <header>
        <h2 id="setup-next-steps-title" className="text-sm font-semibold">{t('Next setup steps (optional)')}</h2>
        <p className="text-xs text-muted-foreground">{t('Connect only what you need now. You can do this later.')}</p>
      </header>

      <div className="rounded border border-border bg-card p-3">
        <Button type="button" variant="outline" aria-expanded={botsOpen} aria-controls="setup-next-bots"
          onClick={() => setBotsOpen(open => !open)}>
          {t('Connect Telegram and Discord bots')}
        </Button>
        {botsOpen && (
          <div id="setup-next-bots" className="mt-3 flex flex-col gap-3">
            <ChannelBotSetupCard />
            <Button type="button" variant="ghost" className="self-start" onClick={() => setBotsOpen(false)}>{t('Later')}</Button>
          </div>
        )}
      </div>

      <div className="rounded border border-border bg-card p-3">
        <Button type="button" variant="outline" aria-expanded={vaultOpen} aria-controls="setup-next-vault"
          onClick={() => setVaultOpen(open => !open)}>
          {t('Obsidian vault and skills folders')}
        </Button>
        {vaultOpen && (
          <div id="setup-next-vault" className="mt-3 flex flex-col gap-3">
            <ObsidianSkillsCard />
            <Button type="button" variant="ghost" className="self-start" onClick={() => setVaultOpen(false)}>{t('Later')}</Button>
          </div>
        )}
      </div>
    </section>
  );
}
