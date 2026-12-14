// BROWSER-WORKER-ASIDE-EGO — Aside research worker and ego-lite screen-validation worker adapters on 1 machine with session separation and friction ledger
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  buildBrowserDrivers,
  createBrowserLedger,
  createRoutedBrowserRunner,
  parseBrowserWorkerPolicy,
  runBrowserTask,
  summarizeFriction,
  type BrowserRunRecord,
  type FrictionRow,
} from '../../../nexus/worker-registry/browser-providers.js';
import { type ExecFn } from '../../../nexus/worker-registry/browser-drivers.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

const CLI_ENTRY = resolve(import.meta.dir, '../../../../bin/elanous.mjs');
const ASIDE_SHOT_BYTES = 'FAKE-PNG-ASIDE-RESEARCH-001';
const EGO_SHOT_BYTES = 'FAKE-PNG-EGO-SCREEN-00001';

type CheckResult = {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: Record<string, unknown>;
  readonly reason: string;
};

function createFakeDevices(universeRoot: string): {
  readonly binDir: string;
  readonly asideCallsPath: string;
  readonly egoCallsPath: string;
} {
  const binDir = join(universeRoot, 'bin');
  const asideCallsPath = join(universeRoot, 'fake-aside-calls.jsonl');
  const egoCallsPath = join(universeRoot, 'fake-ego-calls.jsonl');
  mkdirSync(binDir, { recursive: true });

  const asideScript = [
    `#!${process.execPath}`,
    "const { appendFileSync } = require('node:fs');",
    'const args = process.argv.slice(2);',
    "if (args[0] === '--version') { console.log('aside 1.0.0-sim'); process.exit(0); }",
    "if (process.env.FAKE_ASIDE_MODE === 'missing-profile') {",
    `  console.error("error: unknown option '--profile'");`,
    '  process.exit(1);',
    '}',
    "if (args[0] === 'repl') {",
    // Runs the script the real adapter generated (asideVisitScript) against a mocked Aside tab boundary: openTab ·
    // tab.title/evaluate/screenshot/url · closeTab. The result line and the screenshot bytes come from that script.
    '  const script = args[args.length - 1] || "";',
    '  const tabs = [];',
    '  let opened = null;',
    '  const openTab = async (url) => {',
    '    const tab = { id: "t" + (tabs.length + 1), closed: false, address: url,',
    "      async title() { return 'Aside Research Page'; },",
    "      async evaluate(fn) { const prev = globalThis.document; globalThis.document = { body: { innerText: 'Aside research summary with sources.' } }; try { return fn(); } finally { globalThis.document = prev; } },",
    `      async screenshot() { return new Uint8Array(Buffer.from(${JSON.stringify(ASIDE_SHOT_BYTES)})); },`,
    '      url() { return this.address; } };',
    '    tabs.push(tab); opened = tab; return tab;',
    '  };',
    '  const closeTab = async (tab) => { tab.closed = true; };',
    '  const AsyncFunction = (async () => {}).constructor;',
    '  new AsyncFunction("openTab", "closeTab", script)(openTab, closeTab).then(() => 0, () => 1).then((code) => {',
    '    if (process.env.FAKE_ASIDE_LOG) {',
    '      appendFileSync(process.env.FAKE_ASIDE_LOG, JSON.stringify({ argv: args.slice(0, -1), url: opened && opened.address, tabs: tabs.length, closed: tabs.every((t) => t.closed) }) + "\\n");',
    '    }',
    '    process.exit(code);',
    '  });',
    '} else {',
    '  console.error("unsupported aside args");',
    '  process.exit(2);',
    '}',
    '',
  ].join('\n');

  // The ego lite fake runs the script the real adapter generated (egoVisitScript) against a mocked browser boundary:
  // the browser already holds the person's own tabs; taskSpace() opens an agent-owned space beside them. The space's tabs,
  // the person's tabs before/after and the script's own result line are logged, so session separation is observed, not asserted.
  const egoScript = [
    `#!${process.execPath}`,
    "const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');",
    "const { dirname } = require('node:path');",
    'const args = process.argv.slice(2);',
    "if (args[0] === 'nodejs' && args[1] === '-e') {",
    '  const script = args[2] || "";',
    '  if (script.trim() === \'console.log("ok")\') { console.log("ok"); process.exit(0); }',
    "  const humanTabs = [{ id: 'h1', url: 'https://mail.example.test/inbox', openedBy: 'human' }, { id: 'h2', url: 'https://bank.example.test/', openedBy: 'human' }];",
    '  const humanBefore = JSON.stringify(humanTabs);',
    '  const spaces = [];',
    '  let lastIn = null;',
    '  const taskSpace = async (name) => {',
    "    const space = { spaceId: 'space-sim-' + (spaces.length + 1), ownership: 'agent-task-space', name, tabs: [], finished: false };",
    '    spaces.push(space);',
    '    return {',
    '      spaceId: space.spaceId, ownership: space.ownership,',
    '      page(id) {',
    "        const tab = { id, url: 'about:blank', openedBy: 'agent' };",
    '        space.tabs.push(tab);',
    '        return {',
    '          async goto(url) { tab.url = url; },',
    "          async title() { return 'Ego Screen Validation'; },",
    "          async evaluate(fn, max) { const prev = globalThis.document; globalThis.document = { body: { innerText: 'Ego-lite TaskSpace screen validation ok.' } }; try { return fn(max); } finally { globalThis.document = prev; } },",
    '          async screenshot({ path }) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, Buffer.from(' + JSON.stringify(EGO_SHOT_BYTES) + ')); return path; },',
    '          async url() { return tab.url; },',
    '        };',
    '      },',
    '      async tabs() { return space.tabs.map((t) => ({ ...t })); },',
    '      async finish() { space.finished = true; },',
    '    };',
    '  };',
    '  const lines = [];',
    '  const realLog = console.log;',
    '  console.log = (...a) => { lines.push(a.join(" ")); realLog(...a); };',
    '  const m = /const IN = (\\{[^\\n]+\\});/.exec(script);',
    '  lastIn = m ? JSON.parse(m[1]) : null;',
    '  const AsyncFunction = (async () => {}).constructor;',
    '  new AsyncFunction("taskSpace", script)(taskSpace).then(() => 0, () => 1).then((code) => {',
    '    if (process.env.FAKE_EGO_LOG) {',
    '      appendFileSync(process.env.FAKE_EGO_LOG, JSON.stringify({ url: lastIn && lastIn.url, name: lastIn && lastIn.name, shot: lastIn && lastIn.shot,',
    '        spaces: spaces.map((s) => ({ spaceId: s.spaceId, ownership: s.ownership, finished: s.finished, tabs: s.tabs })),',
    '        humanTabsUntouched: JSON.stringify(humanTabs) === humanBefore, humanTabIds: humanTabs.map((t) => t.id), resultLines: lines.length }) + "\\n");',
    '    }',
    '    process.exit(code);',
    '  });',
    '} else {',
    '  console.error("unsupported ego-browser args");',
    '  process.exit(2);',
    '}',
    '',
  ].join('\n');

  const asideBin = join(binDir, 'aside');
  const egoBin = join(binDir, 'ego-browser');
  writeFileSync(asideBin, asideScript);
  writeFileSync(egoBin, egoScript);
  chmodSync(asideBin, 0o755);
  chmodSync(egoBin, 0o755);
  return { binDir, asideCallsPath, egoCallsPath };
}

