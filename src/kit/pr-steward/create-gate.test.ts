import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { liveCreateGatePolicy, parseCreateGatePolicy, planPrCreateGate, prStewardPolicyPath, type CreateGatePolicy } from './create-gate.js';

const policy: CreateGatePolicy = { enabled: true, requireCell: true, acceptGoalFingerprint: false, routeSameCell: true, stackCells: ['ACP-PARITY'], exemptTitlePatterns: [/^version: /u, /^[Rr]evert[: ]/u], ledger: 'pr-steward/create-gate.jsonl' };
const noEnv = {} as NodeJS.ProcessEnv; // Next's ProcessEnv (PWA env pass) requires NODE_ENV — the gate reads only its own keys
const agent = { runtime: 'harness', run: 'run-1', seat: 'HAND-01' };
const create = (title: string, head = 'fleet/implement-x', body = 'b') => ['pr', 'create', '--draft', '--head', head, '--title', title, '--body', body];

describe('PR-STEWARD create gate', () => {
  test('the live policy parses', () => {
    expect(parseCreateGatePolicy(readFileSync(prStewardPolicyPath(), 'utf8')).enabled).toBe(true);
    expect(liveCreateGatePolicy()).not.toBeNull();
    expect(liveCreateGatePolicy('/nonexistent/pr-steward.yaml')).toBeNull();
    expect(() => parseCreateGatePolicy('create_gate: { enabled: true }')).toThrow();
  });
  test('no cell id → refused', () => {
    const d = planPrCreateGate({ args: create('fix things'), openPrs: [], author: agent, policy, env: noEnv });
    expect(d.kind).toBe('refuse');
  });
  test('cell in title, no open PR of it → pass', () => {
    expect(planPrCreateGate({ args: create('fix (CELL-ALPHA-ONE)'), openPrs: [{ pr: 7, title: 'other (CELL-BETA-TWO)', headRef: 'b' }], author: agent, policy, env: noEnv }).kind).toBe('pass');
  });
  test('an open PR of the same cell on another branch → routed to it (newest first)', () => {
    const d = planPrCreateGate({ args: create('again (CELL-ALPHA-ONE)'), author: agent, policy, env: noEnv,
      openPrs: [{ pr: 7, title: 'x (CELL-ALPHA-ONE)', headRef: 'a' }, { pr: 9, title: 'y', body: '칸: CELL-ALPHA-ONE', headRef: 'c' }] });
    expect(d).toMatchObject({ kind: 'route', pr: 9, cell: 'CELL-ALPHA-ONE', others: [7] });
  });
  test('the same branch is not a route (gh answers «already exists»)', () => {
    expect(planPrCreateGate({ args: create('a (CELL-ALPHA-ONE)', 'a'), openPrs: [{ pr: 7, title: 'x (CELL-ALPHA-ONE)', headRef: 'a' }], author: agent, policy, env: noEnv }).kind).toBe('pass');
  });
  test('no --head: the current branch decides (same branch passes · another branch routes)', () => {
    const args = ['pr', 'create', '--title', 'again (CELL-ALPHA-ONE)', '--body', 'b'];
    const open = [{ pr: 7, title: 'x (CELL-ALPHA-ONE)', headRef: 'a' }];
    expect(planPrCreateGate({ args, openPrs: open, author: agent, policy, env: noEnv, currentBranch: 'a' }).kind).toBe('pass');
    expect(planPrCreateGate({ args, openPrs: open, author: agent, policy, env: noEnv, currentBranch: 'b' })).toMatchObject({ kind: 'route', pr: 7 });
  });
  test('the live policy keeps the umbrella cell stackable', () => {
    const live = liveCreateGatePolicy()!;
    expect(planPrCreateGate({ args: create('y (ACP-PARITY)'), openPrs: [{ pr: 7, title: 'x (ACP-PARITY)', headRef: 'a' }], author: agent, policy: live, env: noEnv }).kind).toBe('pass');
    expect(planPrCreateGate({ args: create('y (CELL-ALPHA-ONE)'), openPrs: [{ pr: 7, title: 'x (CELL-ALPHA-ONE)', headRef: 'a' }], author: agent, policy: live, env: noEnv }).kind).toBe('route');
  });
  test('stack cells, a person, the switches pass · an unreadable policy refuses an agent', () => {
    const open = [{ pr: 7, title: 'x (ACP-PARITY)', headRef: 'a' }];
    expect(planPrCreateGate({ args: create('y (ACP-PARITY)'), openPrs: open, author: agent, policy, env: noEnv }).kind).toBe('pass');
    expect(planPrCreateGate({ args: create('no cell'), openPrs: [], author: { runtime: null, run: null }, policy, env: noEnv }).kind).toBe('pass');
    expect(planPrCreateGate({ args: create('no cell'), openPrs: [], author: agent, policy, env: { ELANOUS_PR_CREATE_GATE: 'off' } as Record<string, string> as NodeJS.ProcessEnv }).kind).toBe('pass');
    expect(planPrCreateGate({ args: create('y (CELL-ALPHA-ONE)'), openPrs: [], author: agent, policy: null, env: noEnv }).kind).toBe('refuse'); // unreadable → fail closed
    expect(planPrCreateGate({ args: create('no cell'), openPrs: [], author: { runtime: null, run: null }, policy: null, env: noEnv }).kind).toBe('pass'); // a person still passes
    expect(planPrCreateGate({ args: create('no cell'), openPrs: [], author: agent, policy: { ...policy, enabled: false }, env: noEnv }).kind).toBe('pass');
    expect(planPrCreateGate({ args: create('version: 0.4.21-dev.0'), openPrs: [], author: agent, policy, env: noEnv }).kind).toBe('pass');
    expect(planPrCreateGate({ args: create('revert: #1 (post-rail regression: x)'), openPrs: [], author: agent, policy, env: noEnv }).kind).toBe('pass');
    expect(planPrCreateGate({ args: ['pr', 'list'], openPrs: [], author: agent, policy, env: noEnv }).kind).toBe('pass');
  });
});
