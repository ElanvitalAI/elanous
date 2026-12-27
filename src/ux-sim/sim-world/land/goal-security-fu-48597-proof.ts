// GOAL-SECURITY-FU-48597-PROOF — Verify authz boundaries on #48597 stage-lead alias resolution
// Security-4 follow-up for PR #48597 (score 1 >= 0.6, class auth, src/org/org-map.ts + stage-lead alias resolution).
// Drives the real code paths (organId, loadOrgMap, mergeOrg, validateOrg, isConversationalSeat, mayRunLandOps,
// maySetVeto, liveSubRxTick, selfBreachTick, canonicalMessageAddress, deriveMessageFromKind) against synthetic
// state in ctx.universeRoot and checks independent literal expectations.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendRx, loadElanLedgerPolicy, readRx, rxRow } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { liveSubRxTick } from '../../../kit/elan-organ/rx-levers-live.js';
import { selfBreachTick } from '../../../kit/elan-organ/self-breach-act.js';
import { proofAsks } from '../../../land-graph/train/proof-only.js';
import { organId } from '../../../loop-agent/organ-id.js';
import { canonicalMessageAddress, deriveMessageFromKind } from '../../../msg/msg-address.js';
import { mayRunLandOps, maySetVeto } from '../../../org/land-authority.js';
import { DEFAULT_ORG, isConversationalSeat, loadOrgMap, mergeOrg, validateOrg } from '../../../org/org-map.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type CheckRow = { readonly id: string; readonly ok: boolean; readonly got: string; readonly want: string };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SECURITY-FU-48597-PROOF',
    title: 'Verify authz boundaries on #48597 stage-lead alias resolution',
    async run(ctx) {
      const checks: CheckRow[] = [];
      const check = (id: string, got: string, want: string) => {
        const ok = got === want;
        checks.push({ id, ok, got, want });
        ctx.recorder.event('security-fu-48597.check', { id, ok, got, want });
      };

      const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
      const fedDir = join(root, 'workspace');
      const elanousDir = join(fedDir, '.elanous');
      const stateRoot = join(root, 'state');
      mkdirSync(elanousDir, { recursive: true });
      mkdirSync(stateRoot, { recursive: true });

      // U1 + C1: Replay the scored src/org/org-map.ts path with a synthetic .elanous/federation.yaml
      writeFileSync(
        join(elanousDir, 'federation.yaml'),
        [
          'version: 1',
          'org:',
          '  seats:',
          '    LAND-LEAD:',
          '      role: steward',
          '  duties:',
          '    landing: LAND-LEAD',
          '',
        ].join('\n'),
      );
      const loaded = loadOrgMap({ cwd: fedDir, home: root });
      check('U1.loadOrgMap.declared', String(loaded.declared), 'true');
      check('U1.loadOrgMap.errors', String(loaded.errors.length), '0');
      check('U1.loadOrgMap.landingDutyCanonical', loaded.org.duties.landing ?? '', 'TRAIN-MANAGER');
      check('C1.isConversationalSeat.alias', String(isConversationalSeat(loaded.org, 'LAND-LEAD')), 'false');

      // C1: Privilege escalation & prototype-key checks on organId / mergeOrg / validateOrg
      check('C1.organId.nonAliasProxy', organId('CLAUDE-OP'), 'CLAUDE-OP');
      check('C1.organId.nonAliasUnknown', organId('UNKNOWN-SEAT'), 'UNKNOWN-SEAT');
      check('C1.organId.protoKey', organId('__proto__'), '__PROTO__');

      const vetoEscalation = mergeOrg({ duties: { veto: 'LAND-LEAD' } }, DEFAULT_ORG);
      const vetoErrors = validateOrg(vetoEscalation.org);
      check('C1.validateOrg.stewardCannotHoldVeto', String(vetoErrors.some(e => e.includes('duty veto'))), 'true');

      // C1: land-authority remains fail-closed for uncanonicalized alias strings, canonical owner works
      check('C1.mayRunLandOps.canonical', String(mayRunLandOps('TRAIN-MANAGER', { cwd: fedDir, home: root })), 'true');
      check('C1.mayRunLandOps.aliasFailClosed', String(mayRunLandOps('LAND-LEAD', { cwd: fedDir, home: root })), 'false');
      check('C1.maySetVeto.aliasFailClosed', String(maySetVeto('LAND-LEAD', { cwd: fedDir, home: root })), 'false');
      check('C1.maySetVeto.judiciary', String(maySetVeto('JUD', { cwd: fedDir, home: root })), 'true');

      // C1: Aliased worker cannot execute canonical lead's TC prescription; unauthorized actor cannot pull self-breach lever
      const now = new Date('2026-12-21T10:00:00Z');
      const rxFile = prescriptionsPath(stateRoot, 'tc');
      const rxId = `tc:stage-jam:judge:sec4-sim-${ctx.seed}@2026-12-21T09:50:00.000Z`;
      appendRx(rxFile, [
        rxRow(
          {
            id: rxId,
            actor: 'REVIEW-LOOP',
            elan: 'TC',
            kpi: 'judge_queue_median_wait',
            symptom: 'jam',
            door: 'judge',
            due: '2026-12-21T11:00:00.000Z',
            verify: 'judge_queue_median_wait measured',
            succession: ['COS', 'OP'],
          },
          now,
          loadElanLedgerPolicy(),
        ),
      ]);
      const aliasRx = liveSubRxTick(stateRoot, 'JUDGE-LEAD', now);
      check('C1.liveSubRxTick.aliasRefused', String(aliasRx.result), 'null');
      check('C1.liveSubRxTick.rxStillOpen', readRx(rxFile)[0]?.status ?? '', 'open');

      const unknownBreach = selfBreachTick({
        stateRoot,
        actor: 'UNKNOWN-LEAD',
        now,
        flow: { kpi: 'train_throughput', dir: 'at_least', value: 0, target: 1 },
        levers: { 'land-order-pin': { pull: () => ({ ok: true, why: 'sim' }) } },
      });
      check('C1.selfBreachTick.unknownRefused', String(unknownBreach.pulled.length), '0');

      // E1: Behaviour outside the scored security-4 paths keeps its current results
      check('E1.canonicalMessageAddress.loopGateDesk', canonicalMessageAddress('loop:gate-desk'), 'GATE-DESK');
      let unknownLoopThrew = false;
      try {
        canonicalMessageAddress('loop:unknown-lead');
      } catch {
        unknownLoopThrew = true;
      }
      check('E1.canonicalMessageAddress.unknownThrows', String(unknownLoopThrew), 'true');
      check('E1.deriveMessageFromKind.aliasNotAgent', String(deriveMessageFromKind('LAND-LEAD')), 'null');

      // The landing train reads the PR body separately from this commit; prove both outcomes with its real predicate.
      const proofFacts = {
        body: '', names: ['SECURITY-FU-48597'],
        cells: [{ id: 'SECURITY-FU-48597', kind: 'code', owner: 'TC' }],
        exemptKinds: [], exemptIds: /^MAIN-RED-/,
      };
      check('landing.proofOnly.refusedWithoutBody', proofAsks(proofFacts)?.cell ?? '', 'SECURITY-FU-48597');
      check('landing.proofOnly.acceptsTestsOnlyBody', String(proofAsks({
        ...proofFacts,
        body: 'Changes: tests only — verifies existing stage-lead alias authorization boundaries; this follow-up established no product defect.',
      })), 'null');

      ctx.recorder.event('simkit.metric', {
        tasks: checks.length,
        completed: checks.filter(c => c.ok).length,
        hints: 0,
        calls: checks.length,
        costUsd: 0,
        timeMs: 1,
      });

      const failed = checks.filter(c => !c.ok);
      if (failed.length) {
        const diff = failed.map(f => `${f.id}: got ${JSON.stringify(f.got)} want ${JSON.stringify(f.want)}`).join('; ');
        return simWorldFailure(diff, `${failed.length} authz check(s) failed`);
      }
      return {
        ok: true,
        summary: `SECURITY-FU-48597 authz review verified (${checks.length}/${checks.length} checks green)`,
      };
    },
  },
];
