'use client';

// The person's own bots on the Agents page; a bot is made and changed on the Bots page.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { PageSection } from '@/components/shell/PageFrame';
import { buttonVariants } from '@/components/ui/button';
import { useWords } from '@/lib/screen-words';
import type { PersonaWireEntry } from '@/nexus/client';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';

export function MyBots({ refresh }: { readonly refresh: number }): React.ReactElement | null {
  const t = useWords();
  const client = useOptionalNexusClient();
  const [bots, setBots] = useState<readonly PersonaWireEntry[] | 'error' | null>(null);
  useEffect(() => {
    if (!client) return undefined;
    let current = true;
    client.getPersonas().then(
      (got) => { if (current) setBots(got.personas.filter((persona) => persona.bot)); },
      () => { if (current) setBots('error'); },
    );
    return () => { current = false; };
  }, [client, refresh]);
  if (!client || bots === null) return null;
  return (
    <PageSection title={t('My bots')} actions={<Link href="/bots" className={buttonVariants({ variant: bots.length === 0 ? 'default' : 'outline' })}>{t('Make a bot')}</Link>}>
      {bots === 'error' ? <p role="status" className="text-sm text-muted-foreground">{t('Could not read your bots.')}</p>
        : bots.length === 0 ? <p className="text-sm text-muted-foreground">{t('Make your first bot. It takes 30 seconds.')}</p>
          : <ul className="grid gap-3 md:grid-cols-2">{bots.map((bot) => (
              <li key={bot.personaId}>
                <Link href={`/bots/detail?id=${encodeURIComponent(bot.personaId)}`} className="block h-full rounded-lg border border-border bg-card p-4 text-sm hover:border-primary/50">
                  <span className="block font-semibold">{bot.displayName}</span>
                  {bot.description && <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{bot.description}</span>}
                </Link>
              </li>
            ))}</ul>}
    </PageSection>
  );
}
