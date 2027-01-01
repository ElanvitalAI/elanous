import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { selectLightCliRoute } from './light-entry-route.js';
import { shellQuote } from '../task-agent/shell-quote.js';
import { simCli } from '../ux-sim/in-process-cli.js';

/**
 * CLI-SPAWN-LIGHT — the HQ spawn mix (gcp1 12-05 15:4x sample) on the light lane: loop agent/body ticks fired by graph
 * code nodes, the fenced crontab wrapper (`hq fence`), the fed-state verbs and the dashboard's `usage` probes.
 * Literal routing table · byte-equal help between the light lane and the full tree · the usage/parent-host import diet.
 */
const repo = resolve(import.meta.dir, '../..');
const root = mkdtempSync(join(tmpdir(), 'cli-spawn-light-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
// The gate's isolation markers change the routes under test.
const { ELANOUS_CONFIG_DIR: _c, ELANOUS_FAST_ROUTER: _f, ELANOUS_TEST_FLAG_AUDIT: _a, ELANOUS_STATE_DIR: _s, ...baseEnv } = process.env;

describe('CLI-SPAWN-LIGHT · routing', () => {
  test('the HQ spawn mix takes the light lane', () => {
    expect(selectLightCliRoute(['loop', 'agent', 'dsp', 'tick', '--json'])).toBe('loop-agent');
    expect(selectLightCliRoute(['loop', 'agent', 'list', '--json'])).toBe('loop-agent');
    expect(selectLightCliRoute(['loop', 'body', 'watchers-check-agent', 'tick', '--json'])).toBe('loop-agent');
    expect(selectLightCliRoute(['--test', 'loop', 'activity', '--json'])).toBe('loop-activity');
    expect(selectLightCliRoute(['loop', 'activity', '--json', '--unknown'])).toBeUndefined();
    expect(selectLightCliRoute(['loop', 'activity', '--since', '1h', '--json'])).toBeUndefined();
    expect(selectLightCliRoute(['loop', 'trigger', 'tick', '--state-root', '/x'])).toBe('loop-trigger-tick');
    expect(selectLightCliRoute(['--config-dir', '/x', 'loop', 'trigger', 'tick'])).toBe('loop-trigger-tick');
    expect(selectLightCliRoute(['loop', 'trigger', 'tick', '--help-all'])).toBeUndefined();
    expect(selectLightCliRoute(['loop', 'trigger', 'run-launch', '99092aa1-0fc0-4906-a1a5-f9f0e85caea1', '--state-root', '/x'])).toBe('loop-trigger-launch');
    expect(selectLightCliRoute(['loop', 'trigger', 'run-launch'])).toBeUndefined(); // no run id → the full parser says so
    expect(selectLightCliRoute(['hq', 'fence', '--role', 'cron', '--', 'eln', 'loop', 'trigger', 'tick', '--state-root', '/x'])).toBe('hq-fence');
    expect(selectLightCliRoute(['fed', 'kpi', '--json'])).toBe('fed');
    expect(selectLightCliRoute(['fed', 'record', 'land', '--cell', 'X'])).toBe('fed');
    expect(selectLightCliRoute(['fed', 'show', 'OP'])).toBe('fed');
    expect(selectLightCliRoute(['fed', 'backfill', '--dry-run'])).toBe('fed');
    expect(selectLightCliRoute(['usage', 'runs', '--by', 'model', '--since', '1h', '--json'])).toBe('usage');
    expect(selectLightCliRoute(['usage', 'cache', '--since', '1h', '--json'])).toBe('usage');
    expect(selectLightCliRoute(['usage', '--json'])).toBe('usage');
    expect(selectLightCliRoute(['usage', 'route', 'ledger'])).toBe('usage');
  });

  test('everything else keeps the full tree', () => {
    // other loop / hq / fed verbs live in registrars the light lane does not mount
    expect(selectLightCliRoute(['loop', 'status', '--all'])).toBeUndefined();
    expect(selectLightCliRoute(['loop', 'guardian', 'pulse', '--json'])).toBeUndefined();
    expect(selectLightCliRoute(['hq', 'heartbeat'])).toBeUndefined();
    expect(selectLightCliRoute(['hq', 'fence-audit'])).toBeUndefined();
    expect(selectLightCliRoute(['fed', 'snapshot', '--json'])).toBeUndefined();
    expect(selectLightCliRoute(['fed', 'analyze'])).toBeUndefined();
    // a leading root flag keeps the full parser (argv[0] form only) · --help-all needs the whole tree
    expect(selectLightCliRoute(['--config-dir', '/x', 'hq', 'heartbeat'])).toBeUndefined();
    expect(selectLightCliRoute(['--test', 'loop', 'agent', 'dsp', 'tick'])).toBeUndefined();
    expect(selectLightCliRoute(['--test', 'usage', 'runs'])).toBeUndefined();
    expect(selectLightCliRoute(['usage', '--help-all'])).toBeUndefined();
    expect(selectLightCliRoute(['fed', 'kpi', '--help-all'])).toBeUndefined();
  });
});

describe('CLI-SPAWN-LIGHT · light lane = full tree', () => {
  // R-LIVE10: the real entry through the one test CLI door (spawn mode · no injected --test so the argv[0] route is exercised).
  async function entry(args: string[], fast: boolean, name: string) {
    const home = join(root, name);
    mkdirSync(join(home, 'state'), { recursive: true });
    const env = { ...baseEnv, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), NO_COLOR: '1', ...(fast ? {} : { ELANOUS_FAST_ROUTER: '0' }) };
    const r = await simCli(args, {
      mode: 'spawn', injectTestFlag: false, cwd: repo, timeoutMs: 60_000, stateRoot: join(home, 'state'), env,
      allowPaths: [['loop', 'agent'], ['loop', 'body'], ['hq', 'fence'], ['fed'], ['usage']],
    });
    return { status: r.exitCode, stdout: r.stdout, stderr: r.stderr };
  }
  const helps: string[][] = [
    ['hq', 'fence', '--help'],
    ['fed', 'kpi', '--help'],
    ['fed', 'record', '--help'],
    ['usage', '--help'],
    ['usage', 'runs', '--help'],
    ['loop', 'agent', '--help'],
    ['loop', 'body', '--help'],
  ];
  for (const args of helps) {
    test(`${args.join(' ')} — byte-equal help`, async () => {
      const name = args.join('-');
      const light = await entry(args, true, `light-${name}`);
      const full = await entry(args, false, `full-${name}`);
      expect(light.status).toBe(0);
      expect(full.status).toBe(0);
      expect(light.stdout).toBe(full.stdout);
      expect(light.stdout).toContain('Usage: elanous');
    }, 90_000);
  }

  // Behaviour, not just help: the same isolated state answers the same on both lanes (timestamps scrubbed).
  const scrub = (text: string) => text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, '<ts>').replace(/"at":\d{13}/g, '"at":<ms>');
  test('fed record → fed show · fed kpi · usage runs · loop agent list — same rc and stdout on both lanes', async () => {
    const record = ['fed', 'record', 'land', '--cell', 'CLI-SPAWN-PROBE', '--source', 'test'];
    const recLight = await entry(record, true, 'behaviour-light');
    const recFull = await entry(record, false, 'behaviour-full');
    expect([recLight.status, recLight.stdout, recLight.stderr]).toEqual([recFull.status, recFull.stdout, recFull.stderr]);
    const probes: string[][] = [
      ['fed', 'show', 'CLI-SPAWN-PROBE', '--json'],
      ['fed', 'kpi', '--json'],
      ['usage', 'runs', '--by', 'model', '--since', '1h', '--json'],
      ['loop', 'agent', 'list', '--json'],
    ];
    for (const args of probes) {
      const light = await entry(args, true, 'behaviour-light');
      const full = await entry(args, false, 'behaviour-full');
      expect({ args, rc: light.status }).toEqual({ args, rc: full.status });
      expect({ args, out: scrub(light.stdout) }).toEqual({ args, out: scrub(full.stdout) });
    }
  }, 180_000);

  // RUN-LAUNCH-PATH: the trigger run wrapper moved to the light lane and lost the PATH step of index.ts; every cron-started run then
  // read `aws` and `gcloud` as missing (12-22: the cloud census was blind from the 14:05 install on).
  test('the light entry widens a minimal cron PATH for its children', async () => {
    const child = Bun.spawn([process.execPath, '-e', `await import(${JSON.stringify(join(repo, 'src/light-cli.ts'))}); console.log(process.env.PATH)`],
      { cwd: root, env: { HOME: root, PATH: '/usr/bin:/bin', NODE_ENV: 'test', ELANOUS_TEST_BIN_PATH_CANDIDATES: '/opt/tools-probe/bin' }, stdout: 'pipe' });
    expect((await new Response(child.stdout).text()).trim()).toBe('/usr/bin:/bin:/opt/tools-probe/bin');
  }, 60_000);

  test('hq fence: an unknown role is the same user error on both lanes', async () => {
    const light = await entry(['hq', 'fence', '--role', 'nope', '--', 'true'], true, 'light-fence-role');
    const full = await entry(['hq', 'fence', '--role', 'nope', '--', 'true'], false, 'full-fence-role');
    expect(light.status).toBe(1);
    expect(full.status).toBe(1);
    expect(light.stderr).toContain('hq fence: unknown role nope');
    expect(full.stderr).toContain('hq fence: unknown role nope');
  }, 90_000);
});

describe('CLI-SPAWN-LIGHT · usage import diet', () => {
  test('shellQuote lives in a leaf module and keeps its contract', () => {
    expect(shellQuote('plain/path_1.ts')).toBe('plain/path_1.ts');
    expect(shellQuote('two words')).toBe("'two words'");
    expect(shellQuote("it's")).toBe("'it'\\''s'");
    expect(shellQuote('')).toBe("''");
  });

  test('usage-cli and parent-host do not import the task-hand graph', () => {
    for (const file of ['src/cli/usage-cli.ts', 'src/task-agent/parent-host.ts']) {
      const text = readFileSync(join(repo, file), 'utf8');
      expect({ file, taskHand: /from '\.{1,2}\/(task-agent\/)?task-hand\.js'/.test(text) }).toEqual({ file, taskHand: false });
    }
  });
});
