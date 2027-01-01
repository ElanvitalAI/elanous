// Check model access without creating a billable live session. Never return provider text or credentials.
export type KeyCheck = 'available' | 'unavailable' | 'invalid' | 'missing' | 'unknown';

export type ModelRequest = (url: string, init: RequestInit) => Promise<Response>;
export async function checkLiveKey(key: string | undefined, model: string, request: ModelRequest = fetch): Promise<KeyCheck> {
  if (!key?.trim()) return 'missing';
  try {
    const response = await request('https://api.openai.com/v1/models', {
      method: 'GET', headers: { authorization: `Bearer ${key.trim()}` }, redirect: 'error',
      signal: AbortSignal.timeout(10000), // source: src/ux-sim/sim-world/desktop/LIVE-EYES-TALK.ts — bounded external request
    });
    if (response.status === 401) return 'invalid';
    if (!response.ok) return 'unknown';
    const body: unknown = await response.json();
    if (!body || typeof body !== 'object' || !('data' in body) || !Array.isArray(body.data) || !body.data.every((row: unknown) => !!row && typeof row === 'object' && 'id' in row && typeof row.id === 'string')) return 'unknown';
    return body.data.some((row: { id: string }) => row.id === model) ? 'available' : 'unavailable';
  } catch {
    return 'unknown';
  }
}
