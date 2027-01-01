import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { fileListLateLine, filesOfLanding } from '../../../kit/gate-desk/landed-files.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-12-31T22:00:00.000Z');
const MIN = 60_000;
const headOf = (pr: number) => pr.toString(16).padStart(40, 'd');

/** From 01-01 18:57 KST: 175 checks of landed PRs waited since the morning for a file list that only open PRs have. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'LANDED-CHECKS-READ-THEIR-LANDING', title: 'A check of a landed PR reads its files from the landing commit, a few start at a time',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'landed-files'), repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
    const git = (args: string[]) => spawnSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    const land = (file: string): string => { writeFileSync(join(repo, file), `${file}\n`); git(['add', file]); git(['commit', '-qm', file]); return git(['rev-parse', 'HEAD']).stdout.trim(); };
    git(['init', '-q']); land('first.ts');
    const plainLanding = land('index.ts'), csLanding = land('Verify.cs'), lost = 'e'.repeat(40);

    const kinds = parseJobKinds(readFileSync(join(REPO, 'graphs/policies/job-kinds.yaml'), 'utf8'));
    const max = kinds.kinds.get('pregate-light')!.landedStartsMax!, lateMin = kinds.desk.fileListLateMin!;
    const store = fileDeskStore(join(root, 'desk')), [plain, kit] = DEFAULT_HOSTS.filter((h) => h.roles.includes('gate')).map((h) => h.host);
    const open = new Map<number, string>(), files = new Map<number, { path: string }[]>();
    const ask = (pr: number, at: number, landing?: string, regate?: string) => submit(store, kinds, { kind: 'pregate-light', by: landing ? 'JUDGE-BUTLER' : 'STEWARD',
      params: { pr: String(pr), head: headOf(pr), ...(landing ? { merged: 'true', landing } : {}), ...(regate ? { regate } : {}) } }, at).job.key;
    let reads = 0;
    const pass = (at: number) => dispatchOnce(store, kinds, { nowMs: at, runnerHost: plain!, alive: () => true, kill: () => {}, launch: () => 1,
      registryHosts: () => new Set([plain!, kit!]), room: () => [{ host: plain!, free: 40 }, { host: kit!, free: 40, tags: ['capability:dotnet'] }],
      prHeads: () => ({ fetchedAtMs: at, heads: open, files }), landedFiles: (landing) => { reads++; return filesOfLanding(git, landing); } });

    // Landed ones asked first: C#, one whose commit HQ lacks, one that names no commit, and many plain ones. The open ones come after them.
    const cs = ask(1, T0, csLanding), gone = ask(2, T0 + 1, lost), twice = [ask(3, T0 + 2, plainLanding, 'landing-a'), ask(3, T0 + 3, plainLanding, 'landing-b')];
    for (let pr = 10; pr < 30; pr++) ask(pr, T0 + pr, plainLanding);
    const unnamed = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE-BUTLER', params: { pr: '4', head: headOf(4), merged: 'true' } }, T0 + 50).job.key;
    const openKeys: string[] = [];
    for (let pr = 100; pr < 106; pr++) { open.set(pr, headOf(pr)); files.set(pr, [{ path: 'src/a.ts' }]); openKeys.push(ask(pr, T0 + MIN)); }
    // An open PR without its list still waits, as before.
    open.set(200, headOf(200)); const noList = ask(200, T0 + MIN);

    const perPass: number[] = [], starts: string[] = [], hosts = new Map<string, string>();
    let lastOpen = 0, clock = T0 + MIN, early: string | undefined;
    for (let n = 1; n <= 30 && store.list().some((j) => j.status === 'queued' && j.key !== noList); n++) {
      clock += MIN;
      const r = pass(clock);
      early ??= fileListLateLine(r.fileListLate);
      perPass.push(r.launched.filter((l) => store.read(l.key)?.params.merged === 'true').length);
      for (const l of r.launched) { starts.push(l.key); hosts.set(l.key, l.host); if (openKeys.includes(l.key)) lastOpen = n; }
    }
    const late = pass(T0 + MIN + (lateMin + 1) * MIN);
    const events = readFileSync(join(root, 'desk', 'events.jsonl'), 'utf8').split('\n').filter((l) => l.includes('landed-files-unread')).map((l) => JSON.parse(l) as { key: string; why: string });
    const landedBeforeLastOpen = perPass.slice(0, lastOpen).reduce((a, b) => a + b, 0), landedKeys = starts.filter((k) => store.read(k)?.params.merged === 'true');
    const got = {
      max, most: Math.max(...perPass), landed: landedKeys.length, once: new Set(starts).size === starts.length, sameJob: twice[0] === twice[1],
      openAll: openKeys.every((k) => hosts.has(k)), lastOpen, landedBeforeLastOpen, csHost: hosts.get(cs) === kit, goneRan: hosts.has(gone), unnamedRan: hosts.has(unnamed),
      said: events.map((e) => e.key).sort().join() === [gone, unnamed].sort().join() && events.every((e) => e.why), reads, noListWaits: store.read(noList)?.status === 'queued', early, late: fileListLateLine(late.fileListLate),
    };
    ctx.recorder.event('landed.files', got);
    return got.most <= max && got.landed === 24 && got.once && got.sameJob && got.openAll && got.landedBeforeLastOpen <= max * lastOpen && got.landedBeforeLastOpen < 24
      && got.csHost && got.goneRan && got.unnamedRan && got.said && got.reads === 23 && got.noListWaits && got.early === ''
      && got.late === ` · 1 light checks late (oldest ${lateMin + 1}m): waiting for same-head PR file list` ? { ok: true } : { ok: false, diff: JSON.stringify(got) };
  },
}];
