// TERMINAL-HAND — the app writes a line into a terminal only when the terminal waits for one, and says the truth about it.
//
// S: the «Conductor» bar and the chat's `cells_send` write lines into terminals in which Codex, Claude Code or a shell runs.
// C: seen on 12-31: text and Enter in one piece are a paste for Codex (the line stayed in its box, the chat said «sent»), the line was
//    glued to the person's half line, and «Update now?» or «Trust this folder?» was open to that Enter.
// Q: does a line go in only at an empty box, exactly once, and is every other case told by its reason with nothing written?
// A: a real server, real shells, and a stand-in program that keeps the drawing and the paste habit of the recorded CLIs.
import * as acp from '@agentclientprotocol/sdk';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAcpServer } from '../../../acp/server.js';
import { createInProcessAcpBridge } from '../../../tui-client/acp-transport-local.js';
import { PreviewTerminal } from '../../../preview/terminal.js';
import { shellPrompt, writeLine } from '../../../terminal-hand/write-line.js';
import type { SimWorldScenario } from '../types.js';

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Drawn as recorded from Codex 0.173 and Claude Code on 12-31: the hint in the empty box is dim, a menu is firm, the footers as they are.
const STAND_IN = String.raw`#!/usr/bin/env bun
import { appendFileSync } from 'node:fs';
const [mode, log] = process.argv.slice(2);
const claude = process.argv[1].endsWith('claude');
const head = claude ? '❯' : '›';
let box = '', at = 'box', enters = 0;
const say = (what) => appendFileSync(log, JSON.stringify(what) + '\n');
const draw = () => {
  const lines = ['\x1b[2J\x1b[H'];
  if (at === 'question') {
    const [title, a, b, foot] = mode === 'update' ? ['Update available', '› 1. Update now (runs brew upgrade)', '  2. Skip', '  enter to confirm · esc to cancel']
      : mode === 'permission' ? ['Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel']
      : [' Trust this folder?', ' ❯ No, exit', '   Yes, I trust this folder', ' enter to confirm · esc to cancel'];
    process.stdout.write(lines[0] + [title, '', a, b, '', foot].join('\r\n') + '\x1b[3;2H'); return;
  }
  const work = at === 'working' ? '• Working (2s • esc to interrupt)' : 'ready';
  const hint = '\x1b[2mAsk Codex to do anything\x1b[0m';
  process.stdout.write(lines[0] + work + '\r\n\r\n' + head + ' ' + (box ? box.replace(/\r/g, '\r\n  ') : hint) + '\r\n\r\n  \x1b[2mmodel · folder\x1b[0m\x1b[3;' + (3 + (box ? box.length : 0)) + 'H');
};
if (['trust', 'update', 'permission'].includes(mode)) at = 'question';
if (mode === 'working') at = 'working';
process.stdin.setRawMode(true); process.stdin.resume(); draw();
process.stdin.on('data', (piece) => {
  const text = piece.toString('utf8');
  if (at === 'question') { say({ key: text }); return; }
  if (text !== '\r') { box += text; if (mode === 'asks-late') { at = 'question'; } if (mode === 'draws-late') setTimeout(draw, 1500); else draw(); return; }   // text and Enter in one piece = a paste
  enters += 1;
  if (mode === 'deaf' || (mode === 'slow' && enters === 1)) { say({ enter: enters }); return; }
  say({ sent: box }); box = ''; at = 'working'; draw();
  setTimeout(() => { at = 'box'; draw(); }, mode === 'long' ? 8000 : 700);
});
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-HAND-LOOKS-FIRST',
  title: 'The app writes a line into a terminal only when it waits for one, once, and says why when it does not',
  async run(ctx) {
    const cwd = ctx.universeRoot, bin = join(cwd, 'stand-ins'); mkdirSync(bin, { recursive: true });
    for (const name of ['codex', 'claude', 'editor']) { writeFileSync(join(bin, name), STAND_IN); chmodSync(join(bin, name), 0o755); }
    const stop = new AbortController(); const bridge = createInProcessAcpBridge();
    const done = runAcpServer({
      extMethodAllowlist: ['terminal/'], shutdownSignal: stop.signal,
      transportFactory: async (connect) => {
        const close = async () => { try { await bridge.a.writable.close(); } catch { /* closed */ } };
        void Promise.resolve(connect({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: 'page', close })).catch(() => {});
        return { kind: 'in-process', address: 'terminal-hand://', close };
      },
    });
    const page = acp.client({ name: 'page' }).connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
    const wrong: string[] = [];
    try {
      await page.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
      const { sessionId } = await page.agent.request(acp.methods.agent.session.new, { cwd, mcpServers: [] });
      const type = (terminalId: string, data: string) => page.agent.request('terminal/input', { sessionId, terminalId, data, peerId: 'page' });
      const line = (terminalId: string, text: string, hint?: string) => page.agent.request('terminal/line', { sessionId, terminalId, line: text, ...(hint ? { hint } : {}) }) as Promise<{ state: string; why?: string }>;
      const open = async (terminalId: string, program?: string, mode = 'plain') => {
        await page.agent.request('terminal/spawn', { sessionId, terminalId, cwd, shell: '/bin/sh', cols: 100, rows: 24 });
        const log = join(cwd, `${terminalId}.log`);
        if (program) await type(terminalId, `exec 2>/dev/null; '${join(bin, program)}' ${mode} '${log}'\r`);
        await wait(2_300); // the program draws its screen, and the person's last key is long enough ago
        return () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((row) => JSON.parse(row) as Record<string, unknown>) : []);
      };
      // A computer holds eight shells at a time: each one is closed when its case is done.
      const shut = (...ids: string[]) => Promise.all(ids.map((terminalId) => page.agent.request('terminal/destroy', { sessionId, terminalId })));
      const expect = (what: string, got: unknown, want: unknown) => {
        ctx.recorder.event('terminal.hand.case', { what, got });
        if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${what}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
      };

      // The cases are independent of each other and run side by side.
      const cases: Array<() => Promise<void>> = [
        async () => {
          const codex = await open('codex', 'codex');
          expect('codex takes it', await line('codex', '테스트 돌려줘'), { state: 'sent' });
          expect('codex got the line once', codex(), [{ sent: '테스트 돌려줘' }]);
          await wait(900);
          expect('a line break in the line presses nothing', [(await line('codex', 'one\rtwo')).state, codex().at(-1)], ['sent', { sent: 'one two' }]);
          expect('an empty line', await line('codex', '  '), { state: 'held', why: 'empty' });
          await shut('codex');
          expect('closed', await line('codex', 'go'), { state: 'held', why: 'closed' });
        },
        async () => {
          const slow = await open('slow', 'claude', 'slow');
          expect('one more Enter when the first was not taken', [await line('slow', 'build it'), slow()], [{ state: 'sent' }, [{ enter: 1 }, { sent: 'build it' }]]);
          await shut('slow');
        },
        async () => {
          const deaf = await open('deaf', 'codex', 'deaf');
          expect('never a third Enter, never «sent»', [await line('deaf', 'build it'), deaf()], [{ state: 'unsure' }, [{ enter: 1 }, { enter: 2 }]]);
          await shut('deaf');
        },
        async () => {
          const two = await open('two', 'codex', 'long');
          const both = await Promise.all([line('two', 'first'), line('two', 'second')]);
          const [won, other] = both[0].state === 'sent' ? both : [both[1], both[0]]; // which of the two came first is chance
          expect('two at once do not mix', [won, other, two()], [{ state: 'sent' }, { state: 'held', why: 'working' }, [{ sent: won === both[0] ? 'first' : 'second' }]]);
          await shut('two');
        },
        async () => {
          const half = await open('half', 'codex');
          await type('half', 'my half line');
          expect('while the person types', await line('half', 'x'), { state: 'held', why: 'typing' });
          await wait(1_800);
          expect('half a line stays alone', [await line('half', 'x'), half()], [{ state: 'held', why: 'unsent-text' }, []]);
          await type('half', '\r'); await wait(500);
          expect('the person sent it untouched', half(), [{ sent: 'my half line' }]);
          await shut('half');
        },
        ...([['trust', 'claude'], ['update', 'codex'], ['permission', 'claude']] as const).map(([mode, program]) => async () => {
          const seen = await open(mode, program, mode);
          expect(`${mode}: no key`, [await line(mode, 'yes'), seen()], [{ state: 'held', why: 'question' }, []]);
          await shut(mode);
        }),
        async () => {
          const late = await open('late', 'codex', 'asks-late');
          expect('a question that opens between text and Enter gets no Enter', [await line('late', 'go'), late()], [{ state: 'unsure' }, []]);
          await shut('late');
        },
        async () => {
          const late = await open('drawn', 'codex', 'draws-late');
          expect('a line that is drawn late gets its Enter', [await line('drawn', 'build it'), late()], [{ state: 'sent' }, [{ sent: 'build it' }]]);
          await shut('drawn');
        },
        async () => {
          const working = await open('working', 'codex', 'working');
          expect('a running turn', [await line('working', 'go'), working()], [{ state: 'held', why: 'working' }, []]);
          await shut('working');
        },
        async () => {
          const editor = await open('editor', 'editor');
          expect('a program we do not know', [await line('editor', 'rm x', 'codex'), editor()], [{ state: 'held', why: 'other-program' }, []]);
          await shut('editor');
        },
        async () => {
          await open('shell');
          const out = join(cwd, 'shell.out');
          const ran = await line('shell', `echo done >> '${out}'`, 'codex'); await wait(500);
          expect('a shell runs it once', [ran, existsSync(out) && readFileSync(out, 'utf8')], [{ state: 'sent' }, 'done\n']);
          await type('shell', 'echo half'); await wait(1_800);
          expect('half a command stays alone', await line('shell', `; echo no >> '${out}'`), { state: 'held', why: 'unsent-text' });
          await type('shell', '\x03'); await wait(1_800);
          expect('free again after Ctrl+C', (await line('shell', 'true')).state, 'sent');
          await type('shell', `stty -echo; read secret; stty echo; echo "[$secret]" >> '${out}'\r`); await wait(1_800);
          expect('a password question of the shell gets no letter', await line('shell', 'not a password'), { state: 'held', why: 'question' });
          await type('shell', 'mine\r'); await wait(1_800);
          expect('the person answered it untouched', readFileSync(out, 'utf8'), 'done\n[mine]\n');
          expect('then it takes a line again', (await line('shell', 'true')).state, 'sent');
          await shut('shell');
        },
        async () => {
          // A new terminal whose start file asks something: the program of a team would have been typed into that question.
          const home = join(cwd, 'asks-at-start'), out = join(home, 'out'); mkdirSync(home);
          for (const name of ['.bashrc', '.bash_profile']) writeFileSync(join(home, name), `[ -e '${out}' ] || { read -s -p 'Password: ' x; echo "[$x]" > '${out}'; read -p 'Go on? ' y; echo "[$y]" >> '${out}'; }\n`);
          const tile = new PreviewTerminal({ cwd: home, cols: 100, rows: 24, useRegistry: true, shell: '/bin/bash', env: { HOME: home } }); tile.start();
          try {
            expect('a hidden question at the start', await shellPrompt(tile, 3_000), 'question');
            tile.write('pw\r'); await wait(500);
            expect('an open question at the start', await shellPrompt(tile, 3_000), 'not-known');
            expect('nothing is typed into it', await writeLine(tile, 'codex'), { state: 'held', why: 'not-known' });
            tile.write('y\r');
            expect('then it stands at its prompt', await shellPrompt(tile, 10_000), null);
            expect('only the person answered', readFileSync(out, 'utf8'), '[pw]\n[y]\n');
          } finally { tile.stop(); }
        },
      ];
      ctx.recorder.step('cases');
      await Promise.all(Array.from({ length: 6 }, async () => { for (let next = cases.shift(); next; next = cases.shift()) await next(); }));
      return wrong.length ? { ok: false, reason: 'terminal-hand', diff: wrong.join('\n') } : { ok: true };
    } catch (error) {
      return { ok: false, reason: 'terminal-hand', diff: [...wrong, `${String(error)} ${JSON.stringify((error as { data?: unknown }).data ?? null)}`].join('\n') };
    } finally {
      page.close(); stop.abort(); await done;
    }
  },
}];
