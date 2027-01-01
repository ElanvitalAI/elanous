import { createHash, randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PlaybookRunner } from './runner.js';
import { validRunId } from './store.js';

export interface PlaybookPair { id: string; playbook: string; windows: string; mac: string }
const pairId = /^[0-9a-f]{64}$/;

/** Called only after the playbook door's authorization check. */
export async function playbookPairRoute(request: Request, runner: PlaybookRunner): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  const match = /^\/v1\/playbooks\/pairs(?:\/([^/]+))?$/.exec(path);
  if (!match) return undefined;
  const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } });
  const dir = join(runner.stateRoot, 'test-playbooks', 'pairs');
  const read = (id: string): PlaybookPair | null => {
    if (!pairId.test(id)) return null;
    try {
      const row = JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8')) as PlaybookPair;
      return row.id === id && typeof row.playbook === 'string' && validRunId(row.windows) && validRunId(row.mac) ? row : null;
    } catch { return null; }
  };
  if (request.method === 'GET') {
    if (match[1]) { const pair = read(match[1]); return pair ? json({ pair }) : json({ error: 'pair not found' }, 404); }
    const pairs = existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.json')).flatMap(name => { const pair = read(name.slice(0, -5)); return pair ? [pair] : []; }) : [];
    return json({ pairs });
  }
  if (request.method === 'POST' && !match[1]) {
    const body = await request.json().catch(() => null) as { windows?: unknown; mac?: unknown } | null;
    if (!body || typeof body.windows !== 'string' || typeof body.mac !== 'string' || !validRunId(body.windows) || !validRunId(body.mac)) return json({ error: 'invalid run ids' }, 400);
    try {
      const windows = runner.show(body.windows).run, mac = runner.show(body.mac).run;
      if (windows.kind !== 'windows' || mac.kind !== 'mac' || typeof windows.playbook !== 'string' || windows.playbook !== mac.playbook) return json({ error: 'runs must be Windows and Mac of the same playbook' }, 400);
      const id = createHash('sha256').update(`${body.windows}\0${body.mac}`).digest('hex');
      const pair: PlaybookPair = { id, playbook: windows.playbook, windows: body.windows, mac: body.mac };
      mkdirSync(dir, { recursive: true });
      const temporary = join(dir, `.${randomUUID()}.tmp`);
      try {
        writeFileSync(temporary, JSON.stringify(pair), { flag: 'wx' });
        try { linkSync(temporary, join(dir, `${id}.json`)); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; const existing = read(id); if (!existing || existing.windows !== pair.windows || existing.mac !== pair.mac || existing.playbook !== pair.playbook) return json({ error: 'existing pair unreadable' }, 409); return json({ pair: existing }); }
        return json({ pair }, 201);
      } finally { try { unlinkSync(temporary); } catch { /* no temporary file left */ } }
    } catch { return json({ error: 'runs could not be read or pair saved' }, 409); }
  }
  return json({ error: 'method not allowed' }, 405);
}
