import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { INTERNET_AWAY } from '../../../exec-requests/ask-model.js';
import { internet } from '../../../exec-requests/internet.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-WISH-KNOWS-AT-ONCE-NO-INTERNET',
  title: 'A guest hears promptly that the internet is away',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-internet');
    mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    const oldFetch = globalThis.fetch;
    const undo: (() => void)[] = [];
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    try {
      const wait = async <T>(find: () => T | undefined | false, expected: string): Promise<T> => {
        const tries = 400; // not-policy: a bounded wait for a local device message
        for (let n = 0; n < tries; n++) { const value = find(); if (value) return value; await Bun.sleep(10); } // wait-reason: allow the local device door to send its next message
        throw new Error(`expected ${expected}; observed no matching device message`);
      };
      let questions = 0;
      const cuts: Array<() => void> = [];
      globalThis.fetch = (() => { questions++; return new Promise<Response>((_resolve, reject) => cuts.push(() => reject(new Error('network unavailable')))); }) as unknown as typeof fetch;
      const graphs = await installedGraphs();
      let modelCalls = 0, online = false;
      let modelGate: Promise<void> = new Promise(() => {});
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => graphs, guestRoad: { isAway: () => internet.look() }, // the shipped look itself, over the cut line above
        callLLM: async (prompt) => { const n = ++modelCalls; await modelGate; return online ? JSON.stringify({ answer: prompt.includes('맺는 사람') ? '함께 잔을 들어요' : `빛나는 발걸음 ${n}` }) : ''; } });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, // not-policy: local device observation interval
        // The waiting wishes are a scene of their own: here the door asks no address, so that every question counted below is the look of a wish.
        sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root, internet: { away: () => false, isAway: async () => true } }) });
      undo.push(() => door.close());
      const news: LineNews[] = [];
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const line = deviceLine({ address, kind: 'lg', name: '거실', news: m => news.push(m) });
      undo.push(line.stop);
      const digits = await wait(() => news.find(m => m.k === 'digits'), 'pairing digits');
      const accepted = door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true });
      if (!accepted.ok) throw new Error(`expected device pairing; observed ${JSON.stringify(accepted)}`);
      await wait(() => news.some(m => m.k === 'welcome'), 'device welcome');
      const count = 10, limitMs = 4_000; // not-policy: the contract measures ten simultaneous wishes and a four-second response
      const started = performance.now();
      const ids = Array.from({ length: count }, () => line.say('모두를 위한 건배사 하나 해 주세요'));
      const runs = await Promise.all(ids.map(async id => {
        const taken = await wait(() => news.find(m => m.k === 'ok' && m.id === id), `sentence ${id} accepted`);
        return (taken as { i?: string }).i;
      }));
      await wait(() => modelCalls >= count * 12, `all ten wishes start their twelve model calls; observed ${modelCalls}`); // not-policy: the toast graph has twelve members
      await wait(() => cuts.length === 2, 'one shared look at two places'); // not-policy: one look uses two independent places
      if (questions !== 2) throw new Error(`expected two endpoint questions for ten simultaneous wishes; observed ${questions}`); // not-policy: one look uses two independent places
      for (const cut of cuts) cut();
      const works = () => news.flatMap(m => m.k === 'work' ? m.list : []);
      for (const run of runs) {
        // The wish ends with that reason at once; a screen shows it as one that waits for the internet (device-door/wish-wait.ts).
        const ended = await wait(() => { const w = run ? runner.get(run) : null; return w?.status === 'failed' ? w : undefined; }, `failure ${INTERNET_AWAY} for ${run}`);
        if (!ended.summary.includes(INTERNET_AWAY)) throw new Error(`expected ${INTERNET_AWAY}; observed ${ended.summary}`);
        await wait(() => works().some(w => w.i === run && w.s === 'wait'), `${run} waits on the screen`);
      }
      const elapsed = performance.now() - started;
      if (elapsed > limitMs) throw new Error(`expected offline answers within ${limitMs} ms; observed ${elapsed.toFixed(0)} ms`);
      online = true;
      const onlineNews: LineNews[] = [];
      const onlineLine = deviceLine({ address, kind: 'lg', name: '부엌', news: m => { onlineNews.push(m); news.push(m); } });
      undo.push(onlineLine.stop);
      const onlineDigits = await wait(() => onlineNews.find(m => m.k === 'digits'), 'second device pairing digits');
      const onlineAccepted = door.accept((onlineDigits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true });
      if (!onlineAccepted.ok) throw new Error(`expected second device pairing; observed ${JSON.stringify(onlineAccepted)}`);
      await wait(() => onlineNews.some(m => m.k === 'welcome'), 'second device welcome');
      for (const reachable of [0, 1, -1]) { // not-policy: each endpoint, then the model-first case
        questions = 0;
        const probes: Array<{ resolve: (response: Response) => void; reject: (error: Error) => void }> = [];
        globalThis.fetch = (() => { questions++; return new Promise<Response>((resolve, reject) => probes.push({ resolve, reject })); }) as unknown as typeof fetch;
        let release!: () => void;
        modelGate = new Promise(resolve => { release = resolve; });
        const before = modelCalls;
        const id = onlineLine.say('모두를 위한 건배사 하나 해 주세요');
        const taken = await wait(() => news.find(m => m.k === 'ok' && m.id === id), `online sentence ${id} accepted`);
        const run = (taken as { i?: string }).i;
        await wait(() => modelCalls >= before + 12, `online models started; observed ${modelCalls - before}`); // not-policy: the toast graph has twelve members
        await wait(() => probes.length === 2, 'two endpoint questions'); // not-policy: one look uses two independent places
        if (questions !== 2) throw new Error(`expected one two-endpoint look; observed ${questions} endpoint questions`); // not-policy: one look uses two independent places
        if (reachable >= 0) {
          probes[reachable].resolve(new Response(null, { status: 503 })); // not-policy: any HTTP response proves that a place is reachable
          probes[1 - reachable].reject(new Error('unreachable')); // not-policy: the other of two places is silent
          await Bun.sleep(30); // wait-reason: let the reachability promise settle before releasing the model
          const now = runner.get(run ?? ''), failure = now?.status === 'failed' ? now : undefined;
          if (failure) throw new Error(`expected one reachable place to keep the wish running; observed ${JSON.stringify(failure)}`);
        }
        release();
        const ended = await wait(() => works().find(w => w.i === run && (w.s === 'done' || w.s === 'failed')), 'the online model answer');
        if (ended.s !== 'done') throw new Error(`expected the online model answer; observed ${JSON.stringify(ended)}`);
        if (questions !== 2) throw new Error(`expected one two-endpoint look for the whole wish; observed ${questions} endpoint questions`); // not-policy: one look uses two independent places
        if (reachable < 0) {
          for (const probe of probes) probe.reject(new Error('unreachable after model answer'));
          await Bun.sleep(30); // wait-reason: let the late connectivity result settle
          const current = runner.get(run ?? '');
          if (current?.status !== 'done') throw new Error(`expected the completed answer to remain done after a late offline result; observed ${current?.status}`);
        }
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); globalThis.fetch = oldFetch; if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
