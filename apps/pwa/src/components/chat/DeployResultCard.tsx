import type { DeployResult } from '@/lib/chat-deploy';
import { useWords } from '@/lib/screen-words';

const LABELS: Record<DeployResult['status'], string> = {
  simulated: 'Tried out, not public yet',
  published: 'Published',
  rejected: 'Publishing was called off',
  failed: 'Publishing failed',
};

export function DeployResultCard({ result }: { result: DeployResult }) {
  const t = useWords();
  return <section className="rounded-lg border border-border bg-card p-3 text-sm" data-elanous-deploy-status={result.status}>
    <p className="font-medium">{t(LABELS[result.status])}</p>
    {result.status === 'simulated' && <p className="text-muted-foreground">{t('Waiting for your yes before it goes public.')}</p>}
    {result.status === 'published' && result.publicUrl && <a className="break-all text-primary underline underline-offset-2"
      href={result.publicUrl} target="_blank" rel="noopener noreferrer">{result.publicUrl}</a>}
    {result.status === 'published' && !result.publicUrl && <p role="status">{t('The public address could not be read.')}</p>}
  </section>;
}
