// POWERSHELL-SESSION-STAYS — a PowerShell that stays open for one chat: variables, modules, functions and the folder of one script are there for the next.
//
// The program below is constant. Its first and only line of standard input is the name of a pipe that is open for one program and named at random; every
// script comes through that pipe, so a program that reads its input finds the end of it, as in a single run, and never the next script. When this service
// goes away the pipe closes and the PowerShell ends by itself. A script that is stopped, or runs out of time, takes its session with it, and the answer says so.
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { SHELL_KILL_GRACE_MS } from '../tool-runtime/shell-watchdog.js';
import { terminateTree } from '../shell-primitive/terminate-tree.js';

// No double quote in it: it is one argument of a process. char 30 cannot be typed and stands around the end of a step on both streams.
const HOST = String.raw`
  $ProgressPreference = 'SilentlyContinue'
  $ElanousUtf8 = [Text.UTF8Encoding]::new($false)
  [Console]::OutputEncoding = $ElanousUtf8
  $OutputEncoding = $ElanousUtf8
  if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }
  $ElanousPipe = [IO.Pipes.NamedPipeClientStream]::new('.', [IO.StreamReader]::new([Console]::OpenStandardInput(), $ElanousUtf8).ReadToEnd().Trim(), [IO.Pipes.PipeDirection]::InOut)
  $ElanousPipe.Connect(30000)
  $ElanousLines = [IO.StreamReader]::new($ElanousPipe, $ElanousUtf8)
  $ElanousHome = [IO.Path]::GetPathRoot([Environment]::SystemDirectory + [IO.Path]::DirectorySeparatorChar)
  while ($null -ne ($ElanousLine = $ElanousLines.ReadLine())) {
    $ElanousStep, $ElanousText = $ElanousLine.Split(' ')
    $ElanousText = $ElanousUtf8.GetString([Convert]::FromBase64String($ElanousText))
    $ElanousFaults = $null
    $ElanousTree = [Management.Automation.Language.Parser]::ParseInput($ElanousText, [ref]$null, [ref]$ElanousFaults)
    $ElanousCode = 0
    if ($ElanousFaults.Count) { $ElanousCode = 64; [Console]::Error.WriteLine('The script has a mistake, so nothing in it was run.'); foreach ($ElanousFault in $ElanousFaults) { [Console]::Error.WriteLine(('Line {0}, column {1}: {2}' -f $ElanousFault.Extent.StartLineNumber, $ElanousFault.Extent.StartColumnNumber, $ElanousFault.Message)) } }
    else {
      if ($ElanousTree.EndBlock.Unnamed) { $ElanousText += [Environment]::NewLine + '$ElanousWorked = $?' }
      $global:LASTEXITCODE = 0
      # A script finds .NET in its own folder, as in a single run; between two scripts the program stands in none, or Windows would refuse to delete or rename that folder.
      try { [Environment]::CurrentDirectory = (Get-Location -PSProvider FileSystem).ProviderPath } catch { }
      $ElanousWorked = $null
      $ElanousRun = [Management.Automation.PowerShell]::Create('CurrentRunspace').AddScript($ElanousText, $false)
      $ElanousRun.Commands.Commands[0].MergeMyResults('Error', 'Output')
      try { [void]$ElanousRun.AddCommand('Microsoft.PowerShell.Core\Out-Default').Invoke() } catch { $ElanousWorked = $false; $ElanousFault = $_; if ($_.Exception.InnerException.ErrorRecord) { $ElanousFault = $_.Exception.InnerException.ErrorRecord }; [Console]::Error.Write(($ElanousFault | Microsoft.PowerShell.Utility\Out-String)) }
      $ElanousRun.Dispose()
      [Environment]::CurrentDirectory = $ElanousHome
      if (-not $ElanousWorked -and ($LASTEXITCODE -or $null -ne $ElanousWorked)) { $ElanousCode = if ($LASTEXITCODE) { $LASTEXITCODE } else { 1 } }
    }
    [Console]::Error.Write([char]30 + $ElanousStep + [char]30)
    [Console]::Out.Write([char]30 + $ElanousStep + ' ' + $ElanousCode + ' ' + [Convert]::ToBase64String($ElanousUtf8.GetBytes((Get-Location).Path)) + [char]30)
  }
`;
export const KEPT_ARGS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-Command', HOST];

const MOST = 8; // not-policy: each holds about 60 MB; the one not used for the longest time makes room
const IDLE_MS = 30 * 60_000; // not-policy: a person thinks between two questions, and an unused PowerShell is no use to anybody
const MARK = 30; // not-policy: a sign of ASCII, the record separator

/** One script in the session, as a program of its own: it ends with its exit code, and `gone` says that the session ended with it. */
export interface Step extends EventEmitter { readonly pid?: number; readonly stdout: PassThrough; readonly stderr: PassThrough; readonly fresh: boolean; gone: boolean }
interface Kept { readonly child: ChildProcess; readonly write: (line: string) => void; readonly close: () => void; folder: string; step: { id: string; step: Step; left: number; code: number | null } | null; used: number; idle?: ReturnType<typeof setTimeout> }

const open = new Map<string, Kept>();
const keyOf = (chat: string, file: string): string => JSON.stringify([chat, file]);

