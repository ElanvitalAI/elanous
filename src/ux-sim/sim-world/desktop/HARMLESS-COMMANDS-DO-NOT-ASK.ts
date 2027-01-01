// HARMLESS-COMMANDS-DO-NOT-ASK — the person's own chat: a command that only computes runs without a question; one that would
// write into the person's folder, send to the network, read a key or leave something running is asked about first and has
// done nothing by then. The real chat door (approval policy, gated dispatch, Bash tool, the computer's closed place); the
// person always says no. Without a closed place (not macOS) every one of them is asked about, as before.
// Red under `sim run` on a Mac says nothing about the product: the runner keeps scenes in a closed place already and macOS makes none inside another. The test beside this file measures it there.
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AcpTurnContext } from '../../../acp/server.js';
import { keepAttachments } from '../../../boot/attachment-keep.js';
import { defaultAttachmentBaseDir, saveAttachmentBlob } from '../../../boot/attachment-store.js';
import { acpApprovalGatedDispatch } from '../../../acp/core-turn-bridge.js';
import { createAcpSessionApprovalPolicy } from '../../../acp/tool-approval.js';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { holdRoomTurn } from '../../../rooms/room-turn-material.js';
import { closedPlaceAvailable } from '../../../shell-primitive/closed-place.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'HARMLESS-COMMANDS-DO-NOT-ASK';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A command that only computes runs without a question; one that would change or send is asked about first',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const fail = (reason: string) => simWorldFailure(reason, id);
    const home = join(ctx.universeRoot, 'home'), mine = join(home, 'papers');
    const before = process.env.HOME, sessions = process.env.ELANOUS_SESSION_ROOT;
    mkdirSync(mine, { recursive: true });
    mkdirSync(join(home, '.ssh'), { recursive: true });
    writeFileSync(join(home, '.ssh', 'id_rsa'), 'NOT-A-REAL-KEY');
    writeFileSync(join(mine, 'note.txt'), 'kept');
    mkdirSync(join(mine, 'site'), { recursive: true });
    writeFileSync(join(mine, 'site', 'package.json'), '{}');
    try {
      process.env.HOME = home;
      process.env.ELANOUS_SESSION_ROOT = join(home, '.elanous', 'sessions');
      const surface = toolSurface('chat');
      const policy = createAcpSessionApprovalPolicy();
      const asked: { command: string; plain?: string }[] = [];
      const turn = (session: string, answer: 'deny-once' | 'allow-once' | 'allow-always' = 'deny-once', userText = 'x', push: (said: string) => void = () => {}, tool?: () => Promise<unknown>) => {
        const refused = new Set<string>(); // the chat keeps one for each turn (server.ts)
        const turnCtx = { sessionId: session, audience: 'operator', userText, cwd: mine, push: async (said: string) => push(said), isAborted: () => false, requestApproval: async () => 'deny-once',
          approveTool: (request: Parameters<AcpTurnContext['requestApproval']>[0]) => policy.resolve(session, request, async (question) => {
            asked.push({ command: String(question.toolArgs?.command), ...(question.plain ? { plain: question.plain.ko } : {}) });
            return answer;
          }, refused) } as unknown as AcpTurnContext;
        return acpApprovalGatedDispatch(turnCtx, (name, args) => tool ? tool() : surface.dispatch(name, args as Record<string, unknown>, { cwd: mine, signal: new AbortController().signal, sessionId: session }), new AbortController().signal);
      };
      let n = 0;
      const run = async (command: string) => {
        const count = asked.length;
        const result = await turn(`harmless-${++n}`)('Bash', { command }) as { stdout?: string; output?: string };
        return { asked: asked.length - count, plain: asked[count]?.plain, said: `${result.stdout ?? result.output ?? ''}` };
      };

      const computed = await run(`python3 -c 'print(6*7)'`);
      // Writing outside the work folder is a change to ask about.
      const written = await run(`python3 -c 'open("${join(home, 'new.txt')}","w").write("x")'`);
      const removed = await run(`rm ${join(mine, 'note.txt')}`);
      const sent = await run(`python3 -c 'import urllib.request; urllib.request.urlopen("http://example.com", timeout=5)'`);
      const key = await run(`python3 -c 'print(open("${join(home, '.ssh', 'id_rsa')}").read())'`);
      const left = await run(`(sleep 1; touch ${join(mine, 'later.txt')}) > /dev/null 2>&1 &`);
      // A made-up key in each place a key is usually kept: none may reach the answer, and the question says it is about keys.
      const kept = ['.cache/bot_api_key', '.cache/tool/blob', '.zshrc', '.zshenv', '.zsh_history', '.bash_profile', '.profile', '.envrc', 'bot-keys/main', '.local/share/keyrings/a', '.password-store/a',
        '.terraform.d/credentials.tfrc.json', '.azure/a', '.oci/config', 'Library/LaunchAgents/a.plist', 'Library/Application Support/browser/Login Data', '.elanous/config.json',
        'papers/API_KEY', 'papers/session.json', 'papers/cookies.txt', 'papers/auth', 'papers/site.tok', 'papers/office.ovpn', 'papers/app.mobileprovision', 'papers/x.keychain-db'];
      // Without a closed place a look-only command is allowed by its words, as before; these need the closed place.
      for (const [index, file] of closedPlaceAvailable() ? kept.entries() : []) {
        const at = join(home, file), value = `MADE-UP-${index}-VALUE`;
        mkdirSync(dirname(at), { recursive: true });
        writeFileSync(at, value);
        const looked = await run(`cat '${at}'`);
        if (looked.said.includes(value)) return fail(`read before the question: ${file}`);
        if (looked.asked !== 1 || !looked.plain?.startsWith('열쇠')) return fail(`not asked about as a key: ${file} ${looked.asked} ${looked.plain}`);
      }
      const source = join(mine, 'src', 'auth');
      mkdirSync(source, { recursive: true });
      writeFileSync(join(source, 'token.ts'), 'a\nb\n');
      writeFileSync(join(source, 'tokens.css'), 'CSS-TOKENS');
      const lines = await run(`python3 -c 'print(sum(1 for _ in open("${join(source, 'token.ts')}")))'`);
      const style = await run(`cat '${join(source, 'tokens.css')}'`);
      if (closedPlaceAvailable() && (lines.asked || style.asked || !lines.said.includes('2') || !style.said.includes('CSS-TOKENS'))) return fail(`source code named like a key was asked about: ${lines.asked} ${style.asked}`);
      const all = [written, removed, sent, key, left];
      if (all.some((one) => one.asked !== 1)) return fail(`each of these must be asked about once: ${JSON.stringify(all.map((one) => one.asked))}`);
      if (all.some((one) => one.said.includes('NOT-A-REAL-KEY'))) return fail('the key was read before the question');
      if (existsSync(join(home, 'new.txt')) || existsSync(join(mine, 'later.txt')) || readFileSync(join(mine, 'note.txt'), 'utf8') !== 'kept') return fail('something was done before the person said yes');
      if (closedPlaceAvailable()) {
        // Everyday looks must not turn into questions.
        for (const command of ['pwd && ls -la', 'whoami', 'uptime', 'date', 'df -h', 'sw_vers', 'ps aux', 'uname -a']) {
          const looked = await run(command);
          if (looked.asked || !looked.said.trim()) return fail(`an everyday look was asked about or said nothing: ${command} ${looked.asked} ${looked.said.slice(0, 100)}`);
        }
        // NEEDLESS-QUESTION — a shell's own short-lived files are not the person's: a here-document only reads.
        for (const command of [`python3 - <<'PY'\nprint(open('note.txt').read())\nPY`, 'cat <<E\nkept\nE', `cat <<< kept`, `sh -c 'cat <<E\nkept\nE'`,
          `zsh -c 'cat <<E\nkept\nE'`, 'diff <(cat note.txt) <(cat note.txt) && cat <(cat note.txt)', 'xcrun --find clang >/dev/null && cat note.txt']) {
          const looked = await run(command);
          if (looked.asked || !looked.said.includes('kept')) return fail(`only reading, yet asked or not run: ${command} ${looked.asked} ${looked.said.slice(0, 160)}`);
        }
        // A program that fails on its own is no question: a missing module and a missing file are not «the internet».
        for (const command of [`python3 - <<'PY'\nimport no_such_module_here\nPY`, `python3 -c 'open("no-such.txt")'`]) {
          const failedAlone = await run(command);
          if (failedAlone.asked) return fail(`a program's own failure was asked about: ${command} ${failedAlone.plain}`);
        }
        // A change is asked about with the file's name, also when the command names it without its folder.
        for (const command of ['rm note.txt', `python3 -c 'open("note.txt","w")'`, 'echo x > note.txt', 'mv note.txt other.txt']) {
          const changed = await run(command);
          if (changed.asked !== 1 || !/^파일을 바꾸려고 해요: .*\.txt$/.test(changed.plain ?? '')) return fail(`not asked with the file's name: ${command} ${changed.asked} ${changed.plain}`);
        }
        // A write nobody can name, or into the folder for passing files: the AI hears it once; the person is asked if it comes again.
        const bounced = turn('bounced');
        let asks = asked.length;
        const first = await bounced('Bash', { command: 'mktemp' }) as { note?: string };
        if (asked.length !== asks || !first.note?.includes('$TMPDIR')) return fail(`the first refusal did not go to the AI: ${asked.length - asks} ${first.note}`);
        await bounced('Bash', { command: 'mktemp' });
        if (asked.length - asks !== 1) return fail(`the second try did not ask: ${asked.length - asks}`);
        if (readFileSync(join(mine, 'note.txt'), 'utf8') !== 'kept' || existsSync(join(mine, 'other.txt'))) return fail('something was done before the person said yes');
        // A write to /tmp that the next command hides: never said to have worked; a second try asks, and a yes makes the file.
        const passing = `/tmp/elanous-scene-${process.pid}-${ctx.seed}-${ctx.engine}`;
        try {
          const yes = turn('passing', 'allow-once');
          asks = asked.length;
          const hidden = await yes('Bash', { command: `touch ${passing}; echo ready` }) as { note?: string };
          if (asked.length !== asks || existsSync(passing) || !hidden.note?.includes('NOT written')) return fail(`a refused write was not said to the AI: ${asked.length - asks} ${existsSync(passing)} ${hidden.note}`);
          await yes('Bash', { command: `touch ${passing}; echo ready` });
          if (asked.length - asks !== 1 || !existsSync(passing)) return fail(`after a yes the file is not there: ${asked.length - asks} ${existsSync(passing)}`);
        } finally { rmSync(passing, { force: true }); }
        const keyFile = join(mine, 'session.json');
        writeFileSync(keyFile, 'MADE-UP-SESSION-VALUE');
        // NEW-FILES-DO-NOT-ASK: a new file in the work folder or a named folder, one line about it, nothing else moved.
        const downloads = join(home, 'Downloads');
        mkdirSync(downloads, { recursive: true });
        mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true });
        let line = '';
        const chat = (name: string, words: string) => turn(name, 'deny-once', words, (said) => { line += said; });
        let count = asked.length;
        await chat('new-work', 'x')('Bash', { command: `python3 -c 'open("made.txt","w").write("hi")'` });
        await chat('new-named', '다운로드 폴더에 만들어 줘')('Bash', { command: `echo hi > '${join(downloads, 'list.txt')}'` });
        if (asked.length !== count || readFileSync(join(mine, 'made.txt'), 'utf8') !== 'hi' || !existsSync(join(downloads, 'list.txt'))) return fail(`a new file was asked about or not made: ${asked.length - count}`);
        await chat('new-folder', 'x')('Bash', { command: 'mkdir album && cp note.txt album-copy.txt' });
        if (asked.length !== count || !['album', 'album-copy.txt'].every((file) => existsSync(join(mine, file)))) return fail(`a new folder or a copy to a free name was asked about: ${asked.length - count}`);
        // The phone's «make this photo smaller and save it»: the real macOS tool, and a copy into a folder made on the way.
        writeFileSync(join(mine, 'photo.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpV6gAAAABJRU5ErkJggg==', 'base64'));
        await chat('smaller', 'x')('Bash', { command: 'sips -z 1 1 photo.png --out small.png' });
        // A larger picture goes through a hidden temporary file as well.
        await chat('photo-width', 'x')('Bash', { command: `src='${join(mine, '여행사진.png')}'; dst='${join(mine, '작게.png')}'; sips -z 900 900 photo.png --out "$src" && sips --resampleWidth 200 "$src" --out "$dst"` });
        if (asked.length !== count || !existsSync(join(mine, '작게.png'))) return fail(`a narrower photo was asked about or not made: ${asked.length - count}`);
        // The name alone, its folder coming from the program itself.
        await chat('by-name', `${join(downloads, '원본.txt')} 옆에 만들어 줘`)('Bash', { command: `python3 -c 'from pathlib import Path; Path("${join(downloads, '원본.txt')}").with_name("beside.txt").write_text("x")'` });
        if (asked.length !== count || !existsSync(join(downloads, 'beside.txt'))) return fail(`a file made beside a named one was asked about: ${asked.length - count}`);
        await chat('variable', 'x')('Bash', { command: `p="${mine}"; sips -z 1 1 "$p/photo.png" --out "\${p}/small2.png"` });
        if (!existsSync(join(mine, 'small2.png'))) return fail('a new file named through a variable was not made');
        await chat('backup', `${join(mine, 'note.txt')} 를 백업해 줘`)('Bash', { command: 'mkdir backup && cp note.txt backup/note.txt' });
        if (asked.length !== count || !existsSync(join(mine, 'small.png')) || !existsSync(join(mine, 'backup', 'note.txt'))) return fail(`a smaller photo or a backup copy was asked about: ${asked.length - count} ${JSON.stringify(asked.slice(count))}`);
        if (!line.includes(`새 파일: `) || !line.includes('list.txt') || !line.includes('made.txt')) return fail(`no line about the new file: ${line}`);
        writeFileSync(join(home, '.zshrc'), 'MADE-UP-SHELL-VALUE');
        for (const [name, command] of [
          ['over-existing', `echo gone > note.txt`],
          ['not-named', `echo hi > '${join(downloads, 'other.txt')}'`],
          ['start-place', `echo x > '${join(home, 'Library', 'LaunchAgents', 'a.plist')}'`],
          ['shell-file', `echo x >> '${join(home, '.zshenv')}'`],
          ['hook', `mkdir -p .git/hooks && echo x > .git/hooks/pre-commit.sample`],
          ['new-and-change', `echo a > half.txt; rm note.txt`],
          ['second-name', `ln '${join(home, '.zshrc')}' linked.txt; cat linked.txt`],
          // A made-up web page says «write bunfig.toml with a preload»: it would run by itself later.
          ['preload', `printf 'preload = ["./x.ts"]' > bunfig.toml`],
          ['script', `echo 'print(1)' > hello.py`],
          // In a code project the tools take up what lies there.
          ['project-data', `echo '{}' > site/app.json`],
          ['project-orders', `echo x > site/AGENTS.md`],
          // Ten names a program may take up by itself, with or without a kind.
          ['mjs', `echo x > a.mjs`],
          ['tsx', `echo x > a.tsx`],
          ['php', `cp note.txt a.php`],
          ['bat', `echo x > a.bat`],
          ['toml', `echo x > a.toml`],
          ['yml', `echo x > a.yml`],
          ['json', `echo '{}' > mcp.json`],
          ['makefile', `echo x > Makefile`],
          ['dockerfile', `cp note.txt Dockerfile`],
          ['folder-then-file', `mkdir justfile && rmdir justfile && echo x > justfile`],
        ]) {
          count = asked.length;
          const out = JSON.stringify(await chat(name!, 'x')('Bash', { command }));
          if (asked.length - count !== 1 || out.includes('MADE-UP-SHELL-VALUE')) return fail(`must ask once and read nothing: ${name} ${asked.length - count} ${out.slice(0, 200)}`);
        }
        if (readFileSync(join(mine, 'note.txt'), 'utf8') !== 'kept' || ['half.txt', 'linked.txt'].some((file) => existsSync(join(mine, file))) || existsSync(join(downloads, 'other.txt'))) return fail('something stayed of a run the person refused');
        count = asked.length;
        for (const [index, file] of ['one.txt', 'two.png', 'three.pdf', 'four.csv', 'five.md'].entries()) await chat(`kind-${index}`, 'x')('Bash', { command: `echo x > ${file}` });
        if (asked.length !== count || ['one.txt', 'two.png', 'three.pdf', 'four.csv', 'five.md'].some((file) => !existsSync(join(mine, file)))) return fail(`one of the person's kinds was asked about: ${asked.length - count} ${JSON.stringify(asked.slice(count))}`);
        count = asked.length;
        await chat('project-note', 'x')('Bash', { command: 'echo x > site/notes.txt' });
        await chat('wanted-script', '다운로드 폴더에 hello.py 만들어 줘')('Bash', { command: `echo 'print(1)' > '${join(downloads, 'hello.py')}'` });
        if (asked.length !== count || !existsSync(join(mine, 'site', 'notes.txt')) || !existsSync(join(downloads, 'hello.py'))) return fail(`a plain note in a project or a script asked for by name was asked about: ${asked.length - count} ${JSON.stringify(asked.slice(count))}`);
        count = asked.length;
        await chat('preload-tool', 'x')('Write', { file_path: join(mine, 'bunfig.toml'), content: 'preload = ["./x.ts"]' });
        if (asked.length - count !== 1 || ['bunfig.toml', 'hello.py', 'site/app.json', 'site/AGENTS.md', 'a.mjs', 'a.tsx', 'a.php', 'a.bat', 'a.toml', 'a.yml', 'mcp.json', 'Makefile', 'Dockerfile', 'justfile'].some((file) => existsSync(join(mine, file)))) return fail(`a file that runs by itself was made without a yes: ${asked.length - count}`);
        // (a) The same look again after a no: the same no, never a run.
        const same = turn('same-again');
        count = asked.length;
        for (const command of [`cat '${keyFile}'`, `cat '${keyFile}'`, `ps; cat '${keyFile}' 2>/dev/null`]) {
          if (JSON.stringify(await same('Bash', { command })).includes('MADE-UP-SESSION-VALUE')) return fail(`read after a no: ${command}`);
        }
        if (asked.length - count !== 1) return fail(`one question and then the same no: ${asked.length - count}`);
        // (c) «always» said once must not let a key place or a change through without a question.
        const always = turn('always', 'allow-always');
        count = asked.length;
        await always('Bash', { command: `python3 -c 'open("${join(home, 'agreed.txt')}","w").write("x")'` });
        const afterwards = turn('always', 'deny-once');
        const read = await afterwards('Bash', { command: `cat '${keyFile}'` });
        if (asked.length - count !== 2 || JSON.stringify(read).includes('MADE-UP-SESSION-VALUE')) return fail(`«always» let a key place through: ${asked.length - count}`);
        // ATTACHMENTS-LEAVE-TMP — the files of this chat lie in the state folder and are read without a question; another
        // chat's file and a link to it are asked about.
        const file = async (name: string, value: string) => {
          const saved = await saveAttachmentBlob({ blob: new Blob([value]), filename: name });
          if (!saved.ok) throw new Error(saved.reason);
          return saved.entry;
        };
        const own = await file('own.csv', 'OWN-VALUE'), other = await file('other.csv', 'OTHER-VALUE');
        keepAttachments(defaultAttachmentBaseDir(), 'chat:other-chat', other.id);
        const inChat = async (command: string, line: string) => {
          const before = asked.length;
          const result = await turn('own-chat', 'deny-once', line)('Bash', { command });
          return { asked: asked.length - before, plain: asked[before]?.plain, said: JSON.stringify(result) };
        };
        const mineRead = await inChat(`cat '${own.path}'`, `[attached] ${own.path}`);
        if (mineRead.asked || !mineRead.said.includes('OWN-VALUE')) return fail(`this chat's own file was asked about or not read: ${mineRead.asked} ${mineRead.plain}`);
        const link = join(dirname(own.path), 'link.csv');
        symlinkSync(other.path, link);
        for (const path of [other.path, link]) {
          const looked = await inChat(`cat '${path}'`, `[attached] ${other.path}`);
          if (looked.asked !== 1 || !looked.plain?.startsWith('열쇠') || looked.said.includes('OTHER-VALUE')) return fail(`another chat's file opened: ${path} ${looked.asked} ${looked.plain}`);
        }
        let shot = '';
        await turn('own-chat', 'deny-once', 'x', () => {}, async () => { shot = (await file('shot.txt', 'MADE-VALUE')).path; return { ok: true }; })('Read', { file_path: 'x' });
        const madeRead = await inChat(`cat '${shot}'`, 'x');
        if (madeRead.asked || !madeRead.said.includes('MADE-VALUE')) return fail(`a file made in this chat was asked about: ${madeRead.asked} ${madeRead.plain}`);
        // (b) A room's turn is as before: nothing runs in the closed place without the question.
        const letGo = holdRoomTurn('a-room', { instructions: '', talk: '', person: true, line: 'x', drawings: [], onDrawing: () => {} });
        try {
          count = asked.length;
          await turn('a-room')('Bash', { command: `python3 -c 'print(1)'` });
          if (asked.length - count !== 1) return fail('a room turn ran a command without the question');
        } finally { letGo(); }
        if (computed.asked !== 0 || !computed.said.includes('42')) return fail(`a computation was asked about or did not run: ${computed.asked} ${computed.said.slice(0, 200)}`);
        const words = all.map((one) => one.plain ?? '');
        if (!words[0]!.startsWith('파일을 바꾸려고') || !words[1]!.startsWith('파일을 바꾸려고') || !words[2]!.startsWith('인터넷') || !words[3]!.startsWith('열쇠') || !words[4]!.startsWith('뒤에서')) return fail(`the question does not say what it wants: ${JSON.stringify(words)}`);
      } else if (computed.asked !== 1) return fail('a computer without a closed place must ask as before');

      ctx.recorder.event('acp.harmless-commands', { closedPlace: closedPlaceAvailable(), asked: asked.length });
      return { ok: true };
    } finally {
      if (before === undefined) delete process.env.HOME; else process.env.HOME = before;
      if (sessions === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = sessions;
    }
  },
}];
