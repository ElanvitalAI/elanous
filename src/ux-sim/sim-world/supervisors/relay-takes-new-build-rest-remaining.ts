// RELAY-TAKES-NEW-BUILD-REST-REMAINING — Install-triggered relay handover finishes active turn on old build and answers next turn on new build within 30 minutes under load
// Changes: tests only — this scene verifies existing relay handover and the overdue boundary; it does not repair product behavior.
import { ok, strictEqual } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import {
  BRAIN_RELAY_LABEL,
  genLabel,
  relayAgentSpec,
  relayBaseline,
  renderRelayAgentPlist,
  type InstallPorts,
} from '../../../llm/brain-relay/install.js';
import {
  cleanupRelayFixture,
  freePort,
  makeEnv,
  makePack,
  readStreamText,
  runSwapInChild,
  spawnRelay,
  TOKEN,
  writeChildScript,
} from '../../../llm/brain-relay/relay-overlap-fixture.js';
import { readCurrentGen, residentOps, writeCurrentGen, type Health } from '../../../llm/brain-relay/resident.js';
import type { SimWorldScenario } from '../types.js';

interface BuildFixture {
  readonly dirName: string;
  readonly version: string;
  readonly commit: string;
  readonly cliPath: string;
}

function makeVersionBuild(installRoot: string, version: string, commit: string): BuildFixture {
  const dirName = `${version}-${commit}`;
  const versionRoot = join(installRoot, 'versions', dirName);
  const binDir = join(versionRoot, 'node_modules', 'elanous', 'bin');
  mkdirSync(binDir, { recursive: true });
  const cliPath = join(binDir, 'elanous.mjs');
  writeFileSync(cliPath, `// build ${dirName}\n`);
  writeFileSync(
    join(versionRoot, 'install.json'),
    JSON.stringify({ version, commit, versionDir: `versions/${dirName}`, channel: 'dev' }, null, 2) + '\n',
  );
  return { dirName, version, commit, cliPath };
}