/** Without `stop` PowerShell leaves by itself, and a program that a script opened for the person stays open. */
function end(key: string, kept: Kept, stop = !!kept.step): void {
  if (open.get(key) === kept) open.delete(key);
  clearTimeout(kept.idle);
  if (stop) void terminateTree(kept.child, { group: false, descendants: true, graceMs: SHELL_KILL_GRACE_MS });
  else kept.close();
}

/** The folder in which the next script of this chat starts, when its session is there. */
export const keptFolder = (chat: string, file: string): string | undefined => open.get(keyOf(chat, file))?.folder;

/** The chat is gone: so are its sessions. */
export function endKept(chat: string): void {
  for (const [key, kept] of open) if ((JSON.parse(key) as string[])[0] === chat) end(key, kept);
}

/** Passes on what the script writes and takes out the mark at its end. */
function listen(kept: Kept, stream: Readable | null, to: 'stdout' | 'stderr'): void {
  let held = Buffer.alloc(0);
  stream?.on('data', (chunk: Buffer) => {
    held = Buffer.concat([held, chunk]);
    for (let from = held.indexOf(MARK); from >= 0; from = held.indexOf(MARK)) {
      kept.step?.step[to].write(held.subarray(0, from)); held = held.subarray(from);
      const until = held.indexOf(MARK, 1), now = kept.step;
      if (until < 0) { if (held.length > 65_536) { now?.step[to].write(held); held = Buffer.alloc(0); } return; } // a folder's name is far shorter
      const [id, code, folder] = held.toString('utf8', 1, until).split(' ');
      if (!now || id !== now.id) { now?.step[to].write(held.subarray(0, 1)); held = held.subarray(1); continue; }
      held = held.subarray(until + 1);
      if (to === 'stdout') { now.code = Number(code); kept.folder = Buffer.from(folder ?? '', 'base64').toString('utf8') || kept.folder; }
      if (!--now.left) finish(kept, now.code);
    }
    if (held.length) { kept.step?.step[to].write(held); held = Buffer.alloc(0); }
  });
}

function finish(kept: Kept, code: number | null): void {
  const done = kept.step;
  if (!done) return;
  kept.step = null; kept.used = Date.now();
  let left = 2;
  for (const stream of [done.step.stdout, done.step.stderr]) { stream.once('close', () => { if (!--left) done.step.emit('close', code); }); stream.end(); }
}

/** Starts the script in the session of this chat, or says why not. `start` starts the program of a new session. */
export function keptStep(chat: string, file: string, cwd: string, script: string, start: () => ChildProcess): Step | string {
  const key = keyOf(chat, file), fresh = !open.has(key);
  let kept = open.get(key);
  if (kept?.step) return 'The kept PowerShell session of this chat is still busy with another script. Nothing was run.';
  if (!kept) {
    if (open.size >= MOST) {
      const [longest] = [...open].filter(([, one]) => !one.step).sort(([, a], [, b]) => a.used - b.used);
      if (!longest) return 'Too many PowerShell sessions are busy. Nothing was run. Run the script without keep.';
      end(...longest);
    }
    const name = `eln-ps-${randomUUID()}`, there = process.platform === 'win32' ? name : join(tmpdir(), `${name}.sock`), waiting: string[] = [];
    let pipe: Socket | null = null;
    const server = createServer((socket) => {
      if (pipe) { socket.destroy(); return; }
      pipe = socket; server.close();
      socket.on('error', () => { /* its end is seen at the process */ });
      for (const line of waiting.splice(0)) socket.write(line);
    });
    server.on('error', () => { /* then nobody connects, and the program ends by itself */ });
    server.listen(process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : there);
    let child: ChildProcess;
    try { child = start(); } catch (error) { server.close(); throw error; }
    const made: Kept = { child, folder: cwd, step: null, used: Date.now(), write: (line) => { if (pipe) pipe.write(line); else waiting.push(line); }, close: () => { if (pipe) pipe.end(); else child.kill(); } };
    kept = made; open.set(key, made);
    const over = (code: number | null): void => {
      if (open.get(key) === made) open.delete(key);
      clearTimeout(made.idle); server.close(); pipe?.destroy();
      if (made.step) { made.step.step.gone = true; finish(made, code || 1); }
    };
    listen(made, child.stdout, 'stdout'); listen(made, child.stderr, 'stderr');
    child.on('error', (error) => { made.step?.step.stderr.write(`PowerShell did not start: ${error.message}`); over(127); });
    child.on('close', over);
    child.stdin?.on('error', () => { /* it ended before it had read the name */ });
    child.stdin?.end(there);
  }
  const now = kept, id = randomUUID();
  const step = Object.assign(new EventEmitter(), { pid: now.child.pid, stdout: new PassThrough(), stderr: new PassThrough(), fresh, gone: false }) as Step;
  now.step = { id, step, left: 2, code: null };
  clearTimeout(now.idle);
  step.once('close', () => { if (open.get(key) === now) { now.idle = setTimeout(() => end(key, now), IDLE_MS); now.idle.unref?.(); } });
  now.write(`${id} ${Buffer.from(script, 'utf8').toString('base64')}\n`);
  return step;
}

/** Stops the script: the session goes with it. */
export function stopKept(chat: string, file: string): void {
  const key = keyOf(chat, file), kept = open.get(key);
  if (kept) { if (kept.step) kept.step.step.gone = true; end(key, kept, true); }
}
