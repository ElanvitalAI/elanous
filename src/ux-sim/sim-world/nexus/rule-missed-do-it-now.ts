import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import { createEventRulesApi } from '../../../nexus/api/event-rules.js';
import { handleGraphApprovals } from '../../../nexus/api/graph-approvals.js';
import { EVENT_RULE_GRAPH } from '../../../event-rules/run.js';
import { eventRulePolicy } from '../../../event-rules/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type RecordLine = { id: string; state: string; from: string; fields: Record<string, string>; run?: string; retryable?: boolean };
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RULE-MISSED-DO-IT-NOW', title: 'A missed event can be tried again after a new yes',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'retry'), dir = join(root, 'rules');
    let now = Date.now(); const worked: string[] = [];
    const api = createEventRulesApi({ dir, root, now: () => now, hands: { notify: () => {}, keep: async () => {}, asks: () => {}, answered: () => {}, work: async (_sentence, data) => { worked.push(data ?? ''); return 'work'; } } });
    const owner = async (body?: object) => { const res = await api.owner(new Request('http://x/v1/event-rules', body ? { method: 'POST', body: JSON.stringify(body) } : undefined)); assert.equal(res.status, 200, `owner ${JSON.stringify(body)}: ${await res.clone().text()}`); return res.json() as Promise<any>; };
    const records = async (): Promise<RecordLine[]> => (await owner()).records;
    const wait = async (id: string, state: string): Promise<RecordLine> => { const deadline = performance.now() + 60_000; do { const e = (await records()).find((x) => x.id === id); if (e?.state === state) return e; await Bun.sleep(10); } while (performance.now() < deadline); throw new Error(`expected ${id} ${state}, saw ${JSON.stringify(await records())}`); };
    try {
      const made = await owner({ do: 'add', rule: { name: 'Alarm', trigger: 'phone', fields: ['message'], tell: ['message'], action: 'work', sentence: 'Check the alarm', lang: 'en' } });
      await owner({ do: 'try', id: made.rule.id }); await owner({ do: 'on', id: made.rule.id });
      const send = async (body: object) => { const res = await api.eventIn(new Request('http://x/v1/event-rules/in', { method: 'POST', headers: { 'x-event-key': made.key }, body: JSON.stringify(body) }), true); assert.equal(res.status, 202); return (await records())[0]!; };
      const late = await send({ id: 'late', message: 'late-value', at: new Date(now - 2 * 3600000).toISOString() });
      await wait(late.id, 'late');
      const retry = async (original: RecordLine, value: string, before: number, cut = false) => {
        let first: any, second: any;
        if (cut) {
          const release = join(root, 'release'), ready = [join(root, 'ready-1'), join(root, 'ready-2')];
          const children = ready.map((file) => Bun.spawn([process.execPath, join(import.meta.dir, 'rule-missed-retry-worker.ts'), root, dir, original.id, String(now), file, release], { stdout: 'pipe', stderr: 'pipe' }));
          try {
            const deadline = performance.now() + 120_000; // Independent process startup may contend with other scenes on a busy gate host.
            while (!ready.every(existsSync) && children.every((child) => child.exitCode === null) && performance.now() < deadline) await Bun.sleep(10);
            assert.ok(ready.every(existsSync), 'both independent owner processes reached the barrier');
            writeFileSync(release, 'go');
            const answers = await Promise.all(children.map(async (child) => {
              const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
              assert.equal(exit, 0, `owner worker failed: ${stderr}`);
              const response = JSON.parse(stdout); assert.equal(response.status, 200, stdout); return response.body;
            }));
            assert.deepEqual(answers.map((one) => one.started).sort(), [false, true], 'simultaneous presses start exactly one repeat');
            first = answers.find((one) => one.started); second = answers.find((one) => !one.started);
            assert.equal(first.event.id, second.event.id, 'both processes saw the same repeat');
          } finally { for (const child of children) if (child.exitCode === null) child.kill(); }
          api.wake(); // recover the persisted repeat after the accepting process was cut
        } else {
          first = await owner({ do: 'again', id: original.id });
          second = await owner({ do: 'again', id: original.id });
        }
        assert.equal(first.started, true, 'first press starts a repeat'); assert.equal(second.started, false, 'second press starts nothing');
        const repeated = await wait(first.event.id, 'asking');
        assert.equal(repeated.from, original.id); assert.deepEqual(repeated.fields, { message: value });
        assert.equal((await records()).filter((e) => e.from === original.id).length, 1, 'one open repeat');
        assert.equal(worked.length, before, 'press is not approval');
        const qs = await (await handleGraphApprovals(new Request(`http://x/v1/graph-approvals/${EVENT_RULE_GRAPH}/${repeated.run}`), { root, authorize: () => true })).json() as { items: { nodeId: string; since: string }[] };
        const q = qs.items[0]!; assert.ok(q, 'fresh question');
        const res = await handleGraphApprovals(new Request(`http://x/v1/graph-approvals/${EVENT_RULE_GRAPH}/${repeated.run}`, { method: 'POST', body: JSON.stringify({ decision: 'approved', nodeId: q.nodeId, since: q.since }) }), { root, authorize: () => true, authReason: () => 'bearer-match' });
        assert.equal(res.status, 200); api.wake(); await wait(repeated.id, 'done');
        assert.equal(worked.length, before + 1); assert.ok(worked[before]!.includes(value), 'work receives retained value');
      };
      await retry(late, 'late-value', 0, true);
      const unanswered = await send({ id: 'unanswered', message: 'unanswered-value' }); await wait(unanswered.id, 'asking');
      now += (eventRulePolicy().ask_minutes + 1) * 60000; api.wake(); await wait(unanswered.id, 'unanswered');
      await retry(unanswered, 'unanswered-value', 1);
      // An already retained event cannot be repeated while its rule is switched off.
      await owner({ do: 'off', id: made.rule.id });
      const disabled = await api.owner(new Request('http://x/v1/event-rules', { method: 'POST', body: JSON.stringify({ do: 'again', id: late.id }) }));
      assert.ok(disabled.status >= 400, `expected a disabled rule to refuse a repeat, saw ${disabled.status}`);
      assert.equal((await records()).filter((e) => e.from === late.id).length, 1, 'expected no new repeat while the rule is off');
      // Off: only that something came is kept, without its values. No button, and no press does anything.
      const off = await api.eventIn(new Request('http://x/v1/event-rules/in', { method: 'POST', headers: { 'x-event-key': made.key }, body: JSON.stringify({ id: 'off', message: 'off-value' }) }), true);
      assert.equal(off.status, 409); await owner({ do: 'on', id: made.rule.id });
      const kept = (await records()).find((e) => e.state === 'off');
      assert.ok(kept, 'a line for what came while off'); assert.equal(kept.retryable, false, 'no button for an event without values');
      const pressed = await api.owner(new Request('http://x/v1/event-rules', { method: 'POST', body: JSON.stringify({ do: 'again', id: kept.id }) }));
      assert.ok(pressed.status >= 400, `a press on it is refused, saw ${pressed.status}`);
      assert.equal((await records()).filter((e) => e.from === kept.id).length, 0, 'nothing began'); assert.equal(worked.length, 2);
      now += (eventRulePolicy().keep_days + 1) * 24 * 60 * 60000; // not-policy: advance past the configured retention boundary
      const expired = (await records()).find((e) => e.id === late.id);
      assert.equal(expired?.retryable, false, `expected no button after retention, saw ${JSON.stringify(expired)}`);
      const expiredPress = await api.owner(new Request('http://x/v1/event-rules', { method: 'POST', body: JSON.stringify({ do: 'again', id: late.id }) }));
      assert.ok(expiredPress.status >= 400, `expected expired repeat to be refused, saw ${expiredPress.status}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { api.stop(); }
  },
}];
