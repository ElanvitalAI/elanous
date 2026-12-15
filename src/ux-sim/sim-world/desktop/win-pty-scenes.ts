import assert from 'node:assert/strict';
import { scriptShell, userShell } from '../../../platform/default-shell.js';
import type { BunPtySpawn } from '../../../pty-shell/bun-native-pty.js';
import { onPtyEvent, startPty, unregisterPty, type StartOpts } from '../../../pty-shell/registry.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

// WINDOWS-NATIVE §1 (12-14): 100 columns, REG=42, echo hi, codex-cli 0.174.0.
// Paths, height, chunk boundaries and edge exit status are synthetic test inputs.
const windows = {
  platform: 'win32' as const,
  env: { PATH: 'C:\\tools', ProgramFiles: 'C:\\Program Files' },
  existsSync: (path: string) => ['C:\\tools\\pwsh.exe', 'C:\\tools\\powershell.exe',
    'C:\\Program Files\\Git\\bin\\bash.exe'].includes(path),
  gitExecPath: () => undefined,
};

function interactive(shellPath?: string) {
  const shell = userShell({ ...windows, shellPath });
  return { cmd: shell.path, args: [...shell.args, '-NoProfile'] };
}

type Release = 'Win10' | '23H2' | '24H2';

// Only Bun.spawn and its process/terminal are substituted. The OS may consume
// just part of a write, including the first byte of a Korean syllable.
function conpty(release: Release, split: number) {
  let terminal!: Parameters<BunPtySpawn>[1]['terminal'];
  let command: string[] = [];
  let closed = false;
  const writes: Buffer[] = [];
  let settle!: (code: number) => void;
  const exited = new Promise<number>(resolve => { settle = resolve; });
  const spawn: BunPtySpawn = (argv, options) => {
    command = argv;
    terminal = options.terminal;
    return {
      pid: process.pid, exited,
      terminal: {
        get closed() { return closed; },
        write(bytes) {
          const part = bytes.slice(0, split);
          writes.push(Buffer.from(part));
          return part.length;
        },
        resize() {},
      },
      kill() {
        closed = true;
        if (release === '24H2') settle(0);
      },
    };
  };
  function output(bytes: Buffer) {
    terminal.data(null, bytes.subarray(0, split));
    terminal.data(null, bytes.subarray(split));
  }
  return {
    spawn, settle, output,
    get closed() { return closed; },
    get input() { return Buffer.concat(writes); },
    get shape() { return [command, terminal.cols, terminal.rows]; },
    applicationOutput(text: string) {
      const forwarded = release === 'Win10' ? text.replace('\x1b[?1000h', '') : text;
      output(Buffer.from(forwarded));
    },
  };
}

async function session(ctx: SimWorldScenarioContext, release: Release, opts: StartOpts,
  check: (pty: ReturnType<typeof startPty>, os: ReturnType<typeof conpty>) => Promise<void>) {
  const os = conpty(release, 1 + ctx.seed % 2);
  const pty = startPty({ ...opts, cols: 100, rows: 31, exactEnv: true,
    workdir: ctx.universeRoot, bunSpawnForTesting: os.spawn });
  try {
    await check(pty, os);
  } finally {
    os.settle(0);
    await Promise.resolve();
    unregisterPty(pty.id);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-PTY-SCENES',
    title: 'Windows PTY through startPty — four shells and a codex.cmd child',
    async run(ctx) {
      const bash = scriptShell(windows);
      assert.ok(bash.found);
      const cases: [StartOpts, string[], string, string, string][] = [
        [interactive('C:\\tools\\powershell.exe'), ['C:\\tools\\powershell.exe', '-NoLogo', '-NoProfile'],
          '"REG=" + (6*7)\r', '5245473d34320d0a', '한글\rREG=42\r\n'],
        [interactive(), ['C:\\tools\\pwsh.exe', '-NoLogo', '-NoProfile'], '6*7\r', '34320d0a', '한글\r42\r\n'],
        [{ cmd: 'cmd.exe', args: ['/d', '/q'] }, ['cmd.exe', '/d', '/q'], 'echo hi\r', '68690d0a', '한글\rhi\r\n'],
        [{ cmd: 'echo hi && echo 42', shell: bash.path },
          ['C:\\Program Files\\Git\\bin\\bash.exe', '-c', 'echo hi && echo 42'], '', '68690d0a34320d0a', '한글\rhi\r\n42\r\n'],
        [{ cmd: 'codex.cmd', args: ['--version'] }, ['codex.cmd', '--version'], '', '636f6465782d636c6920302e3137342e300d0a', '한글\rcodex-cli 0.174.0\r\n'],
      ];
      for (const [opts, argv, line, outputHex, expected] of cases) {
        await session(ctx, '24H2', opts, async (pty, os) => {
          assert.deepEqual(os.shape, [argv, 100, 31]);
          // Terminal echo, including for one-shot children. No claim they parse stdin.
          pty.write('한글\r');
          assert.equal(os.input.toString('hex'), 'ed959ceab8800d');
          os.output(os.input);
          if (line) pty.write(line);
          assert.equal(os.input.toString(), '한글\r' + line);
          os.output(Buffer.from(outputHex, 'hex'));
          os.settle(0);
          await Promise.resolve();
          assert.equal(pty.snapshot(), expected);
          assert.equal(pty.exitCode, 0);
          assert.equal(pty.isAlive(), false);
          ctx.recorder.event('win.pty.exit', { argv, cols: pty.cols, rows: pty.rows, code: pty.exitCode });
        });
      }
      return { ok: true };
    },
  },
  {
    id: 'WIN-PTY-SCENES-EDGES',
    title: 'Win10 ignores mouse tracking and pre-24H2 close precedes child exit',
    async run(ctx) {
      await session(ctx, 'Win10', interactive(), async (pty, os) => {
        os.applicationOutput('\x1b[?1000hready\r\n');
        assert.equal(pty.snapshot(), 'ready\r\n');
        assert.equal(pty.wheelPassthrough?.(), false);
        pty.write('6*7\r');
        assert.equal(os.input.toString(), '6*7\r');
        os.output(Buffer.from('42\r\n'));
        assert.equal(pty.snapshot(), 'ready\r\n42\r\n');
        assert.ok(pty.isAlive());
        ctx.recorder.event('win.pty.mouse-ignored', { alive: pty.isAlive() });
      });
      await session(ctx, '23H2', interactive(), async (pty, os) => {
        const exits: (number | null)[] = [];
        const stop = onPtyEvent(event => {
          if (event.id === pty.id && event.type === 'exit') exits.push(event.exitCode);
        });
        try {
          pty.kill();
          await Promise.resolve();
          assert.ok(os.closed);
          assert.ok(pty.isAlive());
          assert.deepEqual(exits, []);
          os.output(Buffer.from('tail'));
          os.settle(7);
          await Promise.resolve();
          assert.equal(pty.snapshot(), 'tail');
          assert.equal(pty.isAlive(), false);
          assert.equal(pty.exitCode, 7);
          assert.deepEqual(exits, [7]);
          ctx.recorder.event('win.pty.late-exit', { exits });
        } finally { stop(); }
      });
      return { ok: true };
    },
  },
];
