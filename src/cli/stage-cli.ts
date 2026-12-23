import type { Command } from 'commander';
import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, dirname, resolve } from 'node:path';
import { emitKeypressEvents } from 'node:readline';
import { createInterface } from 'node:readline/promises';
import { readTalk } from '../stage/acts.js';
import { checkTalk, type CheckPorts, type CheckResult } from '../stage/checks.js';
import { createStage, type Talk } from '../stage/runner.js';
import { createPlayback, systemPlayback } from '../stage/playback.js';

type Stage = ReturnType<typeof createStage>;
export function stageKey(stage: Stage, key: string): boolean {
  if (key === 'q' || key === '\u0003') return false;
  if (key === 'right' || key === 'space') stage.advance('keyboard');
  if (key === 'left') stage.back();
  if (key === 'b') stage.toggle();
  return true;
}
export function stageInput(stage: Stage, playback: { show(view: ReturnType<Stage['view']>): void; stop(): void }, key: string): boolean {
  const before = stage.view();
  if (!stageKey(stage, key)) { playback.stop(); return false; }
  const after = stage.view();
  if (before.act !== after.act || before.show !== after.show) playback.show(after);
  return true;
}
export function renderStage(stage: Stage): string {
  const v = stage.view();
  return `Act ${v.act} of ${v.of}: ${v.title}\nAct left: ${v.actLeftSec}s | Talk left: ${v.talkLeftSec}s\nNext: ${v.next}\n${v.show}: ${v.source}${v.atEnd ? '\nEnd of talk' : ''}\nRight/Space: next | Left: back | B: switch | Q: quit`;
}
export function stagePorts(file: string, talk: Talk): CheckPorts {
  return {
    backup: async path => {
      try { const s = await stat(resolve(dirname(file), path)); return s.isFile() && s.size > 0 ? { item: '', state: 'ready' } : { item: '', state: 'not-ready', why: 'Backup is empty or not a file' }; }
      catch (e) { return { item: '', state: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'not-ready' : 'not-measured', why: `Cannot read backup: ${e instanceof Error ? e.message : String(e)}` }; }
    },
    live: async source => {
      let url: URL;
      try { url = new URL(source); } catch { return { item: '', state: 'not-measured', why: 'Live command cannot be measured without running it' }; }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return { item: '', state: 'not-measured', why: 'Unsupported live URL' };
      try { const response = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(5000) }); return response.ok ? { item: '', state: 'ready' } : { item: '', state: 'not-ready', why: `HTTP ${response.status}` }; }
      catch (e) { return { item: '', state: 'not-measured', why: e instanceof Error ? e.message : String(e) }; }
    },
    network: async () => {
      const target = talk.acts.map(act => act.live).find(source => /^https?:\/\//i.test(source));
      if (!target) return { item: 'Network', state: 'not-measured', why: 'No live URL available to measure network access' };
      try { await fetch(target, { method: 'GET', signal: AbortSignal.timeout(5000) }); return { item: 'Network', state: 'ready', why: 'Live endpoint responded' }; }
      catch (e) { return { item: 'Network', state: 'not-measured', why: e instanceof Error ? e.message : String(e) }; }
    },
    player: async () => {
      if (!process.env.PATH) return { item: 'Video player', state: 'not-measured', why: 'Executable search path is unavailable' };
      const executable = process.platform === 'win32' ? 'ffplay.exe' : 'ffplay';
      for (const dir of process.env.PATH.split(delimiter)) {
        try { await access(resolve(dir || '.', executable), constants.X_OK); return { item: 'Video player', state: 'ready' }; } catch { /* Try the next directory. */ }
      }
      return { item: 'Video player', state: 'not-ready', why: 'ffplay was not found on the executable search path' };
    },
    subscriptions: async () => {
      const { probeSubscriptionBrains } = await import('./doctor-subscription-brains.js');
      const brains = await probeSubscriptionBrains();
      const relevant = brains.filter(brain => brain.signedIn !== false);
      if (!relevant.length) return [{ item: 'Subscriptions', state: 'not-measured', why: 'No signed-in subscription measurement available' }];
      return relevant.flatMap((brain): CheckResult[] => brain.signedIn === true && brain.windows.length
        ? brain.windows.map(window => ({ item: `${brain.product}: ${window.pool} (${window.window})`, state: window.remainingPct > 0 ? 'ready' as const : 'not-ready' as const, why: `${window.remainingPct}% remaining` }))
        : [{ item: brain.product, state: 'not-measured' as const, why: brain.signedIn === null ? 'Sign-in status unavailable' : 'Remaining allowance unavailable' }]);
    },
  };
}
export async function stageChecks(talk: Talk, ports: CheckPorts): Promise<string> {
  return (await checkTalk(talk, ports)).map(r => `${r.item}: ${r.state}${r.why ? ` — ${r.why}` : ''}`).join('\n');
}
export function registerStageCommands(program: Command): void {
  const stage = program.command('stage').description('Run or check a presenter talk');
  stage.command('check <file>').action(async (file: string) => {
    const parsed = await readTalk(file);
    if (!parsed.ok) { console.error(parsed.why); process.exitCode = 1; return; }
    const results = await checkTalk(parsed.talk, stagePorts(file, parsed.talk));
    for (const r of results) console.log(`${r.item}: ${r.state}${r.why ? ` — ${r.why}` : ''}`);
    if (results.some(r => r.state !== 'ready')) process.exitCode = 1;
  });
  stage.command('run <file>').action(async (file: string) => {
    const parsed = await readTalk(file);
    if (!parsed.ok) { console.error(parsed.why); process.exitCode = 1; return; }
    console.log(await stageChecks(parsed.talk, stagePorts(file, parsed.talk)));
    if (!process.stdin.isTTY || !process.stdout.isTTY) { console.log(renderStage(createStage(parsed.talk, Date.now))); return; }
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try { await prompt.question('Press Enter to start live, or Ctrl+C to quit. '); }
    finally { prompt.close(); }
    const runner = createStage(parsed.talk, Date.now);
    emitKeypressEvents(process.stdin); process.stdin.setRawMode(true); process.stdin.resume();
    let playbackError = '';
    const draw = () => { process.stdout.write(`\x1b[2J\x1b[H${renderStage(runner)}${playbackError ? `\n${playbackError}` : ''}\n`); };
    const playback = createPlayback(systemPlayback(file), message => { playbackError = message; draw(); });
    playback.show(runner.view()); draw(); const timer = setInterval(draw, 1000);
    await new Promise<void>(done => {
      const onKey = (_text: string, key: { name?: string }) => {
        playbackError = '';
        if (!stageInput(runner, playback, key?.name ?? '')) { clearInterval(timer); process.stdin.off('keypress', onKey); process.stdin.setRawMode(false); process.stdin.pause(); done(); return; }
        draw();
      };
      process.stdin.on('keypress', onKey);
    });
  });
}
