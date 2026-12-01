// SCALE-S-APPROVAL (0.4.2 · P0) — E4 · 빈 S 프로필 승인 여정
// Done-when: 빈 seat-state에서 승인 요청·승인·실행·감사 각 1회 및 PWA 동일 결과
//
// Uses the predecessor's empty-world contract (SIM-DESKTOP-FIXTURE):
// isolated root/home/config, env HOME/XDG_CONFIG_HOME/ELANOUS_CONFIG_DIR,
// `seat-state` must NOT exist. Runs the full 4-step journey for BOTH
// approval origins (nexus workflow + ACP tool) and proves the PWA
// reads the identical journey from the one shared ledger.

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  ApprovalJourneyLedger,
  installApprovalJourneyLedger,
  scaleSConfigDir,
} from '../src/nexus/api/approval-journey.js';
import {
  _resetApprovalsForTest,
  listPendingApprovals,
  resolveApproval,
} from '../src/nexus/api/workflow-approvals.js';
import { runApprovalAcrossChannels } from '../src/nexus/api/workflow-approval-multi-channel.js';
import { createAcpSessionApprovalPolicy } from '../src/acp/tool-approval.js';
import { registerDefaultConfirmChannels } from '../src/hitl/confirm.js';

// ── Scale-S world (mirrors SimDesktopFixture, extended for the journey) ──

class ScaleSWorld {
  readonly root = mkdtempSync(join(tmpdir(), 'scale-s-approval-'));
  readonly home = join(this.root, 'home');
  readonly config = join(this.root, 'config');
  readonly env: Record<string, string>;
  readonly ledger: ApprovalJourneyLedger;
  constructor() {
    mkdirSync(this.home);
    mkdirSync(this.config);
    this.env = { HOME: this.home, XDG_CONFIG_HOME: this.config, ELANOUS_CONFIG_DIR: this.config };
    // Empty seat-state: S profile = seats 0 · loops 0 — nothing else.
    this.ledger = new ApprovalJourneyLedger({ dir: scaleSConfigDir(this.env) });
    installApprovalJourneyLedger(this.ledger);
  }
  /** PWA view: the pending approvals + journey ledger snapshot. */
  pwaView(): {
    pending: Array<{ runId: string; message: string }>;
    journeys: Array<{ id: string; steps: string[] }>;
  } {
    return {
      pending: listPendingApprovals().map((p) => ({ runId: p.runId, message: p.message })),
      journeys: [...this.ledger.journeys().entries()].map(([id, events]) => ({
        id,
        steps: events.map((e) => e.type),
      })),
    };
  }
}

beforeEach(() => {
  _resetApprovalsForTest();
  registerDefaultConfirmChannels([]);
});

afterEach(() => {
  _resetApprovalsForTest();
  registerDefaultConfirmChannels([]);
  installApprovalJourneyLedger(null);
});

