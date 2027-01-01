// CHAT-DELETES-A-FOLDER — the owner deletes a folder from the chat of a phone. The real listener, key file, chat server, Bash tool and disk. Made up: the folders,
// the secure chip of the phone, and what the AI wants to run.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makePhoneInvite } from '../../../auth/phone-keys.js';
import { PHONE_CLAIM_PATH } from '../../../nexus/api/phone-claim.js';
import { closedPlaceAvailable } from '../../../shell-primitive/closed-place.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { fingerPhone } from './finger-phone.js';
import { chat, chatWorld, until } from './PHONE-CHAT-YES-IS-REFUSED-HERE.js';

const id = 'CHAT-DELETES-A-FOLDER';
/** The runner of scenes keeps them in a closed place already, and macOS makes none inside another. The test beside this file runs the same scene without one. */
const closedPlaceWorks = (): boolean => closedPlaceAvailable() && Bun.spawnSync(['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)', '/usr/bin/true'], { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A folder is deleted from the chat only after a question that says what goes, and a signed yes is worth exactly this once',
  async run(ctx) {
    const root = ctx.universeRoot, before = process.env.HOME, home = realpathSync(mkdtempSync(join(tmpdir(), 'deletes-'))), w = await chatWorld(join(root, 'state'), home), open: { close(): void }[] = [];
    const at = (path: string) => join(home, path), put = (path: string, text = 'made up') => { mkdirSync(join(at(path), '..'), { recursive: true }); writeFileSync(at(path), text); };
    try {
      process.env.HOME = home;
      const finger = fingerPhone();
      const claimed = await fetch(w.own + PHONE_CLAIM_PATH, { method: 'POST', body: JSON.stringify({ device: 'iPhone', code: makePhoneInvite({ dir: join(root, 'state') }).code, finger: finger.given }) });
      const phone = await chat(w.own, (await claimed.json() as { token: string }).token), computer = await chat(w.own, w.key); open.push(phone, computer);
      const turn = async (command: string, meta: object = {}) => {
        const { sessionId } = await phone.call('session/new', { cwd: home, mcpServers: [] }) as { sessionId: string };
        w.nextCommand(command); const from = phone.asks.length; let over = false;
        const done = phone.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'go' }], _meta: { elanous: { chatWidgets: true }, ...meta } }).finally(() => { over = true; });
        void done.catch(() => undefined);
        return { done, asked: () => phone.asks.length - from, over: () => over, ask: (n: number) => until(() => phone.asks[from + n], `question ${n + 1}: ${command}`) };
      };
      const album = () => { put('album/a.txt', 'x'.repeat(1_500)); put('album/deep/b.txt', 'y'.repeat(500)); };
      const refusedAll: string[] = [];
      const refused = async (command: string, why: string, meta?: object) => {
        const t = await turn(command, meta); await until(() => t.over() || t.asked() > 0, command);
        assert.equal(t.asked(), 0, `nobody is asked: ${command}`);
        assert.ok(w.said().includes(why), `${command}: expected «${why}», saw ${w.said().slice(0, 400)}`); refusedAll.push(command);
      };

      // No: everything stays.
      album(); put('beside.txt');
      const no = await turn('rm -rf album'), question = await no.ask(0);
      assert.equal(question.needsFinger, true, 'a phone needs the finger');
      assert.ok(question.options.every((one) => one.kind !== 'allow_always'), 'there is no «always»');
      const ko = question.plain?.ko ?? '', en = question.plain?.en ?? '';
      assert.ok(ko.includes(`${at('album')} (파일 2개, 2.0 KB)`) && ko.includes('버전 관리(Git)를 하지 않는'), `the question says what goes: ${ko}`);
      assert.ok(en.includes(`${at('album')} (files: 2, 2.0 KB)`) && en.includes('cannot be undone'), `and in English: ${en}`);
      phone.say(question, 'reject_once'); await no.done; assert.ok(existsSync(at('album/deep/b.txt')), 'the no keeps it');

      // Yes: a press alone is nothing, the signature is.
      const yes = await turn('rm -rf album'); phone.say(await yes.ask(0), 'allow_once');
      const sign = (await yes.ask(1)).finger!; assert.ok(sign.text.includes(at('album')), 'the finger signs the full path'); assert.ok(existsSync(at('album/a.txt')), 'a press alone deletes nothing');
      const signed = finger.yes(sign); phone.say(await yes.ask(1), 'allow_once', signed); await yes.done;
      assert.equal(existsSync(at('album')), false, 'gone after the signed yes'); assert.ok(existsSync(at('beside.txt')), 'and only this');

      // The same yes a second time.
      album(); const twice = await turn('rm -rf album'); phone.say(await twice.ask(0), 'allow_once', signed);
      const fresh = await twice.ask(1); assert.ok(existsSync(at('album/a.txt')), 'one yes is one delete'); phone.say(fresh, 'reject_once'); await twice.done; assert.ok(existsSync(at('album/a.txt')));

      // Something came into the folder while the question stood: asked again, with the new number of files.
      const changed = await turn(`rm -rf '${at('album')}'`); phone.say(await changed.ask(0), 'allow_once'); const first = (await changed.ask(1)).finger!;
      put('album/just-came.txt'); phone.say(await changed.ask(1), 'allow_once', finger.yes(first));
      const once = await changed.ask(2); assert.ok(existsSync(at('album/just-came.txt')), 'nothing goes that was not asked about');
      assert.ok(once.plain?.ko.startsWith('묻는 동안') && once.plain.ko.includes('파일 3개'), `the second question says that it changed: ${once.plain?.ko}`);
      phone.say(once, 'allow_once'); phone.say(await changed.ask(3), 'allow_once', finger.yes((await changed.ask(3)).finger!)); await changed.done; assert.equal(existsSync(at('album')), false);

      // What git does not have yet.
      {
        const git = (folder: string, ...args: string[]) => assert.equal(Bun.spawnSync(['git', '-C', at(folder), '-c', 'user.name=x', '-c', 'user.email=x@example.test', ...args], { stdout: 'ignore', stderr: 'ignore' }).exitCode, 0, `git ${args[0]}`);
        const saved = (folder: string) => { put(`${folder}/kept.txt`); git(folder, 'init'); git(folder, 'add', '.'); git(folder, 'commit', '-m', 'one'); };
        const works = closedPlaceWorks(), unsaved = (n: number) => `저장 안 한 변경: ${works ? `${n}개` : '확인 못 했습니다'}`, only = (n: number) => `여기에만 있는 기록: ${works ? `${n}개` : '확인 못 했습니다'}`;
        const wordsOf = async (command: string) => { const t = await turn(command), words = (await t.ask(0)).plain?.ko ?? ''; phone.say(await t.ask(0), 'reject_once'); await t.done; return words; };
        saved('work'); put('work/new.txt'); put('work/kept.txt', 'changed');
        const own = await wordsOf('rm -rf work'); assert.ok(own.includes(`버전 관리(Git) 중이에요 (${unsaved(2)}, ${only(1)})`), own);
        const history = await wordsOf('rm -rf work/.git'); assert.ok(history.includes(`(${only(1)})`), `the history alone: ${history}`);
        // A plain folder that holds repositories: the only copy of a version is named, also when it lies deeper.
        saved('projects/deep/mine'); saved('projects/sent'); git('projects/sent', 'update-ref', 'refs/remotes/origin/main', 'HEAD'); put('projects/notes.txt');
        const plain = await wordsOf('rm -rf projects'); assert.ok(plain.includes('안에 Git 저장소가 2개') && plain.includes(`deep/mine (${unsaved(0)}, ${only(1)})`), plain);
        assert.ok(works ? !plain.includes('sent (') && plain.includes('사라질 기록이 없는 곳: 1개') : plain.includes(`sent (${unsaved(0)}, ${only(0)})`), plain);
        for (const more of ['a', 'b', 'c']) saved(`projects/${more}`);
        const many = await wordsOf('rm -rf projects'); assert.ok(many.includes('안에 Git 저장소가 5개') && many.includes(works ? ' 외 1개' : ' 외 2개'), many);
        for (const file of ['work/new.txt', 'projects/deep/mine/.git/HEAD', 'projects/deep/mine/kept.txt', 'projects/sent/.git/HEAD', 'projects/notes.txt']) assert.ok(existsSync(at(file)), `still there after the no: ${file}`);
      }

      // Never, and nobody is asked: the home folder, what holds it, keys, Elanous, links, and what does not name its folder.
      album(); put('.ssh/id_made_up'); put('project/.aws/x'); put('.elanous/x'); symlinkSync(at('album'), at('shortcut')); mkdirSync(at('real')); put('real/in/x.txt'); symlinkSync(at('real'), at('via'));
      for (const command of ['rm -rf ~/', `rm -rf ${home}`, `rm -rf ${join(home, '..')}`, 'rm -rf /', `rm -rf ${process.platform === 'darwin' ? '/Users' : '/home'}`, 'rm -rf /usr/local']) await refused(command, 'never deleted');
      for (const command of ['rm -rf .ssh', 'rm -rf project', 'rm -rf ~/.elanous', `rm -rf ${join(root, 'state')}`]) await refused(command, 'never deleted');
      await refused('rm -rf shortcut', 'is a link'); await refused('rm -rf via/in', 'Name that place'); await refused('rm -rf not-there', 'There is no');
      for (const command of ['rm -rf al*', 'rm -rf $HOME/album', 'rm -rf album && echo done', 'rm -rf album 2>/dev/null || true', 'rm -rf ..', 'rm -rf .', 'cd album; rm -rf deep']) await refused(command, 'Write the delete alone');
      // Work that nobody started here is refused by the guard, as before.
      await refused('rm -rf album', 'tool not run', { input_source: { kind: 'scheduled' } });
      // One started by another AI asks in the old way, and the guard still refuses it after a yes.
      const started = await turn('rm -rf album', { input_source: { kind: 'llm-tool' } }), old = await started.ask(0); assert.equal(old.plain?.ko?.includes('지울 것'), old.plain ? false : undefined);
      phone.say(old, 'allow_once'); phone.say(await started.ask(1), 'allow_once', finger.yes((await started.ask(1)).finger!)); await started.done; assert.ok(existsSync(at('album/a.txt')), 'a turn that no person started deletes nothing');
      for (const file of ['album/a.txt', '.ssh/id_made_up', 'project/.aws/x', '.elanous/x', 'real/in/x.txt', 'beside.txt']) assert.ok(existsSync(at(file)), `still there: ${file}`);

      // A delete that hides that it was refused: the AI is told outright, and the second call asks.
      if (closedPlaceWorks()) {
        const quiet = await turn('rm beside.txt 2>/dev/null || true'); await quiet.done; assert.equal(quiet.asked(), 0); assert.ok(existsSync(at('beside.txt')));
        assert.ok(w.said().includes('This delete did NOT happen'), `the AI hears it: ${w.said().slice(0, 600)}`);
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id); }
    finally { if (before === undefined) delete process.env.HOME; else process.env.HOME = before; for (const one of open) one.close(); await w.stop(); rmSync(home, { recursive: true, force: true }); }
  },
}];
