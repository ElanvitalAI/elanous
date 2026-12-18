import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadRights, runRight, type RightsPorts } from '../../../kit/agent-rights/index.js';
import { rightsTurnSpecOf } from '../../../loop-agent/v3/rights-turn-kind.js';
import { REPO_ROOT } from '../../elan-sim/policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-BRD-A8AAAB',
  title: 'BRD loads both action modules through the shipped card and rejects an incomplete table',
  async run(ctx) {
    const { rights } = rightsTurnSpecOf('brd');
    const table = loadRights(rights);
    const calls: unknown[] = [];
    const ports: RightsPorts = {
      eln(argv) { calls.push(argv); return { ok: true, out: 'moved' }; },
      mail(...args) { calls.push(args); return calls.length; },
      record() { throw new Error('unexpected record'); },
      receipt() { throw new Error('unexpected receipt'); },
    };
    const commands = [
      { cmd: 'cell-move', cell: 'READY', from: 'next', to: 'current', reason: 'pull' },
      { cmd: 'ask-dsp', cell: 'READY', why: 'assign' },
      { cmd: 'cell-move', cell: 'READY' },
      { cmd: 'release-publish' },
    ];
    const statuses = [];
    for (const command of commands) statuses.push((await runRight(table, command, ports))?.status);

    // Copy only the entry point. A monolithic policy would still load here.
    const file = rights.split('#')[0]!;
    const dest = join(ctx.universeRoot, file);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(REPO_ROOT, file), dest);
    let rejected = false;
    try { loadRights(rights, ctx.universeRoot); }
    catch (error) { rejected = String(error).includes('brd-cells.yaml'); }
    const observed = { statuses, calls, rejected };
    ctx.recorder.event('brd-actions', observed);
    const expected = {
      statuses: ['done', 'done', 'refused', 'denied'],
      calls: [
        ['release', 'checklist', 'move', 'READY', '--from', 'next', '--to', 'current', '--reason', 'BRD pull'],
        ['DSP', '[BRD · 배정 요청] READY 준비됨 — assign', 'request'],
      ],
      rejected: true,
    };
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
}];
