import { botsStopped, startBots, stopAllBots } from '../../bots/stop-control.js';

/** The HTTP server authenticates the owner before every call, including reads. */
export async function dispatchBotControl(req: Request, path: string): Promise<Response | null> {
  if (path !== '/v1/bots/control') return null;
  try {
    if (req.method === 'GET') return Response.json({ stopped: botsStopped() });
    if (req.method !== 'POST') return Response.json({ error: 'method not allowed' }, { status: 405 });
    const body: unknown = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) return Response.json({ error: 'invalid body' }, { status: 400 });
    const action = (body as Record<string, unknown>).action;
    if (action === 'stop') await stopAllBots();
    else if (action === 'start') startBots();
    else return Response.json({ error: 'invalid action' }, { status: 400 });
    return Response.json({ stopped: botsStopped() });
  } catch {
    return Response.json({ error: 'bot control failed' }, { status: 500 });
  }
}