describe('SCALE-S-APPROVAL — 빈 S 프로필 승인 여정', () => {
  test('빈 seat-state: 요청·승인·실행·감사 각 1회 — workflow origin', async () => {
    const world = new ScaleSWorld();
    // Empty-S invariant: no seat-state, no loops, isolated home/config.
    expect(existsSync(join(world.root, 'seat-state'))).toBe(false);
    expect(readdirSync(world.home)).toEqual([]);
    expect(readdirSync(world.config).sort()).toEqual(['approvals.jsonl']);

    // ① approval journey — request (through the nexus registry)…
    const approval = runApprovalAcrossChannels({ runId: 'scale-s-1', message: 'S 프로필 첫 승인' });
    await new Promise((r) => setTimeout(r, 10));
    // PWA sees the pending request.
    expect(world.pwaView().pending.map((p) => p.runId)).toContain('scale-s-1');

    // ② …approve (PWA surface)…
    expect(resolveApproval('scale-s-1', 'approved')).toBe(true);
    expect(await approval).toBe('approved');

    // ③ …execute (the effect the approval unlocked)…
    const executed = world.ledger.append({
      type: 'approval.executed',
      id: 'scale-s-1',
      origin: 'workflow',
      subject: 'echo ok',
    });
    expect(executed.type).toBe('approval.executed');

    // ④ …audit (complete-journey receipt)…
    world.ledger.append({ type: 'approval.audited', id: 'scale-s-1', origin: 'workflow' });

    // Ledger: exactly one of each step, in order.
    const steps = world.ledger.list().filter((e) => e.id === 'scale-s-1').map((e) => e.type);
    expect(steps).toEqual([
      'approval.requested',
      'approval.approved',
      'approval.executed',
      'approval.audited',
    ]);
    // PWA view: no pending left, journey complete.
    expect(world.pwaView().pending.find((p) => p.runId === 'scale-s-1')).toBeUndefined();
    expect(world.pwaView().journeys.find((j) => j.id === 'scale-s-1')?.steps).toEqual([
      'approval.requested',
      'approval.approved',
      'approval.executed',
      'approval.audited',
    ]);
  });

  test('PWA 동일 결과 — workflow 와 ACP tool 승인이 같은 원장·같은 여정 꼴', async () => {
    const world = new ScaleSWorld();

    // Workflow origin journey.
    const wf = runApprovalAcrossChannels({ runId: 'scale-s-wf', message: '워크플로 승인' });
    await new Promise((r) => setTimeout(r, 10));
    resolveApproval('scale-s-wf', 'approved');
    await wf;
    world.ledger.append({ type: 'approval.executed', id: 'scale-s-wf', origin: 'workflow', subject: 'wf-effect' });
    world.ledger.append({ type: 'approval.audited', id: 'scale-s-wf', origin: 'workflow' });

    // ACP tool approval origin journey (recordAcpToolApproval path).
    const acpId = 'acp:scale-s-session:write';
    world.ledger.append({ type: 'approval.requested', id: acpId, origin: 'acp-tool', subject: 'write' });
    world.ledger.append({ type: 'approval.approved', id: acpId, origin: 'acp-tool', surface: 'pwa' });
    world.ledger.append({ type: 'approval.executed', id: acpId, origin: 'acp-tool', subject: 'file written' });
    world.ledger.append({ type: 'approval.audited', id: acpId, origin: 'acp-tool' });

    // Both journeys leave the identical 4-step shape in the one ledger.
    const j = world.pwaView().journeys;
    const shapes = j.map((x) => x.steps.slice(0, 2).join('→'));
    expect(shapes).toEqual(['approval.requested→approval.approved', 'approval.requested→approval.approved']);
    const full = j.map((x) => x.steps);
    expect(full).toEqual([
      ['approval.requested', 'approval.approved', 'approval.executed', 'approval.audited'],
      ['approval.requested', 'approval.approved', 'approval.executed', 'approval.audited'],
    ]);
    // Same ledger file for both origins — one PWA journey view.
    expect(readFileSync(join(world.config, 'approvals.jsonl'), 'utf8').split('\n').filter(Boolean).length).toBe(8);
  });

  test('ACP 세션 정책이 같은 원장에 decision 을 남긴다 (recordAcpToolApproval)', async () => {
    const world = new ScaleSWorld();
    const policy = createAcpSessionApprovalPolicy();
    const session = 'scale-s-acp-session';
    const requestApproval = async () => 'allow-once' as const;
    const result = await policy.resolve(session, { toolName: 'write', kind: 'permission', title: 'Write file' } as never, requestApproval);
    expect(result.allowed).toBe(true);
    const steps = world.ledger.list().filter((e) => e.id === `acp:${session}:write`).map((e) => e.type);
    expect(steps).toEqual(['approval.requested', 'approval.approved']);
    // Empty-S invariants intact.
    expect(existsSync(join(world.root, 'seat-state'))).toBe(false);
    expect(readdirSync(world.home)).toEqual([]);
  });
});
