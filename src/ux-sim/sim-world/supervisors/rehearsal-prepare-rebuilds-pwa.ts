import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { rehearsalSteps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REHEARSAL-PREPARE-REBUILDS-PWA', title: 'Rehearsal reuses the remotely prepared release',
  async run(ctx) {
    const root = ctx.universeRoot;
    const out = join(root, 'remote-output', 'custom-prepared');
    const notes = join(root, 'external', 'rehearsal', 'notes.md');
    const repo = join(root, 'repo');
    const worktree = join(repo, '.claude', 'wt', 'release-0.4.27-rehearsal');
    const cut = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const wrong = 'cccccccccccccccccccccccccccccccccccccccc';
    const cutFile = join(dirname(out), 'cut.sha');
    const events = join(root, 'boundary-events.jsonl');
    const driver = join(root, 'fake-devices.ts');
    const bin = join(root, 'fake-bin');
    const cliModule = resolve(import.meta.dir, '../../../cli/release-critpath-cli.ts');
    const configModule = resolve(import.meta.dir, '../../../elanous-config-dir.ts');
    const remoteModule = resolve(import.meta.dir, '../../../../scripts/release-loop/prepare-remote.ts');
    mkdirSync(dirname(notes), { recursive: true }); mkdirSync(dirname(out), { recursive: true });
    mkdirSync(worktree, { recursive: true }); mkdirSync(bin, { recursive: true });
    writeFileSync(notes, 'Public notes.\n'); writeFileSync(cutFile, cut);
    // The generated graph runs normally in a child shell. Only its external devices are replaced:
    // fake SSH/rsync and publication/registry boundaries; the actual prepare and CLI remain real.
    writeFileSync(driver, `
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from ${JSON.stringify(import.meta.resolve('commander'))};
import { prepareRemote } from ${JSON.stringify(remoteModule)};
import { defaultCritpathDeps, registerReleaseCritpathCommand } from ${JSON.stringify(cliModule)};
import { setElanousConfigDir } from ${JSON.stringify(configModule)};
const events = ${JSON.stringify(events)};
const event = (value: unknown) => appendFileSync(events, JSON.stringify(value) + '\\n');
const args = process.argv.slice(2);
const arg = (name: string) => args[args.indexOf(name) + 1];
if (args[0] === 'scripts/release-loop/prepare-remote.ts') {
  const sha = arg('--cut');
  const result = prepareRemote({ version: arg('--version'), sha, out: arg('--out'), hosts: ['worker'], mirror: '~/mirror', log: () => {}, exec: (cmd, argv, input) => {
    if (cmd === 'ssh') return input?.includes('worktree remove') ? { status: 0, stdout: '', stderr: '' } : { status: 0, stdout: 'PREPARE_REMOTE_DIR=/tmp/remote\\nPREPARE_REMOTE_OK=/tmp/remote/prep\\n', stderr: '' };
    if (cmd === 'rsync') {
      const dir = argv.at(-1)!; const dist = join(dir, 'dist'); mkdirSync(dist, { recursive: true });
      writeFileSync(join(dist, 'elanous.tgz'), 'remote package');
      writeFileSync(join(dist, 'SHA256SUMS'), createHash('sha256').update('remote package').digest('hex') + '  elanous.tgz\\n');
      writeFileSync(join(dir, 'release.json'), JSON.stringify({ version: '0.4.27', tag: 'v0.4.27', publicRepo: 'example/elanous', sourceRef: sha, sourceCommit: sha, publicCommit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', e2e: { ran: true, ok: true }, distDir: '/remote/dist' }));
      event({ kind: 'remote-transfer', sha });
      return { status: 0, stdout: '', stderr: '' };
    }
    return { status: 1, stdout: '', stderr: 'unexpected local build' };
  }});
  if (!result.ok) process.exitCode = 1;
} else if (args[0] === 'bin/elanous.mjs') {
  const cli = new Command().option('--config-dir <dir>');
  cli.hook('preAction', () => setElanousConfigDir(cli.opts().configDir));
  registerReleaseCritpathCommand(cli.command('release'), async log => {
    const deps = await defaultCritpathDeps(log);
    deps.prepare = async () => { event({ kind: 'hq-rebuild' }); throw new Error('unexpected HQ rebuild'); };
    deps.githubReleaseExists = () => false; deps.npmRegistry = async () => ({ visible: false }); deps.approvalRecords = () => [];
    deps.publish = async ({ dir, yes }) => event({ kind: 'publish', dir, yes, manifest: JSON.parse(readFileSync(join(dir, 'release.json'), 'utf8')) });
    deps.npmDryRun = (tgz, version) => { event({ kind: 'npm', tgz, version, content: readFileSync(tgz, 'utf8') }); return { ok: true, detail: '' }; };
    return deps;
  });
  await cli.parseAsync(['node', 'elanous', ...args.slice(1)]);
} else throw new Error('unexpected command: ' + args[0]);
`);
    const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
    writeFileSync(join(bin, 'bun'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(driver)} "$@"\n`);
    chmodSync(join(bin, 'bun'), 0o755);
    const graph = rehearsalSteps('0.4.27', { rehearsalAt: '2026-12-24T00:00:00Z', cutAt: '2026-12-24T01:00:00Z', publishAt: '2026-12-24T02:00:00Z' }, { notesFile: notes, prepDir: out }, { repo, railHqHost: null, pregateHosts: [] }).find(s => s.id === 'prepare')?.cmd ?? '';
    const run = (command: string) => {
      const child = spawnSync('/bin/sh', ['-c', `${command} --json`], { cwd: root, env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` }, encoding: 'utf8', timeout: 60000 });
      let result: { ok?: boolean; status?: string; step?: string } = {};
      try { result = JSON.parse(child.stdout.trim().split('\n').at(-1) ?? ''); } catch { /* command did not return JSON */ }
      return { exit: child.status, result, stderr: child.stderr };
    };
    const first = run(graph);
    const marker = ' && cd ';
    const offset = graph.indexOf(marker, graph.indexOf('prepare-remote'));
    const critpath = offset < 0 ? 'false' : graph.slice(offset + 4);
    writeFileSync(cutFile, wrong);
    const invalid = run(critpath);
    writeFileSync(cutFile, cut);
    const repaired = run(critpath);
    unlinkSync(join(out, 'release.json')); symlinkSync('release.json', join(out, 'release.json'));
    const unreadable = run(critpath);
    const records = existsSync(events) ? readFileSync(events, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind: string; dir?: string; yes?: boolean; manifest?: { sourceCommit?: string }; tgz?: string; content?: string; sha?: string }) : [];
    const publishes = records.filter(e => e.kind === 'publish');
    const packages = records.filter(e => e.kind === 'npm');
    const remote = records.filter(e => e.kind === 'remote-transfer');
    ctx.recorder.event('remote-reuse', { first, invalid, repaired, records });
    const failures: string[] = [];
    if (first.exit !== 0 || first.result.status !== 'dry-run' || publishes.length !== 2 || publishes.some(e => e.dir !== out || e.yes !== false || e.manifest?.sourceCommit !== 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') || packages.length !== 2 || packages.some(e => e.tgz !== join(out, 'dist', 'elanous.tgz') || e.content !== 'remote package') || records.some(e => e.kind === 'hq-rebuild')) failures.push(`C1: remote folder and package must reach real dry-run boundaries without HQ rebuild: ${JSON.stringify({ first, records })}`);
    if (invalid.exit !== 1 || invalid.result.ok !== false || invalid.result.status !== 'failed' || invalid.result.step !== 'prepare' || repaired.exit !== 0 || repaired.result.ok !== true || repaired.result.status !== 'dry-run' || publishes.length !== 2 || packages.length !== 2) failures.push(`E1: bad cut must fail and corrected cut must return a successful dry-run: ${JSON.stringify({ invalid, repaired, records })}`);
    if (unreadable.exit !== 1 || unreadable.result.ok !== false || records.some(e => e.kind === 'hq-rebuild')) failures.push(`Unreadable manifest must fail without rebuilding: ${JSON.stringify({ unreadable, records })}`);
    if (remote.length !== 1 || remote[0]?.sha !== 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' || first.exit !== 0 || first.result.ok !== true || first.result.status !== 'dry-run' || publishes[0]?.dir !== out || packages[0]?.content !== 'remote package') failures.push(`U1: synthetic remote transfer must flow through the actual graph command to the real CLI result and boundaries: ${JSON.stringify({ first, records })}`);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
