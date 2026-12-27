import { basename } from 'node:path';
import { defaultScenes, runElanSimFile } from '../../ux-sim/elan-sim/run.js';

export async function handleDesktopElanSim(req: Request, authorize: (req: Request) => boolean, universeRoot?: string): Promise<Response> {
  if (!authorize(req)) return Response.json({ error: 'unauthorized' }, { status: 401 });
  const agent = new URL(req.url).searchParams.get('agent');
  if (!agent || !/^[a-z][a-z0-9-]*$/u.test(agent)) return Response.json({ error: 'invalid-agent' }, { status: 400 });
  try {
    const files = defaultScenes(agent);
    if (req.method === 'GET') return Response.json({ scenes: files.map(file => basename(file)) });
    if (req.method !== 'POST') return Response.json({ error: 'method-not-allowed' }, { status: 405 });
    const body: unknown = await req.json();
    const scene = body && typeof body === 'object' && 'scene' in body ? body.scene : null;
    const file = files.find(item => basename(item) === scene);
    if (!file) return Response.json({ error: 'unknown-scene' }, { status: 400 });
    const result = await runElanSimFile(file, agent, { universeRoot });
    if (!result.receipt) return Response.json({ error: 'simulation-failed', details: result.errors }, { status: 422 });
    return Response.json({ receipt: result.receipt });
  } catch { return Response.json({ error: 'simulation-unavailable' }, { status: 503 }); }
}
