// TERMINAL-TOOL-OPENS-THE-PANES-SHELL — on Windows a line of the AI's terminal opens in the shell of the terminal panes: Git Bash when it is here, PowerShell
// only without it, and then each line needs a yes to exactly this line. Real: the chat server with its questions, the terminal tool, the registry and the
// choice of the shell. Made up: the name of the system, the program files (they stand as literal names in a folder of the scene) and the process itself.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askInWords } from '../../../acp/ask-in-words.js';
import { windowsTerminalShell } from '../../../platform/default-shell.js';
import { resolveSpawnShape, setPtyAdapterForTesting, unregisterPty } from '../../../pty-shell/registry.js';
import { terminalPowerShellLine, windowsLineShell } from '../../../platform/windows-line-shell.js';
import { buildPtyShellStartTool, dispatchPtyShellStart, TERMINAL_POWERSHELL_NOBODY_ASKED } from '../../../skills/tools/pty.js';
import { chat, chatWorld, until } from '../nexus/PHONE-CHAT-YES-IS-REFUSED-HERE.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'TERMINAL-TOOL-OPENS-THE-PANES-SHELL';
const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';
const LOOK = 'Get-Process | Sort-Object CPU', DELETE = "Remove-Item 'a.txt'", QUIET = "Set-Service 'x' -StartupType Disabled";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'On Windows the terminal of the AI opens the shell of the panes, and a line for PowerShell waits for a yes to exactly this line',
  async run(ctx) {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'terminal-shell-'))), was = process.cwd(), env = { ...process.env }, starts: { file: string; args: string[] }[] = [], open: string[] = [];
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const w = await chatWorld(join(ctx.universeRoot, 'state'), folder, { PtyShellStart: async (args) => {
      const done = await dispatchPtyShellStart(args); const pty = /process_id=(\S+)/.exec(done.output); if (pty) open.push(pty[1]!); return done;
    } });
    const person = await chat(w.own, w.key);
    try {
      const { sessionId } = await person.call('session/new', { cwd: folder, mcpServers: [] }) as { sessionId: string };
      process.chdir(folder); writeFileSync(PS, '');
      Object.assign(process.env, { PATH: '', SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files' });
      for (const name of ['SHELL', 'ELANOUS_GIT_BASH_PATH', 'LOCALAPPDATA']) delete process.env[name];
      setPtyAdapterForTesting((given) => { const shape = resolveSpawnShape(given); starts.push({ file: shape.file, args: shape.args }); return { pid: 1, write() {}, kill() {}, onData: () => ({ dispose() {} }), onExit: () => ({ dispose() {} }) }; });
      Object.defineProperty(process, 'platform', { ...real, value: 'win32' });
      const turn = async (args: object, answer: 'allow_once' | 'allow_always' | 'reject_once' = 'reject_once', meta: object = {}) => {
        w.nextCall('PtyShellStart', { yield_time_ms: 1, ...args });
        const from = person.asks.length; let over = false;
        const done = person.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'go' }], _meta: { elanous: { chatWidgets: true }, ...meta } }).finally(() => { over = true; });
        void done.catch(() => undefined);
        await until(() => over || person.asks.length > from, JSON.stringify(args));
        const ask = person.asks[from] ?? null; if (ask) person.say(ask, answer);
        await done; return { ask, asked: person.asks.length - from, said: w.said() };
      };
      const always = (one: { ask: { options: readonly { kind: string }[] } | null }) => one.ask!.options.some((o) => o.kind === 'allow_always');
      const pane = () => windowsTerminalShell({ quiet: true })!.path, tells = () => JSON.stringify(buildPtyShellStartTool());

      // No Git here: PowerShell, for the panes and for the tool, and the tool says so.
      assert.equal(pane(), PS); assert.equal(windowsLineShell().path, PS); assert.match(tells(), /opens in Windows PowerShell \(no Git Bash is here\)/);
      for (const line of [LOOK, DELETE, QUIET]) {
        const no = await turn({ cmd: line }); assert.equal(no.asked, 1, `asked about: ${line}`); assert.equal(always(no), false, `no «always»: ${line}`);
        assert.equal(starts.length, 0, `the no starts nothing: ${line}`);
      }
      assert.equal(askInWords('PowerShell', { command: DELETE })?.vars?.file, 'a.txt'); // what the page makes of the question, which carries the line as PowerShell
      await turn({ cmd: LOOK }, 'allow_once'); assert.deepEqual(starts, [{ file: PS, args: ['-NoLogo', '-Command', LOOK] }], 'the line as it stands, one argument');
      assert.equal((await turn({ cmd: LOOK })).asked, 1, 'one yes is one run'); assert.equal(starts.length, 1);
      for (const kind of ['scheduled', 'llm-tool']) assert.ok((await turn({ cmd: DELETE }, 'allow_once', { input_source: { kind } })).said.includes(TERMINAL_POWERSHELL_NOBODY_ASKED.slice(0, 25)), `${kind}: refused and said`);
      assert.ok((await dispatchPtyShellStart({ cmd: LOOK })).output.includes('NOT run'), 'the tool by itself runs none');
      assert.equal(starts.length, 1);

      // An «always» given to the terminal for programs never covers a line for PowerShell.
      const program = await turn({ cmd: 'word-reader', args: ["a b'c"] }, 'allow_always'); assert.ok(always(program)); assert.deepEqual(starts[1], { file: 'word-reader', args: ["a b'c"] });
      assert.equal((await turn({ cmd: 'word-reader', args: ['x'] })).asked, 0); const afterwards = starts.length;
      assert.equal((await turn({ cmd: QUIET })).asked, 1, 'asked in spite of the «always»'); assert.equal(starts.length, afterwards);

      // Git comes: the same line opens in Git Bash in both, and is a shell line as before.
      writeFileSync(BASH, '');
      assert.equal(pane(), BASH); assert.equal(windowsLineShell().path, BASH); assert.match(tells(), /opens in Git Bash: write sh/);
      await turn({ cmd: 'echo hello | cat' }, 'allow_once'); assert.deepEqual(starts.at(-1), { file: BASH, args: ['-c', 'echo hello | cat'] });
      // The caller may name one that is here; one that is not here is refused, never replaced.
      assert.equal(terminalPowerShellLine('PtyShellStart', { cmd: DELETE, shell: PS }), DELETE); assert.equal((await turn({ cmd: DELETE, shell: PS })).asked, 1, 'named PowerShell asks as well');
      const count = starts.length; await assert.rejects(dispatchPtyShellStart({ cmd: 'echo a b', shell: 'C:\\none\\bash.exe' }), /not found or not supported/); assert.equal(starts.length, count);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id); }
    finally {
      Object.defineProperty(process, 'platform', real); setPtyAdapterForTesting(null); for (const pty of open) unregisterPty(pty); process.chdir(was);
      for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
      Object.assign(process.env, env); person.close(); await w.stop(); rmSync(folder, { recursive: true, force: true });
    }
  },
}];
