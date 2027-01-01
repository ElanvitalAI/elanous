'use client';

import { useEffect, useState } from 'react';
import { useWords } from '@/lib/screen-words';
import { Button } from '@/components/ui/button';
import { SettingsCard } from './SettingsCard';
import { Input } from '@/components/ui/input';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import type { ChannelBotPlatform, ChannelBotState, ChannelBotsResponse, ChannelBotSetBody, ChannelBotSetResponse } from '@/nexus/client';

export interface ChannelBotCardClient {
  getChannelBots(): Promise<ChannelBotsResponse>;
  setChannelBot(body: ChannelBotSetBody): Promise<ChannelBotSetResponse>;
}

const platforms: ChannelBotPlatform[] = ['telegram', 'discord'];

// 채널 게시 대기열의 안내용 단계 문구. 실제 대기열 상태를 표시하지 않는다.
export function channelPublishStatusLabel(status: 'queued' | 'approved' | 'published'): string {
  if (status === 'queued') return 'Queued (before approval)';
  if (status === 'approved') return 'Awaiting publication (approved)';
  return 'Published';
}


export function ChannelBotSetupCard({ client: suppliedClient }: { client?: ChannelBotCardClient } = {}) {
  const t = useWords();
  const channelPublishStages = (['queued', 'approved', 'published'] as const).map(status => t(channelPublishStatusLabel(status))).join(' → ');
  const contextClient = useOptionalNexusClient();
  const client = suppliedClient ?? contextClient;
  const [states, setStates] = useState<ChannelBotState[]>([]);
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [users, setUsers] = useState<Record<string, string>>({});
  const [destinations, setDestinations] = useState<Record<string, string>>({});
  const [delivered, setDelivered] = useState<Record<string, boolean | undefined>>({});
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<ChannelBotPlatform | null>(null);
  const [restart, setRestart] = useState<Record<string, boolean>>({});
  const [error, setError] = useState('');

  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    void client.getChannelBots().then(({ platforms: entries }) => {
      if (cancelled) return;
      setStates(entries);
      setUsers(current => {
        const next = { ...current };
        for (const entry of entries) {
          if (!Object.hasOwn(next, entry.platform)) next[entry.platform] = entry.allowedUsers.join(', ');
        }
        return next;
      });
    }).catch(() => { if (!cancelled) setError('Could not load bot status.'); });
    return () => { cancelled = true; };
  }, [client]);

  const save = async (platform: ChannelBotPlatform) => {
    if (!client) return;
    setBusy(platform);
    setError('');
    setDelivered(current => ({ ...current, [platform]: undefined }));
    const token = tokens[platform]?.trim();
    // Never render an error returned by a remote service: some fetch errors include credential URLs.
    const allowedUsers = Object.hasOwn(users, platform)
      ? users[platform].split(',').map(value => value.trim()).filter(Boolean) : undefined;
    setTokens(current => ({ ...current, [platform]: '' }));
    try {
      const result = await client.setChannelBot({ platform, ...(token ? { token } : {}),
        ...(allowedUsers !== undefined ? { allowedUsers } : {}),
        ...(destinations[platform]?.trim() ? { testDestination: destinations[platform].trim() } : {}) });
      setDelivered(current => ({ ...current, [platform]: result.testDelivered }));
      if (result.botName) setNames(current => ({ ...current, [platform]: result.botName! }));
      setRestart(current => ({ ...current, [platform]: result.restartNeeded }));
      try {
        const snapshot = await client.getChannelBots();
        setStates(snapshot.platforms);
      } catch {
        setError('Saved, but could not reload bot status.');
      }
    } catch {
      setError(t('Could not save {platform}. Check the token and allowed user IDs.', { platform }));
    } finally {
      setBusy(null);
    }
  };

  if (!client) return null;
  return (
    <SettingsCard title={t('Connect bots')} data-testid="channel-bot-setup-card">
      <div className="grid gap-4 md:grid-cols-2">
      {platforms.map(platform => {
        const state = states.find(entry => entry.platform === platform);
        return (
          <div key={platform} className="min-w-0 space-y-2">
            <h4 className="text-sm font-medium capitalize">{platform}</h4>
            <p className="text-xs">1. <a className="text-link underline underline-offset-4" href={platform === 'telegram' ? 'https://t.me/BotFather' : 'https://discord.com/developers/applications'} target="_blank" rel="noopener noreferrer">{t('Create bot')}</a> · {t('2. Enter token and recipient ID · 3. Save and test')}</p>
            <p className="text-xs text-muted-foreground">{state?.configured ? t('Token configured ({source})', { source: state.source ?? '' }) : state ? t('Token not set') : t('Checking status')}</p>
            <p className="text-xs text-muted-foreground" data-testid={`channel-publish-stages-help-${platform}`}>{t('Publication queue stages (not the current status): {stages}', { stages: channelPublishStages })}</p>
            {names[platform] && <p className="text-xs">{t('Bot name: {name}', { name: names[platform] })}</p>}
            <label htmlFor={`${platform}-bot-token`} className="block text-xs font-medium">{t('Bot token')}</label>
            <Input id={`${platform}-bot-token`} type="password" autoComplete="off" value={tokens[platform] ?? ''}
              onChange={event => setTokens(current => ({ ...current, [platform]: event.target.value }))} />
            <label htmlFor={`${platform}-allowed-users`} className="block text-xs font-medium">{t('Allowed user IDs (comma-separated)')}</label>
            <Input id={`${platform}-allowed-users`} value={users[platform] ?? ''}
              onChange={event => setUsers(current => ({ ...current, [platform]: event.target.value }))} />
            <label htmlFor={`${platform}-test-destination`} className="block text-xs font-medium">{platform === 'telegram' ? t('Test chat ID (send /start to the bot first)') : t('Test channel ID (invite the bot to the server)')}</label>
            <Input id={`${platform}-test-destination`} value={destinations[platform] ?? ''}
              onChange={event => setDestinations(current => ({ ...current, [platform]: event.target.value }))} />
            <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void save(platform)}>{t('Check and save')}</Button>
            {delivered[platform] !== undefined && <p role="status" className="text-xs">{delivered[platform] ? t('Test message sent') : t('Saved, but test delivery failed. Check the chat/channel ID and bot permissions.')}</p>}
            {restart[platform] && <p role="status" className="text-xs">{t('Restart the bot for changes to take effect')}</p>}
          </div>
        );
      })}
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{t(error)}</p>}
    </SettingsCard>
  );
}
