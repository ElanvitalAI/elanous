// The chat of a Windows computer that asks for PowerShell: the real listener, chat server, questions and PowerShell tool, and a real PowerShell where the
// computer of the scene has one (TEST_PWSH, or `pwsh`). Without one a small program stands in for it: it takes the script from its standard input and
// knows only the few commands that the scenes send. In the scene of the versions it stands in always,
// and says itself which program was started.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchPowerShell, type PowerShellOptions } from '../../../skills/tools/powershell.js';
import { chat, chatWorld, until } from '../nexus/PHONE-CHAT-YES-IS-REFUSED-HERE.js';

const STAND_IN = `
const fs = require('node:fs'), text = await Bun.stdin.text(), say = (one) => console.log(one);
if (process.env.STAND_IN_FOR) say('I am ' + process.env.STAND_IN_FOR);
if (/eln-ps-[\\w-]+(\\.sock)?$/.test(text)) { // a kept session: its scripts come through the pipe of that name
  const pipe = require('node:net').connect(process.platform === 'win32' ? '\\\\\\\\.\\\\pipe\\\\' + text : text), mark = String.fromCharCode(30), held = {};
  require('node:readline').createInterface({ input: pipe }).on('line', (line) => {
    const [id, script] = line.split(' '), one = Buffer.from(script, 'base64').toString();
    for (const part of one.split('; ')) {
      let got;
      if (got = /^\\$(\\w+) = '([^']*)'$/.exec(part)) held[got[1]] = got[2];
      else if (got = /^"\\[\\$(\\w+)\\]"$/.exec(part)) say('[' + (held[got[1]] ?? '') + ']');
      else if (got = /^Set-Location '([^']+)'$/.exec(part)) process.chdir(got[1]);
      else if (/^while /.test(part)) return;
    }
    process.stderr.write(mark + id + mark); process.stdout.write(mark + id + ' 0 ' + Buffer.from(process.cwd()).toString('base64') + mark);
  }).on('close', () => process.exit(0));
  await new Promise(() => {});
}
for (const line of text.split('\\n')) {
  let got;
  if (/^if \\($/.test(line)) { console.error('The script has a mistake, so nothing in it was run.\\nLine 2, column 5: Missing condition in if statement.'); process.exit(64); }
  if (/Get-ChildItem/.test(line)) fs.readdirSync('.').forEach(say);
  else if (got = /Get-Content -Path '([^']+)'/.exec(line)) say(fs.readFileSync(got[1], 'utf8'));
  else if (got = /^Remove-Item '([^']+)'( -Recurse)?/.exec(line)) fs.rmSync(got[1], { recursive: !!got[2] });
  else if (got = /^Set-Content -Path '([^']+)' -Value '([^']*)'/.exec(line)) fs.writeFileSync(got[1], got[2]);
  else if (/^while /.test(line)) { fs.writeFileSync('pid.txt', String(process.pid)); setInterval(() => {}, 1000); await new Promise(() => {}); }
  else if (/WriteLine/.test(line)) say('한글 2 "quoted"');
  else if (got = /^exit (\\d+)/.exec(line)) process.exit(Number(got[1]));
}`;
const pwsh = process.env.TEST_PWSH ?? Bun.which('pwsh');
export const realPowerShell = !!pwsh && existsSync(pwsh);

type Machine = NonNullable<PowerShellOptions['machine']>;
export async function powerShellChat(state: string, choose?: Machine['choose']) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'powershell-chat-'))), started: string[][] = [], programs: string[] = [];
  const w = await chatWorld(state, folder, {
    PowerShell: (args, ctx) => dispatchPowerShell(args, { cwd: ctx.cwd, signal: ctx.signal, sessionId: ctx.sessionId, machine: {
      choose: choose ?? (() => ({ file: 'pwsh.exe', version: '7.6.11', error: undefined })),
      spawn: (file, given, options) => { started.push(given); programs.push(file); return realPowerShell && !choose ? spawn(pwsh!, given, options) : spawn(process.execPath, ['-e', STAND_IN], choose ? { ...options, env: { ...options.env!, STAND_IN_FOR: file.split(/[\\/]/u).at(-1)! } } : options); },
    } }),
  });
  const person = await chat(w.own, w.key), { sessionId } = await person.call('session/new', { cwd: folder, mcpServers: [] }) as { sessionId: string };
  return {
    folder, started, /** which program was asked for */ programs, said: w.said, at: (name: string) => join(folder, name), has: (name: string) => existsSync(join(folder, name)),
    /** One turn whose AI calls the tool with this script; `answer` = what the person presses. Null: nobody was asked. */
    async turn(command: string, answer: 'allow_once' | 'reject_once' = 'reject_once', more: { args?: object; meta?: object } = {}) {
      w.nextCall('PowerShell', { command, ...more.args });
      const from = person.asks.length; let over = false;
      const done = person.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'go' }], _meta: { elanous: { chatWidgets: true }, ...more.meta } }).finally(() => { over = true; });
      void done.catch(() => undefined);
      await until(() => over || person.asks.length > from, command);
      const ask = person.asks[from] ?? null;
      if (ask) person.say(ask, answer);
      await done;
      return { ask, asked: person.asks.length - from, said: w.said() };
    },
    async stop() { person.close(); await w.stop(); rmSync(folder, { recursive: true, force: true }); },
  };
}
