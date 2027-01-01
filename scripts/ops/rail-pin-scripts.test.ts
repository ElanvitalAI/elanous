import { describe, expect, test } from 'bun:test';
import { graphDocument, oldFormText } from '../../src/graph-v2/graph-document.js';
import { weaveFromOldForm } from '../../src/graph-v2/from-old-form.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { parseGraphTemplateYaml } from '../../src/self-implement/graph-yaml.js';

const REPO = resolve(import.meta.dir, '../..');

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeExe(filePath: string, content: string): void {
  writeFileSync(filePath, content, 'utf8');
  chmodSync(filePath, 0o755);
}

describe('RAIL-PIN-DESIRED-SHA · graphs/ops/rail.yaml & isolated script switches', () => {
  for (const form of ['old-form', 'Weave'] as const) test(`graphs/ops/rail.yaml ${form} parses cleanly and routes install through eln rail run lock+pin+rollback`, () => {
    const file = join(REPO, 'graphs/ops/rail.yaml');
    const source = readFileSync(file, 'utf8');
    const original = oldFormText(source, file);
    const converted = weaveFromOldForm(original, { trusted: true });
    expect(converted.notCarried).toEqual([]);
    const raw = form === 'old-form' ? original : stringifyYaml(graphDocument(converted.text, file, { justToShow: true }));
    const parsed = parseYaml(raw) as { nodes?: Array<{ node_id?: string; input?: { run?: string } }> };
    const validated = parseGraphTemplateYaml(raw, 'graphs/ops/rail.yaml');
    expect(validated.errors).toEqual([]);
    expect(validated.template?.graphId).toBe('rail');
    const install = parsed.nodes?.find((n) => n.node_id === 'install');
    expect(install?.input?.run).toContain('eln rail run --world-hosts');
    expect(install?.input?.run).not.toContain('rail-now.sh');
    expect(install?.input?.run).toContain('--rail-dir "$OPS_SEAT_STATE/OP/rail"');
    expect(install?.input?.run).toContain('--pin-repo "$OPS_SEAT_STATE/../repo.git"');
    expect(install?.input?.run).toContain('--rollback-on-fail');
  });

  test('scripts/ops/rail-now.sh & rail-catchup.py pass syntax checks', () => {
    expect(spawnSync('zsh', ['-n', join(REPO, 'scripts/ops/rail-now.sh')], { encoding: 'utf8' }).status).toBe(0);
    expect(spawnSync('python3', ['-m', 'py_compile', join(REPO, 'scripts/ops/rail-catchup.py')], { encoding: 'utf8' }).status).toBe(0);
  });

  test('isolated scripts/ops/rail-now.sh installs the exact requested SHA and keeps the global pin on an ineligible partial rail', () => {
    const root = makeTempDir('rail-now-iso-');
    try {
      const home = join(root, 'home');
      const seatState = join(root, 'seat-state');
      const railDir = join(seatState, 'OP/rail');
      const stateDir = join(root, 'state');
      const upstreamBare = join(root, 'upstream.git');
      const repoBare = join(root, 'repo.git');
      const workSeed = join(root, 'seed');
      const edgeDir = join(root, 'edge');
      const binDir = join(root, 'bin');
      mkdirSync(home, { recursive: true });
      mkdirSync(join(seatState, 'RES/tools'), { recursive: true });
      mkdirSync(railDir, { recursive: true });
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(binDir, { recursive: true });

      const gitEnv = { ...process.env, HOME: home, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@e.local', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@e.local' };
      execFileSync('git', ['init', '--bare', '-b', 'main', upstreamBare], { env: gitEnv });
      execFileSync('git', ['clone', upstreamBare, workSeed], { env: gitEnv });
      writeFileSync(join(workSeed, 'f.txt'), 'v1\n');
      execFileSync('git', ['-C', workSeed, 'add', '.'], { env: gitEnv });
      execFileSync('git', ['-C', workSeed, 'commit', '-m', 'v1'], { env: gitEnv });
      execFileSync('git', ['-C', workSeed, 'push', 'origin', 'main'], { env: gitEnv });
      const sha1 = execFileSync('git', ['-C', workSeed, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

      writeFileSync(join(workSeed, 'f.txt'), 'v2\n');
      execFileSync('git', ['-C', workSeed, 'add', '.'], { env: gitEnv });
      execFileSync('git', ['-C', workSeed, 'commit', '-m', 'v2'], { env: gitEnv });
      execFileSync('git', ['-C', workSeed, 'push', 'origin', 'main'], { env: gitEnv });
      const sha2 = execFileSync('git', ['-C', workSeed, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

      execFileSync('git', ['clone', '--bare', upstreamBare, repoBare], { env: gitEnv });
      execFileSync('git', ['-C', repoBare, 'fetch', 'origin', '+refs/heads/main:refs/remotes/origin/main'], { env: gitEnv });

      const elnWrapper = join(binDir, 'eln');
      const installedShaFile = join(root, 'installed.sha');
      const cliShim = join(root, 'rail-cli-shim.ts');
      writeFileSync(
        cliShim,
        `import { createRequire } from 'node:module';
import { registerRailLedgerCommand } from ${JSON.stringify(join(REPO, 'src/cli/rail-ledger-cli.ts'))};
const { Command } = createRequire(${JSON.stringify(join(REPO, 'package.json'))})('commander');
const program = new Command();
registerRailLedgerCommand(program);
await program.parseAsync(['node', 'eln', ...process.argv.slice(2)]);
`,
      );
      // Wrapper delegates \`rail\` commands to registerRailLedgerCommand while mocking \`self-update\` and \`--version\` cleanly
      writeExe(
        elnWrapper,
        `#!/bin/zsh
set -e
if [[ "$1" == "rail" ]]; then
  exec bun ${JSON.stringify(cliShim)} "$@"
elif [[ "$1" == "self-update" ]]; then
  checkout_sha=$(git rev-parse HEAD)
  if [[ -n "\${FAKE_INSTALL_SHA:-}" ]]; then
    print -r -- "$FAKE_INSTALL_SHA" > ${JSON.stringify(installedShaFile)}
  else
    print -r -- "$checkout_sha" > ${JSON.stringify(installedShaFile)}
  fi
  print "installed=$checkout_sha"
elif [[ "$1" == "--version" ]]; then
  s=$(cat ${JSON.stringify(installedShaFile)} 2>/dev/null || print "none")
  print "0.4.5 dev ($s)"
fi
`,
      );

      writeFileSync(join(railDir, 'DESIRED.json'), JSON.stringify({
        sha: sha2, gen: 1, prevSha: null, startedAt: '2026-12-02T00:00:00Z', by: 'OP', hosts: 'all',
      }));
      // Run 1: request sha1 explicitly while origin/main is already at sha2 -> local MUST check out sha1 (no drift to origin/main!)
      const envBase = {
        ...process.env,
        HOME: home,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        ELANOUS_BIN: elnWrapper,
        ELANOUS_SEAT_STATE: seatState,
        ELANOUS_STATE_DIR: stateDir,
        ELANOUS_HOME: home,
        RAIL_REPO_GIT: repoBare,
        RAIL_EDGE_DIR: edgeDir,
        RAIL_DIR: railDir,
        RAIL_GIT_BIN: '/usr/bin/git',
        RAIL_HOSTS: 'local',
        RESOURCE_FACTS_LEDGER: join(root, 'empty-world.jsonl'),
        RAIL_SKIP_PROBE: '1',
        RAIL_SKIP_DEPS: '1',
        RAIL_SKIP_SERVICES: '1',
        ELANOUS_ACTOR: 'OP',
        ELANOUS_WHY: 'iso-test',
      };
      const r1 = spawnSync(
        elnWrapper,
        ['rail', 'run', '--rail-dir', railDir, '--pin', sha1, '--rollback-on-fail', '--', 'zsh', join(REPO, 'scripts/ops/rail-now.sh')],
        { encoding: 'utf8', env: envBase },
      );
      expect(r1.status, r1.stderr).toBe(0);
      expect(r1.stdout).toContain(`local: installed=${sha1}`);
      expect(readFileSync(installedShaFile, 'utf8').trim()).toBe(sha1);
      expect(JSON.parse(readFileSync(join(railDir, 'DESIRED.json'), 'utf8')).sha).toBe(sha2);

      // Run 2: pin sha2 via direct rail-now.sh, but fake-install sha1 (mismatch) -> fails and preserves the global pin
      const r2 = spawnSync(
        'zsh',
        [join(REPO, 'scripts/ops/rail-now.sh')],
        { encoding: 'utf8', env: { ...envBase, FAKE_INSTALL_SHA: sha1 } },
      );
      expect(r2.status).not.toBe(0);
      const desiredAfterRb = JSON.parse(readFileSync(join(railDir, 'DESIRED.json'), 'utf8'));
      expect(desiredAfterRb.sha).toBe(sha2);
      expect(desiredAfterRb.gen).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);

  test('isolated scripts/ops/rail-catchup.py emits a labeled request pinned to the desired SHA and verifies the worker', () => {
    const root = makeTempDir('rail-catchup-iso-');
    try {
      const home = join(root, 'home');
      const seatState = join(root, 'seat-state');
      const railDir = join(seatState, 'OP/rail');
      const stateDir = join(root, 'state');
      const resInfraTools = join(seatState, 'RES-INFRA/tools');
      const resTools = join(seatState, 'RES/tools');
      const permitsDir = join(seatState, 'RES/graph-state/rail-permits');
      const binDir = join(root, 'bin');
      mkdirSync(home, { recursive: true });
      mkdirSync(railDir, { recursive: true });
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(resInfraTools, { recursive: true });
      mkdirSync(resTools, { recursive: true });
      mkdirSync(permitsDir, { recursive: true });
      mkdirSync(binDir, { recursive: true });

      const sha1 = 'a'.repeat(40);
      const sha2 = 'b'.repeat(40);
      writeFileSync(join(railDir, 'DESIRED.json'), `${JSON.stringify({ sha: sha1, gen: 1, prevSha: null, startedAt: '2026-12-02T00:00:00Z', by: 'OP', hosts: 'all' })}\n`);

      writeExe(join(resTools, 'phase.py'), '#!/usr/bin/env python3\nimport json; print(json.dumps({"phase": "open", "rules": {"rail": True}}))\n');
      const start = new Date(Date.now() - 60_000).toISOString();
      const end = new Date(Date.now() + 3_600_000).toISOString();
      writeFileSync(join(seatState, 'RES/graph-state/leases.json'), JSON.stringify([{ id: 'lease-1', host: 'aws2', state: 'active' }]));
      writeFileSync(join(permitsDir, 'aws2.json'), JSON.stringify({ issuer: 'res-graph', leaseId: 'lease-1', host: 'aws2', start, end }));

      const remoteShaFile = join(root, 'remote-sha.txt');
      writeFileSync(remoteShaFile, sha2);

      const cliShim = join(root, 'rail-cli-shim.ts');
      writeFileSync(
        cliShim,
        `import { createRequire } from 'node:module';
import { registerRailLedgerCommand } from ${JSON.stringify(join(REPO, 'src/cli/rail-ledger-cli.ts'))};
const { Command } = createRequire(${JSON.stringify(join(REPO, 'package.json'))})('commander');
const program = new Command();
registerRailLedgerCommand(program);
await program.parseAsync(['node', 'eln', ...process.argv.slice(2)]);
`,
      );
      const elnWrapper = join(binDir, 'eln');
      const factsFake = join(binDir, 'facts-eln');
      writeExe(factsFake, '#!/bin/sh\n[ "$4" = workers ] && printf \'%s\\n\' \'["aws2"]\' && exit 0\nexit 1\n');

      const sshFake = join(binDir, 'ssh');
      writeExe(
        sshFake,
        `#!/bin/zsh
s=$(cat ${JSON.stringify(remoteShaFile)})
print "0.4.5 dev ($s)"
`,
      );

      const seenArgs = join(root, 'emit-args');
      writeExe(elnWrapper, `#!/bin/sh
if [ "$1" = loop ]; then
  printf '%s\\n' "$@" > ${JSON.stringify(seenArgs)}
  echo ${sha1} > ${JSON.stringify(remoteShaFile)}
  echo '{"ticked":["rail"]}'
  exit 0
fi
exec bun ${JSON.stringify(cliShim)} "$@"
`);

      const res = spawnSync(
        'python3',
        [join(REPO, 'scripts/ops/rail-catchup.py'), '--host', 'aws2', '--ssh-wait', '1'],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            HOME: home,
            ELANOUS_SEAT_STATE: seatState,
            ELANOUS_STATE_DIR: stateDir,
            ELANOUS_HOME: home,
            RAIL_DIR: railDir,
            ELANOUS_BIN: elnWrapper,
            RAIL_SSH_BIN: sshFake,
            ELANOUS_ACTOR: '', ELANOUS_WHY: '',
            RAIL_PHASE_PY: join(resTools, 'phase.py'),
            RAIL_DESIRED_PY: join(resInfraTools, 'missing-rail-desired.py'),
            RAIL_CATCHUP_NO_NOTIFY: '1',
            RAIL_FACTS_CLI: factsFake,
          },
        },
      );
      expect(res.status).toBe(0);
      expect(readFileSync(seenArgs, 'utf8').trim().split('\n')).toEqual([
        'loop', 'trigger', 'emit', 'rail.now', '--data', 'actor=RES-INFRA', 'caller=rail-catchup',
        'why=rail-catchup: install desired SHA on aws2', 'hosts=aws2', `expected_sha=${sha1}`, '--json',
      ]);
      const adm = JSON.parse(readFileSync(join(seatState, 'RES-INFRA/rail-admission/aws2.json'), 'utf8'));
      expect(adm).toMatchObject({ host: 'aws2', status: 'READY', desiredSha: sha1, installedSha: sha1 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);
});

// GUARDIAN-SPOT-WORKERS (CEO 12-04): rail-catchup admits the world registry's worker hosts — no fixed host list.
describe('rail-catchup host admission = world facts workers', () => {
  function runCatchup(hostArg: string, factsScript: string): { status: number | null; stderr: string; admFile: string } {
    const root = makeTempDir('rail-catchup-admit-');
    const seatState = join(root, 'seat-state');
    mkdirSync(join(root, 'bin'), { recursive: true });
    const facts = join(root, 'bin/facts-eln');
    writeExe(facts, factsScript);
    const elnFail = join(root, 'bin/eln');
    writeExe(elnFail, '#!/bin/sh\nexit 1\n');
    try {
      const res = spawnSync('python3', [join(REPO, 'scripts/ops/rail-catchup.py'), '--host', hostArg, '--ssh-wait', '0'], {
        encoding: 'utf8',
        env: {
          ...process.env, HOME: join(root, 'home'), ELANOUS_SEAT_STATE: seatState, ELANOUS_BIN: elnFail, RAIL_FACTS_CLI: facts,
          RAIL_DESIRED_PY: join(root, 'missing-rail-desired.py'), RAIL_CATCHUP_NO_NOTIFY: '1',
        },
      });
      const admFile = join(seatState, 'RES-INFRA/rail-admission', `${hostArg}.json`);
      let adm = '';
      try { adm = readFileSync(admFile, 'utf8'); } catch { adm = ''; }
      return { status: res.status, stderr: res.stderr, admFile: adm };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  const WORKERS = '#!/bin/sh\n[ "$4" = workers ] && printf \'%s\\n\' \'["mbp","spot-aws-1","spot-gcp-2"]\' && exit 0\nexit 1\n';

  test('a guardian spot host listed as a worker is admitted (catch-up proceeds to the desired-SHA step)', () => {
    const r = runCatchup('spot-aws-1', WORKERS);
    expect(r.status).toBe(1);
    expect(r.stderr).not.toContain('is not a worker host');
    expect(JSON.parse(r.admFile)).toMatchObject({ host: 'spot-aws-1', status: 'BLOCKED', reason: 'host desired unavailable' });
  });

  test('a host the registry does not list as a worker (unhealthy · HQ · unknown) is refused before any action', () => {
    const r = runCatchup('gcp1', WORKERS);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--host 'gcp1' is not a worker host in the world registry (known: mbp spot-aws-1 spot-gcp-2)");
    expect(r.admFile).toBe('');
  });

  test('an installed eln without the workers key answers through the routing keys', () => {
    const OLD = '#!/bin/sh\n[ "$4" = hosts.pregate ] && printf \'%s\\n\' \'["mbp"]\' && exit 0\n[ "$4" = hosts.test-run ] && printf \'%s\\n\' \'["spot-gcp-2"]\' && exit 0\nexit 1\n';
    expect(runCatchup('spot-gcp-2', OLD).status).toBe(1);
    const refused = runCatchup('spot-aws-1', OLD);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('(known: mbp spot-gcp-2)');
  });

  test('an unreadable registry refuses every host', () => {
    const r = runCatchup('mbp', '#!/bin/sh\nexit 1\n');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('none — registry unreadable');
  });
});
