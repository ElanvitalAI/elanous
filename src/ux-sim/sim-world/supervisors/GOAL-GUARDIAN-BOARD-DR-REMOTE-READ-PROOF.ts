import assert from 'node:assert/strict';
import { join } from 'node:path';
import { loadDrLadderPolicy } from '../../../hq/dr-ladder.js';
import { liveBoardInput, loadBoardPolicy, writeBoardSeen } from '../../../kit/res-organs/situation-board-live.js';
import { situationBoard } from '../../../kit/res-organs/situation-board.js';
import type { DrReaders } from '../../../kit/res-organs/situation-board-dr.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-BOARD-DR-REMOTE-READ-PROOF',
  title: 'Guardian measures remote disaster recovery evidence',
  async run(ctx) {
    try {
      const now = Date.parse('2026-12-19T00:00:00Z');
      const root = join(ctx.universeRoot, 'board');
      const target = loadDrLadderPolicy().promotion.cloudTarget;
      const success = (stdout: string) => ({ status: 0, stdout, stderr: '' });
      const readers: DrReaders = {
        gcloud: args => success(`421 2026-12-17T18:00:00Z ${args[3]}\n`),
        ledger: () => [17, 18, 19].map(day => JSON.stringify({ at: `2026-12-${day} 09:00:00 KST`, broken: ['backup'], unmeasured: [] })).join('\n'),
        tailscale: () => success(JSON.stringify({ Peer: { one: { HostName: target }, two: { HostName: target + '-1' } } })),
      };
      const policy = loadBoardPolicy();
      const board = (at: number, io: DrReaders) => situationBoard(liveBoardInput({ stateRoot: root, resRoot: null, seatState: root, installed: null, nowMs: at, policy, hosts: null, readers: io }), policy);
      const first = board(now, readers);
      const text = first.lines.join('\n');
      assert.match(text, /Backup RPO RED 1800m old/);
      assert.match(text, /Arbiter liveness RED 0m old · BROKEN backup 3d/);
      assert.match(text, /Standby name RED 0m old · 2 claims/);
      assert.ok(first.due.some(row => row.id === 'backup-rpo'));
      assert.ok(first.due.some(row => row.id === 'liveness'));
      writeBoardSeen(root, first.seen, new Date(now).toISOString());
      assert.equal(board(now + 3600000, readers).due.find(row => row.id === 'tailnet-name')?.ageMin, 60);
      const unavailable = board(now, { ...readers, gcloud: () => ({ status: null, stdout: '', stderr: 'timeout' }), ledger: () => { throw new Error('timeout'); } });
      const unavailableText = unavailable.lines.join('\n');
      assert.match(unavailableText, /Backup RPO unmeasured \(gcloud timeout\)/);
      assert.match(unavailableText, /Arbiter liveness unmeasured \(timeout\)/);
      assert.match(unavailableText, /Standby name RED/);
      const unnamed = board(now, { ...readers, tailscale: () => success(JSON.stringify({ Peer: { one: {} } })) });
      assert.match(unnamed.lines.join('\n'), /Standby name unmeasured \(missing peer name\)/);
      ctx.recorder.event('remote-evidence-measured', { backup: 'red', liveness: 'red', contention: 'red' });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'remote board evidence', diff: String(error) }; }
  },
}];