function switchCurrentBuild(installRoot: string, next: BuildFixture, previous?: BuildFixture): void {
  const linkPath = join(installRoot, 'current');
  try { unlinkSync(linkPath); } catch { /* absent on first setup */ }
  symlinkSync(`versions/${next.dirName}`, linkPath);
  writeFileSync(
    join(installRoot, 'install.json'),
    JSON.stringify({
      version: next.version,
      commit: next.commit,
      versionDir: `versions/${next.dirName}`,
      ...(previous ? { previous: `versions/${previous.dirName}` } : {}),
      channel: 'dev',
    }, null, 2) + '\n',
  );
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RELAY-TAKES-NEW-BUILD-REST-REMAINING',
    title: 'Install-triggered relay handover finishes active turn on old build and answers next turn on new build within 30 minutes under load',
    async run(ctx) {
      const root = join(ctx.universeRoot, `relay-rest-${ctx.seed}-${Date.now()}`);
      const home = join(root, 'home');
      const stateDir = join(root, 'state');
      const installRoot = join(home, '.local', 'share', 'elanous');
      const pack = join(root, 'pack');
      mkdirSync(home, { recursive: true });
      mkdirSync(stateDir, { recursive: true });
      makePack(pack, 4);

      const oldBuild = makeVersionBuild(installRoot, '0.4.27', 'old-build-0427');
      const newBuild = makeVersionBuild(installRoot, '0.4.28', 'new-build-0428');
      switchCurrentBuild(installRoot, oldBuild);

      const script = writeChildScript(root);
      const port = await freePort();
      const env = {
        ...makeEnv(stateDir, pack),
        HOME: home,
        XDG_CONFIG_HOME: join(home, '.config'),
        XDG_CACHE_HOME: join(home, '.cache'),
      };

      let clock = Date.parse('2026-12-25T12:00:00Z');
      const alerts: string[] = [];

      try {
        writeCurrentGen(join(stateDir, 'brain-relay'), 1);
        const old = await spawnRelay(env, script, { port, gen: 1 });
        const writeGenPlist = (gen: number, cliPath: string) => {
          const spec = relayAgentSpec({ home, stateDir, execPath: process.execPath, cliPath, gen });
          mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true });
          writeFileSync(spec.plistPath, renderRelayAgentPlist(spec));
        };
        writeGenPlist(1, oldBuild.cliPath);

        const loadedPids = new Map<string, number>([[genLabel(1), old.pid]]);
        const ports: InstallPorts = {
          platform: 'darwin',
          uid: () => 501,
          now: () => clock,
          breach: detail => alerts.push(detail),
          launchctl: (args) => {
            if (args[0] === 'print') {
              const lbl = args[1]!.split('/').at(-1)!;
              const pid = loadedPids.get(lbl);
              if (!pid) return { status: 113, stderr: 'Could not find service' };
              return {
                status: 0,
                stderr: '',
                stdout: [
                  `gui/501/${lbl} = {`,
                  '\tstate = running',
                  `\tpid = ${pid}`,
                  '\tenvironment = {',
                  `\t\tELANOUS_STATE_DIR => ${stateDir}`,
                  '\t}',
                  '}',
                ].join('\n'),
              };
            }
            return { status: 0, stderr: '' };
          },
          probe: (): Health | null => {
            const r = spawnSync('curl', ['-q', '--noproxy', '*', '-fsS', `http://127.0.0.1:${port}/v1/brain/relay/health`], {
              encoding: 'utf8',
              timeout: 3000,
            });
            if (r.status !== 0) return null;
            const h = JSON.parse(r.stdout) as { pid: number; startedAt: string; busy: boolean; running?: number };
            const build = h.pid === old.pid ? oldBuild : newBuild;
            return { version: build.version, buildId: build.commit, pid: h.pid, startedAt: h.startedAt, busy: h.busy, running: h.running };
          },
        };

        // 1. Before upgrade: resident baseline matches oldBuild (current).
        ctx.recorder.step('baseline-before-upgrade');
        const beforeUpgrade = relayBaseline(ports, home, stateDir, installRoot);
        strictEqual(beforeUpgrade.resident, true, `expected resident before upgrade, got: ${beforeUpgrade.detail}`);
        ok(beforeUpgrade.detail.includes('current'), `expected current detail, got: ${beforeUpgrade.detail}`);

        // 2. Start continuous load (two active turns) on oldBuild g1.
        const provider = (capsule: string) => makeHqRelayProvider('claude', {
          url: () => `http://127.0.0.1:${port}`,
          token: () => TOKEN,
          capsuleBase: () => capsule,
          fallback: async () => null,
          mayPay: () => false,
          log: () => {},
        });
        let finished1 = false;
        let finished2 = false;
        const answer1 = readStreamText(provider('active-1'), [{ role: 'user', content: 'STREAM:25000' }], 'active-1').finally(() => { finished1 = true; });
        const answer2 = readStreamText(provider('active-2'), [{ role: 'user', content: 'STREAM:25000' }], 'active-2').finally(() => { finished2 = true; });
        await Bun.sleep(150);

        // 3. New build (0.4.28) is installed while turns are active -> install.sh post-install resident check detects stale, reinstall.
        ctx.recorder.step('install-new-build-during-active-turns');
        const installWallStart = Date.now();
        switchCurrentBuild(installRoot, newBuild, oldBuild);
        const onInstallCheck = relayBaseline(ports, home, stateDir, installRoot);
        strictEqual(onInstallCheck.resident, false, 'busy stale relay must require replacement immediately on install');
        ok(onInstallCheck.detail.includes('stale, reinstall'), `install.sh trigger expects stale, reinstall; got: ${onInstallCheck.detail}`);

        // Verify 30-minute boundary: 1ms before 30m does not alert yet.
        clock += 1_799_999;
        relayBaseline(ports, home, stateDir, installRoot);
        strictEqual(alerts.length, 0, 'must not alert before 30 minutes');

        // 4. Trigger automatic handover (matching install.sh -> `brain relay install --hq --drain --background`).
        ctx.recorder.step('automatic-handover-under-load');
        const swap = await runSwapInChild(env, script, { home, stateDir, port });
        strictEqual(swap.ok, true, swap.detail);
        strictEqual(swap.gen, 2);
        strictEqual(readCurrentGen(join(stateDir, 'brain-relay')), 2);
        strictEqual(finished1, false, 'active turn 1 remains in flight on old build after handover');
        strictEqual(finished2, false, 'active turn 2 remains in flight on old build after handover');

        // Update fake launchd state for g2 as swapRelay does in production.
        const urlLines = readFileSync(join(stateDir, 'brain-relay', 'url'), 'utf8').split('\n');
        const g2Pid = Number(urlLines[1]);
        ok(Number.isInteger(g2Pid) && g2Pid !== old.pid, 'new generation pid must be recorded in url');
        loadedPids.set(genLabel(2), g2Pid);
        writeGenPlist(2, newBuild.cliPath);

        // 5. Next turn is answered by the new build (g2) within 30 minutes of installation.
        ctx.recorder.step('new-build-answers-next-turn');
        const nextAnswer = await readStreamText(provider('next-turn'), [{ role: 'user', content: 'STREAM:20' }], 'next-turn');
        strictEqual(nextAnswer, 'g2-0:g2-1:g2-2:g2-3:done', 'next turn must be answered by new build g2');
        const wallElapsedMs = Date.now() - installWallStart;
        ok(wallElapsedMs < 1_800_000, `install-to-new-turn elapsed ${wallElapsedMs}ms must be within 30 minutes`);

        // 6. Post-handover resident check sees new build as current and clears stale tracking (no 30m breach).
        const afterSwap = relayBaseline(ports, home, stateDir, installRoot);
        strictEqual(afterSwap.resident, true, `expected resident after swap, got: ${afterSwap.detail}`);
        ok(afterSwap.detail.includes('current'), `expected current after swap, got: ${afterSwap.detail}`);
        clock += 1_800_000;
        relayBaseline(ports, home, stateDir, installRoot);
        strictEqual(alerts.length, 0, 'cleared stale state must not fire 30m breach after successful handover');

        // 7. Also verify the 30-minute overdue boundary when a busy stale relay is NOT replaced.
        const overdueDir = join(root, 'overdue-state');
        let overdueClock = Date.parse('2026-12-25T13:00:00Z');
        const overdueAlerts: string[] = [];
        const overdueOps = residentOps(overdueDir, {
          now: () => overdueClock,
          installed: { version: newBuild.version, buildId: newBuild.commit },
          probe: () => ({ version: oldBuild.version, buildId: oldBuild.commit, pid: old.pid, startedAt: new Date(overdueClock - 1000).toISOString(), busy: true, running: 2 }),
          breach: detail => overdueAlerts.push(detail),
        });
        strictEqual(overdueOps.check().resident, false);
        overdueClock += 1_799_999;
        overdueOps.check();
        strictEqual(overdueAlerts.length, 0, 'overdue alert must not fire at 30m - 1ms');
        overdueClock += 1;
        overdueOps.check();
        strictEqual(overdueAlerts.length, 1, 'overdue alert must fire at exact 30m boundary');
        overdueOps.check();
        strictEqual(overdueAlerts.length, 1, 'repeated checks must not duplicate 30m alert');

        // 8. Active turns on old build finish without interruption, and old relay exits cleanly.
        ctx.recorder.step('old-turns-finish-and-drain');
        strictEqual(await answer1, 'g1-0:g1-1:g1-2:g1-3:done', 'active turn 1 must finish on old build');
        strictEqual(await answer2, 'g1-0:g1-1:g1-2:g1-3:done', 'active turn 2 must finish on old build');
        strictEqual(await old.proc.exited, 0, 'old relay must exit cleanly after draining');

        ctx.recorder.event('relay-install-handover-30m-verified', {
          wallElapsedMs,
          gen: swap.gen,
          oldPid: old.pid,
          newPid: g2Pid,
        });
        return { ok: true };
      } finally {
        cleanupRelayFixture();
      }
    },
  },
];
