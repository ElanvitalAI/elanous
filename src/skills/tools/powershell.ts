// WIN-POWERSHELL-TOOL-ASKS-LIKE-BASH — one PowerShell script on the person's Windows computer, for the chat there.
//
// What only looks (src/win-powershell/reading.ts) runs at once: not the text as it came, but the same commands written out in full, with modules loaded
// from PowerShell's own folder alone, so that no alias, function or module of the person's can stand behind a name. Everything else runs only after a
// yes to exactly this script (folder-delete.ts holds it for one run). Where nobody could say yes it does not run.
// The script goes in by stdin and never stands in the arguments of a process. A mistake in its grammar is said, with its line, before anything runs.
// 세 얼굴: 관측 = `tool.powershell ran` (names of looking commands, never the script) / 판단 근거 = reading.ts / 인계 = the question, or one line why not.
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { LLMToolSpec } from '../../llm/tool-spec.js';
import { debug } from '../../debug/log.js';
import { createSeqTracker, makeEnvelope, type FeedbackEnvelope } from '../../feedback/envelope.js';
import { harnessCommandWriteReject, notifyHarnessCommandStart } from '../../harness/harness-write-boundary.js';
import { withGitLimiterForShellLine } from '../../harness/git-limiter.js';
import { windowsPowerShellEnv } from '../../platform/win-powershell-child.cjs';
import { takeAgreedDelete } from '../../shell-primitive/folder-delete.js';
import { massKillRefusal, massKillTrap } from '../../shell-primitive/mass-kill-trap.js';
import { gateShellCommand } from '../../shell-primitive/runtime.js';
import { terminateTree } from '../../shell-primitive/terminate-tree.js';
import { wideSearchRefusal, wideSearchTrap } from '../../shell-primitive/wide-search-trap.js';
import { SHELL_KILL_GRACE_MS, clampShellTimeoutMs, createShellWatchdog, reportShellWatchdog, resolveShellStallMs } from '../../tool-runtime/shell-watchdog.js';
import { registerOwnedChildPid } from '../../tui/defunct-reaper.js';
import { choosePowerShell, type PowerShellEdition } from '../../win-powershell/edition.js';
import { onlyLooks, shownScript } from '../../win-powershell/reading.js';
import { asWritten } from '../../win-powershell/text-of-file.js';
import { KEPT_ARGS, keptFolder, keptStep, stopKept, type Step } from '../../win-powershell/kept.js';
import type { BashResult } from './index.js';

// These programs are constant. No double quote in them: each is one argument of a process.
const READ = [
  "$ProgressPreference = 'SilentlyContinue'", '$ElanousUtf8 = [Text.UTF8Encoding]::new($false)', '[Console]::OutputEncoding = $ElanousUtf8', '$OutputEncoding = $ElanousUtf8',
  "if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }",
  '$ElanousText = [IO.StreamReader]::new([Console]::OpenStandardInput(), $ElanousUtf8).ReadToEnd()',
].join('; ');
const RUN = [READ,
  '$ElanousFaults = $null', '$ElanousTree = [Management.Automation.Language.Parser]::ParseInput($ElanousText, [ref]$null, [ref]$ElanousFaults)',
  "if ($ElanousFaults.Count) { [Console]::Error.WriteLine('The script has a mistake, so nothing in it was run.'); foreach ($ElanousFault in $ElanousFaults) { [Console]::Error.WriteLine(('Line {0}, column {1}: {2}' -f $ElanousFault.Extent.StartLineNumber, $ElanousFault.Extent.StartColumnNumber, $ElanousFault.Message)) }; exit 64 }",
  // Whether its last command worked is asked inside the script: 5.1 forgets it on the way out.
  'if ($ElanousTree.EndBlock.Unnamed) { $ElanousText += [Environment]::NewLine + \'$ElanousWorked = $?\' }',
  '$ElanousWorked = $true', '. ([ScriptBlock]::Create($ElanousText))', 'if (-not $ElanousWorked) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }',
].join('; ');
const LOOK = [READ,
  "$PSModuleAutoLoadingPreference = 'None'",
  "foreach ($ElanousPart in 'Management', 'Utility') { Microsoft.PowerShell.Core\\Import-Module -Name ([IO.Path]::Combine($PSHOME, 'Modules', 'Microsoft.PowerShell.' + $ElanousPart, 'Microsoft.PowerShell.' + $ElanousPart + '.psd1')) }",
  '& ([ScriptBlock]::Create($ElanousText))',
].join('; ');

