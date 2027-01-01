// PAD-SPEAKS-THE-CHOSEN-LANGUAGE-REST-OPEN-1 — English tablet pages contain no Korean-owned sentences
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HANGUL = /[\uac00-\ud7a3]/;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PAD-REST-ENGLISH-PAGES',
    title: 'English tablet pages contain no Korean-owned sentences',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'pad-rest-english-pages');
      mkdirSync(root, { recursive: true });
      const undo: (() => void)[] = [];
      // wait-reason: the real local socket and runner deliver asynchronously; not-policy: local test deadline.
      const wait = async <T>(f: () => T | undefined | false, expected: string): Promise<T> => {
        for (let n = 0; n < 600; n++) {
          const v = f();
          if (v) return v;
          await Bun.sleep(10);
        }
        throw new Error(`Expected ${expected}; observed timeout`);
      };

      try {
        const app = ctx.readProduct('apps/stage-devices/apple/Pad/StagePadApp.swift');
        const ear = ctx.readProduct('apps/stage-devices/apple/Pad/Ear.swift');
        const padTongue = ctx.readProduct('apps/stage-devices/apple/Pad/PadTongue.swift');
        const handLine = ctx.readProduct('apps/stage-devices/apple/Pad/HandLine.swift');
        const home = ctx.readProduct('apps/stage-devices/apple/Sources/StageLight/Home.swift');
        const tongue = ctx.readProduct('apps/stage-devices/apple/Sources/StageLight/Tongue.swift');

        // 1. Shipped tablet entry routes non-phone, non-home to HomePad -> Home(language: tongue) across all 3 pages.
        assert.match(app, /if !stage\.joining\.isHome \{[\s\S]*HomePad\(door: door\)/, 'Expected shipped tablet entry PadRoot to render HomePad');
        assert.match(ear, /static let tongues = \[[^\]]*\("en-US", "English"\)/, 'Expected English (en-US) option in Ear.tongues');
        assert.match(ear, /Home\(told: door\.told, u: u, tall: g\.size\.height > g\.size\.width, page: \$page, language: tongue\)/, 'Expected HomePad to pass selected tongue into Home');
        assert.match(home, /public enum Page: String, Hashable, CaseIterable \{ case say, done, ask/, 'Expected three pages (say, done, ask) in Home');

        // 2. Parse Tongue.table and verify English (index 1) has no Hangul for every key.
        const langMatch = /public static let languages = \[([^\]]+)\]/.exec(tongue);
        assert.ok(langMatch, 'Expected Tongue.languages declaration');
        const languages = [...langMatch[1]!.matchAll(/"([^"]+)"/g)].map(m => m[1]!);
        assert.deepEqual(languages, ['ko-KR', 'en-US', 'ja-JP', 'zh-CN']);
        const enIndex = languages.indexOf('en-US');

        const table = new Map<string, { ko: string; en: string; all: string[] }>();
        for (const [, key, args] of tongue.matchAll(/^\s*"([^"\n]+)": Words\((.*)\),?$/gm)) {
          const values = [...args!.matchAll(/"([^"\n]*)"/g)].map(m => m[1]!);
          assert.equal(values.length, 4, `Expected 4 translations for ${key}; observed ${values.length}`);
          assert.ok(values[enIndex]!.trim().length > 0, `Expected non-empty English for ${key}`);
          assert.ok(!HANGUL.test(values[enIndex]!), `Expected English without Hangul for ${key}; observed ${values[enIndex]}`);
          table.set(key!, { ko: values[0]!, en: values[enIndex]!, all: values });
        }
        assert.ok(table.size >= 40, `Expected full translation table; observed ${table.size} keys`);

        // 3. Literal expectations for all three pages (say, done, ask) + tablet controls in English.
        const expectedEnglish: Record<string, string> = {
          say: 'Say',
          done: 'Recently done',
          ask: 'Decisions',
          oneSentence: 'Just say the word',
          appears: 'Results appear here as they finish',
          noDecisions: 'No decisions waiting',
          writeByHand: 'Write by hand',
          press: 'Press and speak',
          speak: 'It starts when you finish speaking',
        };
        for (const [k, expected] of Object.entries(expectedEnglish)) {
          const actual = table.get(k)?.en;
          assert.equal(actual, expected, `Expected English for ${k} to be ${expected}; observed ${actual}`);
          assert.ok(!HANGUL.test(actual ?? ''), `Expected no Hangul in ${k}`);
        }

        // 4. Every t("...") and Tongue.text("...", language: tongue) key used in Home.swift, Ear.swift, PadTongue.swift exists in table and has Hangul-free English.
        const referencedKeys = new Set<string>();
        for (const m of home.matchAll(/\bt\("([^"]+)"\)/g)) referencedKeys.add(m[1]!);
        for (const m of ear.matchAll(/Tongue\.text\("([^"]+)",\s*language:\s*tongue\)/g)) referencedKeys.add(m[1]!);
        for (const m of padTongue.matchAll(/Tongue\.text\("([^"]+)",\s*language:\s*language\)/g)) referencedKeys.add(m[1]!);
        assert.ok(referencedKeys.size >= 30, `Expected >= 30 localized keys across tablet views; observed ${referencedKeys.size}`);
        for (const key of referencedKeys) {
          const entry = table.get(key);
          assert.ok(entry, `Expected Tongue.table to contain referenced key "${key}"`);
          assert.ok(!HANGUL.test(entry.en), `Expected English for "${key}" to contain no Hangul; observed ${entry.en}`);
        }

        // 5. Home.swift (excluding Join and explicit `language == nil ? ... : ...` main-preserved fallbacks) and HomePad/HandLine have no unlocalized Korean UI literals.
        const homeSectionMatch = /public struct Home: View \{([\s\S]*?)struct Tab: ButtonStyle/.exec(home);
        assert.ok(homeSectionMatch, 'Expected Home struct in Home.swift');
        const homeBody = homeSectionMatch[1]!;
        const homeLines = homeBody.split('\n');
        for (let i = 0; i < homeLines.length; i++) {
          const line = homeLines[i]!;
          if (!HANGUL.test(line)) continue;
          const isPreservedDefault =
            line.includes('var name: String') ||
            line.includes('static let word =') ||
            line.includes('language == nil ?');
          assert.ok(isPreservedDefault, `Expected no unguarded Korean literal in Home.swift line ${i + 1}: ${line.trim()}`);
        }

        const homePadMatch = /struct HomePad: View \{([\s\S]*)$/.exec(ear);
        assert.ok(homePadMatch, 'Expected HomePad struct in Ear.swift');
        assert.ok(!HANGUL.test(homePadMatch[1]!), 'Expected no Korean literals in HomePad');
        for (const m of ear.matchAll(/state\s*=\s*\.no\("([^"]+)"\)/g)) {
          const koMsg = m[1]!;
          const found = [...table.values()].find(v => v.ko === koMsg);
          assert.ok(found, `Expected Ear.hear error "${koMsg}" to have a Tongue.ownMessage translation`);
          assert.ok(!HANGUL.test(found.en), `Expected English translation for "${koMsg}" to have no Hangul`);
        }
        assert.ok(!HANGUL.test(handLine.replace(/^\/\/\/.*$/gm, '')), 'Expected HandLine.swift UI text to contain no Korean');

        // 6. Preserve behavior already on main: language == nil Korean defaults + real local door delivery.
        assert.match(home, /case \.say: "한마디"; case \.done: "방금 한 일"; case \.ask: "결정 대기"/, 'Expected main-preserved Korean page names when language == nil');
        const store = new ExecRequestStore(root);
        const runner = new ExecRequestRunner({ root, store, graphs: async () => [], plan: async () => [] });
        const door = createDeviceDoor({
          keys: await doorKeys(root),
          devices: createDeviceList(root),
          sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }),
          lookMs: 20, // not-policy: local polling interval
        });
        undo.push(() => door.close());
        const news: LineNews[] = [];
        const pad = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'ipad', name: 'Tablet', news: m => news.push(m) });
        undo.push(pad.stop);
        const digits = await wait(() => news.find(m => m.k === 'digits'), 'pairing digits');
        assert.ok(door.accept(digits.digits, { may: ['see', 'say'] }).ok, 'Expected guest pairing accepted');
        await wait(() => news.find(m => m.k === 'welcome'), 'tablet welcome');
        const sentence = 'Write a slogan for my shop';
        const id = pad.say(sentence);
        const answer = await wait(() => news.find(m => (m.k === 'ok' || m.k === 'no') && m.id === id), 'sentence accepted');
        assert.equal(answer.k, 'ok', `Expected sentence accepted; observed ${JSON.stringify(answer)}`);
        if (answer.k !== 'ok') throw new Error(`Expected ok; observed ${JSON.stringify(answer)}`);
        const job = await wait(() => store.list().find(w => w.id === answer.i), 'runner job');
        assert.equal(job.text, sentence, `Expected English sentence delivered unchanged; observed ${JSON.stringify(job.text)}`);

        ctx.recorder.event('tablet-english-pages', {
          pages: ['say', 'done', 'ask'],
          tableKeys: table.size,
          referencedKeys: referencedKeys.size,
          runnerSentence: job.text,
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(`Expected English tablet pages without Korean-owned sentences; observed ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      } finally {
        for (const stop of undo.reverse()) stop();
      }
    },
  },
];
