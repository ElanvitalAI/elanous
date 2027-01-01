// SETTINGS-SURVIVE-A-POWER-CUT — what a hard switch-off leaves of the settings (the right length, only zeros) is not read as «no settings» and not written over.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AcpSessionStore } from '../../../acp/session-store.js';
import { dispatchGrep } from '../../../boot/daemon-tools/grep.js';
import { resolveSafe } from '../../../boot/daemon-tools/path-guard.js';
import { readRelaySetting, writeRelaySetting } from '../../../cli/member-connect-relay.js';
import { keptPlace } from '../../../shell-primitive/closed-place.js';
import { jsonObject, keptFollows, keptPathOf, readKept, writeKept } from '../../../storage/kept-file.js';
import { buildUserConfig, saveUserConfig } from '../../../user-config.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'SETTINGS-SURVIVE-A-POWER-CUT';
const zeros = (path: string): Buffer => { const bytes = Buffer.alloc(statSync(path).size); writeFileSync(path, bytes); return bytes; };
const aside = (dir: string, name: string): string[] => readdirSync(dir).filter((file) => file.startsWith(`${name}.unreadable-`));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Settings of zeros after a hard switch-off come back from the last saved text, the next save loses nothing, and the broken file stays beside',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'settings'), path = join(dir, 'config.json');
    mkdirSync(dir, { recursive: true });
    try {
      // The person set things up: an AI, a word of their own, and the address of this computer.
      const first = buildUserConfig(path);
      saveUserConfig({ ...first, raw: { ...first.raw, mine: { word: 'made up' } }, llm: { ...first.llm, provider: 'openai-codex', model: 'made-up-model' }, onboarding: { ...first.onboarding, completed: true } }, path);
      writeRelaySetting(path, readRelaySetting(path), { address: 'made-up.example' });
      const good = readFileSync(path, 'utf8');
      assert.equal(readFileSync(keptPathOf(path), 'utf8'), good, 'the last flushed text is kept');
      if (process.platform !== 'win32') assert.deepEqual([statSync(path).mode & 0o777, statSync(keptPathOf(path)).mode & 0o777], [0o600, 0o600], 'nobody else reads either');

      const left = zeros(path), back = buildUserConfig(path);
      assert.equal(back.llm.model, 'made-up-model', 'the settings are there'); assert.equal(back.onboarding.completed, true, 'the first set-up does not come again');
      assert.deepEqual(readRelaySetting(path).relay, { address: 'made-up.example' });
      assert.deepEqual(readFileSync(path), left, 'reading writes nothing');

      saveUserConfig({ ...back, llm: { ...back.llm, model: 'another-model' } }, path);
      const now = jsonObject(readFileSync(path, 'utf8')) as { llm: { model: string; provider: string }; nexus: unknown };
      assert.deepEqual([now.llm.model, now.llm.provider, now.nexus], ['another-model', 'openai-codex', { relay: { address: 'made-up.example' } }], 'one change, nothing lost');
      assert.equal(aside(dir, 'config.json').length, 1); assert.deepEqual(readFileSync(join(dir, aside(dir, 'config.json')[0]!)), left, 'the broken file stays beside');

      // A slip of the pen in the file: the person's text is not thrown away either.
      writeFileSync(path, '{ "llm": { "model": "by hand" ');
      const slip = buildUserConfig(path); assert.equal(slip.llm.model, 'another-model'); saveUserConfig(slip, path);
      assert.ok(aside(dir, 'config.json').some((file) => readFileSync(join(dir, file), 'utf8').includes('by hand')));

      // Settings can hold a key. The two files beside them: for the owner only, also when the broken file was open to all …
      const home = join(dir, '.elanous'), keyed = join(home, 'config.json'), key = 'made-up-key-0001', beside = (): string[] => readdirSync(home).sort();
      const holding = (): string[] => beside().filter((file) => readFileSync(join(home, file), 'utf8').includes(key));
      mkdirSync(home); writeKept(keyed, JSON.stringify({ llm: { apiKey: key } }), jsonObject); writeFileSync(keyed, `{ "llm": { "apiKey": "${key}" `); chmodSync(keyed, 0o644);
      writeKept(keyed, JSON.stringify({ llm: { apiKey: key }, word: 1 }), jsonObject);
      const three = beside(); assert.equal(three.length, 3, 'the file, the kept text and the broken copy'); assert.deepEqual(holding(), three);
      if (process.platform !== 'win32') assert.deepEqual(three.slice(1).map((file) => statSync(join(home, file)).mode & 0o777), [0o600, 0o600]);
      // … not for the AI: no file tool opens them, no search finds the key, a command in the closed place may not read them …
      for (const file of three) { assert.throws(() => resolveSafe(join(home, file), dir), /deny-list/); assert.ok(keptPlace(join(home, file)), file); }
      for (const place of [home, dir]) {
        const found = await dispatchGrep({ pattern: key, path: place }, { cwd: dir, signal: new AbortController().signal } as unknown as Parameters<typeof dispatchGrep>[1]);
        assert.deepEqual(found.matches, [], 'a search finds no key');
      }
      // … and a key the person takes out is out of the kept text with that save; the broken copy goes after two weeks, not before.
      writeKept(keyed, JSON.stringify({ word: 1 }), jsonObject); assert.deepEqual(holding(), three.filter((file) => file.includes('unreadable')));
      const long = new Date(Date.now() - 15 * 24 * 60 * 60_000); utimesSync(join(home, three[2]!), long, long);
      writeKept(keyed, JSON.stringify({ word: 2 }), jsonObject); assert.deepEqual(beside(), ['config.json', 'config.json.kept']); assert.deepEqual(holding(), []);

      // The same damage once more: its copy lives two weeks from now on, however old it was. What a save left half done goes too, and not a save that runs.
      const broken = '{ "llm": { "same" ', half = ['config.json.77.0a1b2c3d.tmp', 'config.json.78.0a1b2c3e.tmp'];
      writeFileSync(keyed, broken); writeKept(keyed, '{}', jsonObject); const copy = beside().find((file) => file.includes('unreadable'))!; utimesSync(join(home, copy), long, long);
      for (const file of half) writeFileSync(join(home, file), key); utimesSync(join(home, half[0]!), long, long);
      writeFileSync(keyed, broken); writeKept(keyed, '{}', jsonObject); assert.deepEqual(beside(), ['config.json', half[1]!, 'config.json.kept', copy].sort()); rmSync(join(home, half[1]!)); rmSync(join(home, copy));
      // A file put in place in another way: the kept text follows it.
      writeKept(keyed, JSON.stringify({ llm: { apiKey: key } }), jsonObject); writeFileSync(keyed, '{"word":3}'); keptFollows(keyed); assert.deepEqual(holding(), []); rmSync(keyed); keptFollows(keyed); assert.deepEqual(beside(), []);

      // Nothing kept yet (an older version wrote it): still not written over without a copy. Taken away on purpose: stays away.
      const old = join(dir, 'old.json'); writeFileSync(old, Buffer.alloc(40));
      assert.equal(readKept(old, jsonObject), 'unreadable'); writeKept(old, '{}', jsonObject); assert.equal(aside(dir, 'old.json').length, 1);
      writeKept(old, 'a backup that is broken itself', jsonObject); assert.equal(readFileSync(keptPathOf(old), 'utf8'), '{}', 'what cannot be read is never the kept text');
      rmSync(old); assert.equal(readKept(old, jsonObject), 'missing');

      // Which conversation of an outside AI belongs to which chat.
      const sessions = join(dir, 'acp-sessions.json'), store = new AcpSessionStore(sessions);
      store.set('chat-1', 'codex', 'made-up-1'); store.set('chat-2', 'codex', 'made-up-2'); zeros(sessions);
      const again = new AcpSessionStore(sessions); assert.equal(again.get('chat-1', 'codex'), 'made-up-1');
      again.set('chat-3', 'codex', 'made-up-3'); assert.equal(new AcpSessionStore(sessions).get('chat-2', 'codex'), 'made-up-2'); assert.equal(aside(dir, 'acp-sessions.json').length, 1);
      assert.ok(!readdirSync(dir).some((file) => file.endsWith('.tmp')), 'nothing half-written stays'); assert.ok(existsSync(path));
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id); }
  },
}];
