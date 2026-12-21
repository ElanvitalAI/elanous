// Synthetic I/O for the listed judge-butler.tick runner.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../loop-agent/v3/kind-runners.js';
import { fileMemory } from '../../judge-butler/memory.js';
import type { PrFacts } from '../../judge-butler/done-when.js';
import { evidencePrRefs } from '../../release-loop/green-triage.js';
import { loadJudgeStandards } from '../../kit/judge-standards/index.js';
import type { ButlerPorts, ButlerView, TickReport } from '../../judge-butler/body.js';
import type { SceneTick } from './scene.js';
import type { ElanSimEvent } from './run.js';

type Effect = Omit<ElanSimEvent, 'tick'>;
interface BehaviorRow {
  id: string;
  when: { effect: string };
  expect: { kind: 'acted' | 'mail'; to?: string };
}

export const JUDGE_BUTLER_KIND = 'judge-butler.tick';

export function bindJudgeButler(compiled: NonNullable<ReturnType<JudgeButlerTickIo['compiled']>>, cards: string, stateRoot: string) {
  const table = parse(readFileSync(join(cards, compiled.id, 'behavior.yaml'), 'utf8')) as { apiVersion?: string; agent?: string; rows?: BehaviorRow[] } | null;
  if (table?.apiVersion !== 'elanous.dev/elan-behavior/v1' || table.agent !== compiled.id || !Array.isArray(table.rows) || !table.rows.length) {
    throw new Error('behavior.yaml: expected elan-behavior@1 with this agent and at least one row');
  }
  const ids = new Set<string>();
  const byEffect = new Map<string, BehaviorRow>();
  for (const row of table.rows) {
    if (!/^[a-z][a-z0-9-]*$/u.test(row?.id ?? '') || ids.has(row.id)
      || !/^[a-z][a-z0-9-]*$/u.test(row.when?.effect ?? '') || byEffect.has(row.when.effect)
      || !['acted', 'mail'].includes(row.expect?.kind)
      || (row.expect.to !== undefined && !/^[A-Z][A-Z0-9_-]*$/u.test(row.expect.to))) {
      throw new Error(`behavior.yaml: invalid or duplicate row ${row?.id ?? '?'}`);
    }
    ids.add(row.id);
    byEffect.set(row.when.effect, row);
  }
  const memory = fileMemory(stateRoot);
  let mailId = 0;
  return {
    ids,
    async tick(tick: SceneTick, now: Date) {
      const input = JSON.parse(tick.context['judge-view'] ?? '{}') as Partial<Pick<ButlerView, 'version' | 'cells' | 'holds' | 'blocks' | 'hands'>> & { prFacts?: PrFacts[] };
      const cells = new Map((input.cells ?? []).map(cell => [cell.id, cell]));
      const facts = new Map((input.prFacts ?? []).map(fact => [fact.pr, fact]));
      const events: Effect[] = [];
      const unknown: string[] = [];
      const requested = new Set<string>();
      let brainCalls = 0;
      const emit = (effect: string, event: Effect) => {
        const row = byEffect.get(effect);
        if (!row) unknown.push(`${effect}: ${event.detail}`);
        else if (row.expect.kind !== event.kind || (row.expect.to !== undefined && row.expect.to !== event.to)) {
          unknown.push(`${row.id}: expected ${row.expect.kind} ${row.expect.to ?? ''}, saw ${event.kind} ${event.to ?? ''}`);
        }
        events.push({ ...event, row: row?.id ?? effect });
      };
      const ports: ButlerPorts = {
        memory,
        merged: new Set([...facts.values()].filter(fact => fact.merged).map(fact => fact.pr)),
        clockMs: () => now.getTime(),
        readCell: id => cells.get(id) ?? null,
        freshFacts: cell => new Map(evidencePrRefs(cell.evidence ?? '').flatMap(pr => {
          const fact = facts.get(pr);
          return fact ? [[pr, fact] as const] : [];
        })),
        sign(id, evidence, expected, attribution) {
          const cell = cells.get(id);
          if (!cell || cell.status !== expected.status || (cell.evidence ?? '') !== expected.evidence) throw new Error(`snapshot moved: ${id}`);
          cells.set(id, { ...cell, status: 'green', evidence, updatedBy: attribution.decidedBy });
          emit('sign-green', { kind: 'acted', detail: id });
        },
        async decomposeCriterion(_id, text) {
          return { trusted: true, requirements: [{ id: 'criterion', text, classification: 'must' }] };
        },
        async judgeCriterion() {
          const index = brainCalls++;
          const answer = tick.brain?.[index];
          if (!answer) throw new Error('missing stub criterion judgment');
          return JSON.parse(answer);
        },
        desk: {
          collect: () => [],
          submit(kind, params) {
            if (kind === 'pregate-light' && params.cell) requested.add(params.cell);
            emit(kind, { kind: 'acted', detail: params.cell ?? kind });
            return { key: `${kind}:${params.cell}`, status: 'queued', reused: false, requeued: false, attempt: 1 };
          },
        },
        post(key, to, body) {
          // Status digests are observable but are not requests or changes to the board.
          if (key.startsWith('butler-digest:')) return null;
          const effect = key.split(':')[0]!;
          if (effect === 'hold-owner-mail' && !compiled.actions.some(a =>
            a.id === effect && a.channel === 'mail' && a.target === 'l0')) {
            unknown.push(`${effect}: missing declared L0 mail action`);
            return null;
          }
          emit(effect, { kind: 'mail', to, detail: body });
          return ++mailId;
        },
        expireHolds: () => [],
        liftPolicyHold(id) { emit('hold-lift', { kind: 'acted', detail: id }); },
        answerHand: () => { throw new Error('unexpected hand resolution'); },
        escalateHand: () => { throw new Error('unexpected hand escalation'); },
      };
      const io: JudgeButlerTickIo = {
        nowMs: () => now.getTime(),
        processStartMs: () => now.getTime(),
        early: () => ({ ...compiled.policies }),
        compiled: () => compiled,
        lock: () => ({ held: false, release() {} }),
        liveContext: () => ({
          view: { now, version: input.version ?? null, cells: [...cells.values()], holds: input.holds ?? [], blocks: input.blocks ?? [], hands: input.hands ?? [], prFacts: facts },
          ports, stateRoot, close() {},
          // No live inbox or store in the synthetic universe.
          inbox: null!, store: null!,
        }),
        cards: () => undefined!,
        voiceLlm: () => null,
        phaseBegin: () => null,
        recovery: () => null,
        smart: async () => null,
        inboxPass: async () => null,
        beat() {},
        liveWaitCells: async () => null,
        journalRollup: async () => {},
        l0: () => loadJudgeStandards().l0,
      };
      const result = await judgeButlerTickWith(io)({ stateRoot });
      const report = result.summary as TickReport & { kpi: { greensLastHour: number } };
      for (const refusal of [...report.notSigned, ...report.signRefused]) {
        events.push({ kind: 'refused', detail: `${refusal.cell}: ${refusal.why}` });
        if (!requested.has(refusal.cell)) unknown.push(`${refusal.cell}: ${refusal.why}`);
      }
      return { summary: result.text, value: report.kpi.greensLastHour, events, unknown, brainCalls };
    },
  };
}
