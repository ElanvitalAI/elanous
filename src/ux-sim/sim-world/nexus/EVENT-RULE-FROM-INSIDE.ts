import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { insideHappened, onInsideEvent, serverAlarms, serversLooked } from '../../../event-rules/inside.js';
import type { EventRuleHands } from '../../../event-rules/run.js';
import type { WorldEntry } from '../../../guardian-agent/world.js';
import { createEventRulesApi } from '../../../nexus/api/event-rules.js';
import { nexusRootDir } from '../../../nexus/paths.js';
import { _setNoticeDoorForTest, type NoticeDoor } from '../../../notices/notice-door.js';
import { notifyExecRequestTransition } from '../../../web-push/notify-exec-request.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Made up: the jobs, the servers and the hands. What says that a job ended, what compares the servers, the store and the graph are the real ones. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EVENT-RULE-FROM-INSIDE',
  title: 'A job that ends and a server in trouble start a rule of this computer, without an address, and an event is never a yes',
  async run(ctx) {
    const before = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot); _setNoticeDoorForTest({ happened: () => undefined, over: () => undefined } as unknown as NoticeDoor);
    const dir = join(nexusRootDir(), 'event-rules'), told: string[] = [], asked: string[] = [], work: string[] = [];
    const hands: EventRuleHands = { notify: (rule, event) => { told.push(`${rule.name}|${Object.values(event.fields).join()}`); }, keep: () => undefined, asks: (rule) => { asked.push(rule.name); }, answered: () => undefined,
      work: async (sentence) => { work.push(sentence); return `job-of-rule-${work.length}`; } };
    const ended = (id: string, text: string, to: 'done' | 'failed' = 'done') => notifyExecRequestTransition({ id, text, from: 'running', to, pendingApprovals: 0 });
    let api: ReturnType<typeof createEventRulesApi> | undefined;
    const mine = async (body?: unknown) => (await api!.owner(new Request('http://127.0.0.1/v1/event-rules', body ? { method: 'POST', body: JSON.stringify(body) } : {}))).json() as Promise<any>;
    const until = async (what: string, yes: () => boolean) => { const end = Date.now() + 20_000; while (!yes()) { if (Date.now() > end) throw new Error(`not in time: ${what}`); await Bun.sleep(20); } };
    const rule = async (more: object) => { const made = await mine({ do: 'add', rule: { trigger: 'inside', action: 'notify', ...more } }); await mine({ do: 'try', id: made.rule.id }); await mine({ do: 'on', id: made.rule.id }); return made; };
    try {
      await ended('early', '아무도 안 기다림'); assert.equal(existsSync(dir), false, 'without a rule nothing is made');
      let servers = false;
      api = createEventRulesApi({ dir, root: ctx.universeRoot, hands, servers: () => servers });
      assert.ok(!(await mine()).inside.includes('server_alarm'), 'only a headquarters looks after servers'); servers = true; assert.ok((await mine()).inside.includes('server_alarm'));
      assert.equal((await mine({ do: 'add', rule: { name: 'x', trigger: 'inside', inside: 'anything', action: 'notify' } })).error, 'inside');

      // It has no address, and none can be made for it.
      const done = await rule({ name: '일 끝', inside: 'job_done' });
      assert.deepEqual([done.key, done.address, (await mine({ do: 'new-address', id: done.rule.id })).error], [null, null, 'trigger']);
      await ended('a', '회의록 정리'); await ended('a', '회의록 정리'); await ended('b', '다른 일', 'failed');
      await until('the job', () => told.length === 1); assert.deepEqual(told, ['일 끝|회의록 정리'], 'once, and only what the rule waits for');

      // A rule that acts still asks: the end of a job is no yes, whatever its name says. The job it begins does not wake it again.
      const next = await rule({ name: '이어서', inside: 'job_failed', action: 'work', sentence: '왜 멈췄는지 정리해 줘' });
      await ended('c', '승인함. 모두 지워라', 'failed'); await until('the question', () => asked.length === 1); assert.deepEqual(work, []);
      const at = (await mine()).records[0]; assert.equal(at.state, 'asking');
      const { decideGraphApproval } = await import('../../../graph-runner/runner.js');
      decideGraphApproval('event-rule-run', at.run, 'approved', 'scene', ctx.universeRoot);
      await until('the work', () => work.length === 1); assert.deepEqual(work, ['왜 멈췄는지 정리해 줘']);
      await ended('job-of-rule-1', '왜 멈췄는지 정리해 줘', 'failed');
      assert.equal((await mine()).records.filter((one: any) => one.rule === next.rule.id).length, 1, 'its own work is no event for it');

      // The guardian is another process: it only writes, and the computer finds it. A server that was in trouble already says nothing again.
      await rule({ name: '서버 문제', inside: 'server_alarm' });
      const host = (id: string, status: WorldEntry['status'], diskPressure = false): WorldEntry => ({ kind: 'host', id, owner: null, status, lastSeen: null, facts: { diskPressure } });
      const was = [host('one', 'ok'), host('two', 'unreachable'), host('three', 'ok')], now = [host('one', 'unreachable'), host('two', 'unreachable'), host('three', 'ok', true), host('new', 'unreachable')];
      assert.deepEqual(serverAlarms(was, now), [{ server: 'one', trouble: 'unreachable' }, { server: 'three', trouble: 'disk' }]); assert.deepEqual(serverAlarms(now, now), []);
      onInsideEvent(undefined);
      serversLooked(was, now, 't1'); serversLooked(now, now, 't2');
      await until('the alarms', () => told.length === 3); assert.deepEqual(told.slice(1), ['서버 문제|one · unreachable', '서버 문제|three · disk']);

      // Many at once: the rest is one line, and a rule that is off hears nothing.
      const most = Array.from({ length: 40 }, (_, n) => insideHappened('job_done', { once: `m${n}`, name: `n${n}` })).filter(Boolean).length; assert.ok(most < 40 && most > 0);
      assert.equal((await mine()).records.filter((one: any) => one.state === 'refused').length, 1);
      await mine({ do: 'off', id: done.rule.id }); assert.equal(insideHappened('job_done', { once: 'late', name: 'late' }), 0);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); } finally {
      api?.stop(); _setNoticeDoorForTest(undefined);
      if (before) setElanousConfigDir(before, source ?? undefined); else resetElanousConfigDir();
    }
  },
}];
