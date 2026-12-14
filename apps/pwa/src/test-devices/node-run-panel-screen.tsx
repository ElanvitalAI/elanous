import { QueryClient } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { NodeRunPanel } from '../components/workflows/NodeRunPanel';
import { createNexusClient, type WorkflowRunEvent } from '../nexus/client';
import { NexusProvider } from '../nexus/hooks/use-nexus-context';

export function readNodeRunPanelScreen(input: {
  baseUrl: string;
  workflowName: string;
  nodeId: string;
  events: readonly WorkflowRunEvent[];
  automationRunsPerMonth?: number;
}) {
  const { baseUrl, ...panel } = input;
  const client = createNexusClient({
    baseUrl,
    fetchImpl: async () => { throw new Error('A static panel render must never request Nexus'); },
  });
  const markup = renderToStaticMarkup(
    <NexusProvider client={client} queryClient={new QueryClient()}>
      <NodeRunPanel {...panel} readOnly />
    </NexusProvider>,
  );

  const badges: string[] = [];
  const monthly: string[] = [];
  const alerts: string[] = [];
  const collect = (lines: string[]) => ({
    element() { lines.push(''); },
    text(chunk: { text: string }) { lines[lines.length - 1] += chunk.text; },
  });
  new HTMLRewriter()
    .on('[role="group"][data-testid="node-usage-badges"] > span', collect(badges))
    .on('[role="group"][data-testid="automation-monthly-estimate"] p', collect(monthly))
    .on('[role="alert"]', collect(alerts))
    .transform(markup);
  return { badges, monthly, alerts };
}
