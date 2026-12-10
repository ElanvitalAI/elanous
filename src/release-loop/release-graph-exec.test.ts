// Sim world for the release graph executor: a virtual clock walks the 0.3.36 countdown; commands are fake (rc files,
// log lines), mail is captured, detection is injected. Expectations are independent literals (QUICKPASS-GOLDEN ids,
// commands, counts). The golden-ledger scenario suite (48 assertions) runs through seat-state/REL/evidence/quickpass-sim.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readVerifyDocsResult } from '../cli/release-cli.js';
import type { ConditionProbes } from '../loops/trigger-conditions.js';
import {
  compareTable, configuredMode, createRehearsal, createRun, criticalPath, loadRun, markDone, noGoWith, readLedger, rehearsalKey, rehearsalReceiptPath, releaseSteps, resumeFrom, skipStep, stepsFor, tickRelease,
  type Detected, type ExecDeps, type Mode, type StepDef,
} from './release-graph-exec.js';

const CLOCK = { rehearsalAt: '2026-11-25T13:00:00.000Z', cutAt: '2026-11-25T19:00:00.000Z', publishAt: '2026-11-25T21:00:00.000Z' };
const V = '0.3.36';
const SHA = 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00';
const OPTS = { railHqHost: null, seatState: '/hq/seat-state', uid: 501, cli: 'elanous', repo: '/r', instanceRoot: '/i', pregateHosts: ['minim5', 'gcp3', 'msb1'] };

let root: string;
let now: Date;
let mail: Array<{ to: string; kind: string; body: string }>;
let started: string[];
let exits: Record<string, number>;
let exitLogs: Record<string, string>;
let hang: Set<string>;
let security: Set<string>;
let detected: Record<string, Detected>;
let pollRows: string[];
let nextNotes: string | null;
const procs = new Map<number, { step: string; logPath: string }>();

function probes(): ConditionProbes {
  return {
    now: () => now, watch: async () => null, mtimeMs: () => null,
    readJson: () => ({ sha: SHA, ok: true }),
    readLines: () => pollRows,
    cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
    publishedVersions: async () => [V], installedVersion: async () => null,
  };
}

function deps(mode: Mode): ExecDeps {
  let pid = 1000;
  return {
    now: () => now, stateRoot: root, mode: () => mode, probes: probes(),
    detect: async (_v: string, step: StepDef) => detected[step.id] ?? null,
    start: (step, _cmd, logPath, rcPath, secPath) => {
      started.push(step.id);
      const p = ++pid;
      writeFileSync(logPath, exitLogs[step.id] ?? `start ${step.id}\n`);
      procs.set(p, { step: step.id, logPath });
      if (!hang.has(step.id)) {
        if (security.has(step.id)) writeFileSync(secPath, 'secret\n');
        writeFileSync(rcPath, `${exits[step.id] ?? 0}\n`);
      }
      return p;
    },
    alive: (p) => hang.has(procs.get(p)?.step ?? ''),
    post: (to, kind, body) => { mail.push({ to, kind, body }); return `msg#${mail.length}`; },
    planOptions: OPTS,
    readNextNotes: () => nextNotes,
  };
}

const at = (iso: string) => { now = new Date(iso); };
const advance = (min: number) => { now = new Date(now.getTime() + min * 60_000); };
async function tickFor(mode: Mode, minutes: number, stepMin = 1) {
  for (let m = 0; m < minutes; m += stepMin) { await tickRelease(V, deps(mode)); advance(stepMin); }
}
const op = (answer: 'GO' | 'NO-GO') => JSON.stringify({ poll: '0.3.36:L-3', voter: 'OP', answer, sha: SHA, evidence: 'OP #1' });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'release-graph-'));
  mail = []; started = []; exits = {}; exitLogs = {}; hang = new Set(); security = new Set(); detected = {}; pollRows = [op('GO')]; nextNotes = '## What you get\nA benefit\n'; procs.clear();
  at('2026-11-25T12:00:00.000Z');
  createRun(root, { version: V, quick: true, clock: CLOCK, notesFile: '/h/notes.md', prepDir: '/h/prep' }, now, OPTS);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('dev-bump: pr land --hold exit 1 hard-stops without finishing and wakes REL and OP', async () => {
  exits['dev-bump'] = 1;
  exitLogs['dev-bump'] = 'pr land --hold: write failed (exit 1)\n';
  markDone(root, V, 'cut', 'REL', 'cut receipt', now, OPTS);
  markDone(root, V, 'cut-push', 'REL', 'cut pushed', now, OPTS);
  await tickFor('live', 5);
  const state = loadRun(root, V)!;
  expect(state.steps['dev-bump']!.status).toBe('failed');
  expect(state.hardStop?.step).toBe('dev-bump');
  expect(state.hardStop?.reason).toBe('dev-bump exited 1');
  expect(state.steps['traffic-restore']?.status).toBe('done');
  expect((await tickRelease(V, deps('live'))).done).toBe(false);
  expect(state.done).toBeFalsy();
  expect(readLedger(root, V).some(r => r.kind === 'finished')).toBe(false);
  expect(mail.filter(m => m.to === 'REL' && m.kind === 'request' && m.body.includes('dev-bump exited 1'))).toHaveLength(1);
  expect(mail.some(m => m.to === 'OP' && m.body.includes('dev-bump'))).toBe(true);
  expect(started).not.toContain('publish');
});

