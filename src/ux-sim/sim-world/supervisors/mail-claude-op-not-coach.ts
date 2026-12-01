// SIM-WORLD supervisors · MAIL-CLAUDE-OP-NOT-COACH (0.4.3 P0 · TC)
// Verifies CLAUDE-OP -> OP coord/assign/decision work mail without --crown-directive lands verbatim in OP's mailbox,
// while kind=coach diverts to coach-note with sender receipt "coach-note 로 전달됨".
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { gatePost, storeGateDeps } from '../../../msg/post-gate.js';
import { pendingDiverted } from '../../../msg/diverted-mail.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneMailClaudeOpNotCoach(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const root = join(ctx.universeRoot, `mail-claude-op-s${seed}`);
  mkdirSync(root, { recursive: true });
  const store = new MsgStore(join(root, 'messages.db'));
  const diverted = join(root, 'diverted');
  const deps = { ...storeGateDeps(store, diverted), now: () => new Date(Date.parse('2026-12-01T07:00:00Z') + seed * 60_000) };

  try {
    const coordBody = `[seed-${seed}] 배정 요청 · 표 경로 /evidence/triage-${seed}.md 확인 후 배정`;
    const coordGate = gatePost({
      envelope: { from: 'CLAUDE-OP', to: 'OP', kind: 'coord', body: coordBody },
      entrance: 'cli',
    }, deps);
    if (coordGate.action !== 'post') {
      return fail('coord-demoted', `seed ${seed}: expected post, got ${coordGate.action}`);
    }
    coordGate.laneCommit?.();
    store.post(coordGate.envelope);

    const assignBody = `[seed-${seed}] 판정 요청 · PR #4100${seed} 리뷰 확인`;
    const assignGate = gatePost({
      envelope: { from: 'CLAUDE-OP', to: 'OP', kind: 'assign', body: assignBody },
      entrance: 'cli',
    }, deps);
    if (assignGate.action !== 'post') {
      return fail('assign-demoted', `seed ${seed}: expected post, got ${assignGate.action}`);
    }
    assignGate.laneCommit?.();
    store.post(assignGate.envelope);

    const coachBody = `[seed-${seed}] 코치 노트: 다음 틱에는 요약을 더 짧게`;
    const coachGate = gatePost({
      envelope: { from: 'CLAUDE-OP', to: 'OP', kind: 'coach', body: coachBody },
      entrance: 'cli',
    }, deps);
    if (coachGate.action !== 'divert' || coachGate.ledger !== 'coach-note') {
      return fail('coach-not-diverted', `seed ${seed}: expected coach-note divert, got ${coachGate.action}`);
    }
    if (!coachGate.line.includes('coach-note 로 전달됨')) {
      return fail('coach-missing-receipt', `seed ${seed}: line=${coachGate.line}`);
    }

    const inbox = store.list('OP');
    if (inbox.length !== 2 || inbox[0]!.body !== coordBody || inbox[1]!.body !== assignBody) {
      return fail('inbox-mismatch', `seed ${seed}: inbox=${JSON.stringify(inbox.map((m) => m.body))}`);
    }
    const notes = pendingDiverted('coach-note', 'OP', diverted);
    if (notes.length !== 1 || notes[0]!.body !== coachBody) {
      return fail('coach-note-mismatch', `seed ${seed}: notes=${JSON.stringify(notes.map((n) => n.body))}`);
    }

    ctx.recorder.event('sup:mail-claude-op-not-coach', {
      seed,
      mailboxCount: inbox.length,
      coachNoteCount: notes.length,
    });
    return { ok: true };
  } finally {
    store.close();
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'MAIL-CLAUDE-OP-NOT-COACH',
    title: 'MAIL-CLAUDE-OP-NOT-COACH: CLAUDE-OP coord/assign mail stays verbatim in OP mailbox; only coach diverts with receipt',
    run: sceneMailClaudeOpNotCoach,
  },
];
