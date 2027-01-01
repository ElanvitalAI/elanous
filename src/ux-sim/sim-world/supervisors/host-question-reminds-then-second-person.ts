import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTrial, trialAnswer } from '../../../../scripts/device-door/trial.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { guestPatience, guestTimeoutRecorded } from '../../../device-door/patience.js';
import { doorKeys } from '../../../device-door/device-list.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-QUESTION-REMINDS-THEN-SECOND-PERSON',
  title: 'A guest question is reminded and answered or closed in time',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-question');
    const undo: (() => void)[] = [];
    try {
      const t = await createTrial(root); mkdirSync(join(root, 'device-door'), { recursive: true });
      writeFileSync(join(root, 'device-door', 'can-do.json'), JSON.stringify({ guests: true, graphs: [t.graphs[0]!.id], ko: ['음료'], en: ['a drink'] }), { mode: 0o600 });
      let now = Date.now();
      const trialGraph = t.graphs[0]!;
      const runner = new ExecRequestRunner({ root, store: t.runner.store, graphs: async () => [trialGraph], callLLM: trialAnswer, plan: async () => [{ seat: 'CMO', title: '초안 쓰기', graphId: trialGraph.id, inputs: {} }] });
      const sources = createElanousSources({ runner, ledger: t.ledger, root, configDir: root });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: t.devices, sources, now: () => now, lookMs: 1_000_000 }); // not-policy: scene advances the clock explicitly
      undo.push(() => door.close());
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const wait = async <T>(f: () => T | undefined | false, what: string): Promise<T> => { for (let i = 0; i < 600; i++) { const v = f(); if (v) return v; await Bun.sleep(10); } throw new Error(`expected ${what}, observed timeout`); }; // wait-reason: real socket and graph run asynchronously
      const connect = async (name: string, decide: boolean) => {
        const news: LineNews[] = [], line = deviceLine({ address, kind: decide ? 'ipad' : 'lg', name, news: m => news.push(m) }); undo.push(line.stop);
        const digits = await wait(() => news.find(m => m.k === 'digits'), `${name} digits`);
        assert.ok(door.accept(digits.digits, decide ? { may: ['see', 'say', 'decide'], titles: true, answers: true } : { may: ['see', 'say'], titles: true }).ok, `expected ${name} to join`);
        await wait(() => news.some(m => m.k === 'welcome'), `${name} welcome`); return { line, news };
      };
      const first = await connect('first helper', true), second = await connect('second helper', true), guest = await connect('guest', false);
      const sent = guest.line.say('May I have a drink?');
      const accepted = await wait(() => guest.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'ok' && m.id === sent), 'guest request accepted');
      const id = accepted.i; assert.ok(id, 'expected real request id');
      const question = await wait(() => first.news.flatMap(m => m.k === 'work' ? m.list : []).find(w => w.s === 'ask' && w.parent === id && w.can?.includes('no')), 'answerable guest approval');
      let raw = (await sources.asks()).find(q => q.key === question.i);
      assert.ok(raw, 'expected the guest approval in the real approval source');
      const opened = Date.parse(raw.as.slice(raw.as.indexOf('@') + 1));
      assert.ok(Number.isFinite(opened), `expected an opening timestamp, observed ${raw.as}`);
      const delivered = (news: LineNews[], from: number) => news.slice(from).some(m => m.k === 'work' && m.list.some(w => w.i === question.i && w.s === 'ask'));
      const beforeDeadline = first.news.length; now = opened + 44_999; await door.look(); await Bun.sleep(50); // not-policy: one millisecond before the reminder; wait-reason: socket delivery
      assert.equal(delivered(first.news, beforeDeadline), false, 'expected no reminder before 45 seconds');
      const firstBefore = first.news.length; now = opened + 45_000; await door.look(); await Bun.sleep(50); // not-policy: 45 seconds from opening; wait-reason: the socket delivers asynchronously
      const firstAt45 = delivered(first.news, firstBefore);
      assert.ok(firstAt45, `expected the question again at 45 seconds; observed ${first.news.length - firstBefore} messages`);
      const once = first.news.length; await Promise.all([door.look(), door.look()]); await Bun.sleep(50); // wait-reason: socket delivery
      assert.equal(delivered(first.news, once), false, 'expected repeated concurrent looks not to resend the same reminder');
      const secondBeforeDeadline = second.news.length; now = opened + 119_999; await door.look(); await Bun.sleep(50); // not-policy: one millisecond before escalation; wait-reason: socket delivery
      assert.equal(delivered(second.news, secondBeforeDeadline), false, 'expected no second reminder before 120 seconds');
      const secondBefore = second.news.length; now = opened + 120_000; await door.look(); await Bun.sleep(50); // not-policy: 120 seconds from opening; wait-reason: the socket delivers asynchronously
      const secondAt120 = delivered(second.news, secondBefore);
      assert.ok(secondAt120, `expected the second helper at 120 seconds; observed ${second.news.length - secondBefore} messages`);
      assert.deepEqual([firstAt45, secondAt120], [true, true], `expected reminder at 45 seconds and second helper at 120 seconds; observed ${JSON.stringify([firstAt45, secondAt120])}`);
      now = opened + 299_999; await door.look(); // not-policy: one millisecond before expiry
      assert.ok((await sources.asks()).some(q => q.key === question.i), 'expected the question still open before five minutes');
      now = opened + 300_000; await door.look(); await Bun.sleep(100); // not-policy: five minutes from opening; wait-reason: decision and socket delivery
      raw = (await sources.asks()).find(q => q.key === question.i);
      assert.equal(raw, undefined, `expected unanswered question closed as not approved; observed ${JSON.stringify(raw)}`);
      const [graph, run] = question.i.slice(2).split('/'), decisionDir = join(root, 'graph-runs', graph!);
      const decisionFile = readdirSync(decisionDir).find(name => name.startsWith(`${run}.`) && name.endsWith('.decision.json'));
      assert.ok(decisionFile, 'expected a real graph decision record for the expired question');
      const decision = JSON.parse(readFileSync(join(decisionDir, decisionFile), 'utf8')) as { decision: string; decidedBy: string };
      assert.equal(decision.decision, 'rejected', `expected rejection, never an automatic approval; observed ${decision.decision}`);
      assert.equal(decision.decidedBy, 'device:guest-timeout', `expected timeout provenance, observed ${decision.decidedBy}`);
      assert.equal(guestTimeoutRecorded(root, [{ graphId: graph!, runId: 'other-run' }]), false, 'expected another run not to inherit this timeout');
      const brokenDecision = join(decisionDir, 'other-run.json.1.decision.json');
      writeFileSync(brokenDecision, '{broken');
      try { assert.throws(() => guestTimeoutRecorded(root, [{ graphId: graph!, runId: 'other-run' }]), 'expected an unreadable decision to be reported, not treated as absent'); }
      finally { unlinkSync(brokenDecision); }
      const guestView = guest.news.flatMap(m => m.k === 'work' ? m.list : []).filter(w => w.i === id).at(-1);
      assert.equal(guestView?.s, 'failed', `expected the guest request not approved; observed ${guestView?.s}`);
      assert.match(JSON.stringify(guestView), /busy.*try again later/i, `expected a kind busy explanation; observed ${JSON.stringify(guestView)}`);
      assert.deepEqual([raw === undefined, decision.decision, guestView?.s, /busy.*try again later/i.test(JSON.stringify(guestView))], [true, 'rejected', 'failed', true], `expected closed, rejected and a kind guest explanation; observed ${JSON.stringify({ raw, decision, guestView })}`);
      assert.deepEqual([Boolean(id), firstAt45, secondAt120, raw === undefined, decision.decision, /busy.*try again later/i.test(JSON.stringify(guestView))], [true, true, true, true, 'rejected', true], 'expected the drink request, reminders in clock order, then rejection and kind explanation');
      const restored = await createElanousSources({ runner, ledger: t.ledger, root, configDir: root }).work();
      assert.equal(restored.find(w => w.id === id)?.why, 'The helpers are busy right now. Please try again later.', 'expected the recorded timeout explanation to survive reopening the source');
      now = Date.now();
      const again = guest.line.say('May I have another drink?');
      const another = await wait(() => guest.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'ok' && m.id === again), 'another guest request');
      const answered = await wait(() => first.news.flatMap(m => m.k === 'work' ? m.list : []).find(w => w.s === 'ask' && w.parent === another.i && w.can?.includes('no')), 'another guest question');
      const beforeAnswer = (await sources.asks()).find(q => q.key === answered.i); assert.ok(beforeAnswer, 'expected question before answer');
      const answerId = first.line.rule(answered.i, answered.stamp!, false);
      await wait(() => first.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'ok' && m.id === answerId), 'human rejection');
      const answerNews = first.news.length;
      now = Date.parse(beforeAnswer.as.slice(beforeAnswer.as.indexOf('@') + 1)) + 300_000; await door.look(); await Bun.sleep(50); // not-policy: five minutes from this question; wait-reason: socket delivery
      assert.equal((await sources.asks()).some(q => q.key === answered.i), false, 'expected an answered question to stay closed');
      assert.equal(first.news.slice(answerNews).some(m => m.k === 'work' && m.list.some(w => w.i === answered.i && w.s === 'ask')), false, 'expected no reminder after a human answer');
      // Exercise both human decisions on each side of the reminder and escalation deadlines.
      for (const answerAt of [1_000, 46_000, 121_000, 299_999]) { // not-policy: representative instants before and after each deadline
        for (const yes of [false, true]) {
          now = Date.now();
          const request = guest.line.say(`May I have a drink at ${answerAt}, ${yes}?`);
          const taken = await wait(() => guest.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'ok' && m.id === request), 'timed guest request accepted');
          const ask = await wait(() => first.news.flatMap(m => m.k === 'work' ? m.list : []).find(w => w.s === 'ask' && w.parent === taken.i && w.can?.includes(yes ? 'yes' : 'no')), 'timed guest approval');
          const sourceAsk = (await sources.asks()).find(q => q.key === ask.i); assert.ok(sourceAsk, 'expected timed question to be open');
          const began = Date.parse(sourceAsk.as.slice(sourceAsk.as.indexOf('@') + 1));
          if (answerAt >= 45_000) { now = began + 45_000; await door.look(); } // not-policy: exercise reminder before answer
          if (answerAt >= 120_000) { now = began + 120_000; await door.look(); } // not-policy: exercise escalation before answer
          now = began + answerAt;
          const guestBeforeAnswer = guest.news.length, responder = answerAt >= 120_000 ? second : first;
          const reply = responder.line.rule(ask.i, ask.stamp!, yes);
          await wait(() => responder.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'ok' && m.id === reply), `human ${yes ? 'approval' : 'rejection'}`);
          await door.look(); await Bun.sleep(50); // wait-reason: flush socket messages generated by the human decision
          assert.equal((await sources.asks()).some(q => q.key === ask.i), false, `expected human answer at ${answerAt} ms to close its question immediately`);
          const firstCut = first.news.length, secondCut = second.news.length;
          for (const deadline of [45_000, 120_000, 300_000]) { if (deadline > answerAt) { now = began + deadline; await door.look(); await Bun.sleep(50); } } // not-policy: deadlines measured from the opening; wait-reason: asynchronous socket delivery
          const repeated = (messages: LineNews[]) => messages.some(m => m.k === 'work' && m.list.some(w => w.i === ask.i && w.s === 'ask'));
          const guestTimedOut = guest.news.slice(guestBeforeAnswer).some(m => m.k === 'work' && m.list.some(w => w.i === taken.i && /busy.*try again later/i.test(JSON.stringify(w))));
          const [askGraph, askRun] = ask.i.slice(2).split('/');
          const askDir = join(root, 'graph-runs', askGraph!);
          const recordedFile = readdirSync(askDir).find(name => name.startsWith(`${askRun}.`) && name.endsWith('.decision.json'));
          assert.ok(recordedFile, `expected human decision record at ${answerAt} ms for ${yes}`);
          const recorded = JSON.parse(readFileSync(join(askDir, recordedFile), 'utf8')) as { decision: string; decidedBy: string };
          const observed = [(await sources.asks()).some(q => q.key === ask.i), repeated(first.news.slice(firstCut)), repeated(second.news.slice(secondCut)), guestTimedOut, recorded.decision, recorded.decidedBy === 'device:guest-timeout'];
          assert.deepEqual(observed, [false, false, false, false, yes ? 'approved' : 'rejected', false], `expected human answer at ${answerAt} ms (${yes}) to stop both reminders and timeout; observed ${JSON.stringify(observed)}`);
        }
      }
      now = Date.now();
      const ownRequest = first.line.say('Please prepare my own work');
      const own = await wait(() => first.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'ok' && m.id === ownRequest), 'owner work accepted');
      const ownQuestion = await wait(() => first.news.flatMap(m => m.k === 'work' ? m.list : []).find(w => w.s === 'ask' && w.parent === own.i && w.can?.includes('no')), 'owner approval');
      const ownerRaw = (await sources.asks()).find(q => q.key === ownQuestion.i); assert.ok(ownerRaw, 'expected owner question in approval source');
      assert.equal(await sources.answer({ ...ownerRaw, as: `${ownerRaw.as}-old` }, false, 'guest-timeout'), 'changed', 'expected a stale timeout not to reject a newer visit');
      const attempts: string[] = [];
      const failureSource = { ...sources, answer: async (ask: typeof ownerRaw) => { attempts.push(ask.key); if (ask.key === 'broken') throw new Error('outside unavailable'); return 'done' as const; } };
      const failureInput = { asks: [{ ...ownerRaw, key: 'broken', work: id }, { ...ownerRaw, key: 'other', work: id }], work: await sources.work(), connected: [], devices: t.devices, sources: failureSource, now: Date.parse(ownerRaw.as.slice(ownerRaw.as.indexOf('@') + 1)) + 300_000 };
      await guestPatience()(failureInput);
      assert.deepEqual(attempts, ['broken', 'other'], `expected the other question after a failed refusal, observed ${JSON.stringify(attempts)}`);
      now = Date.parse(ownerRaw.as.slice(ownerRaw.as.indexOf('@') + 1)) + 300_000; await door.look(); // not-policy: five minutes from owner question
      assert.ok((await sources.asks()).some(q => q.key === ownQuestion.i), 'expected owner work approval to remain open after five minutes');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const close of undo.reverse()) close(); }
  },
}];