test('empty What you get emits one advisory and does not stop cut', async () => {
  nextNotes = '# Next\n## What you get\n<!-- fill this in -->\n\n## Feat\n- Other changes\n';
  await tickFor('live', 10 * 60);
  expect(started.filter(x => x === 'cut')).toHaveLength(1);
  expect(mail.filter(x => x.body.includes('What you get is empty or missing'))).toHaveLength(1);
  expect(loadRun(root, V)!.hardStop).toBeFalsy();
});

test('failed active HQ rail blocks restart and update-all', async () => {
  exits.rail = 1;
  resumeFrom(root, V, 'rail', 'REL', now, OPTS);
  await tickFor('live', 10);
  expect(loadRun(root, V)!.hardStop?.step).toBe('rail');
  expect(started).toContain('rail');
  expect(started).not.toContain('els-restart');
  expect(started).not.toContain('update-all');
});

test('populated What you get does not emit the empty-section advisory', async () => {
  nextNotes = '# Next\n## What you get\n- A user benefit\n\n## Feat\n';
  await tickFor('live', 10 * 60);
  expect(started.filter(x => x === 'cut')).toHaveLength(1);
  expect(mail.filter(x => x.body.includes('What you get'))).toHaveLength(0);
});

test('rollover follows actual cut, retries failure, and does not wait for publish', async () => {
  let calls = 0;
  const d = { ...deps('live'), rolloverAtCut: () => { calls++; if (calls === 1) throw Error('temporary'); return ['C']; } };
  await tickRelease(V, d);
  expect(calls).toBe(0);
  markDone(root, V, 'cut', 'REL', 'cut receipt', now, OPTS);
  await tickRelease(V, d);
  expect(calls).toBe(1);
  expect(loadRun(root, V)!.steps.publish!.status).not.toBe('done');
  await tickRelease(V, d);
  await tickRelease(V, d);
  expect(calls).toBe(2);
  expect(readLedger(root, V).filter(x => x.kind === 'cut-rollover')).toHaveLength(1);
});

test('rejects a missing required clock before creating a run', () => {
  for (const field of ['rehearsalAt', 'cutAt', 'publishAt'] as const) {
    const clock = { ...CLOCK, [field]: undefined } as unknown as typeof CLOCK;
    expect(() => createRun(root, { version: '0.3.37', quick: true, clock }, now, OPTS)).toThrow(`${field} must be an ISO time`);
    expect(loadRun(root, '0.3.37')).toBeNull();
  }
});

test('rejects unordered or equal required times without creating a run', () => {
  for (const clock of [
    { ...CLOCK, rehearsalAt: CLOCK.cutAt },
    { ...CLOCK, publishAt: CLOCK.cutAt },
    { ...CLOCK, rehearsalAt: CLOCK.publishAt },
  ]) {
    expect(() => createRun(root, { version: '0.3.37', quick: true, clock }, now, OPTS))
      .toThrow('expected rehearsalAt < cutAt < publishAt');
    expect(loadRun(root, '0.3.37')).toBeNull();
  }
});

test('creating an existing version preserves the original clock and state', () => {
  const existing = loadRun(root, V)!;
  const result = createRun(root, {
    version: V, quick: false,
    clock: { rehearsalAt: '2027-01-01T00:00:00Z', cutAt: '2027-01-01T01:00:00Z', publishAt: '2027-01-01T02:00:00Z' },
  }, new Date('2027-01-01T00:00:00Z'), OPTS);
  expect(result).toEqual(existing);
  expect(loadRun(root, V)).toEqual(existing);
  expect(readLedger(root, V).filter(event => event.kind === 'created')).toHaveLength(1);
});

test('retry recovers the creation record after interruption following state publication', () => {
  const existing = loadRun(root, V)!;
  // Model a crash after state.json was published but before the creation ledger append.
  const ledgerPath = join(root, 'release-graph', V, 'ledger.jsonl');
  rmSync(ledgerPath);
  // Another operation may have appended after the interrupted creator; recovery must preserve it.
  const later = { at: '2026-11-25T12:01:00.000Z', kind: 'recovery-test-marker' };
  appendFileSync(ledgerPath, `${JSON.stringify(later)}\n`);
  const result = createRun(root, { version: V, quick: true, clock: CLOCK }, now, OPTS);
  expect(result).toEqual(existing);
  const rows = readLedger(root, V);
  expect(rows.filter(event => event.kind === 'created')).toHaveLength(1);
  expect(rows).toContainEqual(later);
});

