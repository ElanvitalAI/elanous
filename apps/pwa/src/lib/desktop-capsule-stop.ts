import type { DaemonClient } from './daemon-client';

export type CapsuleStopStatus = 'stopped' | 'finished' | 'pending' | 'refused' | 'failed';
export async function stopDesktopCapsule(client: Pick<DaemonClient, 'fetchJson'>, id: string): Promise<CapsuleStopStatus> {
  const result = await client.fetchJson<{ id: string; status: CapsuleStopStatus }>('/v1/desktop/capsules/stop', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }),
  });
  if (result.id !== id || !['stopped', 'finished', 'pending', 'refused', 'failed'].includes(result.status))
    throw new Error('Invalid stop response');
  return result.status;
}
