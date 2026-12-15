import type { Command } from 'commander';
import type { ElsResult } from '../els/core.js';
import { withNewDefaults } from '../els/cli-args.js';
import { requestEls } from '../els/client.js';
import { federation } from '../els/federation-client.js';
import { elsHostName, elsSocketPath } from '../els/protocol.js';
import { readPipedStdin } from './piped-stdin.js';

export interface PopupTerminalCliDeps {
  readonly emit: (result: ElsResult) => void;
  readonly hitlTimeoutMs: number;
  readonly federation?: typeof federation;
}

export function registerPopupTerminalCommands(side: Command, deps: PopupTerminalCliDeps): void {
  const { emit } = deps;
  const getFederation = deps.federation ?? federation;
  const openTerminal = async (command: string[], opts: { host?: string; cwd?: string }) => {
    const { POPUP_WS } = await import('../els/popup-workspace.js');
    const fed = getFederation();
    const target = opts.host && opts.host !== elsHostName() ? fed.newTarget(opts.host) : undefined;
    if (opts.host && opts.host !== elsHostName() && (!target || target.ws)) {
      emit({ exitCode: 2, message: `Unknown popup terminal host: ${opts.host}` });
      return;
    }
    const input = withNewDefaults({ command, ws: POPUP_WS, cwd: opts.cwd, title: 'Popup terminal' }, process.env, process.cwd());
    const made = await fed.new(target, { ...input, ...(target ? { cwd: opts.cwd ?? '', command } : {}), showPopup: true },
      process.env.ELANOUS_TRACK || process.env.ELANOUS_SEAT || 'unknown');
    if (made.exitCode !== 0) { emit(made); return; }
    const { address } = JSON.parse(made.message) as { address: string };
    emit({ exitCode: 0, message: target ? address : `${elsHostName()}:${address}` });
  };
  const term = side.command('term').description('Open, type into, read, or close a popup terminal')
    .argument('[command...]', 'Open a popup with this command')
    .action((command: string[]) => openTerminal(command, {}));
  term.command('open [command...]').description('Open a popup terminal and print its pane address')
    .option('--host <host>', 'Open on a registered host')
    .option('--cwd <folder>', 'Working directory')
    .action(openTerminal);
  term.command('send <id> <text>').description('Type into a popup terminal')
    .option('--no-enter', 'Prepare text without pressing Enter')
    .action(async (pane: string, text: string, opts: { enter: boolean }) => {
      const open = { op: 'popup-terminal', action: 'send', pane, text, enter: opts.enter } as const;
      const fed = getFederation();
      if (!open.enter) {
        emit(await fed.popup(open));
        return;
      }
      const { loadSideShellPolicy } = await import('../els/side-shell-policy.js');
      const timeout = loadSideShellPolicy().cardTtlMs + deps.hitlTimeoutMs;
      emit(await fed.popup(open, request => requestEls(elsSocketPath(), request, timeout)));
    });
  term.command('focus <id>').description('Retry focus for a prepared popup without sending text or Enter')
    .action(async (pane: string) => emit(await getFederation().popup({ op: 'popup-terminal', action: 'focus', pane })));
  term.command('keys <id> <keys...>').description('Send editing keys to a popup terminal')
    .action(async (pane: string, keys: string[]) =>
      emit(await getFederation().popup({ op: 'popup-terminal', action: 'keys', pane, keys })));
  term.command('read <id>').description('Read popup terminal output')
    .option('--lines <count>', 'Return the last lines of the screen')
    .action(async (pane: string, opts: { lines?: string }) =>
      emit(await getFederation().popup({ op: 'popup-terminal', action: 'read', pane, ...(opts.lines === undefined ? {} : { lines: Number(opts.lines) }) })));
  term.command('close <id>').description('Close a popup terminal')
    .action(async (pane: string) => emit(await getFederation().popup({ op: 'popup-terminal', action: 'close', pane })));
  // One request over the registered, host-key-pinned SSH connection from the owner surface.
  term.command('owner-stdio', { hidden: true }).action(async () => {
    const { isPopupOwnerSshSession, popupBrowserInput, popupOwnerRequest } = await import('../els/popup-owner-client.js');
    if (!isPopupOwnerSshSession()) { emit({ exitCode: 1, message: 'Terminal owner access is required.' }); return; }
    let value: unknown;
    try { value = JSON.parse((await readPipedStdin({ isPiped: !process.stdin.isTTY })).trim()); } catch { /* invalid input */ }
    const request = popupBrowserInput(value);
    const result = request ? await popupOwnerRequest(elsSocketPath(), request) : { exitCode: 2, message: 'Invalid popup terminal input.' };
    process.stdout.write(JSON.stringify(result) + '\n');
  });
}
