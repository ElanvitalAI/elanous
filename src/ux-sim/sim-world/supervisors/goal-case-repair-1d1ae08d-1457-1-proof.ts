import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import type { ChecklistAddInput } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-1D1AE08D-1457-1-PROOF',
  title: 'Main RED carries measured checks into repair',
  async run(ctx) {
    const root = ctx.universeRoot, now = Date.UTC(2026, 11, 21, 5), head = 'a'.repeat(40);
    const path = join(root, 'land-rail/main-status.json');
    const repairs: ChecklistAddInput[] = [];
    const io = {
      snapshot: { at: now, count: 1 }, decisions: [], hosts: () => ['left', 'right'],
      git: (args: readonly string[]) => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '25' }),
      surgery: { wake: () => true as const, value: () => true as const, repair: (cell: ChecklistAddInput) => { repairs.push(cell); return cell.id; } },
      door: () => ({ rc: 0, out: '' }),
    };
    writeJsonAtomic(path, { checkedAt: new Date(now).toISOString(), head, status: 'red', redSince: new Date(now - 60000).toISOString(), failingChecks: ['unit: lantern', 'ratchet: harbor'], ratchetNames: ['harbor-boundary'] });
    catchTick(root, now, io);
    const statePath = join(root, 'loop-agents/fed-auditor/catch/heal.json');
    const episode = Object.values(readJson<any>(statePath).episodes).find((e: any) => e.line === 'Main RED') as any;
    const body = repairs.find(cell => cell.id.startsWith('HEAL-FIX-MAIN-RED-'))?.body ?? '';
    ctx.recorder.event('main-red.evidence', { episode, body });
    for (const [name, text] of [['episode', episode?.evidence ?? ''], ['repair', body]] as const) {
      for (const value of ['land-rail/main-status.json', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'unit: lantern', 'ratchet: harbor', 'harbor-boundary']) {
        if (!text.includes(value)) return simWorldFailure(`${name} missing ${value}`, 'Main RED evidence incomplete');
      }
    }
    if (episode.ref !== 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') return simWorldFailure('Main RED ref changed', 'Main RED ref changed');
    writeJsonAtomic(path, { checkedAt: new Date(now + 30 * 60000).toISOString(), head, status: 'green', failingChecks: [] });
    io.snapshot.at = now + 30 * 60000;
    catchTick(root, io.snapshot.at, io);
    const after = Object.values(readJson<any>(statePath).episodes).find((e: any) => e.line === 'Main RED') as any;
    if (after?.status !== 'closed') return simWorldFailure('Main RED did not close', 'Main RED did not close');
    return { ok: true };
  },
}];
