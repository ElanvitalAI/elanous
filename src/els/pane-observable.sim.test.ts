import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPtySnapshot, type PtyTakeoverCommandDeps } from '../cli/pty-takeover-cli.js';
import { simCli } from '../ux-sim/in-process-cli.js';
import { requestEls } from './client.js';
import { createFederation } from './federation.js';
import { routeElsHttp } from './http.js';
import { elsJournalPath } from './journal.js';
import { elsHostName, elsSocketPath } from './protocol.js';
import { startElsServer } from './server.js';

test('a shell pane exposes pending input and command output to local and federated observers', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'els-observe-'));
  const oldOwner = process.env.ELANOUS_ELS_OWNER_TOKEN;
  let close: (() => Promise<void>) | undefined;
  let pressEnter: (() => void) | undefined;
  const command = 'printf pane-output';
  const output = 'pane-output';
  try {
    const owner = await startElsServer({ stateRoot, spawn: (_command, _cwd, _title, env) => {
      let screen = 'shell% ';
      pressEnter = () => {
        expect(screen).toBe(`shell% ${command}`);
        screen += `\n${output}\nshell% `;
      };
      return {
        id: `h:${env.ELANOUS_ELS_PANE}`,
        isAlive: () => true,
        write: (bytes) => { screen += bytes; },
        renderScreen: async () => screen,
        onExit: () => {},
        kill: () => {},
      };
    } });
    if ('exitCode' in owner) throw new Error(owner.message);
    close = owner.close;
    const token = process.env.ELANOUS_ELS_OWNER_TOKEN;
    const ask = (request: Parameters<typeof requestEls>[1]) => requestEls(elsSocketPath(stateRoot), request, undefined, token);
    expect((await ask({ op: 'seat-set', seat: 'OP' })).exitCode).toBe(0);
    const cli = (...args: string[]) => simCli(args, {
      mode: 'spawn', injectTestFlag: false, stateRoot, env: { ELANOUS_ELS_OWNER_TOKEN: token },
      allowPaths: [['side'], ['pty', 'snapshot'], ['pty', 'state']],
    });
    const created = await cli('side', 'new', '--ws', 'Pane observation', '--', 'sh');
    expect(created.stderr).toBe('');
    expect(created.exitCode).toBe(0);
    const { pane, ptyId, address } = JSON.parse(created.stdout) as { pane: string; ptyId: string; address: string };
    expect((await cli('side', 'send', '--no-enter', pane, command)).exitCode).toBe(0);
    const before = readFileSync(elsJournalPath(stateRoot), 'utf8');
    for (const ref of [pane, ptyId, `${elsHostName()}:${address}`]) {
      const snap = await cli('pty', 'snapshot', ref);
      expect(snap.exitCode).toBe(0);
      expect(snap.stdout).toContain('status=running source=els');
      expect(snap.stdout).toContain(`shell% ${command}`);
    }
    const state = await cli('pty', 'state', pane, '--json');
    expect(state.exitCode).toBe(0);
    expect(JSON.parse(state.stdout).id).toBe(pane);
    expect((await cli('side', 'read', ptyId)).stdout).toContain(command);

    if (!pressEnter) throw new Error('Shell was not started');
    pressEnter();
    const status = await cli('side', 'status', pane);
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain(`Recent screen output\nshell% ${command}\n${output}\n`);
    expect(readFileSync(elsJournalPath(stateRoot), 'utf8')).toBe(before);

    // A second observer has no local PTY for this pane. Its HTTP transport reaches the
    // owner's real read route and decodes that response through the federation client.
    const remote = createFederation({
      localHost: 'observer',
      askLocal: async () => { throw new Error('Remote address was sent to the local socket'); },
      registry: { hosts: [{ name: 'shell-host', baseUrl: 'http://127.0.0.1' }], rejected: [] },
      fetchJson: async (host, path) => {
        const answer = await routeElsHttp(owner.core, host.name, 'GET', path);
        return { status: answer.status, body: JSON.parse(answer.body) };
      },
    });
    const deps: PtyTakeoverCommandDeps = {
      getPty: () => undefined, requestPtyTakeover: () => false, listRefs: () => [], log: () => {},
      requestRemote: async () => { throw new Error('Remote address was sent to the PTY registry'); },
      readElsScreen: (ref, ansi) => remote.read(ref, ansi),
    };
    const observed = await runPtySnapshot(`shell-host:${address}`, deps);
    expect(observed.exitCode).toBe(0);
    expect(observed.message).toContain(`\n${output}\n`);
    const missing = await cli('pty', 'snapshot', 'p-missing');
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toContain('unknown pane p-missing');
  } finally {
    await close?.();
    if (oldOwner === undefined) delete process.env.ELANOUS_ELS_OWNER_TOKEN;
    else process.env.ELANOUS_ELS_OWNER_TOKEN = oldOwner;
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 20_000);
