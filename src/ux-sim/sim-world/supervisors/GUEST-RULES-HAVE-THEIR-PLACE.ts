import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { canDoFile, HOME_GRAPHS } from '../../../device-door/can-do.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { invite } from '../../../device-door/invite-rule.js';
import type { MakeDoorRule } from '../../../device-door/door-rules.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { drawing as drawingWish } from '../../../exec-requests/plain-wishes-own.js';
import type { AnswerWish } from '../../../exec-requests/plain-wishes.js';
import { installedGraphs, planExecRequest } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-RULES-HAVE-THEIR-PLACE',
  title: 'A rule of the house has its own file: the door asks it, a plain wish is answered at once, and what is there today stays',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-rules'); mkdirSync(join(root, 'device-door'), { recursive: true }); writeFileSync(canDoFile(root), JSON.stringify({ guests: true, graphs: HOME_GRAPHS }), { mode: 0o600 });
    _setPushSubsPathForTest(join(root, 'no-subscriptions.json')); const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 600; n += 1) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`not within six seconds: ${what}`); };
      // Made up: the rule of the door, the words of the house and the model. The device, its line, the door, the runner, the store and the planner are the real ones.
      let broken = false; const pause: MakeDoorRule = ({ look }) => { let calm = false; return { welcome: () => ({ may: ['decide'], examples: ['고래 그려 줘'] }), says: (text) => { if (text === '모두 잠시') { calm = true; look(); return { ok: true }; } return calm ? { why: 'paused', text: '잠시 쉽니다' } : undefined; }, sees: (list) => { if (broken) throw new Error('a broken rule'); return calm ? [] : list; } }; };
      const all = await installedGraphs(), answer = '복도 끝 왼쪽입니다.', facts: AnswerWish = { rank: 5, title: '집 안내', seat: 'COO', answer: (text) => text.includes('화장실') ? answer : null }, runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => all, callLLM: async () => { throw new Error('nobody asks a model here'); },
        plan: (text) => planExecRequest(text, { graphs: async () => all, wishes: { drawingWish, facts }, judge: async () => { throw new Error('expected that a plain wish needs no plan; a model was asked'); } }) });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, root, rules: { invite, pause }, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); undo.push(() => door.close());
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`; assert.ok(door.openGuestAdmission(), 'expected the host to let one new device in on a guest day');
      const news: LineNews[] = [], line = deviceLine({ address, kind: 'lg', name: '거실', news: (m) => news.push(m) }); undo.push(line.stop);
      const digits = await wait(() => news.find((m) => m.k === 'digits'), 'the digits'); assert.ok(door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true }).ok);
      const hello = await wait(() => news.find((m) => m.k === 'welcome'), 'welcome') as { invite?: readonly string[]; may: readonly string[]; examples?: readonly string[] }; assert.deepEqual([hello.examples, hello.may], [['고래 그려 줘'], ['see', 'say']], 'expected the words of the rule in the welcome and the rights of the door; observed other ones'); assert.ok(hello.invite?.length, 'the invitation of today still comes with the welcome, now from its own rule');
      const works = () => news.flatMap((m) => m.k === 'work' ? [m.list] : []), said = (id: string) => wait(() => news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'an answer to the sentence') as Promise<{ k: string; i?: string; text?: string }>;
      const fact = await said(line.say('화장실이 어디예요 김하나 님')), told = await wait(() => works().at(-1)?.find((w) => w.i === fact.i && w.s === 'done'), 'the answer of the house');
      assert.equal(told.result?.text, answer, 'expected the words of the house on the screen'); assert.ok(!JSON.stringify(works()).includes('김하나'), 'expected that the question itself never reaches a screen; it did');
      const drawing = await said(line.say('우주를 나는 고래 그려 줘')); await wait(() => works().at(-1)?.some((w) => w.i === drawing.i), 'the drawing'); assert.equal(runner.get(drawing.i!)?.seats[0]?.graphId ?? 'guest-drawing', 'guest-drawing', 'expected that a plain wish of today finds its graph without a plan');
      assert.equal((await said(line.say('모두 잠시'))).i, undefined, 'expected that a sentence for a rule starts no work'); await wait(() => works().at(-1)?.length === 0, 'the calm screen');
      const count = runner.store.list().length, refused = await said(line.say('고양이 그려 줘')); assert.equal(refused.k, 'no', 'expected that the rule refuses the sentence; observed that work began'); assert.equal(refused.text, '잠시 쉽니다'); assert.equal(runner.store.list().length, count, 'expected no new work while the rule says no');
      // The rule breaks: nobody knows what had to stay away, so the calm screen keeps what it had, and the door goes on.
      broken = true; const lists = works().length; await door.look(); await Bun.sleep(60); assert.equal(works().length, lists, 'expected no new list for the screen while the rule is broken'); assert.equal((await said(line.say('강아지 그려 줘'))).text, '잠시 쉽니다', 'expected that the door still answers');
      // Two neighbours in a list, written at the same time.
      for (const path of ['device-door/door-rules-list.ts', 'exec-requests/plain-wishes-list.ts']) {
        const base = readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8'), names = [...base.matchAll(/^\/\/ ([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+)$/gmu)].map((m) => m[1]!), [a, b] = [names[0], names[1]]; assert.ok(a && b, `expected names of cells in ${path}`);
        const put = (file: string, text: string): string => { const at = join(root, file); writeFileSync(at, text); return at; }, own = (name: string) => base.replace(`// ${name}\n`, `// ${name}\nexport { x } from './${name}.js';\n`);
        const merged = spawnSync('git', ['merge-file', '-p', put('a.txt', own(a)), put('o.txt', base), put('b.txt', own(b))], { encoding: 'utf8' }); assert.equal(merged.status, 0, `expected that ${a} and ${b} merge in ${path}; observed a clash`);
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); _setPushSubsPathForTest(null); }
  },
}];
