// NEXUS-PORT-PLIST-FROM-POLICY — com.elanous.nexus plist and HQ promote/standby use nexus-ports.yaml, plist drift records incident, mismatch refused
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promoteHq, type PromoteRunner } from '../../../hq/promote.js';
import { ensureStandbyServicePlists, hqNexusPort, defaultHqNexusPort, standbyHqServiceSpecs } from '../../../hq/standby-services.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { makeStubRunCli } from '../../../nexus/config/secrets/cli-helper.js';
import {
  LAUNCHD_LABEL,
  checkInstalledLaunchdPlistDrift,
  installLaunchd,
  parsePlistNexusPort,
  statusLaunchd,
} from '../../../nexus/install/launchd.js';
import { checkNexusPort, loadNexusPortPolicy } from '../../../nexus/universe-ports.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../../nexus/default-port.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'NEXUS-PORT-PLIST-FROM-POLICY',
    title: 'com.elanous.nexus plist and HQ promote/standby use nexus-ports.yaml, plist drift records incident, mismatch refused',
    async run(ctx) {
      const root = join(ctx.universeRoot, `nexus-port-policy-s${ctx.seed}`);
      const home = join(root, 'home');
      const plistDir = join(home, 'Library', 'LaunchAgents');
      const stateDir = join(home, '.elanous-hqstate');
      const inboxRoot = join(root, 'inbox');
      mkdirSync(plistDir, { recursive: true });
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(inboxRoot, { recursive: true });

      // 1. Canonical policy must declare DEFAULT_NEXUS_HTTP_PORT and on_mismatch: refuse
      ctx.recorder.step('policy-check');
      const expectedPort = DEFAULT_NEXUS_HTTP_PORT;
      const expectedPortStr = String(expectedPort);
      const policy = loadNexusPortPolicy();
      if (policy.production.nexus !== expectedPort || policy.on_mismatch !== 'refuse') {
        return simWorldFailure(
          'policy-mismatch',
          `expected nexus=${expectedPort} and on_mismatch=refuse, got nexus=${policy.production.nexus} on_mismatch=${policy.on_mismatch}`,
        );
      }

      // 2. Generate com.elanous.nexus launchd plist from policy
      ctx.recorder.step('install-launchd-plist');
      const installed = await installLaunchd({
        platformOverride: 'darwin',
        uid: 501,
        plistDir,
        noStart: true,
        env: {
          HOME: home,
          ELANOUS_HOME: join(home, '.local/share/elanous'),
          ELANOUS_STATE_DIR: stateDir,
          ELANOUS_STATE_DIR_SOURCE: 'explicit',
        },
        runCli: makeStubRunCli({ launchctl: () => ({ exitCode: 1, stdout: '', stderr: '' }) }),
      });
      if (installed.outcome !== 'installed') {
        return simWorldFailure('launchd-install-failed', JSON.stringify(installed));
      }
      const plistPath = join(plistDir, `${LAUNCHD_LABEL}.plist`);
      const plistXml = readFileSync(plistPath, 'utf8');
      const parsedPort = parsePlistNexusPort(plistXml);
      if (!parsedPort.present || parsedPort.port !== expectedPort || plistXml.includes('31416')) {
        return simWorldFailure(`plist-port-not-${expectedPort}`, `parsed=${JSON.stringify(parsedPort)}`);
      }
      const cleanDrift = checkInstalledLaunchdPlistDrift({
        plistPath,
        failureInboxRoot: inboxRoot,
        now: 1_796_100_000 + ctx.seed,
      });
      if (cleanDrift.status !== 'ok' || cleanDrift.port !== expectedPort) {
        return simWorldFailure('clean-plist-unexpected-drift', JSON.stringify(cleanDrift));
      }

      // 3. HQ standby + promote use policy port (never 31416)
      ctx.recorder.step('hq-promote-standby-ports');
      if (defaultHqNexusPort !== expectedPort || hqNexusPort() !== expectedPort) {
        return simWorldFailure(`hq-default-port-not-${expectedPort}`, `defaultHqNexusPort=${defaultHqNexusPort}`);
      }
      const standbySpecs = standbyHqServiceSpecs({ home });
      const standbyNexus = standbySpecs.find((s) => s.label === LAUNCHD_LABEL);
      if (!standbyNexus || !standbyNexus.programArguments.includes(expectedPortStr) || standbyNexus.programArguments.includes('31416')) {
        return simWorldFailure(`standby-spec-port-not-${expectedPort}`, JSON.stringify(standbyNexus?.programArguments));
      }

      // Stale 31416 standby plist on disk must be regenerated with expectedPort
      const standbyFiles = new Map<string, string>([
        [
          standbyNexus.plistPath,
          `<plist><dict><key>EnvironmentVariables</key><dict><key>ELANOUS_STATE_DIR</key><string>${standbyNexus.stateDir}</string><key>ELANOUS_HQ_UNIVERSE</key><string>hqstate</string></dict><key>ProgramArguments</key><array><string>--port</string><string>31416</string></array></dict></plist>`,
        ],
      ]);
      const ensured = ensureStandbyServicePlists({
        host: `standby-${ctx.seed}`,
        home,
        run: (_host, cmd) => {
          if (cmd.startsWith('test -f ')) {
            const pathMatch = /test -f '([^']+)'/.exec(cmd);
            const content = standbyFiles.get(pathMatch?.[1] ?? '');
            const hasState = Boolean(content?.includes(standbyNexus.stateDir) && content?.includes('ELANOUS_HQ_UNIVERSE'));
            const needsExpectedPort = cmd.includes(`'${expectedPortStr}'`);
            const ok = hasState && (!needsExpectedPort || Boolean(content?.includes(expectedPortStr)));
            return { status: ok ? 0 : 1, stdout: '', stderr: '' };
          }
          if (cmd.includes('base64 -d >')) {
            const b64 = /printf '%s' '([^']+)'/.exec(cmd)?.[1] ?? '';
            const dest = /base64 -d > '([^']+)'/.exec(cmd)?.[1] ?? '';
            standbyFiles.set(dest, Buffer.from(b64, 'base64').toString('utf8'));
            return { status: 0, stdout: '', stderr: '' };
          }
          return { status: 1, stdout: '', stderr: 'unexpected' };
        },
      });
      if (!ensured.ok || !ensured.installed.includes(LAUNCHD_LABEL) || !standbyFiles.get(standbyNexus.plistPath)?.includes(`<string>${expectedPortStr}</string>`)) {
        return simWorldFailure('standby-plist-not-regenerated', JSON.stringify(ensured));
      }

      const promoteScripts: string[] = [];
      const runner: PromoteRunner = {
        lease: () => ({ holder: 'MacStudioB1', generation: 7, expired: false }),
        run(_host, script) {
          promoteScripts.push(script);
          if (script.includes(`s.bind(("127.0.0.1", ${expectedPort}))`) && !script.includes('nexus run')) {
            return { status: 0, stdout: `port=${expectedPort} available\n`, stderr: '' };
          }
          if (script.includes('HQ_PROMOTE_MAX_AGE_SECONDS=')) {
            return { status: 0, stdout: JSON.stringify({ ok: true, tag: '20261201-063109', ageSeconds: 120, stale: false, dbs: 2, dbsOk: 2, bad: [], lint: 0 }), stderr: '' };
          }
          return {
            status: 0,
            stdout: script.includes('hq promote --help')
              ? 'host=MacStudioB1'
              : script.includes('HQ_PROMOTE_MIRROR_TAG=')
                ? 'promotion files=2 bytes=10B mirror=20261201-063109'
                : script.includes("config['hq'] = hq")
                  ? 'hq.hostName=MacStudioB1'
                  : script.includes(`nexus run --port ${expectedPort}`)
                    ? `health=200 port=${expectedPort} pid=42 listener_pid=42`
                    : script.includes('steward mode rescue')
                      ? '{"mode":"rescue"}'
                      : 'OK',
            stderr: '',
          };
        },
      };
      const promoted = promoteHq('msb1', true, runner);
      if (!promoted.ok || !promoteScripts.some((s) => s.includes(`nexus run --port ${expectedPort}`)) || promoteScripts.some((s) => s.includes('31416'))) {
        return simWorldFailure(`promote-port-not-${expectedPort}`, JSON.stringify(promoted.lines.at(-1)));
      }

      // 4. U1/E1: Hand-edit installed plist --port expectedPort -> 31416 -> drift detected & recorded as incident (deduped)
      ctx.recorder.step('plist-drift-incident');
      writeFileSync(plistPath, plistXml.replace(`<string>${expectedPortStr}</string>`, '<string>31416</string>'), 'utf8');
      const statusRes = await statusLaunchd({
        platformOverride: 'darwin',
        uid: 501,
        plistDir,
        failureInboxRoot: inboxRoot,
        runCli: makeStubRunCli({ launchctl: () => ({ exitCode: 1, stdout: '', stderr: '' }) }),
      });
      if (statusRes.outcome !== 'not-loaded' || statusRes.plistDrift?.status !== 'drift' || statusRes.plistDrift.installedPort !== 31416) {
        return simWorldFailure('status-missed-plist-drift', JSON.stringify(statusRes));
      }
      // Repeated check must not duplicate the incident row
      checkInstalledLaunchdPlistDrift({ plistPath, failureInboxRoot: inboxRoot, now: 1_796_100_100 + ctx.seed });
      const rows = failures(inboxRoot);
      if (rows.length !== 1 || rows[0]!.kind !== 'host' || rows[0]!.ref !== `launchd-plist-port:${LAUNCHD_LABEL}` || !rows[0]!.evidence?.includes('31416')) {
        return simWorldFailure('drift-incident-not-recorded', JSON.stringify(rows));
      }

      // 5. Mismatch on production root must refuse
      ctx.recorder.step('mismatch-refuse');
      const verdict = checkNexusPort({ stateDir, port: 31416, isTest: false }, policy, home);
      if (verdict.kind !== 'mismatch' || verdict.action !== 'refuse' || !verdict.retired || verdict.expected !== expectedPort) {
        return simWorldFailure('mismatch-not-refused', JSON.stringify(verdict));
      }

      ctx.recorder.event('ops:nexus-port-plist-from-policy', {
        seed: ctx.seed,
        policyPort: policy.production.nexus,
        onMismatch: policy.on_mismatch,
        driftedPort: statusRes.plistDrift.installedPort,
        incidentCount: rows.length,
      });
      return { ok: true };
    },
  },
];