describe('plan', () => {
  test('release pregate waits for the pushed cut and runs a focused light gate with --release-ref', () => {
    const gate = releaseSteps(V, CLOCK, { notesFile: '/h/notes.md', prepDir: '/h/prep' }, OPTS).find(s => s.id === 'pregate')!;
    expect(gate.needs).toEqual(['cut-push']);
    expect(gate.cmd).toContain('--light --focused test/rules-contract.test.ts');
    expect(gate.cmd).toContain('refs/heads/release/0.3.36');
  });
  test('quick path = the 21 golden steps + the board flip; the full path adds the hard rehearsal and telemetry', () => {
    expect(stepsFor(loadRun(root, V)!, OPTS).map(s => s.id)).toEqual(['cli-fresh', 'notes', 'roster', 'schedule', 'cut', 'cut-push', 'pregate', 'prebuild',
      'prepare', 'rehearsal', 'go', 'notes-public', 'publish', 'board-flip', 'npm', 'verify', 'docs', 'rail', 'els-restart', 'update-all', 'dev-bump', 'traffic-restore']);
    const full = releaseSteps(V, CLOCK, { notesFile: '/h/notes.md', prepDir: '/h/prep' }, OPTS);
    expect(full.filter(s => !s.quick).map(s => s.id)).toEqual(['rehearsal-hard', 'telemetry']);
  });

  test('hard-stops on build, publish, and rail failure; update-all waits for the els restart', () => {
    const steps = stepsFor(loadRun(root, V)!, OPTS);
    expect(steps.filter(s => s.hard).map(s => s.id)).toEqual(['cut', 'prepare', 'publish', 'npm', 'rail', 'dev-bump']);
    expect(steps.find(s => s.id === 'update-all')!.needs).toEqual(['els-restart']);
    expect(steps.find(s => s.id === 'publish')!.needs).toEqual(['prepare', 'go', 'notes-public']);
    expect(steps.filter(s => s.always).map(s => s.id)).toEqual(['traffic-restore']);
  });

  test('npm step: missing or empty token file fails fast and never runs npm publish', () => {
    const dir = mkdtempSync(join(tmpdir(), 'npm-tok-'));
    try {
      const bin = join(dir, 'bin'); mkdirSync(bin);
      const calls = join(dir, 'calls.txt');
      writeFileSync(join(bin, 'npm'), `#!/bin/sh\necho "$1" >> ${calls}\n[ "$1" = view ] && exit 1\nexit 0\n`, { mode: 0o755 });
      for (const [name, content] of [['missing', null], ['empty', '\n'], ['ok', 'tok123\n']] as const) {
        const tok = join(dir, `tok-${name}`);
        if (typeof content === 'string') writeFileSync(tok, content as string);
        writeFileSync(calls, '');
        const cmd = releaseSteps(V, CLOCK, { notesFile: '/h/notes.md', prepDir: '/h/prep' }, { ...OPTS, npmTokenFile: tok } as typeof OPTS).find(s => s.id === 'npm')!.cmd;
        const r = Bun.spawnSync(['sh', '-c', cmd ?? 'exit 99'], { env: { PATH: `${bin}:/usr/bin:/bin` } });
        const seen = readFileSync(calls, 'utf8');
        if (name === 'ok') { expect(r.exitCode).toBe(0); expect(seen).toBe('view\npublish\n'); continue; }
        expect(r.exitCode).toBe(1);
        expect(seen).toBe('view\n');
        expect(r.stderr.toString()).toContain('npm: token file missing or empty');
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  // RELEASE-GRAPH-TAIL-STEPS-FIX (대표 12-02 0.4.4 = Linux cloud HQ gcp1): hosts are config values, the OS picks the service manager.
  test('pregate plan uses an admitted preference or falls back to the first world fact host', () => {
    const files = { notesFile: '/h/notes.md', prepDir: '/h/prep' };
    const hostOptions = { ...OPTS, pregateHosts: ['msb1', 'gcp3'] };
    const gate = releaseSteps(V, CLOCK, files, hostOptions).find(s => s.id === 'pregate')!;
    expect(gate.host).toBe('msb1');
    expect(gate.cmd).toContain('pregate.py --host msb1 --light ');
    const explicit = releaseSteps(V, CLOCK, files, { ...hostOptions, pregateHost: 'gcp3' }).find(s => s.id === 'pregate')!;
    expect(explicit.host).toBe('gcp3');
    expect(explicit.cmd).toContain('--host gcp3');
    expect(explicit.pregateFallbackFrom).toBeUndefined();
    const unavailable = 'sim-unavailable-gate';
    const fallback = releaseSteps(V, CLOCK, files, { ...hostOptions, pregateHost: unavailable }).find(s => s.id === 'pregate')!;
    expect(fallback).toMatchObject({ host: gate.host, cmd: gate.cmd, pregateFallbackFrom: unavailable });
    expect(() => releaseSteps(V, CLOCK, files, { ...hostOptions, pregateHosts: [] })).toThrow('hosts.pregate has no available hosts');
  });

  test('tail hosts follow release.graph config (cloud HQ: gcp3 pregate · local docs · cloud rail)', () => {
    const cloud = { ...OPTS, pregateHost: 'gcp3', pagesHost: 'local', railHqHost: 'gcp3', railHosts: 'local aws2 gcp3' };
    const byId = new Map(releaseSteps(V, CLOCK, { notesFile: '/h/notes.md', prepDir: '/h/prep' }, cloud).map(s => [s.id, s.cmd]));
    expect(byId.get('pregate')).toContain('pregate.py --host gcp3 --light ');
    expect(byId.get('pregate')).not.toContain('minim5');
    expect(byId.get('rail')).toBe("RAIL_ACTOR=REL RAIL_HOSTS='gcp3 local aws2' zsh /hq/seat-state/OP/tools/rail-now.sh");
    expect(byId.get('docs')).toContain(' && bun website/scripts/deploy-pages.ts --yes; rc=$?; ');
    expect(byId.get('docs')).not.toContain('--remote');
    const remote = new Map(releaseSteps(V, CLOCK, { notesFile: '/h/notes.md', prepDir: '/h/prep' }, { ...OPTS, pagesHost: 'aws2' }).map(s => [s.id, s.cmd]));
    expect(remote.get('docs')).toContain(' && bun website/scripts/deploy-pages.ts --remote aws2 --yes; rc=$?; ');
  });

  test('els-restart: Darwin → launchctl kickstart · Linux → systemctl --user · other OS fails', () => {
    const cmd = releaseSteps(V, CLOCK, { notesFile: '/h/notes.md', prepDir: '/h/prep' }, OPTS).find(s => s.id === 'els-restart')!.cmd!;
    const dir = mkdtempSync(join(tmpdir(), 'rg-els-restart-'));
    try {
      const bin = join(dir, 'bin'); mkdirSync(bin);
      const calls = join(dir, 'calls');
      for (const tool of ['launchctl', 'systemctl']) {
        writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> ${calls}\n`, { mode: 0o755 });
      }
      for (const [os, want, rc] of [['Darwin', 'launchctl kickstart -k gui/501/dev.elanous.els\n', 0], ['Linux', 'systemctl --user restart dev.elanous.els.service\n', 0], ['FreeBSD', '', 1]] as const) {
        writeFileSync(join(bin, 'uname'), `#!/bin/sh\necho ${os}\n`, { mode: 0o755 });
        writeFileSync(calls, '');
        const r = Bun.spawnSync(['sh', '-c', cmd], { env: { PATH: `${bin}:/usr/bin:/bin` } });
        expect(r.exitCode).toBe(rc);
        expect(readFileSync(calls, 'utf8')).toBe(want);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('commands are the golden ledger lines', () => {
    const byId = new Map(stepsFor(loadRun(root, V)!, OPTS).map(s => [s.id, s.cmd]));
    expect(byId.get('prepare')).toBe('cd /r/.claude/wt/release-0.3.36 && bun bin/elanous.mjs --config-dir /i release critpath --version 0.3.36 --cut-commit $(cat /h/cut.sha) --notes-file /h/notes.md --dry-run');
    expect(byId.get('publish')).toBe('cd /r/.claude/wt/release-0.3.36 && bun bin/elanous.mjs --config-dir /i release publish --dir /h/prep --notes-file /h/notes.public.md --yes');
    const npmCmd = byId.get('npm') ?? '';
    expect(npmCmd.startsWith('npm view elanous@0.3.36 version | grep -qx 0.3.36 || ')).toBe(true);
    expect(npmCmd).toContain('NPM_CONFIG_USERCONFIG=$T/npmrc npm publish /h/prep/dist/elanous.tgz --ignore-scripts --access public --loglevel warn');
    expect(npmCmd).toContain("/secrets/npm-token");
    expect(npmCmd).toContain('rm -rf "$T"');
    expect(byId.get('cut-push')).toBe('cd /r/.claude/wt/release-0.3.36 && git push -q origin HEAD:refs/heads/release/0.3.36');
    expect(byId.get('els-restart')).toBe('case "$(uname -s)" in Darwin) launchctl kickstart -k gui/501/dev.elanous.els ;; Linux) systemctl --user restart dev.elanous.els.service ;; *) echo "els-restart: unsupported OS $(uname -s)" >&2; exit 1 ;; esac');
    expect(byId.get('rail')).toBe("RAIL_ACTOR=REL RAIL_HOSTS=local zsh /hq/seat-state/OP/tools/rail-now.sh");
    expect(byId.get('traffic-restore')).toBe('if [ -d /r/.claude/wt/release-0.3.36 ]; then cd /r/.claude/wt/release-0.3.36 && bun scripts/release-loop/traffic-node.ts traffic-prep --version 0.3.36 --restore; else elanous release traffic-prep --version 0.3.36 --restore; fi');
    expect(byId.get('update-all')).toBe('(cd /hq/seats/OP 2>/dev/null || cd "$HOME") && ELANOUS_TRACK=OP els update-all');
    expect(byId.get('docs')).toBe('cd /r && git fetch -q origin main && rm -rf /h/docs-main && git worktree prune && git worktree add -f --detach /h/docs-main origin/main && cd /h/docs-main && bun install --frozen-lockfile >/dev/null && bun website/scripts/deploy-pages.ts --remote minim5 --yes; rc=$?; has_src=false; [ -f /h/docs-main/release/public/docs/releases/0.3.36.md ] && has_src=true; has_page=false; grep -Fq \'"releases/0.3.36"\' /h/docs-main/website/pages.json 2>/dev/null && has_page=true; mkdir -p /h && printf \'{"version":%s,"pagesHost":%s,"rc":%d,"notesSourcePresent":%s,"pagesRegistered":%s}\\n\' \'"0.3.36"\' \'"minim5"\' "$rc" "$has_src" "$has_page" > /h/docs-result.json; cd /r && git worktree remove --force /h/docs-main; exit $rc');
    expect(byId.get('verify')).toBe('cd /r/.claude/wt/release-0.3.36 && bun bin/elanous.mjs --config-dir /i release verify --version 0.3.36 --public-repo ElanvitalAI/elanous --docs-result /h/docs-result.json');
    expect(stepsFor(loadRun(root, V)!, OPTS).find(s => s.id === 'verify')!.needs).toEqual(['publish', 'docs']);
    expect(byId.get('pregate')).toContain('pregate.py --host minim5 --light ');
    expect(byId.get('go')).toBe(null);
    expect(byId.get('board-flip')).toBe(null); // in-process (CURRENT-RELEASE-ONE-SOURCE), needs only publish
    expect(stepsFor(loadRun(root, V)!, OPTS).find(s => s.id === 'board-flip')!.needs).toEqual(['publish']);
  });

  test('RELEASE-TAIL-VERIFY-NOTES: docs step receipt writer emits parseable docs-result.json for local and remote pagesHost', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'rg-docs-receipt-'));
    try {
      const dw = join(tmp, 'docs-main');
      mkdirSync(join(dw, 'website'), { recursive: true });
      writeFileSync(join(dw, 'website', 'pages.json'), JSON.stringify({ pages: [{ id: 'releases/0.4.3' }] }));
      const outPath = join(tmp, 'docs-result.json');
      const snippet = `rc=0; has_src=false; [ -f ${dw}/release/public/docs/releases/0.4.4.md ] && has_src=true; has_page=false; grep -Fq '"releases/0.4.4"' ${dw}/website/pages.json 2>/dev/null && has_page=true; printf '{"version":%s,"pagesHost":%s,"rc":%d,"notesSourcePresent":%s,"pagesRegistered":%s}\\n' '"0.4.4"' '"local"' "$rc" "$has_src" "$has_page" > ${outPath}`;
      expect(Bun.spawnSync(['sh', '-c', snippet]).exitCode).toBe(0);
      expect(readVerifyDocsResult(outPath)).toEqual({
        version: '0.4.4', pagesHost: 'local', rc: 0, notesSourcePresent: false, pagesRegistered: false,
      });

      mkdirSync(join(dw, 'release', 'public', 'docs', 'releases'), { recursive: true });
      writeFileSync(join(dw, 'release', 'public', 'docs', 'releases', '0.4.4.md'), '# 0.4.4\n');
      writeFileSync(join(dw, 'website', 'pages.json'), JSON.stringify({ pages: [{ id: 'releases/0.4.4' }] }));
      expect(Bun.spawnSync(['sh', '-c', snippet]).exitCode).toBe(0);
      expect(readVerifyDocsResult(outPath)).toEqual({
        version: '0.4.4', pagesHost: 'local', rc: 0, notesSourcePresent: true, pagesRegistered: true,
      });
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });

  test('critical path with the measured warm durations', () => {
    const cp = criticalPath(stepsFor(loadRun(root, V)!, OPTS));
    expect(cp.path).toEqual(['cut', 'prepare', 'publish', 'rail', 'els-restart', 'update-all']);
    expect(cp.minutes).toBe(23.5);
    expect(cp.serialMinutes).toBe(90);
  });

  test('mode is live only for the configured version', () => {
    expect(configuredMode('0.3.37', { release: { graph: { mode: 'live', version: '0.3.37' } } })).toBe('live');
    expect(configuredMode('0.3.36', { release: { graph: { mode: 'live', version: '0.3.37' } } })).toBe('shadow');
    expect(configuredMode('0.3.37', { release: { graph: { mode: 'live' } } })).toBe('shadow');
    expect(configuredMode('0.3.37', null)).toBe('shadow');
  });
});

describe('shadow', () => {
  test('walks every step once on clocks, executes nothing, posts nothing', async () => {
    await tickFor('shadow', 12 * 60, 2);
    const rows = readLedger(root, V);
    const would = rows.filter(r => r.kind === 'would-run').map(r => r.step);
    expect(would.length).toBe(21); // 22 − the go gate (board-flip would-runs: a shadow publish never flips)
    expect(new Set(would).size).toBe(21);
    expect(started).toEqual([]);
    expect(mail).toEqual([]);
    const wr = (id: string) => Date.parse(String(rows.find(r => r.kind === 'would-run' && r.step === id)!.at));
    expect(wr('cli-fresh')).toBe(Date.parse('2026-11-25T19:02:00.000Z')); // after cut: checked in the cut worktree (repo.git is bare)
    expect(wr('cut')).toBe(Date.parse('2026-11-25T19:00:00.000Z'));
    expect(wr('publish')).toBe(Date.parse('2026-11-25T21:00:00.000Z'));
    expect(wr('update-all')).toBeGreaterThan(wr('els-restart'));
    expect(loadRun(root, V)!.done).toBe(true);
  });

  test('REL actual is auto-detected and shown next to the graph time', async () => {
    at('2026-11-25T19:00:00.000Z');
    await tickRelease(V, deps('shadow'));
    detected.cut = { at: '2026-11-25T19:04:00.000Z', evidence: 'release/0.3.36=abc' };
    advance(4);
    await tickRelease(V, deps('shadow'));
    const row = compareTable(loadRun(root, V)!).find(r => r.step === 'cut')!;
    expect(row.relActual).toBe('2026-11-25T19:04:00.000Z');
    expect(row.graphAt).toBe('2026-11-25T19:00:00.000Z');
    expect(row.deltaMin).toBe(4);
    expect(row.by).toBe('REL(detected)');
  });
});

describe('live', () => {
  test('golden path: every step once, publish once, no cards, no wakes', async () => {
    await tickFor('live', 10 * 60);
    expect(started.length).toBe(20);
    expect(started.filter(s => s === 'publish')).toEqual(['publish']);
    const s = loadRun(root, V)!;
    expect(s.done).toBe(true);
    expect(s.hardStop).toBe(null);
    expect(mail).toEqual([]);
  });

  test('advisory: rehearsal exits 1 → warning + card, publish still runs', async () => {
    exits.rehearsal = 1;
    await tickFor('live', 10 * 60);
    const s = loadRun(root, V)!;
    expect(s.hardStop).toBe(null);
    expect(s.steps.rehearsal!.by).toBe('graph(soft-fail)');
    expect(started).toContain('publish');
    expect(mail.filter(m => m.to === 'OP' && m.body.startsWith('[release graph warning · 0.3.36] rehearsal exited 1')).length).toBe(1);
  });

  test('missing OP poll row (unverified approval) → card on go, publish still runs', async () => {
    pollRows = [];
    await tickFor('live', 10 * 60);
    expect(loadRun(root, V)!.steps.go!.warnings!.length).toBe(1);
    expect(started).toContain('publish');
  });

  test('hard stop: prepare exits 1 → REL wake + OP card, publish never runs, traffic-restore still runs; resume continues', async () => {
    exits.prepare = 1;
    await tickFor('live', 10 * 60);
    const s = loadRun(root, V)!;
    expect(s.hardStop!.step).toBe('prepare');
    expect(s.hardStop!.reason).toBe('prepare exited 1');
    expect(started).not.toContain('publish');
    expect(started).toContain('traffic-restore');
    expect(mail.filter(m => m.to === 'REL').length).toBe(1);
    expect(mail.filter(m => m.to === 'OP' && m.body.startsWith('[release graph NO-GO')).length).toBe(1);
    delete exits.prepare;
    resumeFrom(root, V, 'prepare', 'REL', now, OPTS);
    await tickFor('live', 4 * 60);
    expect(loadRun(root, V)!.done).toBe(true);
    expect(started.filter(x => x === 'prepare').length).toBe(2);
    expect(started.filter(x => x === 'cut').length).toBe(1);
    expect(started.filter(x => x === 'publish').length).toBe(1);
  });

  test('RELEASE-DEV-BUMP-AFTER-TAG: a resume re-runs a not-done dev-bump (never marks it done) · a dev-bump skip needs its PR', async () => {
    exits['dev-bump'] = 1;
    await tickFor('live', 10 * 60);
    expect(loadRun(root, V)!.hardStop?.step).toBe('dev-bump');
    expect(() => skipStep(root, V, 'dev-bump', 'OP', 'main precondition false; post-cut bump', now, OPTS)).toThrow(/needs the PR/);
    delete exits['dev-bump'];
    // 0.4.5: a resume from an unrelated step used to mark the failed dev-bump done (markedDone) — the bump never landed.
    const resumed = resumeFrom(root, V, 'traffic-restore', 'OP', now, OPTS);
    expect(resumed.steps['dev-bump']!.status).toBe('pending');
    await tickFor('live', 4 * 60);
    expect(loadRun(root, V)!.steps['dev-bump']!.status).toBe('done');
    expect(started.filter(x => x === 'dev-bump').length).toBe(2);
    // with the carrying PR named, a skip is still surgery-allowed
    expect(() => skipStep(root, V, 'dev-bump', 'OP', 'carried by #43600', now, OPTS)).not.toThrow();
  }, 30_000);

  test('security-4 marker written by a step stops the run at that step', async () => {
    security.add('roster');
    await tickFor('live', 10 * 60);
    const s = loadRun(root, V)!;
    expect(s.hardStop!.step).toBe('roster');
    expect(s.hardStop!.reason).toBe('security-4 finding surfaced by roster');
    expect(started).not.toContain('publish');
  });

  test('nogo --security stops; resume clears it', async () => {
    noGoWith(root, V, 'JUD', 'token in bundle', now, 'secret');
    await tickFor('live', 10 * 60);
    expect(started).toEqual(['traffic-restore']);
    expect(loadRun(root, V)!.hardStop!.reason).toBe('security-4 secret: token in bundle');
    resumeFrom(root, V, 'cli-fresh', 'OP', now, OPTS);
    expect(loadRun(root, V)!.hardStop).toBe(null);
  });

  test('explicit NO-GO in the poll ledger stops at go', async () => {
    pollRows = [op('NO-GO')];
    await tickFor('live', 10 * 60);
    const s = loadRun(root, V)!;
    expect(s.hardStop!.step).toBe('go');
    expect(started).not.toContain('publish');
  });

  test('stall: an active step with no output for 15 min wakes REL once, stamped start + 15', async () => {
    hang.add('update-all');
    await tickFor('live', 10 * 60);
    const s = loadRun(root, V)!;
    const stall = readLedger(root, V).filter(r => r.kind === 'wake');
    expect(stall.length).toBe(1);
    expect(stall[0]!.step).toBe('update-all');
    expect(Date.parse(String(stall[0]!.stallAt)) - Date.parse(s.steps['update-all']!.startedAt!)).toBe(15 * 60_000);
    expect(mail.filter(m => m.to === 'REL' && m.body.startsWith('[release graph STALL · 0.3.36] update-all:running')).length).toBe(1);
  });

  test('a long step that keeps printing output is not a stall', async () => {
    hang.add('docs');
    for (let m = 0; m < 10 * 60; m += 1) {
      for (const p of procs.values()) if (p.step === 'docs') appendFileSync(p.logPath, `${m}\n`);
      await tickRelease(V, deps('live')); advance(1);
    }
    expect(readLedger(root, V).filter(r => r.kind === 'wake')).toEqual([]);
  });

  test('manual parity: a publish REL already did is detected and never re-run', async () => {
    detected.publish = { at: '2026-11-25T21:01:00.000Z', evidence: 'GH v0.3.36 published' };
    await tickFor('live', 10 * 60);
    expect(started).not.toContain('publish');
    expect(started).toContain('npm');
    expect(loadRun(root, V)!.steps.publish!.by).toBe('REL(detected)');
  });

  test('mark by phase: REL marks L-4 by hand, the graph continues downstream', async () => {
    at('2026-11-25T19:00:00.000Z');
    markDone(root, V, 'L-4', 'REL', 'receipt QP-01', now, OPTS);
    await tickFor('live', 3 * 60);
    expect(started).not.toContain('prepare');
    expect(started).not.toContain('rehearsal');
    expect(started).toContain('publish');
    expect(readLedger(root, V).filter(r => r.kind === 'marked').map(r => r.step)).toEqual(['prepare', 'rehearsal', 'notes-public']);
  });

  test('resume from rail: only rail and its descendants run (⊕ the never-run dev-bump · RELEASE-DEV-BUMP-AFTER-TAG)', async () => {
    resumeFrom(root, V, 'rail', 'REL', now, OPTS);
    await tickFor('live', 10 * 60);
    expect([...started].sort()).toEqual(['dev-bump', 'els-restart', 'rail', 'update-all']);
  });

  test('mark refuses without --ref', () => {
    expect(() => markDone(root, V, 'cut', 'REL', '', now, OPTS)).toThrow('--by and --ref are required');
  });

  test('a finished shadow run still records REL actual on later ticks', async () => {
    await tickFor('shadow', 12 * 60, 2);
    expect(loadRun(root, V)!.done).toBe(true);
    detected.rail = { at: '2026-11-26T00:30:00.000Z', evidence: 'REL mail #9: rail done' };
    await tickRelease(V, deps('shadow'));
    const row = compareTable(loadRun(root, V)!).find(r => r.step === 'rail')!;
    expect(row.relActual).toBe('2026-11-26T00:30:00.000Z');
  });

  test('a concurrent tick (lock held) does nothing', async () => {
    at('2026-11-25T19:00:00.000Z');
    writeFileSync(join(root, 'release-graph', V, 'tick.lock'), `1 ${Date.now()}\n`);
    const r = await tickRelease(V, deps('live'));
    expect(r.events).toEqual([]);
    expect(started).toEqual([]);
  });
});

test('ledger is jsonl with one created row', () => {
  const first = readFileSync(join(root, 'release-graph', V, 'ledger.jsonl'), 'utf8').split('\n')[0]!;
  expect(JSON.parse(first).kind).toBe('created');
});

describe('rehearsal = the dry-run subset of the same DAG', () => {
  const RK = '0.3.36-rehearsal';
  const tickR = async (minutes: number) => { for (let m = 0; m < minutes; m += 1) { await tickRelease(RK, deps('live')); advance(1); } };

  test('11 steps, none hard, nothing after the dry-runs; rehearsal ref and its own instance root', () => {
    const r = createRehearsal(root, { version: V, clock: CLOCK }, now, OPTS);
    expect(rehearsalKey(V)).toBe(RK);
    const steps = stepsFor(r, OPTS);
    expect(steps.map(s => s.id)).toEqual(['cli-fresh', 'notes', 'roster', 'schedule', 'cut', 'cut-push', 'pregate', 'prebuild', 'prepare', 'rehearsal', 'notes-public']);
    expect(steps.filter(s => s.hard)).toEqual([]);
    const byId = new Map(steps.map(s => [s.id, s.cmd!]));
    expect(byId.get('pregate')).toContain('refs/heads/rehearsal/0.3.36-');
    expect(byId.get('pregate')).not.toContain('refs/heads/release/0.3.36');
    expect(byId.get('cut-push')).toContain('git push -q origin HEAD:refs/heads/rehearsal/0.3.36-$(cut -c1-12 ');
    expect(byId.get('cut')!.startsWith('(git -C /r worktree remove --force /r/.claude/wt/release-0.3.36-rehearsal 2>/dev/null; true) && cd /r && git fetch -q origin main && git worktree add --detach /r/.claude/wt/release-0.3.36-rehearsal origin/main')).toBe(true);
    expect(byId.get('prepare')).toContain('--dry-run');
    expect(byId.get('prepare')).toContain('/rehearsal/instance release critpath --version 0.3.36');
    for (const cmd of byId.values()) expect(cmd).not.toContain('release publish');
  });

  test('live: fires at rehearsalAt, runs once, writes an ok receipt', async () => {
    createRehearsal(root, { version: V, clock: CLOCK }, now, OPTS);
    await tickR(60);
    expect(started).toEqual([]); // 12:00–13:00: before rehearsalAt
    await tickR(60);
    expect(started.length).toBe(11);
    const r = loadRun(root, RK)!;
    expect(r.done).toBe(true);
    const receipt = JSON.parse(readFileSync(rehearsalReceiptPath(V), 'utf8')) as { ok: boolean; kind: string; steps: unknown[] };
    expect(receipt.kind).toBe('rehearsal');
    expect(receipt.ok).toBe(true);
    expect(receipt.steps.length).toBe(11);
  });

  test('a failing prepare in the rehearsal never stops it; the receipt says ok=false', async () => {
    exits.prepare = 1;
    createRehearsal(root, { version: V, clock: CLOCK }, now, OPTS);
    at('2026-11-25T13:00:00.000Z');
    await tickR(60);
    const r = loadRun(root, RK)!;
    expect(r.hardStop).toBe(null);
    expect(r.done).toBe(true);
    expect(started).toContain('notes-public');
    expect((JSON.parse(readFileSync(rehearsalReceiptPath(V), 'utf8')) as { ok: boolean }).ok).toBe(false);
  });
});

test('release: a missing/failed rehearsal receipt is an advisory card on cut, never a stop', async () => {
  const live = deps('live');
  live.probes = { ...live.probes, readJson: () => ({ sha: SHA, ok: false }) };
  for (let m = 0; m < 10 * 60; m += 1) { await tickRelease(V, live); advance(1); }
  const s = loadRun(root, V)!;
  expect(s.hardStop).toBe(null);
  expect(s.steps.cut!.warnings!.length).toBe(1);
  expect(s.steps.cut!.warnings![0]).toContain('rehearsal-receipt');
  expect(started).toContain('publish');
});
