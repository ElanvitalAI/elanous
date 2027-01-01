import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { executeBashNode } from '../../../workflow-runtime/nodes/bash.js';
import type { WorkflowDeps } from '../../../workflow-runtime/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export function canaryChildEnv(state: string, parent: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...parent, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
}

export async function canaryChecks(root: string): Promise<Record<string, boolean>> {
  const script = resolve(import.meta.dir, '../../../../scripts/elan-canary-mission.ts');
  const day = new Date().toISOString().slice(0, 10);
  const checks: Record<string, boolean> = {};
  for (const [name, status, rate, reason] of [
    ['failed', 'failed', 0, 'distinctive failed fixture reason'],
    ['unmeasured', 'running', null, 'distinctive unfinished fixture reason'],
    ['passing', 'done', 1, 'completed fixture'],
  ] as const) {
    const state = join(root, name);
    mkdirSync(join(state, 'elan-canary'), { recursive: true });
    const row = { day, startedAt: `${day}T00:00:00.000Z`, finishedAt: null, runId: null, status, mode: null, hints: null, completionRate: rate, hintFreeCompletionRate: rate, reason };
    const json = JSON.stringify(row);
    const db = new Database(join(state, 'elan-canary/daily.sqlite'));
    db.exec('CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, row TEXT NOT NULL)');
    db.query('INSERT OR REPLACE INTO days VALUES (?, ?)').run(day, json);
    db.close();
    const env = canaryChildEnv(state);
    const run = async (args: string[]) => {
      const p = Bun.spawn([process.execPath, script, ...args], { env, stdout: 'pipe', stderr: 'pipe' });
      const [stdout, stderr, exitCode] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return { stdout, stderr, exitCode };
    };
    const direct = await run([]);
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const deps: WorkflowDeps = { callLLM: async () => '', runBash: async (command) => {
      const p = Bun.spawn(['/bin/bash', '-c', command], { env, stdout: 'pipe', stderr: 'pipe' });
      const [stdout, stderr, exitCode] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return { stdout, stderr, exitCode };
    } };
    const node = await executeBashNode({ id: 'sample', bash: `${quote(process.execPath)} ${quote(script)}` }, { arguments: '', artifactsDir: root, outputs: {}, resolvedProvider: undefined, resolvedModel: undefined, toolPolicy: {} }, deps);
    checks[`${name} stdout`] = direct.stdout === `${json}\n` && node.output === `${json}\n`;
    if (name === 'passing') {
      checks['passing exit and stderr'] = direct.exitCode === 0 && direct.stderr === '' && node.ok;
      const observed = await run(['--status']);
      checks['status unchanged'] = observed.exitCode === 0 && observed.stdout === `[${json}]\n` && observed.stderr === '';
    } else {
      checks[`${name} exit`] = direct.exitCode !== 0 && !node.ok;
      checks[`${name} graph diagnostic`] = !!node.error?.includes(status) && !!node.error?.includes(reason) && direct.stderr.includes(status) && direct.stderr.includes(reason);
    }
  }
  return checks;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-A7DB0A37-3647-1-PROOF',
  title: 'Canary failure reason reaches the graph',
  async run(ctx) {
    const checks = await canaryChecks(ctx.universeRoot);
    ctx.recorder.event('canary.graph.diagnostic', { checks });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? simWorldFailure(`Failed: ${failed.join(', ')}`, JSON.stringify(checks)) : { ok: true };
  },
}];
