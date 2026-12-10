import { spawnSync } from 'node:child_process';
import { repo, script } from './checklist-list-slim.js';
import { readChecklistAuditSnapshot } from '../judging/jud-green-credential.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHECKLIST-LIST-SLIM-EDGE',
  title: 'The JUD audit consumer observes a missing history without crashing',
  async run(ctx) {
    const call = (mode: string) => spawnSync(process.execPath, ['-e', script, ctx.universeRoot, mode], { cwd: repo, encoding: 'utf8', timeout: 30000 });
    const seeded = call('seed'); const listed = call('slim');
    if (seeded.status !== 0 || listed.status !== 0) return { ok: false, reason: 'cli-failed', diff: `${seeded.stderr} ${listed.stderr}` };
    const lines: string[] = [];
    const snapshot = readChecklistAuditSnapshot(listed.stdout, line => { lines.push(line); ctx.recorder.event('checklist.list.consumer', { line }); });
    const ok = snapshot === null && lines.length === 1 && lines[0] === 'checklist.list history omitted; audit unavailable';
    return ok ? { ok: true } : { ok: false, reason: 'consumer-observation', diff: JSON.stringify({ snapshot, lines }) };
  },
}];
