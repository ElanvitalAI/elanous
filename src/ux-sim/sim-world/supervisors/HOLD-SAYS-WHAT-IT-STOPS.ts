import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerHoldCommands } from '../../../hold-ledger/hold-cli.js';
import { readHolds, type Hold } from '../../../hold-ledger/hold-ledger.js';
import { planTick } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { emptyState } from '../../../judge-butler/memory.js';
import { loadCard } from '../../../loop-agent/card.js';
import { livePorts } from '../../../loop-agent/live.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { runAction, type AgentBody, type AgentPorts, type BodyCtx } from '../../../loop-agent/runtime.js';
import { cardFromCompiled, lintSupervisor } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40);
const ACTS = ['unclaim', 'recover-stopped-hand', 'spawn-hand'] as const;

/** 출처: 12-24 14:54 KST — in six hours DSP was refused 81 times («HOLD H-345 …») and acted 44 times. The holds were written so that no
 *  cell is signed green before its rows are read; they also stopped freeing a cell and bringing a stopped hand back. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOLD-SAYS-WHAT-IT-STOPS', title: 'A hold marked for the signature keeps the judge from signing and lets the assigner work; every other hold stops both',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'hold-stops'); mkdirSync(root, { recursive: true });
    const now = new Date('2026-12-24T06:00:00.000Z');
    const err: string[] = [];
    const hold = async (...args: string[]) => {
      const program = new Command().exitOverride();
      registerHoldCommands(program, { stateRoot: () => root, now: () => now, print: () => {}, error: l => err.push(l), caller: () => 'OP', fact: () => {} });
      const code = process.exitCode;
      await program.parseAsync(['node', 'eln', 'hold', ...args]);
      process.exitCode = code ?? 0;
    };
    const add = (cell: string, reason: string, ...more: string[]) => hold('add', '--cells', cell, '--reason', reason, '--unlock', 'OP says go', '--expires', '20h', ...more);
    await add('MARKED', 'Only the signature waits', '--stops', 'signature');
    await add('MARKED-LATER', 'Only the signature waits');
    await add('UNMARKED', 'the scene is red on main');
    await add('MONEY', '돈·좌석·키 칸: 읽기 전에는 서명하지 않는다', '--stops', 'signature');
    await add('SECURITY', '보안 결함이 남았다', '--stops', 'signature');
    await add('PERSON', 'waits for a person on the real machine');
    await add('*', 'everything stops', '--stops', 'signature', '--expires', '30m');
    await hold('lift', 'H-7', '--reason', 'seen');
    await add('KEY', '키 칸이 남았다', '--stops', 'signature');
    await add('UNLOCK-SECURITY', 'Only the signature waits', '--stops', 'signature', '--unlock', '보안 확인 뒤');
    const all = readHolds(root, now), wild = all.find(h => h.id === 'H-7');
    const before = all.find(h => h.id === 'H-2')!;
    await hold('narrow', 'H-2', '--stops', 'signature');
    await hold('narrow', 'H-6', '--stops', 'signature');
    const holds = readHolds(root, now), after = holds.find(h => h.id === 'H-2')!;

    // The assigner's own acts, through the live hold port.
    const compiled = lintSupervisor('dsp').compiled;
    if (!compiled) return { ok: false, diff: 'dsp agent.yaml refused' };
    const card = cardFromCompiled(loadCard('dsp'), compiled);
    const memory = fileAgentMemory(root, card.id, card.supervisor), live = livePorts(card, { stateRoot: root, llm: false });
    const body: AgentBody = { observe: () => ({ kpi: null, subjects: [], facts: [] }), plan: () => [],
      actions: Object.fromEntries(ACTS.map(a => [a, { describe: a, run: (t: string) => ({ ok: true, line: `${a} ${t}` }) }])) as unknown as AgentBody['actions'] };
    const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, llm: null, holdOn: live.holdOn };
    const bodyCtx: BodyCtx = { now, card, state: memory.readState(), recall: null, level: 'live' };
    const cellsIn = ['FREE', 'MARKED', 'MARKED-LATER', 'UNMARKED', 'MONEY', 'SECURITY', 'PERSON', 'KEY', 'UNLOCK-SECURITY'];
    const acted: Record<string, string> = {};
    for (const cell of cellsIn) {
      const seen = new Set<string>();
      for (const action of ACTS) seen.add((await runAction(card, body, ports, bodyCtx, { kpi: null, subjects: [], facts: [] }, { action, target: `${cell}@HAND-7`, why: 'hand stopped' }, card.address, { ignoreCooldown: true })).status);
      acted[cell] = [...seen].join('+');
    }
    live.close();

    // The judge over the same ledger: every cell has all it needs for a signature.
    const facts = new Map<number, PrFacts>(cellsIn.map((id, i) => [100 + i, { pr: 100 + i, merged: true, landedHead: HEAD, files: ['src/a.ts'], securityFindings: [],
      receipt: { head: HEAD, dir: `/sim/PREGATE-GREEN/${i}`, focusedFiles: 1, focused: { pass: 5, fail: 0 }, focusedExit: 0, grade: 'L2' },
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } } as unknown as PrFacts]));
    const cells: CellIn[] = cellsIn.map((id, i) => ({ id, title: id, status: 'yellow', owner: 'OP', evidence: `#${100 + i}`, doneCriterion: 'the result is confirmed', updatedAt: now.toISOString(), updatedBy: 'OP' }));
    const signs = planTick({ now, version: '0.4.25', cells, prFacts: facts, holds: holds as Hold[], blocks: [], hands: [] }, emptyState()).actions.flatMap(a => (a.kind === 'sign' ? [a.cell] : []));

    ctx.recorder.event('hold.stops', { acted, signs, err });
    const bad = (why: string) => ({ ok: false as const, diff: `${why}: ${JSON.stringify({ acted, signs, err, wild: wild?.stops, before, after })}` });
    const want = { FREE: 'acted', MARKED: 'acted', 'MARKED-LATER': 'acted', UNMARKED: 'held', MONEY: 'held', SECURITY: 'held', PERSON: 'held', KEY: 'held', 'UNLOCK-SECURITY': 'held' };
    if (JSON.stringify(acted) !== JSON.stringify(want)) return bad('what the assigner may do');
    if (signs.join() !== 'FREE') return bad('what the judge may sign');
    if (wild?.stops || err.length !== 1 || !err[0]!.includes('stops more than a signature')) return bad('which holds take the mark');
    if (before.stops || after.stops !== 'signature' || after.expiresAt !== before.expiresAt || after.cells.join() !== before.cells.join()) return bad('the mark changed more than what the hold stops');
    return { ok: true };
  },
}];
