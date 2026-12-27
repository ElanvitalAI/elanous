// Execute the registered daily recipe against an isolated cloud and the real startup decision reader.
import { parse } from "yaml";
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DR_TOOLS, FAKE_GCLOUD, workerFixture } from '../../../../scripts/dr/hq-golden-bake.test-fixture.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const DR = resolve(import.meta.dir, '../../../../scripts/dr');
const graphs = resolve(DR, '../../graphs');
const yaml = (name: string) => parse(readFileSync(join(graphs, name + '.yaml'), 'utf8'));
const vm = yaml('policies/hq-dr-ladder').promotion.cloud_target;

function bake(root: string, fault: string, host: 'other' | 'absent' = 'absent') {
  const dir = mkdtempSync(join(root, 'golden-'));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'gcloud'), FAKE_GCLOUD); chmodSync(join(dir, 'bin', 'gcloud'), 0o755);
  workerFixture(dir);
  const hostBin = join(dir, 'host-bin'); mkdirSync(hostBin);
  // Only system utilities and Bun are available behind the fake; never inherit a host eln.
  symlinkSync(process.execPath, join(hostBin, 'bun'));
  if (host === 'other') writeFileSync(join(hostBin, 'eln'), '#!/bin/sh\necho "9.9.9 host deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"\n', { mode: 0o755 });
  const log = join(dir, 'calls.log');
  const repo = join(dir, 'repo'); mkdirSync(repo);
  const git = (...a: string[]) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
  git('init', '-q'); writeFileSync(join(repo, 'a.txt'), 'x'); git('add', '.');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'c'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const sha = git('rev-parse', 'HEAD').stdout.trim();
  mkdirSync(join(dir, 'dr', 'tools'), { recursive: true });
  for (const t of DR_TOOLS) writeFileSync(join(dir, 'dr', 'tools', t), `#!/bin/bash\necho ${t}\n`);
  const tools = join(dir, 'dr', 'tools');
  const disk = join(dir, 'boot');
  writeFileSync(disk, 'original');
  writeFileSync(join(tools, 'hq-cloud-host-prep.sh'), `#!/bin/bash
echo "prep $*" >> "$FAKE_LOG"
if [ "$2" = --check ]; then
  [ "$FAULT" != prep ] && test -s "$FAKE_WARM.arbiter" || exit 1
  echo ready
else
  echo "$1" > "$FAKE_WARM.arbiter"
fi
`, { mode: 0o755 });
  writeFileSync(join(tools, 'poll'), `#!/bin/bash
echo decision-read >> "$FAKE_LOG"
test -s "$FAKE_WARM.arbiter" && [ "$FAULT" != pull ] || exit 3
echo '{"decision_id":"DEC-1-2","scenario":"B_CLOUD","approval":{"state":"auto"},"target":"test"}'
`, { mode: 0o755 });
  const graph = yaml('triggers/hq-golden-daily');
  const recipe = graph.nodes.find((n: { node_id: string }) => n.node_id === graph.entry_node).recipe;
  const command = yaml('triggers/recipes')[recipe.replace(/^cmd:/, '')].command;
  const r = spawnSync('bash', ['-c', command], {
    encoding: 'utf8', timeout: 120_000,
    env: { ...process.env, PATH: `${join(dir, 'bin')}:${hostBin}:/usr/bin:/bin`, FAKE_LOG: log, FAKE_SHA: sha,
      ELANOUS_SEAT_STATE: dir, DR_DIR: join(dir, 'dr'), ELANOUS_STATE_DIR: dir, ELANOUS_STATE_DIR_SOURCE: 'explicit',
      DR_HQ_REPO: repo, DR_HQ_VM: vm, ELANOUS_GRAPH_DIR: join(graphs, 'triggers'), FAKE_WARM: disk, FAULT: fault,
      FAKE_STARTUP: join(DR, 'hq-cloud-startup.sh'), DR_TAILNET_JOIN: fault === 'missing' ? join(dir, 'missing') : undefined },
  });
  const read = (f: string) => existsSync(f) ? readFileSync(f, 'utf8').trim() : '';
  const calls = read(log);
  const last = JSON.parse(r.stdout.trim().split('\n').pop() || '{}');
  const rows = read(join(dir, 'dr', 'golden-ledger.tsv')).split('\n').slice(1);
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date()).replaceAll('-', '');
  const boot = read(disk);
  const pull = read(disk + '.state/startup-last.json').includes('"outcome":"pull-ok"');
  const phases = ['--only ssh,eln-vault', 'tailscale up --auth-key=file:', '--check', 'decision-read', 'instances detach-disk'];
  const ordered = phases.every((p, i) => calls.indexOf(p) > (i ? calls.indexOf(phases[i - 1]!) : -1));
  const recorded = rows.length === 1 && rows[0]!.includes(fault === 'image' ? 'FAIL' : last.image);
  const untouched = boot === 'original' && !calls.includes(`instances delete ${vm} `) && !calls.includes('disks delete original');
  const ok = graph.loop.trigger.cron === '10 5 * * *' && recorded && (fault === 'ok'
    ? r.status === 0 && last.outcome === 'ok' && last.warm === 'ok' && pull && ordered
      && last.image.startsWith(`elanous-hq-golden-${day}-`) && calls.includes(`images create ${last.image} `)
      && boot.startsWith(vm + '-stage-') && read(disk + '.image') === last.image
      && rows[0]!.split('\t')[3] === sha.slice(0, 12)
    : r.status === 1 && last.outcome === 'fail' && untouched && (fault === 'attach'
      ? calls.includes('--disk=original --boot') : !pull && !calls.includes('instances detach-disk')));
  return { fault, ok, boot, pull, recorded, ordered, last };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const other = bake(ctx.universeRoot, 'ok', 'other');
  ctx.recorder.event('golden-daily-other-host-eln', other);
  if (!other.ok) return { ok: false, reason: 'golden daily other host eln', diff: JSON.stringify(other) };
  for (const fault of ['ok', 'missing', 'restore', 'join', 'prep', 'pull', 'attach', 'image']) {
    const seen = bake(ctx.universeRoot, fault);
    ctx.recorder.event('golden-daily-revive', seen);
    if (!seen.ok) return { ok: false, reason: 'golden daily revive evidence', diff: JSON.stringify(seen) };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-DR-GOLDEN-DAILY-REVIVE-PROOF', title: 'DR-GOLDEN-DAILY-REVIVE: replace only a verified standby disk', run },
];
