// GUEST-SCREENS-HIDE-INNER-JOB-NAMES — On guest days every screen receives plain job titles stripped of inner words, seat names, and graph names
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { guestsOff, guestsOn } from '../../../device-door/guest-day.js';
import {
  getElanousConfigDir,
  getElanousConfigDirOverrideSource,
  resetElanousConfigDir,
  setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const POLL_MS = 10; // not-policy: polling cadence for device line updates
const POLL_LIMIT = 600; // not-policy: 6s ceiling per wait

const REHEARSAL_CASES = [
  { id: 'C1-ko', seat: 'CMO', rawTitle: '환영 문구 작성 및 사람 확인', expectedPlain: '환영 문구' },
  { id: 'C1-seat-graph', seat: 'CMO', rawTitle: '[CMO] 안내 문구 ({graph}) 초안', expectedPlain: '안내 문구' },
  { id: 'E1-en', seat: 'COO', rawTitle: 'Welcome note draft and human approval', expectedPlain: 'Welcome note' },
  { id: 'E2-ko-empty', seat: 'CTO', rawTitle: '작성 및 사람 확인', expectedPlain: '글 한 편' },
  { id: 'E2-en-empty', seat: 'CXO', rawTitle: 'Draft and human approval', expectedPlain: '글 한 편' },
] as const;

const INNER_FORBIDDEN_BASE = ['작성', '및 사람 확인', '초안', 'human approval', 'draft', 'CMO', 'COO', 'CTO', 'CXO'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GUEST-SCREENS-HIDE-INNER-JOB-NAMES',
    title: 'On guest days every screen receives plain job titles stripped of inner words, seat names, and graph names',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'guest-plain-titles');
      mkdirSync(root, { recursive: true });
      const oldSource = getElanousConfigDirOverrideSource();
      const oldConfig = oldSource ? getElanousConfigDir() : undefined;
      setElanousConfigDir(root);
      _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
      const undo: (() => void)[] = [];
      let completed = 0;
      const totalTasks = REHEARSAL_CASES.length + 1;
      const startedAt = Date.now();

      try {
        const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => {
          for (let n = 0; n < POLL_LIMIT; n += 1) {
            const got = find();
            if (got) return got;
            await Bun.sleep(POLL_MS); // wait-reason: wait for async runner and device-door broadcast
          }
          throw new Error(`timeout waiting for ${what}`);
        };

        guestsOn(root, '개소식');
        const all = await installedGraphs();
        const shortText = all.find((g) => g.inputKeys?.includes('ask') && g.inputKeys?.includes('occasion'));
        assert.ok(shortText, 'expected: installed short-text graph; observed: missing');
        const innerForbidden = [...INNER_FORBIDDEN_BASE, shortText.id];

        let nextCaseIndex = 0;
        const planQueue: { seat: string; rawTitle: string }[] = REHEARSAL_CASES.map((c) => ({
          seat: c.seat,
          rawTitle: c.rawTitle.replace('{graph}', shortText.id),
        }));
        const ordinaryRawTitle = '환영 문구 작성 및 사람 확인';
        planQueue.push({ seat: 'CMO', rawTitle: ordinaryRawTitle });

        const runner = new ExecRequestRunner({
          root,
          store: new ExecRequestStore(root),
          graphs: async () => all,
          plan: async () => {
            const item = planQueue[nextCaseIndex++];
            if (!item) throw new Error('unexpected extra plan call');
            return [{ seat: item.seat, title: item.rawTitle, graphId: shortText.id, inputs: { ask: '환영 인사' } }];
          },
          callLLM: async () => JSON.stringify({ outcome: 'ok', text: '오신 것을 환영합니다', summary: '오신 것을 환영합니다' }),
        });

        const door = createDeviceDoor({
          keys: await doorKeys(root),
          devices: createDeviceList(root),
          lookMs: 15, // not-policy: fast door push interval for test devices
          sources: createElanousSources({
            runner,
            ledger: new DecisionLedger({ stateDir: root }),
            root,
            configDir: root,
          }),
        });
        undo.push(() => door.close());
        const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;

        const hostNews: LineNews[] = [];
        const hostLine = deviceLine({ address, kind: 'ipad', name: '주인', news: (m) => hostNews.push(m) });
        undo.push(hostLine.stop);
        const hostDigits = await wait(() => hostNews.find((m) => m.k === 'digits'), 'host digits');
        assert.ok(
          door.accept((hostDigits as { digits: string }).digits, { may: ['see', 'say', 'decide'], titles: true, answers: true }).ok,
          'expected: host device accepted; observed: rejected',
        );
        await wait(() => hostNews.some((m) => m.k === 'welcome'), 'host welcome');

        const tvNews: LineNews[] = [];
        const tvLine = deviceLine({ address, kind: 'lg', name: '거실 TV', news: (m) => tvNews.push(m) });
        undo.push(tvLine.stop);
        const tvDigits = await wait(() => tvNews.find((m) => m.k === 'digits'), 'tv digits');
        assert.ok(
          door.accept((tvDigits as { digits: string }).digits, { may: ['see'], titles: true, answers: true }).ok,
          'expected: tv device accepted; observed: rejected',
        );
        await wait(() => tvNews.some((m) => m.k === 'welcome'), 'tv welcome');

        const tvWork = () => tvNews.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work').at(-1)?.list ?? [];
        const hostWork = () => hostNews.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work').at(-1)?.list ?? [];

        for (const c of REHEARSAL_CASES) {
          const req = runner.submit(`요청 ${c.id}`);
          const ask = await wait(
            () => hostWork().find((w) => w.s === 'ask' && w.parent === req.id),
            `host approval ask for ${c.id}`,
          );
          assert.ok(ask.stamp, `expected: ask stamp for ${c.id}; observed: undefined`);
          const answerId = hostLine.rule(ask.i, ask.stamp, true);
          const ack = await wait(
            () => hostNews.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === answerId),
            `approval ack for ${c.id}`,
          );
          assert.equal(ack.k, 'ok', `expected: approval ack ok for ${c.id}; observed: ${ack.k}`);

          const tvItem = await wait(
            () => tvWork().find((w) => w.i === req.id && w.s === 'done'),
            `tv done item for ${c.id}`,
          );
          const tvSeat = tvWork().find((w) => w.i === `${req.id}/0`);
          assert.ok(tvSeat, `expected: tv seat item ${req.id}/0; observed: missing`);

          assert.equal(
            tvItem.name,
            c.expectedPlain,
            `case ${c.id} (guest-day item.name): expected=${JSON.stringify(c.expectedPlain)}; observed=${JSON.stringify(tvItem.name)}`,
          );
          assert.equal(
            tvItem.say,
            c.expectedPlain,
            `case ${c.id} (guest-day item.say): expected=${JSON.stringify(c.expectedPlain)}; observed=${JSON.stringify(tvItem.say)}`,
          );
          assert.equal(
            tvSeat.name,
            c.expectedPlain,
            `case ${c.id} (guest-day seat.name): expected=${JSON.stringify(c.expectedPlain)}; observed=${JSON.stringify(tvSeat.name)}`,
          );
          for (const forbidden of innerForbidden) {
            assert.ok(
              !tvItem.name.toLowerCase().includes(forbidden.toLowerCase()) &&
                !tvSeat.name.toLowerCase().includes(forbidden.toLowerCase()),
              `case ${c.id}: expected no inner word ${JSON.stringify(forbidden)}; observed item=${JSON.stringify(tvItem.name)}, seat=${JSON.stringify(tvSeat.name)}`,
            );
          }
          completed += 1;
          ctx.recorder.event('guest-day-case', { id: c.id, observed: tvItem.name, expected: c.expectedPlain });
        }

        // Ordinary day: titles remain unchanged.
        guestsOff(root);
        const ordReq = runner.submit('일반 날 요청');
        const ordAsk = await wait(
          () => hostWork().find((w) => w.s === 'ask' && w.parent === ordReq.id),
          'ordinary-day host approval ask',
        );
        const ordAnsId = hostLine.rule(ordAsk.i, ordAsk.stamp!, true);
        await wait(() => hostNews.find((m) => m.k === 'ok' && m.id === ordAnsId), 'ordinary-day approval ack');
        const ordSeat = await wait(
          () => tvWork().find((w) => w.i === `${ordReq.id}/0` && w.s === 'done'),
          'ordinary-day tv seat item',
        );
        assert.equal(
          ordSeat.name,
          ordinaryRawTitle,
          `ordinary-day seat.name: expected=${JSON.stringify(ordinaryRawTitle)}; observed=${JSON.stringify(ordSeat.name)}`,
        );
        completed += 1;
        ctx.recorder.event('ordinary-day-case', { observed: ordSeat.name, expected: ordinaryRawTitle });
        ctx.recorder.event('simkit.metric', {
          tasks: totalTasks,
          completed,
          hints: 0,
          calls: totalTasks,
          timeMs: Date.now() - startedAt,
        });

        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
      } finally {
        for (const f of undo.reverse()) f();
        if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource);
        else resetElanousConfigDir();
        _setPushSubsPathForTest(null);
      }
    },
  },
];
