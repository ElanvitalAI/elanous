// ELAN-GAP-REVIEW-LOOP-FF871489C3149F49 — Real-path proof that review-loop exposes `waiver-card`
// in its Elan closed choice table when all reviewers are blocked (#44253/#44264/#44292) across
// both initial dispatch and later breach ticks, stops reporting `missing organ waiver-card`,
// and keeps the missing-organ detector pinned when a choice table lacks the waiver-card row.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { LogStore, StoreSink } from '../../../mss/logging/log-store.js';
import {
  appendJsonl,
  missingOrgansPath,
  readMissingOrgans,
  type ElanContractFile,
  type MissingOrganRow,
} from '../../../kit/elan-resident/contract.js';
import { withElanOrgans, type ElanObservation, type ElanOrganDeps } from '../../../kit/elan-resident/index.js';
import { readReviewLoopState, runKey } from '../../../kit/review-loop/index.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type ActionDef, type AgentBody, type AgentPorts } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const prs = [
  { pr: 44253, head: '44253000' + 'cd'.repeat(16) },
  { pr: 44264, head: '44264000' + 'ef'.repeat(16) },
  { pr: 44292, head: '44292000' + '12'.repeat(16) },
] as const;

const missingReason = '리뷰어가 모두 막힌 PR(#44253·#44264·#44292 등)에 판정국 카드가 나가야 목표를 채우는데, 카드를 낼 대상이 잡히지 않는다';
const t0 = Date.parse('2026-12-09T06:00:00Z');
const minuteMs = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUPERSEDE-44660',
    title: 'review-loop offers waiver-card in its closed choice table when all reviewers are blocked and stops naming missing-organ waiver-card',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const logStore = new LogStore(join(ctx.universeRoot, '.elanous-test', 'logs', 'logs.db'), { instance: 'test:sim' });
      const logSink = new StoreSink(logStore, 'sim', { installExitHandlers: false });
      const unregister = debug.registerSink(logSink);
      try {
        const stateRoot = join(ctx.universeRoot, 'state');
        mkdirSync(stateRoot, { recursive: true });
        const card = loadCard('review-loop');
        const home = agentHome(stateRoot, card.id);
        const memory = fileAgentMemory(stateRoot, card.id, card.supervisor);
        const targetKeys = prs.map((x) => runKey(x.pr, x.head));

        const posts: Array<{ key: string; to: string; body: string; kind: string }> = [];
        const seenMailKeys = new Set<string>();
        const contracts: ElanContractFile[] = [];
        const missingRows: MissingOrganRow[] = [];
        const promptsSeen: Array<{ hasAllTargets: boolean; markedIdle: boolean }> = [];
        let allBlocked = true;
        const started: number[] = [];

        const bodyDeps: ReviewLoopDeps = {
          landRows: () =>
            prs.map((x, idx) => ({
              at: new Date(t0 - (idx + 1) * minuteMs).toISOString(),
              pr: x.pr,
              head: x.head,
              event: 'decision',
              action: 'wait',
              cls: 'review-required',
              why: 'security-4 auth:src/auth/token.ts',
            })),
          landQueueP0: () => new Set<number>(),
          decide: (pr, authorFamilies) => decideReviewer({
            pr, policy: loadReviewMixPolicy(), authorFamilies,
            signals: allBlocked ? {
              codexLevel: null,
              claude: { account: null, home: null, looked: [], unmeasured: false },
              grokUsable: false, weeklyUsableAt: () => false,
              geminiBlocked: 'unavailable',
              failing: { terra: 'unavailable' },
            } : null,
          }),
          authorFamilies: () => [],
          freeSlots: () => prs.length,
          result: () => null,
          alive: () => false,
          logTail: () => '',
          start: (pr) => {
            started.push(pr);
            return { ok: true, token: null, pid: 9100 + started.length };
          },
          release: () => {},
          heartbeat: () => {},
          stop: () => true,
          writeTriage: () => true,
          post: (key, to, body, kind) => {
            if (seenMailKeys.has(key)) return null;
            seenMailKeys.add(key);
            posts.push({ key, to, body, kind });
            return posts.length;
          },
        };

        const realBody = createReviewLoopBody({ stateRoot, card }, bodyDeps);
        const waiverResults: Array<{ ok: boolean; line: string }> = [];
        let waiverContext: Parameters<ActionDef['run']>[1] | undefined;
        const observations: ElanObservation[] = [];
        const waiver = realBody.actions['waiver-card']!;
        const body: AgentBody = { ...realBody, observe: async ctx => {
          const observation = await realBody.observe(ctx) as ElanObservation;
          observations.push(observation);
          return observation;
        }, actions: { ...realBody.actions, 'waiver-card': {
          ...waiver,
          run: async (target, actionCtx) => {
            waiverContext = actionCtx;
            const result = await waiver.run(target, actionCtx);
            waiverResults.push(result);
            return result;
          },
        } } };
        const ports: AgentPorts = {
          memory,
          post: (key, to, bodyText, kind = 'info') => {
            if (seenMailKeys.has(key)) return null;
            seenMailKeys.add(key);
            posts.push({ key, to, body: bodyText, kind });
            return posts.length;
          },
          beat: () => {},
          speak: () => {},
          llm: null,
          elanOrgans: (existence: string): ElanOrganDeps => ({
            agentId: card.id,
            existence,
            brain: () => ({
              model: 'sim-judge',
              complete: async (_system, user) => {
                const tableSection = user.split('## 고를 수 있는 것')[1]?.split('## ')[0] ?? '';
                const idleSection = user.split('## 지금 대상이 없는 기관')[1]?.split('## ')[0] ?? '';
                const hasAllTargets = targetKeys.every((tk) => tableSection.includes(`waiver-card ${tk}`));
                const markedIdle = idleSection.includes('waiver-card');
                promptsSeen.push({ hasAllTargets, markedIdle });
                if (hasAllTargets && !markedIdle) {
                  return {
                    model: 'sim-judge',
                    runtime: 'sim',
                    text: JSON.stringify({
                      picks: [{ action: 'waiver-card', target: targetKeys[0], why: '판정국 델타 waiver 카드 발송' }],
                      missing: [],
                    }),
                  };
                }
                return {
                  model: 'sim-judge',
                  runtime: 'sim',
                  text: JSON.stringify({
                    picks: [],
                    missing: [{ organ: 'waiver-card', why: missingReason }],
                  }),
                };
              },
            }),
            build: () => ({ runningSha: 'abc1234', startedAtMs: t0, deployedSha: 'abc1234', deployedAtMs: t0 }),
            contract: {
              write: (file) => {
                contracts.push(file);
              },
              missing: (row) => {
                missingRows.push(row);
                appendJsonl(missingOrgansPath(stateRoot), row);
              },
            },
          }),
        };

        const breachWaitMin = Number(card.policies?.self_check_after_min) + card.wake.maxWaitMin;
        // U1 Tick 1 (t0): rules notice PRs 44253/44264/44292 have all reviewers blocked and execute waiver-card once each.
        const tick1 = await supervisorTick(card, body, ports, new Date(t0));
        const loopStateAfter1 = readReviewLoopState(home);
        if (!targetKeys.every((tk) => loopStateAfter1.waived.includes(tk))) {
          return { ok: false, reason: 'tick1-did-not-record-all-waived', diff: JSON.stringify(loopStateAfter1) };
        }
        if (!targetKeys.every((tk) => tick1.report.acted.some((line) => line.startsWith(`waiver-card:${tk}`)))) {
          return { ok: false, reason: 'tick1-did-not-act-waiver-card', diff: JSON.stringify(tick1.report.acted) };
        }

        // C1 Tick 2 (t0 + breachWaitMin): PRs remain in waived list; breach opens past self_check_after_min.
        // review-loop exposes waiver-card targets in organChoices, brain picks waiver-card, and emits 0 missing rows.
        const tick2 = await supervisorTick(card, body, ports, new Date(t0 + breachWaitMin * minuteMs));
        const elan = observations[observations.length - 1]?.elan;
        if (elan?.demand !== 3 || elan.declined?.settle !== '정리할 완료·중단 리뷰 없음' || !targetKeys.every(target => elan.organChoices?.some(choice => choice.action === 'waiver-card' && choice.target === target))) {
          return { ok: false, reason: 'waiver-observation-incomplete', diff: JSON.stringify(elan) };
        }
        const lastWaiver = waiverResults[waiverResults.length - 1];
        if (!lastWaiver?.ok || !lastWaiver.line.includes('이미 있음')) {
          return { ok: false, reason: 'waiver-card-fallback-failed', diff: JSON.stringify(waiverResults) };
        }
        const contract2 = contracts[contracts.length - 1];
        const missingOnDisk = existsSync(join(stateRoot, 'elan', 'missing-organs.jsonl'))
          ? readMissingOrgans(stateRoot)
          : [];
        const hasWaiverMissing =
          missingRows.some((r) => r.organ === 'waiver-card') || missingOnDisk.some((r) => r.organ === 'waiver-card');
        const hasContractAct = contract2?.records.some((r) => r.kind === 'action' && r.organ === 'waiver-card') ?? false;
        const zero = 0;

        if (promptsSeen.length === zero || !promptsSeen[0]?.hasAllTargets || promptsSeen[0]?.markedIdle) {
          return {
            ok: false,
            reason: 'brain-table-missing-waiver-card',
            diff: JSON.stringify({ promptsSeen, contract2 }),
          };
        }
        if (hasWaiverMissing) {
          return {
            ok: false,
            reason: 'waiver-card-still-reported-missing',
            diff: JSON.stringify({ missingRows, missingOnDisk }),
          };
        }
        if (!hasContractAct || contract2?.kpi.defects !== zero || contract2?.kpi.silence !== zero) {
          return {
            ok: false,
            reason: 'contract-did-not-record-waiver-card-action',
            diff: JSON.stringify(contract2),
          };
        }

        // Tick 3: once reviewers recover, waiting PRs dispatch normal review runs cleanly.
        allBlocked = false;
        const tick3 = await supervisorTick(card, body, ports, new Date(t0 + (breachWaitMin + card.wake.maxWaitMin) * minuteMs));
        if (!prs.every((x) => started.includes(x.pr))) {
          return {
            ok: false,
            reason: 'recovery-did-not-dispatch-reviews',
            diff: JSON.stringify({ started, acted: tick3.report.acted }),
          };
        }

        if (!waiverContext) return { ok: false, reason: 'waiver-context-missing', diff: 'no waiver action context recorded' };
        const stale = await waiver.run(targetKeys[0]!, waiverContext);
        if (stale.ok || !stale.line.includes('방금 판정의 카드가 아니다')) {
          return { ok: false, reason: 'stale-waiver-not-refused', diff: JSON.stringify(stale) };
        }

        // Pin that an Elan table still lacking any waiver-card row on a recurring breach emits missing-organ.
        const pinRoot = join(ctx.universeRoot, 'pin-state');
        mkdirSync(pinRoot, { recursive: true });
        const pinMissing: MissingOrganRow[] = [];
        const emptyTableBody: AgentBody = {
          observe: () => ({
            kpi: 3,
            subjects: [{ id: targetKeys[0]!, kind: 'hold', summary: 'all reviewers blocked' }],
            facts: [missingReason],
            elan: {
              demand: 3,
              demandLine: 'review-required 3 · all blocked',
              choices: [],
              organChoices: [],
              declined: { 'waiver-card': '대상 없음' },
            },
          } as ReturnType<AgentBody['observe']>),
          plan: () => [],
          actions: {
            'waiver-card': { describe: 'noop', run: () => ({ ok: false, line: 'no target' }) },
          },
        };
        const pinPorts: AgentPorts = {
          memory: fileAgentMemory(pinRoot, card.id, card.supervisor),
          post: () => 1,
          beat: () => {},
          speak: () => {},
          llm: null,
        };
        const pinnedWrapped = withElanOrgans(emptyTableBody, {
          selfCheck: { afterMin: Number(card.policies?.self_check_after_min) },
          brain: { model: 'sim-judge', perHourMax: Number(card.policies?.brain_per_hour_max), timeoutSec: Number(card.policies?.brain_timeout_sec), picksMax: Number(card.policies?.brain_picks_max) },
          contract: { organs: { review_waiting: ['waiver-card'] }, silenceBusEveryMin: Number(card.policies?.contract_silence_bus_every_min), activationGraceMin: Number(card.policies?.activation_grace_min), repairTo: 'RUN-DOCTOR' },
        }, {
          agentId: card.id,
          existence: 'pin-check',
          brain: () => ({
            model: 'sim-judge',
            complete: async () => ({
              model: 'sim-judge',
              runtime: 'sim',
              text: JSON.stringify({ picks: [], missing: [{ organ: 'waiver-card', why: missingReason }] }),
            }),
          }),
          contract: {
            missing: (row) => { pinMissing.push(row); },
          },
        });
        await tickAgent(card, pinnedWrapped, pinPorts, new Date(t0), {});
        await tickAgent(card, pinnedWrapped, pinPorts, new Date(t0 + breachWaitMin * minuteMs), {});
        if (!pinMissing.some((r) => r.organ === 'waiver-card')) {
          return { ok: false, reason: 'missing-organ-detector-not-pinned', diff: JSON.stringify(pinMissing) };
        }

        ctx.recorder.event('review-loop.waiver-card', {
          prs: prs.map((x) => x.pr),
          tick1Acted: tick1.report.acted,
          tick2Acted: tick2.report.acted,
          tick3Started: started,
          brainPrompts: promptsSeen.length,
          waiverMissingCount: zero,
          pinnedMissingCount: pinMissing.length,
          contractDefects: contract2?.kpi.defects ?? null,
        });
        return { ok: true };
      } finally {
        unregister();
        logSink.flush();
        logStore.close();
      }
    },
  },
];
