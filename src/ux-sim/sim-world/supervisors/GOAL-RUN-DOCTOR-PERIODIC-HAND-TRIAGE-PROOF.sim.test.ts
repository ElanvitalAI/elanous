import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { reapHands, type ReapDoors } from '../../../kit/stall-elan/hand-reap.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { evaluatePredicate, type ConditionProbes } from '../../../loops/trigger-conditions.js';
import { loadCouncil } from '../../../kit/pipeline-council/node.js';
import { evalSignal, MINUTE as minute } from '../../../kit/pipeline-council/index.js';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live.js';
import type { HandView } from '../../../kit/hand-stall/index.js';

// No process lifecycle changes. setsid, double-fork, sync-busy, reaper, windows and inherited-fd are N/A.
test('federation wake → seven hand incidents → measured recovery and council signals', async () => {
  const root = mkdtempSync(join(tmpdir(), 'triage-')), prev = process.env.ELANOUS_STATE_DIR;
  const repo = join(import.meta.dir, '../../../..'), hub = join(root, 'hub'), cwd = join(root, 'work');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root });
  const start = new Date().setUTCMinutes(0, 0, 0);
  const effects: string[] = [];
  try {
    process.env.ELANOUS_STATE_DIR = root; resetOpsValuesMemo();
    const pred = readTriggerDecl('graphs/triggers/run-doctor-agent.yaml', repo).condition!.predicate;
    const wake = async (m: number) => (await evaluatePredicate(pred, {
      now: () => new Date(start + m * minute), mtimeMs: () => null,
    } as unknown as ConditionProbes, { expand: s => s, sinceIso: '' })).key;
    expect(await wake(9)).toBe(await wake(0));
    expect(await wake(10)).not.toBe(await wake(0));
    const set = async (name: string, value: string) => expect((await setOpsValue({
      key: 'hand-triage.yaml#' + name, value, by: 'OP', why: 'simulation',
    }, { stateRoot: root })).ok).toBe(true);
    await set('period_min', '5'); await set('stuck_hand_reap_minutes', '6');
    expect(await wake(5)).not.toBe(await wake(0));
    git('init', '-q', '--bare', hub); git('init', '-q', cwd);
    git('-C', cwd, 'config', 'user.name', 'Sim'); git('-C', cwd, 'config', 'user.email', 'sim@example.invalid');
    git('-C', cwd, 'commit', '--allow-empty', '-qm', 'base');
    const doors: ReapDoors = {
      hub, paths: () => [cwd], mail: [{ seat: 'HAND-D', at: start, deadline: start, cell: 'D' },
        { seat: 'HAND-R', at: start, request: 1, body: 'rate-limited' }],
      async nudge(v) { effects.push('recover ' + v.seat); },
      release(_, cell) { effects.push('release ' + cell); },
      async close(v) { git('-C', hub, 'rev-parse', 'OP/harvest/' + v.seat + '/' + v.ledger!.heldCells![0]); effects.push('stop ' + v.seat); },
      async spawn() { effects.push('spawn'); },
      post(_, to, body) { effects.push(to + ' ' + body); return 1; },
    };
    const view = (id: string, extra: Partial<HandView> = {}): HandView =>
      ({ seat: 'HAND-' + id, address: id, ledger: { heldCells: [id] }, ...extra });
    const peer = view('W', { block: { cell: 'W', on: 'HAND-X', sinceMs: start } });
    const frozen = view('F', { frozen: true }), late = view('D');
    const policy = parse(readFileSync(join(repo, 'graphs/loop-agents/run-doctor/policies.yaml'), 'utf8'));
    const tick = (m: number, views: HandView[]) => withPolicies(policy, () => reapHands(root, views, start + m * minute, doors));
    const first = await tick(0, [view('S', { screen: 'ssh: No user exists for uid' }), view('R'),
      view('L', { claims: [{ cell: 'low', priority: 'P2' }, { cell: 'high', priority: 'P0' }] }),
      peer, late, frozen, view('P', { platform: 'linux', screen: 'cd: /Users/example: No such file' })]);
    expect(first.kpi.stuck_hands_open).toBe(5);
    expect(effects.slice(0, 4)).toEqual(['release S', 'DSP Reassign S from HAND-S', 'stop HAND-S', 'spawn']);
    expect(effects).toContain('release low'); expect(effects).not.toContain('release high');
    expect(effects.some(e => e.startsWith('GUARDIAN HAND-R Back off'))).toBe(true);
    expect(effects.some(e => e.startsWith('GUARDIAN HAND-P Rebuild'))).toBe(true);
    expect(effects.some(e => e.startsWith('OP '))).toBe(true);
    await tick(1, [late, frozen]); const second = await tick(10, [late, frozen, peer]);
    expect(effects.filter(e => e.startsWith('recover'))).toEqual(['recover HAND-D', 'recover HAND-F']);
    expect(effects).toContain('stop HAND-F'); expect(effects).toContain('stop HAND-D');
    await tick(15, [peer]); expect(effects.some(e => e.startsWith('DSP HAND-W'))).toBe(false);
    await tick(20, [peer]); expect(effects.some(e => e.startsWith('DSP HAND-W'))).toBe(true);
    const rows = readFileSync(join(root, 'loop-agents/run-doctor/hand-triage.jsonl'), 'utf8').trim().split('\n');
    expect(rows).toHaveLength(4);
    expect(JSON.parse(rows[0]!).cycle.map((r: { kind: string }) => r.kind)).toEqual([
      'session-dead', 'rate-limited', 'lease-conflict', 'waiting-peer', 'deadline-missed', 'frozen-pane', 'path-mismatch']);
    expect(second.kpi.stuck_hand_reap_minutes).toBe(10);
    const { policy: council, owners } = loadCouncil();
    for (const id of ['stuck_hands_open', 'stuck_hand_reap_minutes', 'heal_success_ratio']) {
      const signal = council.signals.find(s => s.id === id)!;
      expect(owners[signal.domain]).toBe('RUN-DOCTOR');
      expect(evalSignal(signal, { hand_reap: { ok: true, value: second.kpi } }, start).red).toBe(true);
    }
  } finally {
    if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
    resetOpsValuesMemo(); rmSync(root, { recursive: true, force: true });
  }
});
