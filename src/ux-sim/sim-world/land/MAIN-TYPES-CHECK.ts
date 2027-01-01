// MAIN-TYPES-CHECK — 12-23: landing stopped waiting for types and a loop a person had started was the only reader of main's types.
// Real: the main status service, the check, the script the server runs, git over a small main, the failure inbox.
//       and the way the commit reaches the server's mirror. Replaced: ssh (a shell in the server's home that counts what it is sent), bun install and the type checker (it reports each «BAD» line it finds).
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { serveMainStatus } from '../../../land-graph/train/main-refresh.js';
import { RUN_ON_MAIN_COPY } from '../../../land-graph/train/main-web-build.js';
import { checkMainTypes, MAIN_TYPES_SCRIPT, mainTypesLog, mainTypesPath, mainTypesVerdict, type MainTypesIo } from '../../../land-graph/train/main-types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TSGO = `#!/bin/bash
[ -e "$HOME/broken" ] && { echo Killed; exit 137; }
[[ " $* " == *" --listFiles "* ]] && find "$PWD/src" "$PWD/node_modules" -type f && echo "$PWD/node_modules/lib/other.ts"
grep -rn BAD src | sed -E 's/^([^:]+):([0-9]+):.*BAD (.*)$/\\1(\\2,1): error TS2322: \\3/' | grep . && exit 2
exit 0
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-CHECK',
  title: "Main's own service reads the whole main's types and gives each new error to the PR that made it",
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'types-')), repo = join(root, 'repo'), home = join(root, 'home');
    mkdirSync(repo); mkdirSync(join(home, '.bun/bin'), { recursive: true });
    const bun = join(home, '.bun/bin/bun');
    writeFileSync(join(home, 'tsgo'), TSGO);
    writeFileSync(bun, '#!/bin/bash\nmkdir -p node_modules/.bin && cp "$HOME/tsgo" node_modules/.bin/tsgo && chmod +x node_modules/.bin/tsgo\n'); chmodSync(bun, 0o755);
    // git and the check both reach the server through this; `sent` holds every byte that went there
    writeFileSync(join(home, 'ssh'), '#!/bin/bash\nwhile [[ $1 == -* ]]; do [[ $1 == -o ]] && shift; shift; done; shift; cd "$HOME"; tee -a sent | bash -c "$*"\n'); chmodSync(join(home, 'ssh'), 0o755);
    const sent = () => existsSync(join(home, 'sent')) ? statSync(join(home, 'sent')).size : 0;
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const land = (pr: number, files: Record<string, string>) => {
      for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); }
      git('add', '-A'); git('commit', '-qm', `change (#${pr})`); return git('rev-parse', 'HEAD');
    };
    git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');

    const now = new Date('2026-12-23T00:00:00Z'), asked: string[] = [];
    let need = 0, bunCheck = '', range: 'ok' | 'unread' | 'throws' = 'ok';
    const io: MainTypesIo = {
      clock: () => new Date(now),
      lands: (from, to) => range === 'throws' ? (() => { throw new Error('git is gone'); })() : range === 'unread' ? null : git('log', '--first-parent', '--format=%H %s', `${from}..${to}`).split('\n').filter(Boolean).map(l => {
        const sha = l.slice(0, 40);
        return { sha, pr: Number(/#(\d+)\)$/u.exec(l)?.[1]) || null, files: git('diff-tree', '--no-commit-id', '--name-only', '-r', sha).split('\n') };
      }),
      check: async head => {
        asked.push(head);
        const run = spawnSync('bash', ['-c', RUN_ON_MAIN_COPY, 'main-types', repo, head, 'sim-server', `NEED=${need}\n${bunCheck}${MAIN_TYPES_SCRIPT}`], { encoding: 'utf8', env: { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}` } });
        const verdict = mainTypesVerdict(run.stdout);
        return verdict === 'next' ? undefined : verdict;
      },
    };
    const next = (head: string) => { now.setTime(+now + 11 * 60_000); return checkMainTypes(root, head, io); };
    const open = () => failures(root).filter(r => !r.closed && r.ref?.startsWith('main-types:'));

    // a big file that was there before: a whole copy would be over 3 MB
    writeFileSync(join(repo, 'big.bin'), randomBytes(3_000_000)); git('add', '-A'); git('commit', '-qm', 'change (#0)');
    const a = land(1, { 'package.json': '{}', 'apps/pwa/package.json': '{}', 'src/old.ts': "// BAD an old '{ a: 1 }' error\n", 'src/a.ts': 'ok\n', 'src/b.ts': 'ok\n' });
    const mirror = join(home, 'mirror/elanous-agent.git'); execFileSync('git', ['clone', '-q', '--bare', repo, mirror]);
    if (process.platform !== 'linux') return (await checkMainTypes(root, a, io)) === 'unmeasured' && !existsSync(mainTypesPath(root)) ? { ok: true } : simWorldFailure('a server without /proc/meminfo must say it did not measure');
    // the running service starts the first round; the main verdict it keeps is not touched
    const stop = serveMainStatus(root, { clock: io.clock, ready: () => false, check: async () => undefined, gate: { tip: () => a } as never, types: io });
    for (let i = 0; i < 200 && !existsSync(mainTypesPath(root)); i++) await new Promise(r => setTimeout(r, 25));
    await stop();
    const first = { rounds: asked.length, open: open().length };

    // #2 breaks its own file, #3 lands beside it; the old error moves down a line and is still the old one
    land(2, { 'src/a.ts': 'x\n// BAD wrong kind\n' });
    const b = land(3, { 'src/b.ts': 'fine\n', 'src/old.ts': "\n// BAD an old '{ a: 1 }' error\n" });
    const broke = await next(b), rows = open().map(r => ({ ref: r.ref, goalId: r.goalId, line: r.line, why: r.evidence, done: r.done }));
    const early = await checkMainTypes(root, land(4, { 'src/c.ts': 'ok\n' }), io);
    // a checker that dies, or a server with no memory, is no verdict and closes nothing
    writeFileSync(join(home, 'broken'), '');
    const died = await next(git('rev-parse', 'HEAD')), keptOpen = open().length;
    execFileSync('rm', [join(home, 'broken')]); need = 1_000_000;
    const full = await next(git('rev-parse', 'HEAD')); need = 0;
    // a range that cannot be read blames nobody, and a check that throws leaves its row too
    const blind: string[] = [];
    for (const how of ['unread', 'throws'] as const) { range = how; blind.push(await next(git('rev-parse', 'HEAD'))); blind.push(await checkMainTypes(root, git('rev-parse', 'HEAD'), io)); }
    range = 'ok'; const kept = open().length;
    // the same PR brings a second error in another file; it gets its own bundle row (one row per bundle, not per PR), so fixing the first closes only its bundle
    const second = await next(land(2, { 'src/d.ts': '// BAD another kind\n' })), twoBundles = open().length;
    await next(land(6, { 'src/a.ts': 'ok\n' })); const half = open().length;
    // the repair lands: the failure closes itself
    const fixed = await next(land(5, { 'src/d.ts': 'ok\n' })), left = open().length;
    // SERVER-BUN-PIN: the pinned Bun judges when its file is the official one. It words the known error differently, and that is no new error.
    const kept9 = join(home, '.bun-9.9.9/bun'), other = `#!/bin/bash\n[ "$1 $2" = "check --all" ] || exit 70\nbash "$HOME/tsgo" | sed 's/{ a: 1 }/{ ... }/'; exit 1\n`;
    mkdirSync(dirname(kept9)); writeFileSync(kept9, other); chmodSync(kept9, 0o755);
    bunCheck = `BUN_CHECK=9.9.9; BUN_SUMS='x ${createHash('sha256').update(other).digest('hex')}'\n`;
    const e8 = land(8, { 'src/e.ts': 'ok\n' }), worded = [await next(e8), (await io.check(e8))?.by];
    writeFileSync(kept9, `${other}# altered\n`); worded.push((await io.check(e8))?.by);
    rmSync(kept9); worded.push((await io.check(e8))?.by); bunCheck = '';
    // MAIN-COPY-SENDS-THE-CHANGE (12-23: every check sent the whole tree over the one relay and froze all spots): nine rounds sent only what
    // was new. A server with no mirror, or with an empty one, is refused before anything is sent to it.
    const small = sent() < 1_000_000, tip = git('rev-parse', 'HEAD');
    rmSync(mirror, { recursive: true }); const none = await io.check(tip) ?? 'refused';
    execFileSync('git', ['init', '-q', '--bare', mirror]); const empty = await io.check(tip) ?? 'refused';
    const counted = readFileSync(mainTypesLog(root), 'utf8').trim().split('\n').map(l => { const r = JSON.parse(l) as { rc?: number; files?: number }; return `${r.rc ?? '-'}/${r.files ?? '-'}`; });
    const copy = { small, none, empty, smallAfter: sent() < 1_000_000 };
    const log = readFileSync(mainTypesLog(root), 'utf8').trim().split('\n').map(l => { const r = JSON.parse(l) as { verdict: string; errors?: number; prs?: (number | null)[] }; return `${r.verdict}/${r.errors ?? '-'}/${r.prs?.join() ?? '-'}`; });
    const got = { first, broke, rows, early, died, keptOpen, full, blind, kept, second, twoBundles, half, fixed, left, worded, log, copy, counted };
    ctx.recorder.event('main-types', got);
    const ok = counted.join(' ') === '2/3 2/3 -/- -/- -/- -/- 2/5 2/5 2/5 1/-' && copy.small && copy.none === 'refused' && copy.empty === 'refused' && copy.smallAfter && first.rounds === 1 && first.open === 0 && broke === 'new-errors' && rows.length === 1 && !!rows[0]!.ref?.startsWith('main-types:') && !!rows[0]!.goalId?.startsWith('MAIN-TYPES-')
      && rows[0]!.line.includes('src/a.ts') && !!rows[0]!.why?.includes('src/a.ts: error TS2322: wrong kind') && !rows[0]!.why.includes('an old') && !!rows[0]!.done?.includes('Main has none of these errors')
      && early === 'skipped' && died === 'unmeasured' && full === 'unmeasured' && keptOpen === 1 && fixed === 'same' && left === 0 && blind.join() === 'unmeasured,skipped,unmeasured,skipped' && kept === 1 && second === 'new-errors' && twoBundles === 2 && half === 1 && worded.join() === 'same,bun-9.9.9,tsgo,tsgo'
      && log.join(' ') === 'same/1/ new-errors/2/2 unmeasured/-/- unmeasured/-/- unmeasured/-/- unmeasured/-/- new-errors/3/2 same/2/ same/1/ same/1/' && !existsSync(join(root, 'land-rail', 'main-status.json'));
    return ok ? { ok: true } : simWorldFailure(JSON.stringify(got));
  },
}];
