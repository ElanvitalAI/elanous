import { join, resolve } from 'node:path';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import type { StepEvent } from './types.js';
import { loadPlaybooks, validRunId } from './store.js';
import type { PlaybookRunner } from './runner.js';
import { playbookPairRoute } from './pair-door.js';

export function createPlaybookRoute(options: { runner: PlaybookRunner; authorize: (request: Request) => boolean }) {
  const denied = () => new Response(null, { status: 404 });
  const jsonResponse = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } });
  return async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url); if (!url.pathname.startsWith('/v1/playbooks')) return undefined; if (!options.authorize(request)) return denied(); const runner = options.runner;
    const pairResponse = await playbookPairRoute(request, runner); if (pairResponse) return pairResponse;
    if (url.pathname === '/v1/playbooks/nightly' && request.method === 'GET') {
      const directory = join(runner.stateRoot, 'test-playbooks', 'nightly');
      try {
        const name = readdirSync(directory).filter(file => /^\d{4}-\d{2}-\d{2}\.json$/.test(file)).sort().at(-1);
        if (!name) return jsonResponse({ night: null });
        const night = JSON.parse(readFileSync(join(directory, name), 'utf8'));
        if (night?.night !== name.slice(0, -5)) throw new Error('invalid nightly record');
        if (night.state === 'measured' && Array.isArray(night.changes) && Array.isArray(night.table?.rows) && night.changes.every((change: Record<string, unknown>) => typeof change?.recipe === 'string' && ['windows', 'mac'].includes(String(change.system)) && typeof change.before === 'string' && typeof change.after === 'string')) {
          const notMeasured: { recipe: string; system: 'windows' | 'mac'; reason: string }[] = [];
          for (const row of night.table.rows) {
            if (typeof row?.recipe !== 'string') throw new Error('invalid nightly row');
            for (const system of ['windows', 'mac'] as const) {
              const cell = row[system];
              if (!cell || !['ok', 'wrong', 'not-measured', 'not-applicable'].includes(cell.state)) throw new Error('invalid nightly cell');
              if (cell.state === 'not-measured') notMeasured.push({ recipe: row.recipe, system, reason: typeof cell.reason === 'string' && cell.reason.trim() ? cell.reason : 'No reason recorded.' });
            }
          }
          return jsonResponse({ night: { night: night.night, state: night.state, changes: night.changes, notMeasured } });
        }
        if (night.state === 'not-measured' && typeof night.reason === 'string' && night.reason.trim()) return jsonResponse({ night: { night: night.night, state: night.state, reason: night.reason } });
        if (night.state === 'running' || night.state === 'publishing') return jsonResponse({ night: { night: night.night, state: 'pending' } });
        throw new Error('invalid nightly record');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !existsSync(directory)) return jsonResponse({ night: null });
        return jsonResponse({ error: 'Nightly results could not be read.' }, 500);
      }
    }
    if (url.pathname === '/v1/playbooks' && request.method === 'GET') return jsonResponse({ playbooks: loadPlaybooks(runner.root).map(playbook => ({ id: playbook.id, title: playbook.title, why: playbook.why, area: playbook.area, machines: playbook.machines, inputs: playbook.inputs ?? {}, steps: playbook.steps.map(step => ({ id: step.id, do: step.do, says: step.expect ?? null })), last: runner.listRuns(playbook.id)[0] ?? null })), machines: runner.listMachines(), missing: runner.missingDrivers() });
    if (url.pathname === '/v1/playbooks/runs' && request.method === 'GET') { const all = runner.listRuns(url.searchParams.get('playbook') ?? undefined); const before = url.searchParams.get('before'); const filtered = before ? all.filter(row => row.started_at < before) : all; const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 50) || 50)); return jsonResponse({ runs: filtered.slice(0, limit) }); }
    const runMatch = /^\/v1\/playbooks\/runs\/([^/]+)(?:\/shots\/([^/]+))?$/.exec(url.pathname);
    if (runMatch && request.method === 'GET') {
      if (runMatch[2]) { if (!validRunId(runMatch[1]!)) return new Response(null, { status: 404 }); const name = runMatch[2]; const dir = join(runner.runsRoot, runMatch[1]!); const shots = resolve(dir, 'shots'); const path = resolve(shots, name); if (!path.startsWith(`${shots}/`) || name.includes('/') || name.includes('\\') || !existsSync(path) || !statSync(path).isFile()) return new Response(null, { status: 404 }); return new Response(readFileSync(path), { headers: { 'content-type': 'image/png', 'cache-control': 'no-store' } }); }
      if (!validRunId(runMatch[1]!)) return new Response(null, { status: 404 }); const shown = runner.show(runMatch[1]!); const from = Math.max(0, Number(url.searchParams.get('after') ?? 0) || 0); const steps = shown.steps.slice(from).map((step: StepEvent) => ({ ...step, shot: step.picture ?? null })); return jsonResponse({ run: shown.run, steps, log: { from, lines: shown.log }, next: from + steps.length });
    }
    if (url.pathname === '/v1/playbooks/runs' && request.method === 'POST') { const body = await request.json().catch(() => null) as Record<string, unknown> | null; if (!body || (typeof body.playbook !== 'string' && typeof body.replay_of !== 'string')) return jsonResponse({ error: 'invalid request' }, 400); const replayOf = typeof body.replay_of === 'string' ? body.replay_of : undefined; if (replayOf && !validRunId(replayOf)) return jsonResponse({ error: 'invalid run id' }, 400); const playbook = typeof body.playbook === 'string' ? body.playbook : (runner.show(replayOf!).run as { playbook: string }).playbook; try { const row = await runner.startDetached(playbook, { machine: typeof body.machine === 'string' ? body.machine : undefined, kind: typeof body.kind === 'string' ? body.kind : undefined, commit: typeof body.commit === 'string' ? body.commit : undefined, inputs: body.inputs && typeof body.inputs === 'object' && !Array.isArray(body.inputs) ? body.inputs as Record<string, unknown> : undefined, replayOf }); return jsonResponse({ run: row }, 201); } catch (error) { return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, 409); } }
    const stop = /^\/v1\/playbooks\/runs\/([^/]+)\/stop$/.exec(url.pathname); if (stop && request.method === 'POST') { if (!validRunId(stop[1]!)) return new Response(null, { status: 404 }); return jsonResponse({ run: runner.stop(stop[1]!) }); }
    return undefined;
  };
}
