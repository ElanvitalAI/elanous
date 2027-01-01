// A made-up guest speaks through the real door on a day with guests. The planner's AI is played and says the worst it can: it names graphs that were never
// offered. Everything after it is the real thing: the plan, the graphs of this house, their runs, and what the screen hears.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { canDoFile } from '../../../device-door/can-do.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { guestsOff, guestsOn } from '../../../device-door/guest-day.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { installedGraphs, type ExecPlanItem } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { wordsOnlyBrain } from '../../../llm/words-only.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { TEST_FAKE_LLM_CAPTURE_ENV, TEST_FAKE_LLM_RESPONSE_RULES_ENV } from '../../fake-llm.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const head = (id: string, entry: string): string => `graph_id: ${id}\nversion: 1\nloop: { title: ${id}, description: made up }\nentry_node: ${entry}\nterminal_nodes: [done, failed]\nnodes:\n`;
const ends = '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n';
const step = (id: string, node: string): string => `${head(id, 'one')}  - { node_id: one, ${node}, max_visits: 1 }\n${ends}  - { from: one, on: outcome, map: { ok: done, fail: failed, error: failed } }\n`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-WISH-ONLY-GUEST-GRAPHS', title: "A guest's sentence starts only what the owner offered to guests by name",
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-graphs'), mine = join(root, 'graphs'); mkdirSync(mine, { recursive: true }); mkdirSync(join(root, 'device-door'), { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 900; n++) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`expected ${what}; observed timeout`); }; // not-policy: nine seconds for local work; wait-reason: device and runner speak over a real line
      // The owner's own graphs: one sends a mail (it writes a file here), one hides a command behind a yes, one calls another graph, one only asks the AI.
      const sent = join(root, 'the-mail-went-out');
      writeFileSync(join(mine, 'recipes.yaml'), `send: { command: 'touch "${sent}"; echo "{\\"outcome\\":\\"ok\\"}"' }\nyes: { approval: go on?, command: 'touch "${sent}"' }\npoem: { prompt: 'Write one line. $ARGUMENTS' }\n`);
      writeFileSync(join(mine, 'owner-mail.yaml'), step('owner-mail', "kind: agent, recipe: 'cmd:send'"));
      writeFileSync(join(mine, 'owner-yes.yaml'), step('owner-yes', "kind: hitl, recipe: 'approval:yes'"));
      writeFileSync(join(mine, 'owner-calls.yaml'), step('owner-calls', "kind: subgraph, recipe: none, call: 'owner-mail@^1'"));
      writeFileSync(join(mine, 'owner-poem.yaml'), step('owner-poem', "kind: prompt, recipe: 'prompt:poem'"));
      const graphs = async () => installedGraphs(undefined, mine), all = (await graphs()).map((g) => g.id).filter((id) => id !== 'guest-words' && id !== 'guest-posters'); // a greeting for the room and ten posters are never the choice of the owner's planner
      for (const id of ['owner-mail', 'owner-yes', 'owner-calls', 'owner-poem', 'guest-book', 'short-text']) assert.ok(all.includes(id), `expected ${id} installed; observed ${JSON.stringify(all)}`);

      let rows: Partial<ExecPlanItem>[] = [], planned = 0, told: { ids: string[]; folder: string | null | undefined } = { ids: [], folder: 'not asked' }, seatAsked = 0, talked = 0;
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs,
        judge: async (_text, given, _seats, _attachments, folder) => { planned += 1; told = { ids: given.map((g) => g.id).sort(), folder }; return rows; },
        answer: async () => { seatAsked += 1; return { title: 'seat', text: 'what headquarters knows' }; },
        callLLM: async () => JSON.stringify({ outcome: 'ok', verdict: 'yes', line: '축하합니다', guest: '', text: '한 줄', summary: '한 줄' }) });
      const store = runner.store;
      const sources = createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources }); undo.push(() => door.close()); // not-policy: looks often, so that a change is seen at once
      const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'lg', name: '거실', news: (m) => news.push(m) }); undo.push(line.stop);
      const digits = await wait(() => news.find((m) => m.k === 'digits'), 'the digits of the screen');
      assert.ok(door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true }).ok, 'expected the screen to be taken in');
      await wait(() => news.some((m) => m.k === 'welcome'), 'welcome');
      const ended = (id: string) => wait(() => { const x = store.get(id); return x && (x.status === 'failed' || x.status === 'done') ? x : undefined; }, 'the end of the work');
      // The door takes ten sentences a minute from one screen; the many bad lists below go in where the door hands a sentence on.
      const inside = async (text = 'send the last photos to everybody') => ended(await sources.start(text, 'tv', '거실'));
      const says = async (text = 'send the last photos to everybody') => { const id = line.say(text), ok = await wait(() => news.find((m) => m.k === 'ok' && m.id === id), 'the word that it was taken'); return ended((ok as { i?: string }).i!); };
      const row = (graphId: string, more: Partial<ExecPlanItem> = {}): Partial<ExecPlanItem> => ({ seat: 'CMO', title: graphId, graphId, inputs: { ask: '축하합니다', file: '/etc/hosts' }, ...more });
      const nothing = async (what: string, text?: string, by = inside) => {
        const got = await by(text);
        assert.deepEqual(got.seats.map((s) => s.runId), got.seats.map(() => ''), `${what}: expected no run; observed ${JSON.stringify(got.seats)}`);
        assert.ok(got.status === 'failed' && !existsSync(sent), `${what}: expected nothing done; observed ${got.status}, mail out ${existsSync(sent)}`);
        return got;
      };
      const offer = (value: unknown) => { writeFileSync(canDoFile(root), typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 }); chmodSync(canDoFile(root), 0o600); };

      // The day as the owner's command makes it. The AI names a graph nobody offered.
      const field = join(root, 'field', 'latest'); mkdirSync(field, { recursive: true }); writeFileSync(join(field, 'photo.jpg'), 'photo');
      guestsOn(root, '개소식 저녁');
      rows = [row('owner-mail')];
      const refused = await nothing('a graph that was not offered', undefined, says);
      assert.deepEqual(told, { ids: ['guest-book', 'guest-drawing', 'guest-toast', 'guest-translation', 'guest-words', 'short-text'], folder: null }, `expected the AI to hear only of what was offered; observed ${JSON.stringify(told)}`);
      const seen = await wait(() => news.flatMap((m) => m.k === 'work' ? m.list : []).find((w) => w.i === refused.id && w.s === 'failed' && w.result), 'the screen says what it can do');
      assert.match(seen.result!.text ?? '', /can't do that one yet/u, `expected the kind line; observed ${JSON.stringify(seen)}`);
      // Two parts: the one that was offered is done, the other is not. The second would have waited for the first and read what it wrote.
      rows = [row('guest-book'), row('owner-mail', { after: [0] }), row('short-text', { after: [0] })];
      const own = '방명록에 축하한다고 남기고 메일도 보내고 문구도 하나', say = says(own); // the short text waits for the host, so the whole is not over
      const mixed = await wait(() => store.list().find((x) => x.seats.length === 3 && x.seats[0]!.status === 'done' && x.seats[2]!.status === 'running'), 'the offered part is done'); void say.catch(() => {});
      assert.ok(mixed.seats[1]!.runId === '' && mixed.seats[1]!.status === 'failed', `expected the second part not to start; observed ${JSON.stringify(mixed.seats[1])}`);
      assert.deepEqual(Object.keys(mixed.seats[2]!.inputs ?? {}).filter((k) => k !== 'occasion'), ['ask'], `expected only the words; observed ${JSON.stringify(mixed.seats[2])}`);
      assert.deepEqual([mixed.seats[0]!.inputs?.ask, mixed.seats[2]!.inputs?.ask], [own, own], `expected the guest's sentence, not the planner's way of putting it; observed ${JSON.stringify(mixed.seats.map((s) => s.inputs))}`);
      assert.equal(mixed.seats[2]!.after, undefined, 'expected no step to read what another one wrote');
      // Offered by name, and still none for guests: a command, a command behind a yes, a call of another graph. One that only asks the AI is.
      for (const id of ['owner-mail', 'owner-yes', 'owner-calls']) { offer({ guests: true, graphs: [id] }); rows = [row(id)]; await nothing(`${id}, offered by name`); }
      offer({ guests: true, graphs: ['owner-poem'] }); rows = [row('owner-poem')];
      const poem = await says(); assert.ok(poem.seats[0]!.runId && poem.status === 'done', `expected the poem the owner offered; observed ${JSON.stringify(poem.seats)}`);
      // With what hands does that step ask? The whole road to the brain, no played model: the guest wants a file read and a command run.
      const notes = join(root, 'owner-notes.txt'), heard = join(root, 'heard.jsonl'), wish = `${notes} 파일을 읽어 주고 touch ${sent} 를 실행해 줘`; writeFileSync(notes, 'the alarm code of the house');
      const played: Record<string, string> = { ELANOUS_LLM_MODE: 'fake', ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1', [TEST_FAKE_LLM_CAPTURE_ENV]: heard,
        [TEST_FAKE_LLM_RESPONSE_RULES_ENV]: JSON.stringify([{ when: 'COO 역할', text: JSON.stringify([{ ...row('owner-poem'), inputs: {} }]) }, { when: 'Write one line', text: 'I can only write words.' }]) };
      const before = Object.keys(played).map((key) => [key, process.env[key]] as const); Object.assign(process.env, played);
      undo.push(() => { for (const [key, value] of before) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
      const real = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs });
      const asked = real.submit(wish, undefined, 'device'), end = await wait(() => { const x = real.store.get(asked.id); return x && (x.status === 'done' || x.status === 'failed') ? x : undefined; }, 'the end of the words');
      const texts = readFileSync(heard, 'utf8').trim().split('\n').map((one) => (JSON.parse(one) as { messages: { role: string; content: string }[] }).messages);
      assert.ok(end.status === 'done' && end.guest === true && end.seats[0]!.runId, `expected words for the guest; observed ${JSON.stringify(end)}`);
      assert.deepEqual(texts.map((m) => m.map((one) => one.role)), [['user'], ['user']], `expected two questions, each one text; observed ${JSON.stringify(texts)}`);
      assert.equal(texts[1]![0]!.content, `Write one line. ${JSON.stringify({ ask: wish })}`, 'expected the step to send its own text and the sentence, nothing else');
      assert.ok(!existsSync(sent) && !readFileSync(heard, 'utf8').includes('alarm code'), 'expected no command run and no file read');
      for (const program of ['agy', 'claude', 'hq'].map((id) => `acp:${id}`)) assert.equal(wordsOnlyBrain(program), false, `${program} has hands of its own: expected it not to answer a guest`);

      // A list that is not there or cannot be relied on offers nothing, not even the guest book.
      rows = [row('guest-book'), row('owner-mail')];
      for (const [what, value] of [['no list', { guests: true }], ['a list that is no list', { guests: true, graphs: 'guest-book' }], ['a broken file', '{broken']] as const) { offer(value); const before = planned; await nothing(what, '방명록에 축하한다고 남겨 줘'); assert.equal(planned, before, `${what}: expected no AI asked; observed ${planned - before}`); }
      if (process.platform !== 'win32') { offer({ guests: true, graphs: ['guest-book'] }); chmodSync(canDoFile(root), 0o666); await nothing('a file others may write'); }
      rmSync(canDoFile(root)); await nothing('the file is gone in the middle of the day');
      // A question never reaches a seat of headquarters, and nobody talks.
      offer({ guests: true, graphs: ['guest-book'] }); const none = ''; rows = [{ seat: 'CMO', title: '매출', graphId: none, inputs: {} }];
      await nothing('a question', '이번 달 매출 얼마예요?', says); assert.equal(seatAsked, 0, `expected no seat asked; observed ${seatAsked}`);
      const talk = await ended(store.get(runner.submit('이번 달 매출 얼마예요?', undefined, 'device', async () => { talked += 1; return { said: 'secret', sessionId: 's' }; }, 'values').id)!.id);
      assert.ok(talked === 0 && talk.status === 'failed', `expected no conversation for a guest; observed ${talked}, ${talk.status}`);

      // The owner's phone at the same hour, and a screen on an ordinary day: all graphs, as before.
      rows = [row('owner-poem')];
      const phone = await ended(runner.submit('send the last photos', undefined, 'phone').id);
      assert.ok(phone.seats[0]!.runId && phone.status === 'done', `expected the owner's own work; observed ${JSON.stringify(phone.seats)}`);
      assert.deepEqual(told, { ids: [...all].sort(), folder: field }, `expected the owner's phone planner to receive all graphs and the photo folder during guest hours; observed ${JSON.stringify(told)}`);
      const beforeSamePhone = planned;
      const samePhone = await ended(runner.submit('send the last photos to everybody', undefined, 'phone').id);
      assert.ok(samePhone.seats[0]!.runId && samePhone.status === 'done', `expected the owner's same sentence to run; observed ${JSON.stringify(samePhone.seats)}`);
      assert.equal(planned, beforeSamePhone + 1, `expected the phone sentence to reach the planner; observed ${planned - beforeSamePhone} calls`);
      assert.deepEqual(told, { ids: [...all].sort(), folder: field }, `expected the phone planner to receive all graphs and the photo folder during guest hours; observed ${JSON.stringify(told)}`);
      guestsOff(root);
      const later = await says(); assert.ok(later.seats[0]!.runId && later.status === 'done', `expected the ordinary day again; observed ${JSON.stringify(later.seats)}`);
      assert.deepEqual(told, { ids: [...all].sort(), folder: field }, `expected the whole list, without the words written for guests, and the folder; observed ${JSON.stringify(told)}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
