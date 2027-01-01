import type { DaemonClient } from '@/lib/daemon-client';
import type { DrawingOp } from '../../../../../src/design/docs/excalidraw-ops';

export type DrawAnswer = { readonly ok: true; readonly say: string; readonly ops: readonly DrawingOp[] } | { readonly ok: false; readonly reason: string };
/** The steps for a wish; null when no answer can be read. */
export async function askSteps(client: Pick<DaemonClient, 'fetchResponse'>, body: object, signal: AbortSignal): Promise<DrawAnswer | null> {
  const response = await client.fetchResponse('/v1/draw/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  return await response.json().catch(() => null) as DrawAnswer | null;
}
export const whyNot = (answer: DrawAnswer | null): string => (answer && !answer.ok && answer.reason === 'not-drawn' ? 'Nothing was drawn. Say it in other words.' : 'The AI did not answer. Your drawing is as it was.');