/** Each line is laid out by itself: one table for two kinds of things loses the second. Wide, so that no name is cut. */
const laidOut = (full: string): string => full.split('\n').map((line) => `${line} | Microsoft.PowerShell.Utility\\Out-String -Stream -Width 300`).join('\n');

const OUTPUT_MAX = 200_000; // not-policy: the same as Bash
export const POWERSHELL_NOBODY_ASKED = 'This script was NOT run: more than looking needs a yes from the person of this computer, in their own chat, and here nobody could be asked. Do not try another way. Say what is left to do.';

export function buildPowerShellTool(): LLMToolSpec {
  return {
    name: 'PowerShell',
    description: 'Run a ONE-SHOT PowerShell script on this Windows computer (runs, returns output, errors, exit code and the PowerShell version; nothing of the session stays, unless keep is true). '
      + 'Use it for Windows work: files, programs, settings, services, the registry of this user. Commands that only look (Get-ChildItem, Get-Content, Get-Process and the like, written plainly without variables) run at once; '
      + 'everything else asks the person first, so do one thing per call and write the full path of a file you change or delete.',
    parameters: {
      type: 'object', required: ['command'],
      properties: {
        command: { type: 'string', description: 'The complete PowerShell script, as it is: several lines and any quotes are fine.' },
        version: { type: 'string', enum: ['5.1', '7'], description: 'Only when the script needs one version. PowerShell 7 is used unless the script or its module asks for 5.1.' },
        timeout: { type: 'number', description: 'Longest time in milliseconds.' },
        keep: { type: 'boolean', description: 'True: the script runs in a PowerShell that stays open for this chat. Its variables, functions, modules and folder are there for the next script with keep. Such a script always asks the person. Leave it out when nothing has to stay.' },
      },
    },
  };
}

export interface PowerShellOptions {
  readonly cwd: string;
  readonly signal?: AbortSignal;
  readonly sessionId?: string;
  readonly toolCallId?: string;
  readonly emitFeedback?: (envelope: FeedbackEnvelope) => void;
  readonly stallMs?: number;
  readonly maxOutputChars?: number;
  /** The computer in a test. Never from the arguments of the tool. */
  readonly machine?: { readonly choose: (script: string, version?: PowerShellEdition) => ReturnType<typeof choosePowerShell>; readonly spawn: (file: string, args: string[], options: SpawnOptions) => ChildProcess; readonly codePage?: () => number | null };
}
export type PowerShellResult = BashResult & { readonly version: string | null };

/** What the person sees while it runs: the same lines as for Bash. */
function progress(opts: PowerShellOptions): (phase: 'start' | 'delta' | 'end', stream: 'stdout' | 'stderr' | 'generic', lines: string[], exitCode?: number | null) => void {
  const { sessionId, emitFeedback: emit, toolCallId } = opts;
  if (!sessionId || !emit) return () => {};
  const seq = createSeqTracker(), blockId = `${sessionId}:powershell:${toolCallId ?? Date.now().toString(36)}`;
  return (phase, stream, lines, exitCode) => {
    try {
      emit(makeEnvelope({ kind: 'tool.progress', sessionId, blockId, phase, payload: { stream, lines, ...(phase === 'end' && typeof exitCode === 'number' ? { exitCode } : {}) },
        asciiFallback: lines.slice(-3).map((line) => `[${stream}] ${line}`), ...(toolCallId ? { parentToolCallId: toolCallId } : {}) }, seq));
    } catch { /* showing it never breaks the work */ }
  };
}