function runCli(
  universeRoot: string,
  configDir: string,
  env: NodeJS.ProcessEnv,
  args: readonly string[],
): { readonly status: number | null; readonly stdout: string; readonly stderr: string; readonly command: string } {
  const fullArgs = [CLI_ENTRY, '--config-dir', configDir, ...args];
  const res = spawnSync(process.execPath, fullArgs, {
    cwd: universeRoot,
    env,
    encoding: 'utf8',
    timeout: 20000,
  });
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    command: `elanous --config-dir ${configDir} ${args.join(' ')}`,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BROWSER-WORKER-ASIDE-EGO',
    title: 'Aside research worker and ego-lite screen-validation worker adapters on 1 machine with session separation and friction ledger',
    async run(ctx) {
      const root = ctx.universeRoot;
      const configDir = join(root, 'config');
      const stateDir = join(root, 'state');
      const homeDir = join(root, 'home');
      mkdirSync(configDir, { recursive: true });
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(homeDir, { recursive: true });

      const { binDir, asideCallsPath, egoCallsPath } = createFakeDevices(root);
      const baseEnv: NodeJS.ProcessEnv = {
        NODE_ENV: 'test',
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        HOME: homeDir,
        XDG_CONFIG_HOME: join(root, 'xdg'),
        ELANOUS_STATE_DIR: stateDir,
        ELANOUS_STATE_DIR_SOURCE: 'explicit',
        ELANOUS_TEST_RUNNER: '1',
        FAKE_ASIDE_LOG: asideCallsPath,
        FAKE_EGO_LOG: egoCallsPath,
      };

      const policy = parseBrowserWorkerPolicy();
      const ledgerDir = join(configDir, policy.ledgerDir);
      const ledger = createBrowserLedger(ledgerDir);
      const checks: CheckResult[] = [];

      // 1. Aside research worker scenario via real CLI
      ctx.recorder.step('aside-research-worker-cli');
      const asideGoal = 'Research December browser adapter citations';
      const asideUrl = 'https://research.example.test/december-plan';
      const asideCli = runCli(root, configDir, baseEnv, [
        'work', 'browser', 'run', asideUrl,
        '--provider', 'aside',
        '--profile', 'research-profile',
        '--account', 'researcher@example.test',
        '--goal', asideGoal,
        '--json',
      ]);

      // 2. ego-lite screen-validation worker scenario via real CLI
      ctx.recorder.step('ego-lite-validation-worker-cli');
      const egoGoal = 'Validate screen layout and zero foreign tabs';
      const egoUrl = 'https://app.example.test/screen-check';
      const egoCli = runCli(root, configDir, baseEnv, [
        'work', 'browser', 'run', egoUrl,
        '--provider', 'ego-lite',
        '--goal', egoGoal,
        '--json',
      ]);

      const cliRuns = ledger.readRuns();
      const asideRec = cliRuns.find((r) => r.provider === 'aside' && r.goal === asideGoal);
      const egoRec = cliRuns.find((r) => r.provider === 'ego-lite' && r.goal === egoGoal);
      const asideShotOk = Boolean(asideRec?.screenshotPath && existsSync(asideRec.screenshotPath) && readFileSync(asideRec.screenshotPath, 'utf8') === ASIDE_SHOT_BYTES);
      const egoShotOk = Boolean(egoRec?.screenshotPath && existsSync(egoRec.screenshotPath) && readFileSync(egoRec.screenshotPath, 'utf8') === EGO_SHOT_BYTES);
      const asideCallLines = existsSync(asideCallsPath) ? readFileSync(asideCallsPath, 'utf8').trim().split('\n').filter(Boolean) : [];
      const egoCallLines = existsSync(egoCallsPath) ? readFileSync(egoCallsPath, 'utf8').trim().split('\n').filter(Boolean) : [];

      checks.push({
        name: 'aside-research-worker-record',
        ok:
          asideCli.status === 0 &&
          Boolean(asideRec) &&
          asideRec!.ok === true &&
          asideRec!.requestedUrl === asideUrl &&
          asideRec!.url === asideUrl &&
          asideRec!.title === 'Aside Research Page' &&
          asideRec!.textHead === 'Aside research summary with sources.' &&
          asideRec!.textChars === 36 &&
          asideRec!.screenshotBytes === 27 &&
          asideShotOk &&
          !asideRec!.command.includes('\n') &&
          asideRec!.command.includes('work browser run') &&
          asideRec!.command.includes('--provider aside') &&
          asideCallLines.length === 1 &&
          asideCallLines[0]!.includes('--profile') &&
          asideCallLines[0]!.includes('research-profile') &&
          (JSON.parse(asideCallLines[0]!) as { url?: string; tabs?: number; closed?: boolean }).url === asideUrl &&
          (JSON.parse(asideCallLines[0]!) as { tabs?: number }).tabs === 1 &&
          (JSON.parse(asideCallLines[0]!) as { closed?: boolean }).closed === true,
        detail: { status: asideCli.status, ok: asideRec?.ok, shotBytes: asideRec?.screenshotBytes, shotOk: asideShotOk, calls: asideCallLines.length },
        reason: 'Aside research worker execution record did not capture request, result, screenshot, and single-line command',
      });

      checks.push({
        name: 'ego-lite-validation-worker-record',
        ok:
          egoCli.status === 0 &&
          Boolean(egoRec) &&
          egoRec!.ok === true &&
          egoRec!.requestedUrl === egoUrl &&
          egoRec!.url === egoUrl &&
          egoRec!.title === 'Ego Screen Validation' &&
          egoRec!.textHead === 'Ego-lite TaskSpace screen validation ok.' &&
          egoRec!.textChars === 40 &&
          egoRec!.screenshotBytes === 25 &&
          egoShotOk &&
          !egoRec!.command.includes('\n') &&
          egoRec!.command.includes('work browser run') &&
          egoRec!.command.includes('--provider ego-lite') &&
          egoCallLines.length === 1,
        detail: { status: egoCli.status, ok: egoRec?.ok, shotBytes: egoRec?.screenshotBytes, shotOk: egoShotOk, calls: egoCallLines.length },
        reason: 'ego-lite screen-validation worker execution record did not capture request, result, screenshot, and single-line command',
      });

      // 3. Session separation: human explicit profile vs machine agent-task-space, plus default-profile refusal
      ctx.recorder.step('session-separation-check');
      const faultStore = new WorkerRegistryStore(join(root, 'nexus-fault', 'workers.json'));
      const faultLedger = createBrowserLedger(join(root, 'fault-ledger'));
      const isolatedWhich = (cmd: string): string | null => {
        const candidate = join(binDir, cmd);
        return existsSync(candidate) ? candidate : null;
      };
      const isolatedExec = (extraEnv: Record<string, string> = {}): ExecFn =>
        (cmd, args, opts) => new Promise((resolveExec) => {
          let stdout = '';
          let stderr = '';
          let timedOut = false;
          let settled = false;
          const finish = (exitCode: number | null) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolveExec({ stdout, stderr, exitCode, timedOut });
          };
          const child = spawn(cmd, [...args], {
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}`, FAKE_ASIDE_LOG: asideCallsPath, FAKE_EGO_LOG: egoCallsPath, ...extraEnv },
          });
          const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, opts.timeoutMs);
          opts.signal?.addEventListener('abort', () => child.kill('SIGTERM'), { once: true });
          child.stdout?.on('data', (b: Buffer) => { stdout += b.toString('utf8'); });
          child.stderr?.on('data', (b: Buffer) => { stderr += b.toString('utf8'); });
          child.on('error', (err) => { stderr += err.message; finish(127); });
          child.on('close', (code) => finish(code));
        });

      const noProfileRec = await runBrowserTask({
        store: faultStore,
        ledger: faultLedger,
        policy,
        drivers: buildBrowserDrivers(policy, { env: { NODE_ENV: 'test' }, which: isolatedWhich, exec: isolatedExec() }),
        url: asideUrl,
        goal: 'Refuse default human profile',
        provider: 'aside',
        command: 'elanous work browser run https://research.example.test/december-plan --provider aside',
      });

      const egoObserved = readFileSync(egoCallsPath, 'utf8').split('\n').filter(Boolean)
        .map((l) => JSON.parse(l) as { url?: string; spaces?: Array<{ ownership: string; finished: boolean; tabs: Array<{ id: string; openedBy: string }> }>; humanTabsUntouched?: boolean; humanTabIds?: string[] })
        .find((l) => l.url === egoUrl && Array.isArray(l.spaces));
      const egoSpace = egoObserved?.spaces?.[0];
      const observedSeparation = Boolean(egoObserved) && egoObserved!.spaces!.length === 1 && egoSpace!.ownership === 'agent-task-space' &&
        egoSpace!.finished === true && egoSpace!.tabs.length > 0 && egoSpace!.tabs.every((t) => t.openedBy === 'agent') &&
        !egoSpace!.tabs.some((t) => egoObserved!.humanTabIds!.includes(t.id)) && egoObserved!.humanTabsUntouched === true;
      ctx.recorder.event('session-separation', { egoSpace, humanTabsUntouched: egoObserved?.humanTabsUntouched, humanTabs: egoObserved?.humanTabIds?.length });
      checks.push({
        name: 'session-separation-observed',
        ok:
          observedSeparation &&
          asideRec?.session?.provider === 'aside' &&
          asideRec.session.isolation === 'human' &&
          asideRec.session.profile === 'research-profile' &&
          asideRec.session.ownership === 'agent-tab' &&
          egoRec?.session?.provider === 'ego-lite' &&
          egoRec.session.isolation === 'machine' &&
          egoRec.session.profile === null &&
          egoRec.session.ownership === 'agent-task-space' &&
          egoRec.session.foreignTabs === 0 &&
          noProfileRec.ok === false &&
          noProfileRec.card?.reason === 'requested-unavailable' &&
          noProfileRec.friction.some((f) => f.kind === 'refused' && f.code === 'refused' && f.recovered === false),
        detail: { asideSession: asideRec?.session, egoSession: egoRec?.session, egoSpace, noProfileCard: noProfileRec.card?.reason },
        reason: 'session separation between human-login browser and machine browser (or default-profile refusal) failed',
      });

      // 4. Failure, delay, record-write failure, and missing-capability matrix
      ctx.recorder.step('injected-failures-delays-missing-features');
      const driversWithAsideProfile = buildBrowserDrivers(policy, {
        env: { NODE_ENV: 'test' },
        profile: 'research-profile',
        which: isolatedWhich,
        exec: isolatedExec(),
      });

      // 4a. Test-environment failure: local-unavailable
      const envFailRec = await runBrowserTask({
        store: faultStore,
        ledger: faultLedger,
        policy,
        drivers: driversWithAsideProfile,
        url: egoUrl,
        goal: 'Injected test-env unavailability',
        injection: { localUnavailable: true },
        command: 'elanous work browser run https://app.example.test/screen-check --inject local-unavailable',
      });

      // 4b. Result read failure (recovered by fallback from ego-lite -> aside)
      const readRecoverPolicy = { ...policy, localOrder: ['ego-lite', 'aside'] as const };
      const readRecoverRec = await runBrowserTask({
        store: faultStore,
        ledger: faultLedger,
        policy: readRecoverPolicy,
        drivers: driversWithAsideProfile,
        url: egoUrl,
        goal: 'Injected read failure with fallback recovery',
        injection: { failRead: 'first' },
        command: 'elanous work browser run https://app.example.test/screen-check --inject fail-read',
      });

      // 4c. Screenshot read failure (permanent)
      const shotFailRec = await runBrowserTask({
        store: faultStore,
        ledger: faultLedger,
        policy,
        drivers: driversWithAsideProfile,
        url: egoUrl,
        goal: 'Injected permanent screenshot failure',
        provider: 'ego-lite',
        injection: { failScreenshot: 'every' },
        command: 'elanous work browser run https://app.example.test/screen-check --provider ego-lite --inject fail-screenshot!',
      });

      // 4d. Record-write failure (retried & recovered) and permanent write failure
      const recordRetryRec = await runBrowserTask({
        store: faultStore,
        ledger: faultLedger,
        policy,
        drivers: driversWithAsideProfile,
        url: egoUrl,
        goal: 'Injected record write failure',
        provider: 'ego-lite',
        injection: { failRecord: true },
        command: 'elanous work browser run https://app.example.test/screen-check --provider ego-lite --inject fail-record',
      });

      const recordedFrictionForBroken: FrictionRow[] = [];
      const brokenLedger = {
        ...faultLedger,
        appendRun(_rec: BrowserRunRecord) {
          throw new Error('disk full on runs.jsonl');
        },
        appendFriction(row: FrictionRow) {
          recordedFrictionForBroken.push(row);
          faultLedger.appendFriction(row);
        },
      };
      await runBrowserTask({
        store: faultStore,
        ledger: brokenLedger,
        policy,
        drivers: driversWithAsideProfile,
        url: egoUrl,
        goal: 'Permanent record write failure',
        provider: 'ego-lite',
        command: 'elanous work browser run https://app.example.test/screen-check --provider ego-lite',
      });

      // 4e. Response delay: slow (recovered) and timeout (unrecovered)
      const slowRec = await runBrowserTask({
        store: faultStore,
        ledger: faultLedger,
        policy: { ...policy, slowMs: 10, visitMs: 5000 },
        drivers: driversWithAsideProfile,
        url: egoUrl,
        goal: 'Injected slow response delay',
        provider: 'ego-lite',
        injection: { delayMs: 25 },
        command: 'elanous work browser run https://app.example.test/screen-check --provider ego-lite --inject delay=25',
      });

      const timeoutRec = await runBrowserTask({
        store: faultStore,
        ledger: faultLedger,
        policy: { ...policy, slowMs: 5, visitMs: 15 },
        drivers: driversWithAsideProfile,
        url: egoUrl,
        goal: 'Injected response timeout delay',
        provider: 'ego-lite',
        injection: { delayMs: 30 },
        command: 'elanous work browser run https://app.example.test/screen-check --provider ego-lite --inject delay=30',
      });

      // 4f. Missing capabilities: Aside CLI lacking --profile + runner send/steer unsupported
      const missingProfileDrivers = buildBrowserDrivers(policy, {
        env: { NODE_ENV: 'test' },
        profile: 'research-profile',
        which: isolatedWhich,
        exec: isolatedExec({ FAKE_ASIDE_MODE: 'missing-profile' }),
      });
      const missingCapRec = await runBrowserTask({
        store: faultStore,
        ledger: faultLedger,
        policy,
        drivers: missingProfileDrivers,
        url: asideUrl,
        goal: 'Detect missing profile flag capability',
        provider: 'aside',
        command: 'elanous work browser run https://research.example.test/december-plan --provider aside --profile research-profile',
      });
      const missingRunnerFriction: FrictionRow[] = [];
      const runnerForCap = createRoutedBrowserRunner({
        policy,
        drivers: driversWithAsideProfile,
        candidates: ['ego-lite'],
        overflow: null,
        ledger: faultLedger,
        runId: 'bw-missing-cap',
        screenshotPath: join(root, 'unused.png'),
        friction: missingRunnerFriction,
        now: () => new Date(),
      });
      await runnerForCap.send('w-cap', 'click button');
      await runnerForCap.steer('w-cap', 'focus panel');

      const faultRuns = faultLedger.readRuns();
      const faultFriction = faultLedger.readFriction();
      const storedRun = (runId: string) => faultRuns.find((r) => r.runId === runId);
      const storedHas = (runId: string, ok: boolean, match: (f: FrictionRow) => boolean) => {
        const run = storedRun(runId);
        return Boolean(run) && run!.ok === ok && run!.friction.some(match);
      };
      const summaryRows = summarizeFriction(faultFriction);

      checks.push({
        name: 'test-env-failure-recorded',
        ok:
          envFailRec.ok === false &&
          envFailRec.card?.reason === 'no-overflow-provider' &&
          envFailRec.injected.includes('local-unavailable') &&
          envFailRec.friction.some((f) => f.kind === 'unavailable' && f.recovered === false) &&
          faultFriction.some((f) => f.runId === envFailRec.runId && f.kind === 'unavailable' && f.recovered === false) &&
          storedHas(envFailRec.runId, false, (f) => f.kind === 'unavailable' && f.recovered === false),
        detail: { ok: envFailRec.ok, card: envFailRec.card?.reason, injected: envFailRec.injected },
        reason: 'injected test-environment failure (local-unavailable) was not recorded in both run record and friction ledger',
      });

      checks.push({
        name: 'read-and-screenshot-failures-recorded',
        ok:
          readRecoverRec.ok === true &&
          readRecoverRec.provider === 'ego-lite' &&
          readRecoverRec.friction.some((f) => f.kind === 'failed' && f.code === 'read-failed' && f.recovered === true) &&
          faultFriction.some((f) => f.runId === readRecoverRec.runId && f.code === 'read-failed' && f.recovered === true) &&
          shotFailRec.ok === false &&
          shotFailRec.card?.reason === 'task-failed' &&
          shotFailRec.friction.some((f) => f.kind === 'failed' && f.code === 'screenshot-failed' && f.recovered === false) &&
          faultFriction.some((f) => f.runId === shotFailRec.runId && f.code === 'screenshot-failed' && f.recovered === false) &&
          storedHas(readRecoverRec.runId, true, (f) => f.code === 'read-failed' && f.recovered === true) &&
          storedHas(shotFailRec.runId, false, (f) => f.code === 'screenshot-failed' && f.recovered === false),
        detail: {
          readRecoverOk: readRecoverRec.ok,
          readRecoverProvider: readRecoverRec.provider,
          shotFailOk: shotFailRec.ok,
          shotFailCard: shotFailRec.card?.reason,
        },
        reason: 'result/screenshot read failures and retrieval outcomes were not recorded in both execution records and friction ledger',
      });

      checks.push({
        name: 'record-write-failure-recorded',
        ok:
          recordRetryRec.ok === true &&
          recordRetryRec.friction.some((f) => f.kind === 'record-write-failed' && f.recovered === true) &&
          faultRuns.some((r) => r.runId === recordRetryRec.runId && r.friction.some((f) => f.kind === 'record-write-failed' && f.recovered === true)) &&
          faultFriction.some((f) => f.runId === recordRetryRec.runId && f.kind === 'record-write-failed' && f.recovered === true) &&
          recordedFrictionForBroken.some((f) => f.kind === 'record-write-failed' && f.recovered === false),
        detail: {
          retryOk: recordRetryRec.ok,
          retryFriction: recordRetryRec.friction.map((f) => `${f.kind}:${f.recovered}`),
          permBroken: recordedFrictionForBroken.map((f) => `${f.kind}:${f.recovered}`),
        },
        reason: 'record-write failure and recovery outcome were not recorded in both execution record and friction ledger',
      });

      checks.push({
        name: 'response-delay-recorded',
        ok:
          slowRec.ok === true &&
          slowRec.friction.some((f) => f.kind === 'slow' && f.recovered === true) &&
          faultFriction.some((f) => f.runId === slowRec.runId && f.kind === 'slow' && f.recovered === true) &&
          timeoutRec.ok === false &&
          timeoutRec.friction.some((f) => f.kind === 'timeout' && f.code === 'timeout' && f.recovered === false) &&
          faultFriction.some((f) => f.runId === timeoutRec.runId && f.kind === 'timeout' && f.code === 'timeout' && f.recovered === false) &&
          storedHas(slowRec.runId, true, (f) => f.kind === 'slow' && f.recovered === true) &&
          storedHas(timeoutRec.runId, false, (f) => f.kind === 'timeout' && f.code === 'timeout' && f.recovered === false),
        detail: {
          slowOk: slowRec.ok,
          slowKinds: slowRec.friction.map((f) => `${f.kind}:${f.recovered}`),
          timeoutOk: timeoutRec.ok,
          timeoutKinds: timeoutRec.friction.map((f) => `${f.kind}:${f.recovered}`),
        },
        reason: 'response delay (slow and timeout) and retrieval outcome were not recorded in both execution records and friction ledger',
      });

      checks.push({
        name: 'missing-capabilities-recorded',
        ok:
          missingCapRec.ok === false &&
          missingCapRec.friction.some((f) => f.kind === 'missing-feature' && f.code === 'missing-feature' && f.recovered === false) &&
          faultFriction.some((f) => f.runId === missingCapRec.runId && f.kind === 'missing-feature' && f.recovered === false) &&
          missingRunnerFriction.filter((f) => f.kind === 'missing-feature' && f.recovered === false).length === 2 &&
          faultFriction.filter((f) => f.kind === 'missing-feature').length >= 3,
        detail: {
          missingCapOk: missingCapRec.ok,
          missingRunnerCount: missingRunnerFriction.length,
          totalMissing: faultFriction.filter((f) => f.kind === 'missing-feature').length,
        },
        reason: 'missing capabilities were not logged to execution records and friction ledger',
      });

      // 5. December scope boundary: January app-distribution/market & February recurring-reporting stay separate
      const providerIds = Object.keys(policy.providers).sort();
      const summaryText = JSON.stringify(summaryRows);
      checks.push({
        name: 'december-scope-separated',
        ok:
          ['aside', 'ego-lite'].every((id) => providerIds.includes(id)) &&
          !providerIds.some((id) => /app-distribution|market|recurring-report/i.test(id)) &&
          !/app-distribution|market-access|recurring-report/i.test(summaryText),
        detail: { providerIds },
        reason: 'January app-distribution/market or February recurring-report leaked into December browser adapter proof',
      });

      for (const check of checks) ctx.recorder.event('browser-worker.check', check);
      ctx.recorder.event('simkit.metric', {
        checks: checks.length,
        passed: checks.filter((c) => c.ok).length,
        cliRuns: cliRuns.length,
        faultRuns: faultRuns.length,
        frictionRows: faultFriction.length,
      });

      const failed = checks.find((c) => !c.ok);
      return failed
        ? { ok: false, reason: failed.reason, diff: `${failed.reason}: ${JSON.stringify(failed.detail)}` }
        : { ok: true };
    },
  },
];
