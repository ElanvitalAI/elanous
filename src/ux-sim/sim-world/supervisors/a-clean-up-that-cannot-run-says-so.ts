import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadRoomPolicy, roomTick } from '../../../guardian/host-room.js';
import { handDiskRow, loadHandWtAgePolicy, type HandWtAgeReceipt } from '../../../kit/reap/hand-wt-age.js';
import { lsofBin } from '../../../kit/reap/lsof.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

const WHY = 'busy paths unverified (Executable not found in $PATH: "lsof")';
const START = Date.parse('2026-12-21T00:00:00Z');

/** The headquarters' clean-up of 12-21 could not find lsof. Its receipt read «0 folders removed», and nobody was told. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-CLEAN-UP-THAT-CANNOT-RUN-SAYS-SO', title: 'A clean-up finds lsof outside its PATH, and one that cannot run says so to the person',
  run: async ({ universeRoot, recorder }) => {
    const host = 'worker', root = join(universeRoot, 'state'); mkdirSync(root, { recursive: true });
    const receipt = { schema: 'hand-wt-age-receipt/1', at: new Date(START).toISOString(), root: '/hands', apply: true, mode: 'normal', cutoff: '', freeMbBefore: 900, trees: 28, freeMbAfter: 900, freedBytes: 0,
      removed: [], salvaged: [], kept: { 'busy-unverified': 28 }, caches: [], refused: WHY } as unknown as HandWtAgeReceipt;
    const answer = { schema: 'hand-wt-age-answer/1' as const, root: '/hands', freeMbNow: 900_000, last: receipt, running: false, started: true };
    const tick = (minutes: number) => roomTick(root, { policy: { ...loadRoomPolicy(), clean: 0, clean_host: host, test_folders_host: '' }, ledger: join(root, 'world.jsonl'), now: () => new Date(START + minutes * 60_000),
      hosts: [{ host, hq: false, paid: false, paidApproved: false, roles: ['hand'], health: 'healthy', priority: 0, ncpu: null, note: null, source: 'default', state: 'active' }] as never,
      ssh: (async (_host: string, command: string) => ({ status: 0, stderr: '', startMs: 0, endMs: 0,
        stdout: command.includes('gc --worktrees') ? JSON.stringify(answer) : 'FREE 1048576\nTOTAL 104857600\nRAM 16777216\nSWAP 0\nAVAIL 8388608' })) as never });
    await tick(0); await tick(155);
    const mail = openMsgStore(join(root, 'msg/messages.db'));
    let told: string[]; try { told = mail.list('DIRECTOR').map(m => m.body); } finally { mail.close(); }
    const seen = { onPath: lsofBin('/opt/x:/usr/sbin', p => p === '/usr/sbin/lsof'), offPath: lsofBin('/opt/x:/bin', p => p === '/usr/sbin/lsof'), nowhere: lsofBin('/bin', () => false),
      told: told.length, says: told.some(body => body.includes('could not run') && body.includes('lsof')), row: handDiskRow(host, answer, null, loadHandWtAgePolicy(), receipt.at).facts.why };
    recorder.event('clean-up', seen);
    const want = { onPath: 'lsof', offPath: '/usr/sbin/lsof', nowhere: 'lsof', told: 1, says: true, row: `the last clean-up could not run: ${WHY} · free 900000MB` };
    return { ok: JSON.stringify(seen) === JSON.stringify(want), diff: JSON.stringify({ seen, told }) };
  },
}];
