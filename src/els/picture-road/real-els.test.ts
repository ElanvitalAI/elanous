import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createPictureRoad } from '../../../apps/pwa/src/components/terminal/terminal-picture-road.js';
import { simCliTerminal } from '../../ux-sim/in-process-cli.js';
import { guardElsProcesses, reapElsProcesses, reapStateRootHolders } from '../test-support/els-process-guard.js';

guardElsProcesses();
const until = async (what: string, check: () => boolean, ms = 60_000): Promise<number> => {
  const from = Date.now();
  while (!check()) { if (Date.now() - from > ms) throw new Error(`timed out waiting for ${what}`); await Bun.sleep(10); }
  return Date.now() - from;
};

// The shipped `els` in a real terminal, as a person over ssh has it, with the page's own sender on the outside.
test.skipIf(process.platform === 'win32')('a real els over ssh takes the picture into its pane; after it closed nothing reaches the shell', async () => {
  const root = mkdtempSync('/tmp/els-road-');                      // a socket path is short
  const { terminal: pt, run } = await simCliTerminal({
    stateRoot: root, cols: 160, rows: 30,
    // The server comes from this tree too, not from an installed version of this computer.
    env: { SHELL: '/bin/sh', NODE_ENV: 'development', SSH_CONNECTION: undefined, ELANOUS_INSTALL_PREFIX: join(root, 'no-install') },
  });
  const road = createPictureRoad(async (data) => { pt.write(data); });
  let drawn = 0;
  pt.addRawOutputTap((chunk: string) => { drawn += chunk.length; road.seen(chunk); });
  const screen = () => pt.renderForLLM();
  const saved: string[] = [];
  let asked = 0;
  /** els reads the keys until it has ended: ask again until the shell itself answers. */
  const shellAnswers = async (): Promise<void> => {
    const n = ++asked; let last = 0;
    await until('an answer of the shell', () => {
      if (Date.now() - last > 1_500) { last = Date.now(); pt.write(`echo CLEAN_$((40+${n}))\r`); }
      return screen().includes(`CLEAN_${40 + n}`);
    });
  };
  try {
    // A first els on a slow computer can stay on «reconnecting» with its server alive (main has it too, not this road's matter):
    // leave that view and open it again, as a person does.
    for (let start = 1; ; start += 1) {
      run(['side']);
      const ready = () => screen().includes('ctrl+b ?') && /│.*\$/.test(screen());
      try { await until('els without ssh', ready, start < 3 ? 25_000 : 60_000); break; }
      catch (error) {
        if (start === 3 || !screen().includes('reconnecting')) throw error;
        console.log(`els start ${start} stayed on «reconnecting», opened again`);
        pt.write('\x02q'); await until('the shell', () => !screen().includes('reconnecting')); await shellAnswers();
      }
    }
    expect(road.open()).toBe(false);                               // on this computer a picture is a file already
    pt.write('\x02q'); await until('the shell', () => !screen().includes('ctrl+b ?')); await shellAnswers();

    run(['side'], { SSH_CONNECTION: '192.0.2.1 1 192.0.2.2 22' });
    await until('els', () => road.open() && /│.*\$/.test(screen()));
    const bytes = new Uint8Array(1_500_000).map((_, i) => (i * 131) & 255); bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    let percent = 0, keyMs = 0;
    const sending = road.send(new Blob([bytes], { type: 'image/png' }), (now) => { percent = now; });
    await until('a part of the picture', () => percent > 2);
    pt.write('# 한글'); keyMs = await until('the typed letters on the screen', () => screen().includes('# 한글'));
    const sent = await sending;
    expect(sent.ok).toBe(true);
    await until('the path in the pane', () => /picture-\d{14}\.png/.test(screen()));
    const path = /\/tmp\/elanous-attachments\/terminal\/att-[0-9a-z]+-[0-9a-z]{4}\/picture-\d{14}\.png/.exec(screen().replace(/\n[^│\n]*│/g, ''))?.[0];
    expect(path).toBeDefined(); saved.push(path!);
    expect(readFileSync(path!).equals(Buffer.from(bytes))).toBe(true);
    expect(statSync(path!).mode & 0o777).toBe(0o600);
    console.log(`typed letters seen after ${keyMs} ms while the picture was at ${percent}% · drawn ${drawn}`);
    expect(road.open()).toBe(true);

    // els closes while a second picture is on its way.
    percent = 0;
    const second = road.send(new Blob([bytes], { type: 'image/png' }), (now) => { percent = now; });
    await until('a part of the second picture', () => percent > 2);
    pt.write('\x02q');
    expect(await second).toEqual({ ok: false, why: 'left' });
    await until('the shell', () => !screen().includes('ctrl+b ?'));
    expect(road.open()).toBe(false);
    expect(await road.send(new Blob([bytes]))).toEqual({ ok: false, why: 'no-answer' });
    await shellAnswers();
    expect(screen()).not.toContain('not found');
  } catch (error) { throw new Error(`${String(error)}\n${screen()}`); }
  finally {
    pt.stop(); await reapElsProcesses();
    const server = Number(/listening on \S+ \(pid (\d+)\)/.exec(existsSync(join(root, 'els/serve.log')) ? readFileSync(join(root, 'els/serve.log'), 'utf8') : '')?.[1]);
    if (server > 0) try { process.kill(server, 'SIGTERM'); } catch { /* it ended with the view */ }
    await reapStateRootHolders(root);
    for (const path of saved) rmSync(dirname(path), { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
}, 240_000);
