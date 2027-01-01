export type AppCard = {
  id: string; grade?: { grade: 'private' | 'link' | 'members' | 'public'; label: string; icon: string; who: string }; title: string; kind: 'page' | 'site' | 'service' | 'worker' | 'job';
  state: 'draft' | 'preview' | 'live' | 'asleep' | 'stopped' | 'put-away' | 'failing';
  liveVersion: string | null; address: string | null; previewAddress: string | null;
  previewVersion?: { version: number; base: number; sha: string };
  workCounts?: { remaining: number; failed: number };
  changedAt: string | null; availableActions: readonly string[]; versionCount: number;
  planLines?: readonly { id: 'app-slots' | 'storage' | 'monthly-downloads' | 'share-warning' | 'publication-choice'; text: string; source: 'server' | 'this computer'; limit?: number }[];
  reason?: string;
};
type Client = { fetchJson: <T>(path: string, init?: RequestInit) => Promise<T> };
export const listMyApps = (client: Client) => client.fetchJson<{ apps: AppCard[] }>('/v1/my-apps');
export const getAppPlace = (client: Client, id: string) => client.fetchJson<import('@/components/my-apps/tabs/place').PlaceStatus>(`/v1/my-apps/${encodeURIComponent(id)}/place`);
export const actOnApp = (client: Client, id: string, action: string, previewVersion?: AppCard['previewVersion']) =>
  client.fetchJson<{ ok: boolean }>(`/v1/my-apps/${encodeURIComponent(id)}/${action}`, {
    method: 'POST', ...((action === 'publish' && previewVersion) || action === 'rollback' ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(previewVersion && action === 'publish' ? previewVersion : {}) } : {}),
  });
export const askGrade = (client: Client, id: string, grade: 'private' | 'link') =>
  client.fetchJson<{ question: string; questionId: string }>(`/v1/my-apps/${encodeURIComponent(id)}/grade`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grade }) });
export const confirmGrade = (client: Client, id: string, grade: 'private' | 'link', confirm: string) =>
  client.fetchJson<{ ok: boolean }>(`/v1/my-apps/${encodeURIComponent(id)}/grade`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grade, confirm }) });
export function safeAddress(address: string | null): string | null {
  if (!address) return null;
  try { const url = new URL(address); return url.protocol === 'https:' || url.protocol === 'http:' ? address : null; } catch { return null; }
}
