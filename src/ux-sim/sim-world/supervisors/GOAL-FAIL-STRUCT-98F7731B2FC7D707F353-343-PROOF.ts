import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { createReviewLoopBody } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { selfReviewArgsFor } from '../../../llm-route/route-cli.js';
import { decideReviewer, reviewerModel, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { dispatchReview } from '../../../agent-substrate/review-body.js';
import { EX_TEMPFAIL } from '../../../agent-substrate/review-placement.js';
import { recoverFleet } from '../../../kit/review-loop/fleet.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-98F7731B2FC7D707F353-343-PROOF',
  title: 'Review placement refusal survives supervisor restart and releases on changed room or head',
  async run(ctx) {
    const stateRoot = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'review-retry-'));
    try {
      const card = loadCard('review-loop'), policy = loadReviewMixPolicy();
      const now = new Date('2026-12-22T02:00:00Z'), pr = 49715;
      const hosts = Array.from({ length: 2 }, (_, i) => 'fixture-' + i);
      let room = [hosts[0]!, hosts[0]!], head = 'a'.repeat(40);
      const starts: string[] = [];
      let tail = '', evidence = '';
      const loseHost = async () => {
        const host = starts.at(-1)!;
        const reviewer = decideReviewer({ pr, policy, signals: null }).primary;
        const args = selfReviewArgsFor({ engine: policy.reviewers[reviewer].engine, model: reviewerModel(reviewer, policy) } as Parameters<typeof selfReviewArgsFor>[0]);
        const code = await dispatchReview(['self', 'review', String(pr), '--json', ...args],
          { NODE_ENV: 'test', ELANOUS_REVIEW_FLEET_HOST: host, ELANOUS_REVIEW_LOOP_HEAD: head }, stateRoot, {
            localHost: 'fixture-origin', hosts: () => ({ localCap: 1, hosts: [] }),
            ssh() { throw Error('Unexpected SSH'); }, sleep: async () => false,
            now: () => now.getTime(), callId: () => crypto.randomUUID(),
            localFiles: () => null, takeFiles() {}, seedOutbox: () => null, overCapAllow: () => [],
            mergeOutbox: async () => ({ appended: {}, jud: [] }),
            log(event, data) { ctx.recorder.event('placement.' + event, data); },
            unavailable(reason) { evidence = reason; },
            out(stdout) { tail = stdout.toString(); },
          }, async () => { throw Error('Unexpected local review'); });
        if (code !== EX_TEMPFAIL || JSON.parse(tail).refusal !== 'review-placement-unavailable')
          throw Error('Lost lease did not produce a placement refusal');
      };
      const tick = async () => {
        now.setMinutes(now.getMinutes() + 2);
        await supervisorTick(card, createReviewLoopBody({ stateRoot, card }, {
          fleetRoom: () => ({ review: room, judge: [] }),
          landRows: () => [{ pr, head, at: '2026-12-22T00:00:00Z', event: 'decision', cls: 'review-required' }],
          freeSlots: () => 1, decide: n => decideReviewer({ pr: n, policy, signals: null }),
          result: () => null, alive: () => false,
          logTail: () => tail,
          release() {}, heartbeat() {}, stop: () => true, writeTriage: () => true, post: () => null,
          start(_pr, _head, _reviewer, _log, opts) {
            starts.push(opts?.fleetHost ?? 'unpinned');
            return { ok: true, token: String(starts.length), pid: starts.length };
          },
        }), { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: () => null,
          beat() {}, speak() {}, llm: null }, now);
        ctx.recorder.event('review.retry', { head, room: [...room], starts: [...starts] });
      };
      const check = (...expected: string[]) => {
        if (JSON.stringify(starts) !== JSON.stringify(expected)) throw Error('Expected ' + expected + ', started ' + starts);
      };
      await tick();
      check(hosts[0]!);
      await loseHost();
      // The production body reports a fleet-pinned EX_TEMPFAIL through recoverFleet.
      // Keep its actual placement evidence: the incident identity is the recorded line,
      // not a different host's subsequent placement failure.
      const recordedLine = 'REVIEW fleet unavailable for review';
      const reportRefusal = () => recoverFleet(stateRoot, now.getTime(), 'review', 'PR ' + pr + ' placement unavailable: ' + evidence);
      await reportRefusal();
      const recorded = failures(stateRoot).filter(row => row.line === recordedLine);
      if (recorded.length !== 1 || recorded[0]?.count !== 1 || !recorded[0].id.startsWith('98F7731B2FC7D707F353-') || !recorded[0].evidence?.includes(hosts[0]!))
        throw Error(`expected one recorded ${recordedLine} for ${hosts[0]}, observed ${JSON.stringify(recorded)}`);
      await tick(); // settle lost host
      await tick();
      // If the same host is dispatched again, run the same real body and report its
      // refusal as the production command does. Do not count a different host instead.
      if (starts.slice(1).includes(hosts[0]!)) {
        await loseHost();
        await reportRefusal();
      }
      const replayed = failures(stateRoot).filter(row => row.line === recordedLine);
      if (replayed.length !== 1 || replayed[0]?.id !== recorded[0]?.id || replayed[0]?.count !== 1)
        throw Error(`expected ${recordedLine} count 1 after same-host replay, observed ${JSON.stringify(replayed)}`);
      check(hosts[0]!);
      room = [];
      await tick();
      check(hosts[0]!);
      room = [hosts[0]!, hosts[0]!, hosts[1]!];
      await tick();
      check(...hosts);
      await loseHost();
      await tick();
      await tick();
      check(...hosts);
      if (!tail.includes('absent from placement candidates') || !evidence.includes('=wait')) throw Error('Missing host loss evidence');
      now.setMinutes(now.getMinutes() + card.policies!.overload_cool_min!);
      await tick();
      check(...hosts, hosts[0]!);
      await loseHost();
      await tick();
      head = 'b'.repeat(40);
      await tick();
      check(...hosts, hosts[0]!, hosts[0]!);
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
    finally { rmSync(stateRoot, { recursive: true, force: true }); }
  },
}];
