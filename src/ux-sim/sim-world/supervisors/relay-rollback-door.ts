// RELAY-ROLLBACK-DOOR — The HQ brain relay can go back to the previous build on its own.
// Drives real `installRelayAgent`, `relayBaseline`, `readPinnedBuild`, `makeBrainRelayHandler`, and `makeHqRelayProvider`
// against an isolated install root and launchd/relay fake in ctx.universeRoot.
import { deepStrictEqual, strictEqual } from 'node:assert';
import { mkdirSync, readFileSync, readlinkSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { _resetRelayClientForTest, makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { BRAIN_RELAY_LABEL, installRelayAgent, relayBaseline, type InstallPorts } from '../../../llm/brain-relay/install.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { readPinnedBuild, type Health } from '../../../llm/brain-relay/resident.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import type { LLMProvider } from '../../../llm/types.js';
import type { SimWorldScenario } from '../types.js';

const TOKEN = 'relay-rollback-sim-token';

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

function switchHqCurrent(installRoot: string, next: BuildFixture, previous?: BuildFixture): void {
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

function extractCliArgFromPlist(plistXml: string): string | null {
  const m = /<key>ProgramArguments<\/key>\s*<array>\s*<string>[^<]*<\/string>\s*<string>([^<]+)<\/string>/u.exec(plistXml);
  return m ? m[1]! : null;
}

function extractStateDirFromPlist(plistXml: string): string | null {
  const m = /<key>ELANOUS_STATE_DIR<\/key>\s*<string>([^<]+)<\/string>/u.exec(plistXml);
  return m ? m[1]! : null;
}

function makeScriptedProvider(name: string, mode: 'fail' | 'ok', answer: string): LLMProvider {
  return {
    name,
    defaultModel: name,
    available: () => true,
    async *streamChat() {
      if (mode === 'fail') throw new Error('relay-build-B-cannot-serve');
      yield { type: 'text', delta: answer };
      yield { type: 'finish', reason: 'stop' };
    },
    async *chat() { /* unused */ },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RELAY-ROLLBACK-DOOR',
    title: 'The HQ brain relay can go back to the previous build on its own',
    async run(ctx) {
      const root = join(ctx.universeRoot, `relay-rollback-${ctx.seed}`);
      const home = join(root, 'home');
      const stateDir = join(root, 'hq-state');
      const installRoot = join(home, '.local', 'share', 'elanous');
      mkdirSync(home, { recursive: true });
      mkdirSync(stateDir, { recursive: true });

      const buildA = makeVersionBuild(installRoot, '0.4.26', 'aaaa11112222');
      const buildB = makeVersionBuild(installRoot, '0.4.27', 'bbbb33334444');
      const buildC = makeVersionBuild(installRoot, '0.4.28', 'cccc55556666');
      const buildsByCli = new Map<string, BuildFixture>([
        [buildA.cliPath, buildA],
        [buildB.cliPath, buildB],
        [buildC.cliPath, buildC],
      ]);

      // HQ starts on build B with build A as previous.
      switchHqCurrent(installRoot, buildB, buildA);

      let clock = 1_700_000_000_000;
      let nextPid = 4100;
      let running = null as { build: BuildFixture; pid: number; startedAt: string; stateDir: string; gen: number } | null;
      const loadedGens = new Map<string, { build: BuildFixture; pid: number; startedAt: string; stateDir: string; gen: number; mainListening: boolean }>();

      const ports: InstallPorts = {
        platform: 'darwin',
        uid: () => 501,
        now: () => clock,
        sleep: (ms) => { clock += ms; },
        breach: (detail) => { ctx.recorder.event('breach', { detail }); },
        token: TOKEN,
        drainMs: 1,
        probe: (): Health | null => {
          if (!running) return null;
          return {
            version: running.build.version,
            buildId: running.build.commit,
            pid: running.pid,
            startedAt: running.startedAt,
            busy: false,
          };
        },
        probeHandover: () => {
          const latest = [...loadedGens.values()].at(-1);
          if (!latest) return null;
          return {
            pid: latest.pid,
            gen: latest.gen,
            buildId: latest.build.commit,
            version: latest.build.version,
            startedAt: latest.startedAt,
            mainListening: latest.mainListening,
            busy: false,
          };
        },
        postHandover: (_url, path) => {
          if (path.endsWith('/take')) {
            const latest = [...loadedGens.values()].at(-1);
            if (latest) {
              for (const g of loadedGens.values()) g.mainListening = false;
              latest.mainListening = true;
              running = { build: latest.build, pid: latest.pid, startedAt: latest.startedAt, stateDir: latest.stateDir, gen: latest.gen };
            }
          }
          return { ok: true, url: 'http://127.0.0.1:7841', bindMs: 1 };
        },
        launchctl: (args) => {
          const [cmd] = args;
          if (cmd === 'bootout') {
            const lbl = args[1]!.split('/').at(-1)!;
            loadedGens.delete(lbl);
            if (loadedGens.size === 0) running = null;
            return { status: 0, stderr: '' };
          }
          if (cmd === 'bootstrap') {
            const plistText = readFileSync(args[2]!, 'utf8');
            const labelMatch = /<key>Label<\/key>\s*<string>([^<]+)<\/string>/u.exec(plistText);
            const lbl = labelMatch ? labelMatch[1]! : BRAIN_RELAY_LABEL;
            const genMatch = /\.g(\d+)$/u.exec(lbl);
            const gen = genMatch ? Number(genMatch[1]) : 0;
            const cliArg = extractCliArgFromPlist(plistText);
            const resolvedCli = cliArg === join(installRoot, 'current', 'node_modules', 'elanous', 'bin', 'elanous.mjs')
              ? buildsByCli.get(join(installRoot, readlinkSync(join(installRoot, 'current')), 'node_modules', 'elanous', 'bin', 'elanous.mjs'))
              : (cliArg ? buildsByCli.get(cliArg) : undefined);
            if (!resolvedCli) return { status: 1, stderr: `unknown cliPath ${cliArg}` };
            const sd = extractStateDirFromPlist(plistText) ?? stateDir;
            const entry = {
              build: resolvedCli,
              pid: ++nextPid,
              startedAt: new Date(clock).toISOString(),
              stateDir: sd,
              gen,
              mainListening: false,
            };
            loadedGens.set(lbl, entry);
            return { status: 0, stderr: '' };
          }
          if (cmd === 'print') {
            const lbl = args[1]!.split('/').at(-1)!;
            const entry = loadedGens.get(lbl);
            if (!entry) return { status: 113, stderr: 'Could not find service' };
            return {
              status: 0,
              stderr: '',
              stdout: [
                `gui/501/${lbl} = {`,
                '\tstate = running',
                `\tpid = ${entry.pid}`,
                '\tenvironment = {',
                `\t\tELANOUS_STATE_DIR => ${entry.stateDir}`,
                '\t}',
                '}',
              ].join('\n'),
            };
          }
          return { status: 1, stderr: `unsupported launchctl ${cmd}` };
        },
      };

      const relayPolicy: RelayPolicy = {
        ...RELAY_OFF,
        enabled: true,
        order: ['claude'],
        backends: {
          claude: {
            id: 'claude',
            enabled: true,
            route: 'claude',
            payer: 'claude-max',
            maxSessions: 2,
          },
        },
      };

      const runOneTurnThroughActiveRelay = async (): Promise<string> => {
        _resetRelayClientForTest();
        if (!running) throw new Error('no relay running');
        const activeBuild = running.build;
        const mode = activeBuild.commit === buildB.commit ? 'fail' : 'ok';
        const answerText = activeBuild.commit === buildA.commit ? 'answer-from-build-A' : 'answer-from-build-C';
        const admission = new RelayAdmission(relayPolicy, { reportQuota: () => {} });
        const handler = makeBrainRelayHandler({
          policy: () => relayPolicy,
          admission,
          token: () => TOKEN,
          tailnetPeer: () => '100.64.0.7',
          refOf: (b) => (b === 'claude' ? { ref: 'claude:sim', provider: 'claude' } : null),
          provider: () => makeScriptedProvider('claude', mode, answerText),
          endSession: () => 0,
          record: () => {},
        });
        const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => (
          handler.handle(new Request(String(input), init))
        )) as typeof fetch;
        const capsule = makeHqRelayProvider('claude', {
          url: () => 'http://100.64.0.1:7841',
          token: () => TOKEN,
          capsuleBase: () => `sim-spot-${ctx.seed}`,
          fetch: fetchImpl,
          downForMs: 1,
          restartWaitMs: 0,
          log: () => {},
        });
        let collected = '';
        for await (const chunk of capsule.chat([{ role: 'user', content: 'ping' }])) {
          collected += chunk;
        }
        return collected;
      };

      // 1. Install build B (normal install).
      ctx.recorder.step('install-build-B');
      const installB = await installRelayAgent({ stateDir, home, installRoot, execPath: '/b/bun' }, ports);
      strictEqual(installB.ok, true, `install B failed: ${installB.detail}`);
      strictEqual(running?.build.commit, 'bbbb33334444');
      ctx.recorder.event('installed-build-B', { commit: running?.build.commit });

      // 2. Detect that build B cannot serve a turn.
      ctx.recorder.step('detect-B-cannot-serve');
      let bError = '';
      try {
        await runOneTurnThroughActiveRelay();
      } catch (err) {
        bError = err instanceof Error ? err.message : String(err);
      }
      strictEqual(bError.includes('relay-build-B-cannot-serve') || bError.includes('upstream-failed'), true, `expected B to fail, got: ${bError}`);
      ctx.recorder.event('build-B-failed-turn', { error: bError });

      // 3. Switch the relay to build A with --previous while HQ stays on B.
      ctx.recorder.step('install-previous-build-A');
      const installPrev = await installRelayAgent({ stateDir, home, installRoot, previous: true, execPath: '/b/bun' }, ports);
      strictEqual(installPrev.ok, true, `install --previous failed: ${installPrev.detail}`);
      strictEqual(running?.build.commit, 'aaaa11112222', 'relay should now run build A');
      strictEqual(readlinkSync(join(installRoot, 'current')), 'versions/0.4.27-bbbb33334444', 'HQ current must stay on build B');
      const hqMeta = JSON.parse(readFileSync(join(installRoot, 'install.json'), 'utf8')) as { versionDir: string };
      strictEqual(hqMeta.versionDir, 'versions/0.4.27-bbbb33334444', 'HQ install.json must stay on build B');

      const plistA = readFileSync(installPrev.plistPath!, 'utf8');
      strictEqual(
        extractCliArgFromPlist(plistA),
        join(installRoot, 'versions', '0.4.26-aaaa11112222', 'node_modules', 'elanous', 'bin', 'elanous.mjs'),
      );

      const pin = readPinnedBuild(stateDir);
      strictEqual(pin.kind, 'pinned');
      deepStrictEqual(
        { versionDir: pin.pin.versionDir, version: pin.pin.version, buildId: pin.pin.buildId },
        { versionDir: 'versions/0.4.26-aaaa11112222', version: '0.4.26', buildId: 'aaaa11112222' },
      );

      // Baseline check keeps the relay on build A (does not treat it as stale against HQ's B).
      const baselineDuringPin = relayBaseline(ports, home, stateDir, installRoot);
      strictEqual(baselineDuringPin.resident, true, `expected resident during pin, got: ${baselineDuringPin.detail}`);

      // One turn answers from build A.
      ctx.recorder.step('turn-answers-from-A');
      const answerA = await runOneTurnThroughActiveRelay();
      strictEqual(answerA, 'answer-from-build-A');
      ctx.recorder.event('turn-answered-A', { answer: answerA });

      // 4. Next normal install (build C) moves the relay to the new build and clears the pin.
      ctx.recorder.step('next-normal-install-C');
      switchHqCurrent(installRoot, buildC, buildB);
      const installC = await installRelayAgent({ stateDir, home, installRoot, execPath: '/b/bun' }, ports);
      strictEqual(installC.ok, true, `install C failed: ${installC.detail}`);
      strictEqual(running?.build.commit, 'cccc55556666', 'relay should move to build C on next normal install');
      strictEqual(readPinnedBuild(stateDir).kind, 'none', 'pin must be cleared after next normal install');
      const baselineAfterC = relayBaseline(ports, home, stateDir, installRoot);
      strictEqual(baselineAfterC.resident, true, `expected resident on C, got: ${baselineAfterC.detail}`);
      const answerC = await runOneTurnThroughActiveRelay();
      strictEqual(answerC, 'answer-from-build-C');

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 3 });
      return { ok: true };
    },
  },
];
