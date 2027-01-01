// `els --on <computer>`: the els screen of another computer in this terminal, over ssh. A line that falls (sleep, another network) does not hand
// the keys to this computer's shell: the wait holds the terminal, and the same screen comes back by itself. The sessions live on that computer;
// nothing here ends them. ssh asks its own questions itself; no key, setting or host key is read or changed here.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, constants, existsSync, mkdtempSync, openSync, readSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ELS_THERE, isSshTarget } from '../maturity/ssh-launchers.js';
import { missingSshMessage, resolveSshExecutable } from '../platform/ssh-command.js';

/** ssh says «the line is gone» with this; every other code is the screen's own end. */
const LINE_LOST = 255;
const EVERY_MS = 3_000; // not-policy: how often a lost line is tried
const ALIVE = ['-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=3'];
/** What a full screen leaves behind in a terminal when its line falls: other screen, mouse, paste marks, key reports, hidden cursor, colours. */
export const TERMINAL_BACK = '\x1b[?1049l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1004l\x1b[?2004l\x1b[<u\x1b[?25h\x1b[0m\r\n';

const WORDS = {
  en: { lost: 'The connection to {name} was lost. Its sessions go on there. Connecting again… (Ctrl+C to stop)', here: 'No longer trying {name}. What you type now goes to this computer.', name: 'els: {name} is not a computer name ssh can use.' },
  ko: { lost: '{name} 과(와) 연결이 끊겼어요. 거기서 하던 일은 그대로 이어지고 있어요. 다시 연결하는 중… (그만두려면 Ctrl+C)', here: '{name} 에 다시 연결하지 않아요. 이제 치는 글자는 이 컴퓨터로 갑니다.', name: 'els: {name} 은(는) ssh 로 부를 수 있는 이름이 아니에요.' },
};

export interface OnComputerPorts {
  /** The screen itself, with this terminal. `entered`: ssh got in there; without it nothing was lost, and ssh said why. */
  screen(args: readonly string[]): Promise<{ readonly code: number; readonly entered: boolean }>;
  /** One silent try. */
  probe(args: readonly string[]): Promise<{ readonly code: number; readonly said: string }>;
  /** Keys typed while there is no line go nowhere. Answers how to give the terminal back; `stopped` is said when the person ends the wait. */
  hold(stopped: string): () => void;
  say(text: string): void;
  sleep(ms: number): Promise<void>;
}

export async function elsOnComputer(name: string, ports: OnComputerPorts, korean = false): Promise<number> {
  const words = WORDS[korean ? 'ko' : 'en'];
  if (!isSshTarget(name)) { ports.say(`${words.name.replace('{name}', name)}\n`); return 2; }
  for (let first = true; ; first = false) {
    const { code, entered } = await ports.screen(['-t', ...ALIVE, name, ELS_THERE]);
    if (code !== LINE_LOST || (first && !entered)) return code;
    const here = `${words.here.replace('{name}', name)}\n`;
    ports.say(`${TERMINAL_BACK}${words.lost.replace('{name}', name)}\r\n`);
    const back = ports.hold(here);
    try {
      for (;;) {
        const { code: answer, said } = await ports.probe(['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', ...ALIVE, name, 'exit 0']);
        // Another computer answers under that name, or one ssh does not know: the person reads ssh's own words, and no program goes past them.
        if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/u.test(said)) { ports.say(`${said}\n${here}`); return LINE_LOST; }
        // It answers · it wants a password: the screen's own ssh asks for it.
        if (answer !== LINE_LOST || /Permission denied/iu.test(said)) break;
        await ports.sleep(EVERY_MS); // wait-reason: a computer that did not answer is asked again, not hammered
      }
    } finally { back(); }
  }
}

function realPorts(ssh: string): OnComputerPorts {
  const stty = (...args: string[]): string => (process.platform === 'win32' ? '' : spawnSync('stty', args, { stdio: ['inherit', 'pipe', 'ignore'], encoding: 'utf8' }).stdout ?? '').trim();
  const before = stty('-g');
  return {
    screen: (args) => new Promise((resolve) => {
      // ssh runs this one local command when it is in, and only then: the mark is made. («%» means something to ssh.)
      const dir = mkdtempSync(join(tmpdir(), 'els-on-')), mark = join(dir, 'in');
      const over = (code: number): void => { const entered = existsSync(mark); rmSync(dir, { recursive: true, force: true }); resolve({ code, entered }); };
      spawn(ssh, ['-o', 'PermitLocalCommand=yes', '-o', `LocalCommand=echo > "${mark.replaceAll('%', '%%')}"`, ...args], { stdio: 'inherit' }).on('error', () => over(1)).on('close', (code) => over(code ?? LINE_LOST));
    }),
    probe: (args) => new Promise((resolve) => {
      let said = '';
      const child = spawn(ssh, [...args], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      child.stderr.on('data', (part: Buffer) => { said = (said + part.toString('utf8')).slice(-8_000); });
      child.on('error', () => resolve({ code: LINE_LOST, said })).on('close', (code) => resolve({ code: code ?? LINE_LOST, said }));
    }),
    hold: (stopped) => {
      if (!before) return () => undefined;
      stty('-echo', '-icanon', 'isig');
      const back = (): void => {
        // What was typed meanwhile is thrown away: it was meant for a screen that was not there.
        try {
          const tty = openSync('/dev/tty', constants.O_RDONLY | constants.O_NONBLOCK), bin = Buffer.alloc(4096);
          try { while (readSync(tty, bin) > 0); } catch { /* nothing more */ } finally { closeSync(tty); }
        } catch { /* no terminal */ }
        stty(before);
        process.off('SIGINT', stop);
      };
      const stop = (): void => { back(); process.stderr.write(`\n${stopped}`); process.exit(130); };
      process.on('SIGINT', stop);
      return back;
    },
    say: (text) => { process.stderr.write(text); },
    sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }), // wait-reason: between two tries of a lost line
  };
}

export async function runElsOn(name: string): Promise<number> {
  const ssh = resolveSshExecutable('ssh');
  if (!ssh) { process.stderr.write(`${missingSshMessage('ssh')}\n`); return 1; }
  return elsOnComputer(name, realPorts(ssh), /^ko/iu.test(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || ''));
}
