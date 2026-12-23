import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildLiveTick, runCeoTick, verifyTick } from '../../../kit/op-mandate/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const nowMs = Date.parse('2026-12-18T06:00:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-47944-1',
  title: 'Budget-exhausted detach or door returning rc: null is preserved as failure in runCeoTick and verifyTick',
  async run(ctx) {
    // Case 1: elans-down revival path (verifyRevivals -> detach returns { rc: null })
    {
      const root = mkdtempSync(join(ctx.universeRoot, 'revive-'));
      mkdirSync(join(root, 'loop-agents'), { recursive: true });
      let elapsed = 0;
      const started: string[] = [];
      const live = await buildLiveTick({
        root, hqRoot: root, nowMs, clock: () => elapsed, loadPerCpu: () => 0.1, readbackMs: 3_000,
        spawn() { return { status: null, stdout: '', stderr: '' }; },
        ps() { return null; },
        start() {
          started.push('revive');
          return { pid: 42, exited: Promise.resolve(0), unref() {}, tail: () => '' };
        },
      });
      elapsed = 148_001; // < 2s min_call_sec remaining of 150s budget
      const row = await runCeoTick({ ...live, root, nowMs, version: '0.4.19' });
      const rows = readFileSync(join(root, 'elan/organs/op/ceo-ticks.jsonl'), 'utf8').trim().split('\n');
      const persisted = JSON.parse(rows.at(-1)!) as { rc?: number | null; heal?: { symptom?: string } | null };
      const judge = verifyTick(root, live.mandate, nowMs + elapsed, 15);
      ctx.recorder.event('corefix-47944-1.revive', { started, rowRc: (row as { rc?: number | null }).rc, persistedRc: persisted.rc, judge });
      if (started.length !== 0) return simWorldFailure(`revive should not start when budget spent, started=${JSON.stringify(started)}`);
      if (persisted.rc !== null) return simWorldFailure(`expected persisted rc=null for unstarted revival, got ${String(persisted.rc)}`);
      if (judge.outcome !== 'fail') return simWorldFailure(`expected verifyTick outcome=fail for rc=null revival, got ${JSON.stringify(judge)}`);
    }

    // Case 2: non-revive door path (sendHeal -> door returns { rc: null })
    {
      const root = mkdtempSync(join(ctx.universeRoot, 'door-'));
      mkdirSync(join(root, 'loop-agents'), { recursive: true });
      let elapsed = 0;
      const live = await buildLiveTick({
        root, hqRoot: root, nowMs, clock: () => elapsed, loadPerCpu: () => 0.1, readbackMs: 3_000,
        spawn() { return { status: null, stdout: '', stderr: '' }; },
        ps() { return null; },
        start() { return { pid: 42, exited: Promise.resolve(0), unref() {}, tail: () => '' }; },
      });
      elapsed = 148_001;
      // Inject a non-elans-down heal by providing fresh fedKpi=0 via ports while loop-agents is fresh,
      // or use mandate with empty roll_call so fed-kpi-zero / worktree triggers door with rc=null.
      const m = { ...live.mandate, revival: { ...live.mandate.revival, roll_call: [] } };
      const ports = { ...live.ports, fedKpi: () => ({ landedPerHour: 0, aux: { greens: 0 } }) };
      const row = await runCeoTick({ ...live, mandate: m, ports, root, nowMs, version: '0.4.19' });
      const rows = readFileSync(join(root, 'elan/organs/op/ceo-ticks.jsonl'), 'utf8').trim().split('\n');
      const persisted = JSON.parse(rows.at(-1)!) as { rc?: number | null; heal?: { symptom?: string } | null };
      const judge = verifyTick(root, m, nowMs + elapsed, 15);
      ctx.recorder.event('corefix-47944-1.door', { rowRc: (row as { rc?: number | null }).rc, persistedRc: persisted.rc, heal: persisted.heal?.symptom, judge });
      if (!persisted.heal) return simWorldFailure('expected a non-null heal in door case');
      if (persisted.rc !== null) return simWorldFailure(`expected persisted rc=null for unstarted door, got ${String(persisted.rc)}`);
      if (judge.outcome !== 'fail') return simWorldFailure(`expected verifyTick outcome=fail for rc=null door, got ${JSON.stringify(judge)}`);
    }

    return { ok: true };
  },
}];
