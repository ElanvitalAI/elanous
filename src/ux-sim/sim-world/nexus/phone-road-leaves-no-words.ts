// PHONE-ROAD-LEAVES-NO-WORDS — what the person says, shares or copies on the phone stands in their own stores and in no log line. Every door the phone writes
// to is opened on a real server with a marker in each word it takes, once so that it is taken and once so that it is refused. Played: the phone (a plain client).
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkPhoneDoorInventory, findPhoneWords } from '../../../nexus/phone-doors.js';
import { debug } from '../../../debug/log.js';
import { withTrialDoor } from '../../../notices/trial-door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { shareWorld } from './share-needs-the-key.js';

type Ask = readonly [what: string, path: string, body: unknown, status: number, headers?: Record<string, string>];
type Say = (ask: Ask) => Promise<Record<string, any>>;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PHONE-ROAD-LEAVES-NO-WORDS', title: 'What the phone shares, keeps, copies, asks and sends stands in no log line, whether the door takes it or refuses it',
  async run(ctx) {
    const mark = `marker${randomBytes(6).toString('hex')}`, words = `우유 두 개 ${mark}`, key = () => randomBytes(12).toString('hex');
    const ruleMark = `rule${key()}`, eventMark = `event${key()}`;
    const refusedMark = `refused${key()}`, offMark = `off${key()}`, wrongKeyMark = `wrongkey${key()}`;
    const unauthorizedMark = `unauthorized${key()}`, oversizedMark = `oversized${key()}`, eventIdMark = `eventid${key()}`;
    const markers = [mark, ruleMark, eventMark, refusedMark, offMark, wrongKeyMark, unauthorizedMark, oversizedMark, eventIdMark];
    const rejected: { door: string; word: string }[] = [];
    const redact = (text: string) => markers.reduce((value, marker) => value.replaceAll(marker, '«MARK»'), text);
    const lines: { door: string; line: string }[] = [], walked: string[] = [];
    let door = '';
    const off = debug.registerSink({ name: 'phone-road', emit: (record) => { lines.push({ door, line: JSON.stringify(record) }); } });
    try {
      const inventory = checkPhoneDoorInventory(resolve(import.meta.dir, '../../../..'));
      if (inventory.missing.length) {
        const missing = inventory.missing[0]!;
        return simWorldFailure(`${missing.route} in ${missing.file}: expected listed phone route, actual unlisted`);
      }
      ctx.recorder.event('phone.inventory', { listed: inventory.routes.length });
      return await withTrialDoor(ctx.universeRoot, async () => {
        const w = await shareWorld(ctx.universeRoot);
        const say: Say = async ([what, path, body, status, headers]) => {
          door = `${redact(path.split('?')[0]!)} (${what})`; walked.push(door);
          const res = await fetch(w.own + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${w.key}`, ...headers }, ...(body === undefined ? {} : { body: body instanceof Blob ? body : JSON.stringify(body) }) });
          const text = await res.text();
          if (res.status !== status) throw new Error(`${door}: expected ${status}, saw ${res.status} ${redact(text).slice(0, 200)}`);
          try { return JSON.parse(text) as Record<string, any>; } catch { return {}; }
        };
        try {
          const shared = (kind: string, extra: object) => ({ to: { kind: 'saved' }, key: key(), things: [{ kind, title: words, ...extra }] });
          for (const ask of [
            ['share words', '/v1/share', shared('text', { text: words }), 200],
            ['share a link', '/v1/share', shared('page', { url: `http://127.0.0.1:9/${mark}?token=${mark}` }), 200],
            ['share a file that is gone', '/v1/share', shared('file', { file: { id: `att-${mark}-abcd`, name: `${mark}.txt`, type: 'text/plain', size: 3 } }), 409],
            ['share to nowhere', '/v1/share', { ...shared('text', { text: words }), to: { kind: mark, id: mark } }, 400],
            ['keep', '/v1/saved', { text: words, title: mark, quote: mark, door: mark }, 200],
            ['keep nothing', '/v1/saved', { title: mark, door: mark }, 400],
            ['open a kept thing that is not there', `/v1/saved/${mark}`, undefined, 404],
            ['write a quick text', '/v1/quick/texts', { word: mark, name: words, text: `${words} {{ask:${mark}}}` }, 200],
            ['open it', '/v1/quick/texts/expand', { word: mark, clipboard: words, values: { [mark]: words } }, 200],
            ['open one that is not there', '/v1/quick/texts/expand', { word: `x${mark}`, clipboard: words }, 404],
            ['write a secret', '/v1/quick/texts', { word: mark, name: mark, text: `password=${mark}` }, 400],
            ['press an action', '/v1/actions/run', { action: 'keep', with: { text: `${words} 2` } }, 200],
            ['press one that is not there', '/v1/actions/run', { action: mark, with: { text: words } }, 404],
            ['answer a notice that is not there', '/v1/notices/answer', { key: mark, yes: true }, 409],
            ['a zone that is none', '/v1/notices/zone', { zone: mark }, 400],
            ['a sentence for a rule', '/v1/event-rules/propose', { sentence: words }, 200],
          ] as Ask[]) {
            const [what, path, body, status, headers] = ask;
            if (status < 400) { await say(ask); continue; }
            const word = `rejected${key()}`;
            markers.push(word);
            rejected.push({ door: `${redact(path.split('?')[0]!)} (${status})`, word });
            const replace = (value: unknown) => value === undefined ? undefined : JSON.parse(JSON.stringify(value).replaceAll(mark, word));
            await say([what, path.replaceAll(mark, word), replace(body), status, replace(headers)]);
          }

          const { rule, key: ruleKey } = await say(['write a rule', '/v1/event-rules', { do: 'add', rule: { name: `규칙 ${ruleMark}`, trigger: 'phone', fields: ['message'], tell: ['message'], action: 'work', sentence: ruleMark, question: ruleMark, lang: 'ko' } }, 200]);
          await say(['write a rule that is none', '/v1/event-rules', { do: 'add', rule: { name: refusedMark, trigger: refusedMark, action: refusedMark, sentence: refusedMark } }, 400]);
          const event = (more: object) => ({ id: key(), message: eventMark, ...more });
          await say(['an event for a rule that is off', '/v1/event-rules/in', { id: key(), message: offMark }, 409, { 'x-event-key': ruleKey }]);
          await say(['try it', '/v1/event-rules', { do: 'try', id: rule.id }, 200]);
          await say(['switch it on', '/v1/event-rules', { do: 'on', id: rule.id }, 200]);
          await say(['an event that came too late', '/v1/event-rules/in', event({ at: new Date(Date.now() - 2 * 86_400_000).toISOString() }), 202, { 'x-event-key': ruleKey, 'x-event-id': eventIdMark }]);
          await say(['an event with a wrong key', '/v1/event-rules/in', { id: key(), message: wrongKeyMark }, 404, { 'x-event-key': wrongKeyMark }]);
          await say(['an oversized event', '/v1/event-rules/in', { id: key(), message: oversizedMark, padding: 'x'.repeat(1_000_000) }, 413]); // not-policy: deliberately larger than the event body limit
          door = '/v1/share (unauthorized)'; walked.push(door);
          const unauthorized = await fetch(`${w.shared}/v1/share`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${unauthorizedMark}` }, body: JSON.stringify({ type: 'text', text: unauthorizedMark }) });
          if (unauthorized.status !== 401) throw new Error(`${door}: expected 401, saw ${unauthorized.status}`);
          door = 'what goes on afterwards';
          await Bun.sleep(300); // wait-reason: a kept link is read and an event is run after the answer
        } finally { w.stop(); }
        const bodies = join(ctx.universeRoot, 'nexus/saved/bodies');
        const savedBodies = existsSync(bodies) ? readdirSync(bodies).filter(name => /^[a-z0-9]+\.md$/.test(name)).map(name => `nexus/saved/bodies/${name}`) : [];
        const found = findPhoneWords(ctx.universeRoot, [
          { door: 'share/saved/quick/actions/notices', word: mark, allowedFiles: ['nexus/saved/saved.sqlite', 'nexus/saved/saved.sqlite-wal', 'nexus/quick-texts.sqlite', 'nexus/quick-texts.sqlite-wal', ...savedBodies] },
          { door: '/v1/event-rules', word: ruleMark, allowedFiles: ['nexus/event-rules/event-rules.sqlite', 'nexus/event-rules/event-rules.sqlite-wal'] },
          { door: '/v1/event-rules/in', word: eventMark, allowedFiles: ['nexus/event-rules/event-rules.sqlite', 'nexus/event-rules/event-rules.sqlite-wal'] },
          { door: '/v1/event-rules/in (event ID)', word: eventIdMark },
          { door: '/v1/event-rules (400)', word: refusedMark },
          { door: '/v1/event-rules/in (409)', word: offMark },
          { door: '/v1/event-rules/in (404)', word: wrongKeyMark },
          { door: '/v1/event-rules/in (413)', word: oversizedMark },
          { door: '/v1/share (401)', word: unauthorizedMark },
          ...rejected,
        ]);
        if (found.length) return simWorldFailure(`trial home: expected no word outside own stores, saw ${found.map(item => `${item.door} in ${item.file}`).join('; ')}`, 'PHONE-ROAD-LEAVES-NO-WORDS');
        const told = lines.find((one) => markers.some((marker) => one.line.includes(marker)));
        if (told) return simWorldFailure(`a word of the person stands in a log line of ${told.door}: ${redact(told.line).slice(0, 300)}`, 'PHONE-ROAD-LEAVES-NO-WORDS');
        if (!lines.some((one) => one.line.includes('"saved"')) || !lines.some((one) => one.line.includes('"event-rules"'))) return simWorldFailure('the doors wrote no log line at all: nothing was measured', 'PHONE-ROAD-LEAVES-NO-WORDS');
        ctx.recorder.event('phone.road', { walked: walked.length });
        return { ok: true };
      });
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error), 'PHONE-ROAD-LEAVES-NO-WORDS'); }
    finally { off(); }
  },
}];
