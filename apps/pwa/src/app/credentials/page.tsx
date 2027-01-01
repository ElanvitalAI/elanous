'use client';

import { useCallback } from 'react';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import { CredentialVaultView } from './CredentialVaultView';
import { useWords } from '@/lib/screen-words';

export default function CredentialsPage(): React.ReactNode {
  const t = useWords();
  const client = useOptionalNexusClient();
  const load = useCallback(() => client!.getCredentialSlots(), [client]);
  if (!client) return <main className="mx-auto max-w-3xl px-6 py-6 text-sm" role="status">{t('Nexus connection is not ready yet.')}</main>;
  return <CredentialVaultView load={load}
    startOpenRouter={remote => client.startOpenRouterOAuth(remote)}
    completeOpenRouter={(flowId, code) => client.completeOpenRouterOAuth(flowId, code)}
    listOpenRouterImports={() => client.listOpenRouterImportCandidates()}
    importOpenRouterCandidate={id => client.importOpenRouterCandidate(id)} />;
}
