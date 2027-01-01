// CUT-KNOWS-WHAT-IT-LEAVES-BEHIND — The desktop build of main asks another server, and the cut says what it leaves behind
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJson } from '../../../kit/homeostasis/ledger.js';
import { buildOnPool } from '../../../land-graph/train/live.js';
import { checkMainWebBuild, webBuildPath, type WebBuildRow } from '../../../land-graph/train/main-web-build.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { formatLeftBehind, measuredCutCommit } from '../../../release-loop/cut-commit.js';
import { createRun, defaultHandCut, readLedger, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

const V = '0.4.99';
const CUT = '2026-12-31T04:00:00.000Z';
const CLOCK = { rehearsalAt: '2026-12-30T22:00:00.000Z', cutAt: CUT, publishAt: '2026-12-31T06:00:00.000Z' };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CUT-KNOWS-WHAT-IT-LEAVES-BEHIND',
    title: 'The desktop build of main asks another server, and the cut says what it leaves behind',
    async run(ctx) {
      const root = ctx.universeRoot;
      const repo = join(root, 'repo'), remote = join(root, 'remote.git'), wt = join(root, 'cut'), rail = join(root, 'land-rail');
      mkdirSync(repo, { recursive: true });
      mkdirSync(rail, { recursive: true });
      const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' }).trim();
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
      git('init', '-q', '-b', 'main');
      git('config', 'user.name', 'sim');
      git('config', 'user.email', 'sim@example.invalid');
      git('remote', 'add', 'origin', remote);

      // Four landings on main: c[0]..c[3], newest last.
      const c = [3, 2, 1, 0].map(n => {
        const at = new Date(Date.parse(CUT) - (n * 10 + 1) * 60_000).toISOString();
        execFileSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', `landing ${3 - n}`], {
          env: { ...process.env, GIT_COMMITTER_DATE: at, GIT_AUTHOR_DATE: at },
        });
        return git('rev-parse', 'HEAD');
      });
      git('push', '-q', '-u', 'origin', 'main');

      // 1. Desktop build pool fallback: first server gives no answer, next server answers in the same round.
      const asked: string[] = [];
      let clockMs = Date.parse(CUT);
      const desktopVerdict = await checkMainWebBuild(root, c[0]!, {
        clock: () => new Date(clockMs),
        changed: () => ['apps/desktop/src/main.ts'],
        build: async () => buildOnPool(['srv-last', 'srv-next'], async host => {
          asked.push(host);
          return host === 'srv-last' ? { out: '' } : { out: 'DESKTOP_BUILD rc=0\n' };
        }),
      }, 'desktop');
      ctx.recorder.event('desktop-build-fallback', { asked, desktopVerdict });
      assert.equal(desktopVerdict, 'green');
      assert.deepEqual(asked, ['srv-last', 'srv-next']);
      assert.deepEqual(readJson<WebBuildRow>(webBuildPath(root, 'desktop'))?.commit, c[0]!);

      // 2. E1: When no server answers for 30+ minutes with changed product files, OP is told once and the old row stays as it is.
      const e1Root = join(root, 'e1-unmeasured');
      mkdirSync(join(e1Root, 'land-rail'), { recursive: true });
      const oldRow: WebBuildRow = { commit: c[0]!, at: new Date(clockMs).toISOString(), ok: true };
      writeFileSync(webBuildPath(e1Root, 'desktop'), JSON.stringify(oldRow));
      const noAnswerIo = {
        clock: () => new Date(clockMs),
        changed: () => ['apps/desktop/src/main.ts'],
        build: async () => buildOnPool(['srv-last', 'srv-next'], async () => ({ out: '' })),
      };
      assert.equal(await checkMainWebBuild(e1Root, c[1]!, noAnswerIo, 'desktop'), 'unmeasured');
      clockMs += 15 * 60_000;
      assert.equal(await checkMainWebBuild(e1Root, c[1]!, noAnswerIo, 'desktop'), 'unmeasured');
      clockMs += 20 * 60_000; // 35 minutes elapsed
      assert.equal(await checkMainWebBuild(e1Root, c[1]!, noAnswerIo, 'desktop'), 'unmeasured');
      clockMs += 15 * 60_000; // 50 minutes elapsed: must still be said only once
      assert.equal(await checkMainWebBuild(e1Root, c[1]!, noAnswerIo, 'desktop'), 'unmeasured');
      assert.deepEqual(readJson<WebBuildRow>(webBuildPath(e1Root, 'desktop')), oldRow);
      const msgStore = openMsgStore(join(e1Root, 'msg', 'messages.db'));
      try {
        const opAlerts = msgStore.list('OP', 0, 10).filter(m => m.body.includes('desktop build'));
        ctx.recorder.event('desktop-build-unmeasured-alert', { count: opAlerts.length });
        assert.equal(opAlerts.length, 1);
      } finally { msgStore.close(); }

      // 3. Cut older than newest green main names the landings it leaves behind before it cuts.
      writeFileSync(join(rail, 'installable-main.json'), JSON.stringify({ head: c[3]!, passed: [c[1]!, c[3]!] }));
      writeFileSync(join(rail, 'web-build.json'), JSON.stringify({ at: CUT, ok: true, commit: c[3]! }));
      writeFileSync(join(rail, 'desktop-build.json'), JSON.stringify({ at: CUT, ok: false, commit: c[3]!, broken: { after: c[1]! } }));

      const events: string[] = [];
      const mail: string[] = [];
      const deps: ExecDeps = {
        now: () => new Date(Date.parse(CUT) + 60_000),
        stateRoot: root,
        mode: () => 'live',
        detect: async () => null,
        alive: () => false,
        probes: {
          now: () => new Date(Date.parse(CUT) + 60_000),
          watch: async () => null,
          mtimeMs: () => null,
          readJson: () => ({ ok: true }),
          readLines: () => [],
          cells: async () => [],
          idleSeats: async () => [],
          landedCount: async () => 0,
          handsUpCount: async () => 0,
          publishedVersions: async () => [],
          installedVersion: async () => null,
        },
        start: (step, cmd, logPath, rcPath) => {
          events.push(`start:${step.id}`);
          const run = step.id === 'cut'
            ? spawnSync('sh', ['-c', cmd.slice(0, cmd.indexOf(' && cd ', cmd.indexOf('worktree add')))], { encoding: 'utf8' })
            : { status: 0, stdout: '', stderr: '' };
          writeFileSync(logPath, run.stdout + run.stderr);
          writeFileSync(rcPath, `${run.status}\n`);
          return 100 + events.length;
        },
        post: (_to, _kind, body) => {
          events.push(`post:${body}`);
          mail.push(body);
          return `msg#${mail.length}`;
        },
        planOptions: { seatState: root, repo, worktree: wt, instanceRoot: root, cli: 'synthetic' },
        handCut: defaultHandCut({ worktree: () => wt }),
        cutCommit: (now, version) => measuredCutCommit(root, repo, now, version),
      };

      createRun(root, { version: V, quick: true, clock: CLOCK, notesFile: join(root, 'notes.md'), prepDir: join(root, 'home', 'prep'), by: 'sim' }, deps.now());
      await tickRelease(V, deps);

      assert.ok(existsSync(wt), 'cut worktree created');
      assert.equal(execFileSync('git', ['-C', wt, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), c[1]!);

      const postIdx = events.findIndex(e => e.startsWith('post:') && e.includes('Leaves behind 2 green landing(s)'));
      const cutStartIdx = events.indexOf('start:cut');
      ctx.recorder.event('cut-left-behind', { postIdx, cutStartIdx, mail });
      assert.ok(postIdx >= 0 && cutStartIdx > postIdx, 'left-behind landings named before cut starts');
      assert.ok(mail[0]!.includes(c[2]!.slice(0, 12)) && mail[0]!.includes('landing 2'));
      assert.ok(mail[0]!.includes(c[3]!.slice(0, 12)) && mail[0]!.includes('landing 3'));

      const cutFromRow = readLedger(root, V).find(r => r.kind === 'cut-from');
      assert.equal(cutFromRow?.sha, c[1]!);
      assert.equal(cutFromRow?.newestGreen, c[3]!);
      assert.deepEqual(cutFromRow?.leftBehind, [
        { sha: c[2]!, title: 'landing 2' },
        { sha: c[3]!, title: 'landing 3' },
      ]);

      // 4. Unread: when newestGreen cannot be read in git, leftBehindError says could not read instead of empty.
      const unreadRoot = join(root, 'unread-cut');
      const unreadRail = join(unreadRoot, 'land-rail');
      mkdirSync(unreadRail, { recursive: true });
      const missingGreen = 'deadbeef'.repeat(5);
      writeFileSync(join(unreadRail, 'installable-main.json'), JSON.stringify({ head: missingGreen, passed: [c[1]!, missingGreen] }));
      writeFileSync(join(unreadRail, 'web-build.json'), JSON.stringify({ at: CUT, ok: true, commit: c[3]! }));
      writeFileSync(join(unreadRail, 'desktop-build.json'), JSON.stringify({ at: CUT, ok: true, commit: c[1]! }));
      const unreadCut = measuredCutCommit(unreadRoot, repo, new Date(Date.parse(CUT) + 60_000), V);
      assert.ok('sha' in unreadCut && unreadCut.leftBehindError?.includes('could not read landings'), 'unreadable newestGreen sets leftBehindError');
      assert.ok('sha' in unreadCut && formatLeftBehind(unreadCut).includes('could not read landings'));

      return { ok: true };
    },
  },
];
