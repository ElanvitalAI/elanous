// WIN-UPDATE-KOREAN-ACCOUNT-PATH — `eln update` with the app open under a Korean Windows account name.
//
// S: measured 12-24 on a real PC: the update stopped with «image path mismatch», the path unreadable, and changed nothing. With
//    that repaired it stopped with «start time mismatch (91712ms skew)»: the service had needed 91 s to load.
// Q: is the running service of this installation known, and another program with that number still left alone?
// A: a Korean Windows PowerShell answers in its own code page unless the command asks for UTF-8 first; the command does.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWindowsStopProbe, loadWinUpdateFileLockPolicy, windowsProcessIdentityCommand } from '../../../cli/self-update.js';
import type { SimWorldScenario } from '../types.js';

const STARTED = '2026-12-24T02:20:00.000Z';
const CP949_NAME = Buffer.from([0xc8, 0xab, 0xb1, 0xe6, 0xb5, 0xbf]); // 홍길동 in the code page of a Korean Windows
const bun = (home: string) => `C:\\Users\\${home}\\AppData\\Local\\elanous\\runtime\\bun\\1.5.0\\bun.exe`;

/** What Windows PowerShell 5.1 on that PC writes, read the way the updater reads it. */
function answer(command: string, path: string): { executablePath: string } {
  const [head, tail] = JSON.stringify({ executablePath: path }).split('홍길동') as [string, string];
  const utf8 = /^\[Console\]::OutputEncoding = \[Text\.UTF8Encoding\]/.test(command);
  return JSON.parse(Buffer.concat([Buffer.from(head), utf8 ? Buffer.from('홍길동') : CP949_NAME, Buffer.from(tail)]).toString('utf8')) as { executablePath: string };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'WIN-UPDATE-KOREAN-ACCOUNT-PATH',
  title: 'The running service is known under a Korean Windows account folder',
  run: async (ctx) => {
    const root = mkdtempSync(join(tmpdir(), 'eln-win-korean-path-'));
    try {
      const runtimeJson = join(root, 'runtime.json');
      // ps1-encoding: not-ps1 daemon runtime JSON
      writeFileSync(runtimeJson, JSON.stringify({ pid: 2544, startedAt: STARTED }));
      const state = (command: string, path: string, beganMsBefore = 0) => createWindowsStopProbe({
        prefix: root, policy: loadWinUpdateFileLockPolicy(), runtimePaths: [runtimeJson], expectedBunPaths: [bun('홍길동')], isPidAlive: () => true,
        inspectProcess: () => ({ ...answer(command, path), startedAtMs: Date.parse(STARTED) - beganMsBefore }),
      }).probeState!().kind;
      const command = windowsProcessIdentityCommand(2544);
      const seen = {
        own: state(command, bun('홍길동')),
        /** first start after an install: 91 s of loading before the service writes its start time */
        ownAfterASlowStart: state(command, bun('홍길동'), 91_712),
        tookOverTheNumberLater: state(command, bun('홍길동'), -60_000),
        tookOverTheNumberAtOnce: state(command, bun('홍길동'), -1_000),
        otherProgram: state(command, 'C:\\Users\\홍길동\\other\\bun.exe'),
        ownWithoutTheFirstStatement: state(command.replace(/^\[Console\][^;]+; /, ''), bun('홍길동')),
      };
      ctx.recorder.event('win-update-korean-account-path', seen);
      return seen.own === 'owned' && seen.ownAfterASlowStart === 'owned' && seen.tookOverTheNumberLater === 'uncertain' && seen.tookOverTheNumberAtOnce === 'uncertain'
        && seen.otherProgram === 'uncertain' && seen.ownWithoutTheFirstStatement === 'uncertain'
        ? { ok: true } : { ok: false, reason: 'service-not-known', diff: JSON.stringify(seen) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