export async function dispatchPowerShell(args: Record<string, unknown>, opts: PowerShellOptions): Promise<PowerShellResult> {
  const script = typeof args.command === 'string' ? args.command : '';
  const not = (text: string, more: Partial<PowerShellResult> = {}): PowerShellResult => ({ stdout: '', stderr: text, output: text, exitCode: 1, version: null, timedOut: false, aborted: false, durationMs: 0, ...more });
  if (!script.trim()) return not('No script supplied.');
  if (args.version !== undefined && args.version !== '5.1' && args.version !== '7') return not('The PowerShell version must be 5.1 or 7.');
  const boundary = harnessCommandWriteReject(script, opts.cwd, 'PowerShell');
  if (boundary) return not(boundary);
  const kill = massKillTrap(script), wide = wideSearchTrap(script, opts.cwd);
  if (kill) return not(massKillRefusal(kill));
  if (wide) return not(wideSearchRefusal(wide, 'PowerShell'));
  // What an earlier script left behind can stand behind any name: in a kept session nothing counts as only looking.
  const keep = args.keep !== undefined && args.keep !== null && args.keep !== false;
  const look = keep ? null : onlyLooks(script), yes = !look && takeAgreedDelete(script);
  if (!look && !yes) { debug.log('tool.powershell', 'nobody-asked', { sessionId: opts.sessionId }); return not(POWERSHELL_NOBODY_ASKED); }
  const gate = await gateShellCommand({ command: ['powershell', '-Command', script], cwd: opts.cwd, approval: 'none', signal: opts.signal }, yes);
  const stopped = (): PowerShellResult => not('Stopped before it ran.', { exitCode: null, aborted: true });
  if (gate) return gate.outcome === 'aborted' ? stopped() : not(`Not run: denied by approval${gate.guardian ? ` (${gate.guardian.reason})` : ''}.`);
  const chosen = (opts.machine?.choose ?? choosePowerShell)(script, args.version as PowerShellEdition | undefined);
  if (chosen.error) return not(chosen.error, { exitCode: 127, version: chosen.version });
  const chat = keep ? opts.sessionId : undefined;
  if (keep && !chat) return not('keep needs a chat, and this script came from none. Nothing was run.');
  const at = chat && keptFolder(chat, chosen.file);
  if (at) { // the traps above looked from the folder of the chat; this script starts in another
    const there = harnessCommandWriteReject(script, at, 'PowerShell'), far = wideSearchTrap(script, at);
    if (there) return not(there);
    if (far) return not(wideSearchRefusal(far, 'PowerShell'));
  }
  const { file, version } = chosen, cap = opts.maxOutputChars ?? OUTPUT_MAX, timeout = clampShellTimeoutMs(args.timeout as number | undefined), show = progress(opts);
  const read = look ? await asWritten(look, opts.cwd, version ?? '', opts.machine?.codePage) : null;
  if (opts.signal?.aborted) return stopped();
  return withGitLimiterForShellLine(script, () => new Promise<PowerShellResult>((resolve) => {
    const started = Date.now();
    const start = (given: string[]): ChildProcess => (opts.machine?.spawn ?? spawn)(file, given, {
      cwd: opts.cwd, env: windowsPowerShellEnv(file, { ...process.env, CLAUDECODE: '1' }), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let child: ChildProcess | Step, step: Step | null = null;
    try {
      void notifyHarnessCommandStart(script, at || opts.cwd, 'PowerShell');
      if (chat) {
        const kept = keptStep(chat, file, opts.cwd, script, () => { const program = start(KEPT_ARGS), letGo = registerOwnedChildPid(program.pid); program.once('close', letGo); return program; });
        if (typeof kept === 'string') { resolve(not(kept, { version })); return; }
        child = step = kept;
      } else child = start(['-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-Command', look ? LOOK : RUN]);
    } catch (error) { resolve(not(`PowerShell did not start: ${String(error)}`, { exitCode: 127, version })); return; }
    const release = step ? () => {} : registerOwnedChildPid(child.pid), ran = look ? shownScript(look.script) : '';
    show('start', 'generic', [`PS> ${(ran || script).slice(0, 200)}`]);
    const said = { stdout: '', stderr: '' };
    let kept = 0, cut = false, aborted = false, settled = false;
    const take = (stream: 'stdout' | 'stderr', text: string): void => {
      if (!text) return;
      watchdog.touch();
      const part = text.slice(0, Math.max(0, cap - kept));
      kept += part.length; cut ||= part.length < text.length; said[stream] += part;
      if (part) show('delta', stream, part.split('\n').filter(Boolean).slice(-50).map((line) => line.slice(0, 1024)));
    };
    const stop = (): void => {
      if (step) stopKept(chat!, file);
      else void terminateTree(child as ChildProcess, { group: false, descendants: true, graceMs: SHELL_KILL_GRACE_MS });
      // A grandchild that holds the pipes open must not keep the answer back once the tree was told to end.
      setTimeout(() => { if (!settled) { child.stdout?.destroy(); child.stderr?.destroy(); finish(null); } }, SHELL_KILL_GRACE_MS * 2).unref();
    };
    const watchdog = createShellWatchdog({ tool: 'PowerShell', timeoutMs: timeout, stallMs: resolveShellStallMs(opts.stallMs), onFire: (fired) => { reportShellWatchdog(fired, { pid: child.pid ?? null }); stop(); } });
    const onAbort = (): void => { aborted = true; watchdog.stop(); stop(); };
    const out = new StringDecoder('utf8'), err = new StringDecoder('utf8');
    child.stdout?.on('data', (chunk: Buffer) => take('stdout', out.write(chunk)));
    child.stderr?.on('data', (chunk: Buffer) => take('stderr', err.write(chunk)));
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      take('stdout', out.end()); take('stderr', err.end());
      watchdog.stop(); release(); opts.signal?.removeEventListener('abort', onAbort);
      // A looking command that did not find its file says so and goes on: that is no success.
      const exitCode = look && code === 0 && said.stderr.trim() ? 1 : code, fired = watchdog.fired;
      const left = !step ? '' : step.gone ? '[The kept session has ended, and its variables with it. The next script with keep begins a new one.]'
        : `[Kept session${step.fresh ? ', new: nothing of an earlier script is in it' : ''}. Folder now: ${keptFolder(chat!, file) ?? '?'}]`;
      const head = fired?.text ?? (aborted ? '[aborted]' : exitCode !== 0 ? `[exit ${exitCode ?? '?'}]` : '');
      debug.log('tool.powershell', 'ran', { sessionId: opts.sessionId, version, exitCode, asked: !look, ...(look ? { commands: look.commands.join(' ') } : {}) });
      show('end', said.stderr ? 'stderr' : 'stdout', [head || '[exit 0]'], exitCode);
      resolve({ ...said, exitCode, version, aborted, timedOut: fired?.status === 'timeout', durationMs: Date.now() - started, ...(fired ? { watchdog: fired } : {}),
        output: [`[PowerShell ${version ?? '?'}${ran ? ` ran ${ran}` : ''}]`, ...read?.said ?? [], head, left, said.stdout, said.stderr, cut ? `[... output cut at ${cap} characters ...]` : ''].filter(Boolean).join('\n') });
    };
    const events: NodeJS.EventEmitter = child;
    events.on('error', (error: Error) => { take('stderr', `PowerShell did not start: ${error.message}`); finish(127); });
    events.on('close', finish);
    const input = step ? null : (child as ChildProcess).stdin;
    input?.on('error', () => { /* it ended before it had read the script: its exit code says so */ });
    if (opts.signal?.aborted) onAbort(); else { opts.signal?.addEventListener('abort', onAbort, { once: true }); input?.end(Buffer.from(read ? laidOut(read.script) : script, 'utf8')); }
  }), { signal: opts.signal }).catch((error: unknown) => {
    if (opts.signal?.aborted && error instanceof Error && error.name === 'AbortError') return stopped();
    throw error;
  });
}
