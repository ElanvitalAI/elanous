import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createEventRulesApi } from '../../../nexus/api/event-rules.js';
import { handleGraphApprovals } from '../../../nexus/api/graph-approvals.js';
import { EVENT_RULE_GRAPH } from '../../../event-rules/run.js';
import { nextMidnight } from '../../../event-rules/more/rest.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type RecordLine = { id: string; state: string; from: string; fields: Record<string, string>; run?: string; retryable?: boolean };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RULE-RESTS-FOR-TODAY',
  title: 'A resting rule records events without ringing until midnight and resumes by itself',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'rest-today'), dir = join(root, 'rules');
    let now = new Date(2026, 4, 10, 15, 0, 0, 0).getTime(); // not-policy: fixed afternoon in local time before midnight
    const worked: string[] = [];
    const notified: string[] = [];
    const asked: string[] = [];
    const api = createEventRulesApi({
      dir,
      root,
      now: () => now,
      hands: {
        notify: (_rule, event) => { notified.push(event.id); },
        keep: async () => {},
        asks: (_rule, event) => { asked.push(event.id); },
        answered: () => {},
        work: async (_sentence, data) => { worked.push(data ?? ''); return 'work'; },
      },
    });
    const owner = async (body?: object) => {
      const res = await api.owner(new Request('http://x/v1/event-rules', body ? { method: 'POST', body: JSON.stringify(body) } : undefined));
      assert.equal(res.status, 200, `expected owner ${JSON.stringify(body)} status 200, saw ${res.status}: ${await res.clone().text()}`);
      return res.json() as Promise<any>;
    };
    const records = async (): Promise<RecordLine[]> => (await owner()).records;
    const wait = async (id: string, state: string): Promise<RecordLine> => {
      const deadline = performance.now() + 60_000; // wait-reason: wait for async event rule runner to settle
      do {
        const e = (await records()).find((x) => x.id === id);
        if (e?.state === state) return e;
        await Bun.sleep(10); // wait-reason: poll local SQLite state between runner turns
      } while (performance.now() < deadline);
      throw new Error(`expected ${id} state ${state}, saw ${JSON.stringify(await records())}`);
    };
    const send = async (key: string, body: object): Promise<RecordLine> => {
      const res = await api.eventIn(new Request('http://x/v1/event-rules/in', {
        method: 'POST',
        headers: { 'x-event-key': key },
        body: JSON.stringify(body),
      }), true);
      assert.equal(res.status, 202, `expected eventIn status 202 for ${JSON.stringify(body)}, saw ${res.status}`);
      return (await records())[0]!;
    };
    const approve = async (event: RecordLine) => {
      const qs = await (await handleGraphApprovals(new Request(`http://x/v1/graph-approvals/${EVENT_RULE_GRAPH}/${event.run}`), { root, authorize: () => true })).json() as { items: { nodeId: string; since: string }[] };
      const q = qs.items[0];
      assert.ok(q, `expected pending approval for ${event.id}, saw ${JSON.stringify(qs)}`);
      const res = await handleGraphApprovals(new Request(`http://x/v1/graph-approvals/${EVENT_RULE_GRAPH}/${event.run}`, {
        method: 'POST',
        body: JSON.stringify({ decision: 'approved', nodeId: q.nodeId, since: q.since }),
      }), { root, authorize: () => true, authReason: () => 'bearer-match' });
      assert.equal(res.status, 200, `expected approval status 200, saw ${res.status}`);
      api.wake();
    };

    try {
      const made = await owner({
        do: 'add',
        rule: { name: 'Doorbell', trigger: 'phone', fields: ['message'], tell: ['message'], action: 'work', sentence: 'Check the door', lang: 'ko' },
      });
      await owner({ do: 'try', id: made.rule.id });
      await owner({ do: 'on', id: made.rule.id });

      const midnight = nextMidnight(now);
      const rested = await owner({ do: 'rest', id: made.rule.id, until: midnight });
      assert.equal(rested.rule.more.restUntil, midnight, `expected rule.more.restUntil=${midnight}, saw ${JSON.stringify(rested.rule.more)}`);

      // U1 & C1: Three events before midnight are recorded as resting and ring nothing.
      const beforeEvents: RecordLine[] = [];
      for (const n of [1, 2, 3]) {
        const ev = await send(made.key, { id: `before-${n}`, message: `msg-${n}` });
        const settled = await wait(ev.id, 'resting');
        assert.equal(settled.retryable, true, `expected resting event ${ev.id} to be retryable, saw ${JSON.stringify(settled)}`);
        beforeEvents.push(settled);
      }
      assert.equal(worked.length, 0, `expected 0 works during rest, saw ${worked.length}`);
      assert.equal(notified.length, 0, `expected 0 notifications during rest, saw ${notified.length}`);
      assert.equal(asked.length, 0, `expected 0 asks during rest, saw ${asked.length}`);

      // «지금 하기» works on what came meanwhile.
      const retried = await owner({ do: 'again', id: beforeEvents[0]!.id });
      assert.equal(retried.started, true, `expected retry on resting event to start, saw ${JSON.stringify(retried)}`);
      const retriedAsking = await wait(retried.event.id, 'asking');
      assert.deepEqual(retriedAsking.fields, { message: 'msg-1' }, `expected retained field msg-1, saw ${JSON.stringify(retriedAsking.fields)}`);
      await approve(retriedAsking);
      await wait(retried.event.id, 'done');
      assert.equal(worked.length, 1, `expected 1 work after retrying resting event, saw ${worked.length}`);

      // C1 & U1: After midnight, the first event runs without any press.
      now = midnight + 60_000; // not-policy: one minute past midnight
      const listedAfter = await owner();
      const ruleAfter = listedAfter.rules.find((r: any) => r.id === made.rule.id);
      assert.equal(ruleAfter.more.restUntil, undefined, `expected restUntil cleared after midnight, saw ${JSON.stringify(ruleAfter.more)}`);

      const after = await send(made.key, { id: 'after-1', message: 'after-midnight' });
      const afterAsking = await wait(after.id, 'asking');
      await approve(afterAsking);
      await wait(after.id, 'done');
      assert.equal(worked.length, 2, `expected 2 works after midnight event, saw ${worked.length}`);
      assert.ok(worked[1]!.includes('after-midnight'), `expected work to receive after-midnight, saw ${worked[1]}`);

      // E1: Turned off and on during the rest -> the rest ends.
      const nextMid = nextMidnight(now);
      await owner({ do: 'rest', id: made.rule.id, until: nextMid });
      await owner({ do: 'off', id: made.rule.id });
      const backOn = await owner({ do: 'on', id: made.rule.id });
      assert.equal(backOn.rule.more.restUntil, undefined, `expected restUntil cleared after off+on, saw ${JSON.stringify(backOn.rule.more)}`);

      const afterToggle = await send(made.key, { id: 'after-toggle', message: 'after-toggle' });
      const toggleAsking = await wait(afterToggle.id, 'asking');
      await approve(toggleAsking);
      await wait(afterToggle.id, 'done');
      assert.equal(worked.length, 3, `expected 3 works after off+on ended rest, saw ${worked.length}`);

      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    } finally {
      api.stop();
    }
  },
}];
