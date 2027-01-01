// The shipped backup script over a made-up headquarters: does the large copy hold every paper the hand-kept script holds, and do target, row file and
// the step back under load come from the policy files?
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..'), SCRIPT = join(REPO, 'scripts/hq-survival-backup.sh');
const filesIn = (dir: string): string[] => existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => join(e.parentPath, e.name).slice(dir.length + 1)).sort() : [];
/** Rows carry Korean time. */
const stamp = (msAgo: number): string => new Date(Date.now() - msAgo + 9 * 3_600_000).toISOString().slice(0, 19).replace(/[-:]/gu, '').replace('T', '-');
/** What the hand-kept script takes from the seats (its two searches, read 12-29), and what it leaves. */
const TAKEN = ['OPS-RULES.md', 'OP/PLAN.md', 'OP/scheduled.tsv', 'OP/tools/helper.sh', 'OP/tools/rail-build.sh', 'OP/tools/table.tsv', 'registry.json'];
const LEFT = ['OP/evidence/20260101/run.json', 'OP/api-token.md', 'OP/tools/secret-put.sh', 'OP/tools/deep/part.sh', 'OP/film.mp4'];
const HOST_LISTS = ['crontab.txt', 'eln-version.txt', 'hq-lease.txt', 'launchctl-list.txt', 'pub-list.txt', 'tailscale-serve.json'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-BACKUP-SCRIPT-LOSES-NOTHING', title: 'The large copy holds what the hand-kept backup script holds, and steps back while the machine is busy',
  run: async ({ universeRoot, recorder }) => {
    const home = join(universeRoot, 'home'), hq = join(home, 'elanous-hq'), src = join(home, '.elanous'), standby = join(universeRoot, 'standby');
    const put = (path: string, text = '{}'): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
    for (const path of [...TAKEN, ...LEFT]) put(join(hq, 'seat-state', path), 'x');
    const notes = `.claude/projects/${join(hq, 'seats/OP').replace(/[/.]/gu, '-')}/memory/MEMORY.md`;
    put(join(home, notes), 'a note'); put(join(home, '.claude/projects/-somewhere-else/memory/MEMORY.md'), 'not ours');
    put(join(home, 'Library/LaunchAgents/com.elanous.a.plist'), '<plist/>'); put(join(home, 'Library/LaunchAgents/com.elanous.b.plist'), '<key>API_KEY</key>');
    put(join(src, 'loops/row.json')); put(join(src, 'federation.yaml'), 'hq:\n  authorityLocation: house\n  standby:\n    cloud: far-machine\n    warm: near-machine\n');
    // what this machine really runs is not the question here
    for (const tool of ['eln', 'tailscale', 'crontab', 'launchctl']) { put(join(home, 'bin', tool), '#!/bin/sh\necho synthetic\n'); chmodSync(join(home, 'bin', tool), 0o755); }
    // the federation check of the standby, as good or as broken as LINT says
    writeFileSync(join(home, 'bin/eln'), '#!/bin/sh\ncase "$*" in *lint*) echo "$LINT";; *) echo synthetic;; esac\n');
    const rows = join(hq, 'seat-state/RES/evidence/hq-backup/LEDGER.tsv');
    const run = (args: string[], more: Record<string, string> = {}): { exit: number | null; said: string } => {
      const env: Record<string, string | undefined> = { ...process.env, HOME: home, PATH: `${join(home, 'bin')}:${process.env.PATH}`, NODE_ENV: 'test', HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_STANDBY_ROOT: standby, HQ_BACKUP_MIRROR: join(universeRoot, 'mirror'), ...more };
      for (const key of ['HQ_BACKUP_PEER', 'HQ_BACKUP_LEDGER', 'HQ_BACKUP_WORK', 'HQ_BACKUP_SRC', 'HQ_BACKUP_HQ', 'HQ_BACKUP_GRAPH_FILE', 'HQ_BACKUP_TAG', 'HQ_BACKUP_KERNEL_LOCKED']) if (!(key in more)) delete env[key];
      const r = spawnSync('bash', [SCRIPT, ...args], { env, encoding: 'utf8', timeout: 60_000 });
      return { exit: r.status, said: `${r.stdout}${r.stderr}`.trim() };
    };
    const target = /^peer=(.*)$/mu.exec(run(['targets']).said)?.[1];
    // never a good large copy: it runs, however busy the machine is
    const first = run(['t2'], { HQ_BACKUP_LOAD_PER_CORE: '9' });
    const latest = join(standby, 't2/latest'), seats = filesIn(join(latest, 'seat-state')), host = filesIn(join(latest, 'host'));
    const copies = (): number => existsSync(join(standby, 't2')) ? readdirSync(join(standby, 't2')).filter(n => /^\d{8}-/u.test(n)).length : 0;
    const papers = { missing: TAKEN.filter(f => !seats.includes(f)), tooMuch: seats.filter(f => !TAKEN.includes(f)), notes: filesIn(join(latest, 'claude-memory')).length,
      lists: HOST_LISTS.filter(f => !host.includes(f)), agents: host.filter(f => f.startsWith('LaunchAgents/')) };
    if (!existsSync(rows)) return { ok: false, diff: JSON.stringify({ target, first: first.exit, papers, rows: 'not where the readers look' }) };
    const rowsKept = /\tt2\tt2\tOK\t/u.test(readFileSync(rows, 'utf8'));
    const had = copies(), busy = run(['t2'], { HQ_BACKUP_LOAD_PER_CORE: '9' }), afterBusy = copies() - had;
    const asked = run(['t2', '--event', 'by-hand'], { HQ_BACKUP_LOAD_PER_CORE: '9' }), afterAsked = copies() - had;
    writeFileSync(rows, `${stamp(25 * 3_600_000)}\tt2\tt2\tOK\t1\t-\t-\n`);
    const old = run(['t2'], { HQ_BACKUP_LOAD_PER_CORE: '9' }), afterOld = copies() - had;
    const good = run(['t1'], { LINT: '[{"level":"error","code":"other"}]' }), mirrored = filesIn(join(universeRoot, 'mirror')).filter(f => f === 'loops/row.json' || f === 'federation.yaml').length;
    // the words the readiness check of the hand-kept script looks for
    const readable = readFileSync(rows, 'utf8').split('\n').some(l => l.split('\t')[1] === 't1' && /mirror=applied dbs=\d+\/\d+ lint=ok\(info:1-error\)/u.test(l));
    writeFileSync(join(src, 'federation.yaml'), 'broken');
    const broken = run(['t1'], { LINT: '[{"level":"error","code":"declaration"}]', HQ_BACKUP_PEER: 'near-machine' });
    const small = { good: good.exit, mirrored, readable, brokenRefused: broken.exit !== 0, keptGood: readFileSync(join(universeRoot, 'mirror/federation.yaml'), 'utf8') !== 'broken' };
    const refused = [run(['daily', '--upload']), run(['prune'])].map(r => r.exit), afterRefused = copies() - had;
    const seen = { target, first: first.exit, papers, rowsKept, busy: [busy.exit, busy.said.startsWith('t2 SKIP-LOAD'), afterBusy], asked: [asked.exit, afterAsked], old: [old.exit, afterOld], small, refused, afterRefused };
    recorder.event('large-copy', { ...seen, said: first.exit === 0 ? '' : first.said.slice(-300) });
    const want = { target: 'near-machine', first: 0, papers: { missing: [], tooMuch: [], notes: 1, lists: [], agents: ['LaunchAgents/_skipped-has-values.txt', 'LaunchAgents/com.elanous.a.plist'] }, rowsKept: true,
      busy: [0, true, 0], asked: [0, 1], old: [0, 2], small: { good: 0, mirrored: 2, readable: true, brokenRefused: true, keptGood: true }, refused: [2, 2], afterRefused: 2 };
    return { ok: JSON.stringify(seen) === JSON.stringify(want), diff: JSON.stringify(seen) };
  },
}];
