import type { DaemonClient } from '../daemon-client';
import { withProject } from './design-project';

type Client = Pick<DaemonClient, 'fetchResponse'>;
export type DesignRunAction = { action: 'one-line-start'; ask: string }
  | { action: 'one-line-state'; runId: string }
  | { action: 'one-line-pick'; runId: string; choice: 'A' | 'B' };
export interface DesignRun {
  runId: string; status: string; pending?: { nodeId: string; message: string };
  nodes?: readonly { nodeId: string; output?: unknown }[];
}

/** The words the person compares: the line of the cards' text that starts with the version's letter. */
function cardLine(run: DesignRun, label: string): string {
  let output = run.nodes?.find(node => node.nodeId === 'compare')?.output;
  if (typeof output === 'string') { try { output = JSON.parse(output); } catch { return ''; } }
  const row = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const text = row(output).text ?? row(row(output).result).text;
  return typeof text === 'string' ? text.split('\n').find(line => line.startsWith(label))?.trim() ?? '' : '';
}

/** One look at the server's run, in the words of the one-line screen. An unknown status is not progress. */
export function designRunEvent(key: string, run: DesignRun, boardHref: string): { kind: string } & Record<string, unknown> {
  if (run.status === 'starting' || run.status === 'running') return { kind: 'progress', step: 'Drawing two versions' };
  if (run.status === 'awaiting-approval' && run.pending?.nodeId === 'pick') {
    return { kind: 'compare', runId: key, options: ['A', 'B'].map(id => ({ id, title: `Version ${id}`, preview: cardLine(run, id) || 'No description came with this version.' })) };
  }
  if (run.status === 'awaiting-approval') return { kind: 'failure', what: 'The two versions could not be made.', next: 'Make two versions again.' };
  if (run.status === 'done') return { kind: 'link', url: boardHref, endsAt: 'it stays in this project' };
  return { kind: 'failure', what: 'Making two versions stopped.', next: 'Make two versions again.' };
}

/** Uses the same board door as the Design screen; identity comes from the session, never this body. */
export async function designRunCall(client: Client, boardId: string, action: DesignRunAction, signal?: AbortSignal): Promise<DesignRun> {
  const response = await client.fetchResponse(withProject(`/v1/design/boards/${encodeURIComponent(boardId)}`), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(action), signal,
  });
  const body = await response.json() as { ok?: boolean; reason?: string; run?: DesignRun | null };
  if (!response.ok || body.ok !== true || !body.run || typeof body.run.runId !== 'string' || typeof body.run.status !== 'string')
    throw new Error(body.reason || 'The run could not be read.');
  return body.run;
}
