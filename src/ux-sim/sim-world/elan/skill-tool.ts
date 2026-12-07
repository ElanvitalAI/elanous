import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import Ajv from 'ajv';
import { parse, stringify } from 'yaml';
import { debug } from '../../../debug/log.js';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { skillTools } from '../../../kit/skill-tool/declarations.js';
import { skillToolRunner } from '../../../kit/skill-tool/runner.js';
import { compilePluginYaml } from '../../../plugins/core/plugin-yaml.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { loadAssignPolicy, planAssignments } from '../../../worker/assign.js';
import type { SimWorldScenario } from '../types.js';

const token = 'synthetic-child-only-value';
const input = { company: 'Example Motors', domain: 'example.test', axis: 'news' };
const markers = ['---BEGIN_OMNI_CRAWL_JSON---', '---END_OMNI_CRAWL_JSON---'];
const write = (file: string, contents: string, mode?: number) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents, { mode });
};
const receipts = (folder: string): [string, string | number][] =>
  readFileSync(join(folder, 'tool-runs.jsonl'), 'utf8').trim().split('\n').map(line => {
    const { step, rc } = JSON.parse(line);
    return [step, rc];
  });

export const skillToolScenes = {
  async 'TOOL-SKILL-WRAP'(root: string) {
    const catalog = skillTools(root);
    const skill = join(root, 'crawl skill');
    const bin = join(root, 'bin');
    const probeTrace = join(skill, 'probe-started');
    const env = {
      ...process.env,
      PATH: [bin, process.env.PATH].join(':'),
      ELANOUS_SKILL_OMNI_CRAWL_DIR: skill,
      SYNTHETIC_PARENT_SECRET: token,
    };
    const entry = catalog.tools.get('omni-crawl')!.tool;
    assert.ok('steps' in entry);
    assert.equal(entry.steps[0]?.cmd[0], 'bun');
    const schema = resolve(import.meta.dir, '../../../../graphs/_schema/tool.v1.schema.yaml');
    const validateDeclaration = new Ajv({ strictRequired: false }).compile(parse(readFileSync(schema, 'utf8')));
    assert.equal(validateDeclaration(entry), true);
    for (const legacy of [
      { once: true }, { verify: true }, { on_fail: { retry_step: 'search', max: 1, repair: ['bun'] } },
    ]) {
      assert.equal(validateDeclaration({ ...entry, steps: [{ ...entry.steps[0], ...legacy }] }), false);
    }
    assert.equal(validateDeclaration({ ...entry, output: { kind: 'pdf', glob: '*.pdf' } }), false);
    write(join(skill, 'scripts/main.ts'), `
      if (process.env.TAVILY_KEY !== ${JSON.stringify(token)} ||
          process.env.FIRECRAWL_API_KEY !== ${JSON.stringify(token)} ||
          process.env.ELANOUS_KEEP_ENV_KEYS !== "1" ||
          process.env.SYNTHETIC_PARENT_SECRET) process.exit(19);
      console.error(process.env.TAVILY_KEY);
      if (!process.argv.includes('--json') || !process.argv.includes('--no-save')) process.exit(20);
      console.log(${JSON.stringify(markers[0])});
      console.log(JSON.stringify({ query: process.argv.at(-1), cwd: process.cwd() }));
      console.log(${JSON.stringify(markers[1])});
    `);
    write(join(bin, 'bun'), `#!/bin/sh
if [ "$1" = "--version" ]; then touch "${probeTrace}"; fi
exec "${process.execPath}" "$@"
`, 0o755);
    const out = join(root, 'out');
    const runner = skillToolRunner(catalog, { env, secret: async () => token });
    for (const bad of [
      { ...input, company: 'inquiry@example.test' },
      { ...input, company: '+82 (10) 1234-5678' },
      { ...input, contactName: 'Example Person' },
    ]) {
      await assert.rejects(runner.run(entry.id, bad, out), /privacy policy/);
    }
    await assert.rejects(runner.run(entry.id, { ...input, axis: 'unknown' }, out), /tool schema/);
    assert.equal(existsSync(probeTrace), false);
    assert.equal(existsSync(out), false);

    const missing = skillToolRunner(catalog, { env, secret: async () => undefined });
    await assert.rejects(missing.run(entry.id, input, out), /^Error: Missing tool secret FIRECRAWL_API_KEY$/);
    assert.equal(existsSync(out), false);

    const logs: string[] = [];
    const off = debug.registerSink({ name: 'tool-sim', emit: record => logs.push(JSON.stringify(record)) });
    try {
      const path = await runner.run(entry.id, input, out);
      assert.equal(path, join(out, 'research/news.json'));
      assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {
        query: 'Example Motors example.test latest news announcements',
        cwd: skill,
      });
    } finally { off(); }
    assert.deepEqual(receipts(out), [['search', 0]]);
    assert.ok(logs.some(line => line.includes('[elan-tool] tool=omni-crawl step=search rc=0')));
    const receipt = readFileSync(join(out, 'tool-runs.jsonl'), 'utf8');
    assert.deepEqual(JSON.parse(receipt).envKeys, ['ELANOUS_KEEP_ENV_KEYS']);
    assert.ok(!logs.join('').includes(token) && !receipt.includes(token));

    // Use a real local plugin install to exercise discovery. Its probe and slow step use the same fake skill directory.
    const source = join(root, 'research-brief');
    cpSync(resolve(import.meta.dir, '../../../../plugins/research-brief'), source, { recursive: true });
    const manifest = join(source, 'plugin.yaml');
    write(manifest, readFileSync(manifest, 'utf8').replace('capabilities: [proc:elanous]',
      'capabilities: [process:spawn]'));
    write(join(source, 'graphs/tools/sim-tool.tool.yaml'), stringify({
      apiVersion: 'elanous/tool@1', id: 'sim-tool', locate: [{ env: 'SIM_SKILL_DIR' }, { path: join(root, 'missing') }],
      probe: [{ id: 'main', file: 'scripts/main.ts' }],
      input: { schema: { type: 'object', properties: {}, additionalProperties: false } },
      steps: [
        { id: 'slow', cmd: [process.execPath, '-e',
          'await Bun.write("slow.pid", String(process.pid)); await Bun.sleep(10_000)'], timeout_s: 0.5 },
        { id: 'next', cmd: [process.execPath, '-e', 'process.exit(23)'] },
      ],
      output: { kind: 'json', to: '{{folder}}/result.json' },
    }));
    write(join(source, 'graphs/tools/unapproved.tool.yaml'), stringify({
      apiVersion: 'elanous/tool@1', id: 'unapproved', locate: [{ env: 'SIM_SKILL_DIR' }], probe: [],
      secrets: ['UNAPPROVED_SECRET'],
      input: { schema: { type: 'object', properties: {}, additionalProperties: false } },
      steps: [{ id: 'run', cmd: ['uname'] }],
      output: { kind: 'json', to: '{{folder}}/result.json' },
    }));
    assert.equal(catalog.tools.has('sim-tool'), false);
    write(join(source, 'plugin.json'), compilePluginYaml(source));
    await installPlugin(source, { root, yes: true });
    const installed = skillTools(root);
    const absent = skillToolRunner(installed, { env, secret: async () => token });
    assert.deepEqual((await absent.probe()).find(row => row.tool === 'sim-tool')?.why, 'locate');
    await assert.rejects(absent.run('sim-tool', {}, join(root, 'absent')), /unavailable \(locate\)/);
    assert.equal(existsSync(join(root, 'absent')), false);
    const slow = skillToolRunner(installed, { env: { ...env, SIM_SKILL_DIR: skill }, secret: async () => token });
    const rows = await slow.probe();
    assert.equal(rows.find(row => row.tool === 'sim-tool')?.ready, true);
    assert.equal(rows.find(row => row.tool === 'unapproved')?.why, 'approval:secret');
    await assert.rejects(slow.run('unapproved', {}, join(root, 'unapproved')), /approval:secret/);
    await assert.rejects(slow.run('sim-tool', {}, join(root, 'slow')), /slow failed \(rc=timeout\)/);
    assert.deepEqual(receipts(join(root, 'slow')), [['slow', 'timeout']]);
    const pid = Number(readFileSync(join(skill, 'slow.pid'), 'utf8'));
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    return { receipts: receipts(out), privacy: 'refused before probe', missing: 'locate', timeout: 'timeout', plugin: 'ready' };
  },
  async 'TOOL-SKILL-WRAP-PHONE-LIKE-COMPANY'(root: string) {
    const catalog = skillTools(root);
    const probeTrace = join(root, 'probe-started');
    const out = join(root, 'out');
    const entry = catalog.tools.get('omni-crawl')!.tool;
    assert.ok('probe' in entry);
    entry.probe = [{ id: 'trace', cmd: [process.execPath, '-e', `await Bun.write(${JSON.stringify(probeTrace)}, 'started')`] }];
    const runner = skillToolRunner(catalog, {
      env: { NODE_ENV: 'test', ELANOUS_SKILL_OMNI_CRAWL_DIR: root },
      secret: async () => { assert.fail('Refusal must precede secret lookup'); },
    });
    const reason = 'Input refused by privacy policy (company: phone-like number)';
    await assert.rejects(runner.run(entry.id, { ...input, company: 'Example 1234567 Industries' }, out),
      { message: reason });
    assert.equal(existsSync(probeTrace), false);
    assert.equal(existsSync(out), false);
    return { reason };
  },
  async 'TOOL-BOOKFORGE-WRAP'(root: string) {
    const bin = join(root, 'bin');
    const trace = join(root, 'renderer-calls.jsonl');
    const env = {
      PATH: [bin, process.env.PATH].join(':'),
      HOME: root,
      TMPDIR: root,
      NODE_ENV: 'test' as const,
    };

    // Replace only the spawned Python process. The CLI, graph loader, runner and provider are real.
    write(join(bin, 'python3'), `#!/bin/sh
exec "${process.execPath}" "${join(root, 'python-boundary.js')}" "$@"
`, 0o755);
    write(join(root, 'python-boundary.js'), `
      import assert from 'node:assert/strict';
      import { appendFileSync, existsSync } from 'node:fs';
      import { join } from 'node:path';
      const [switchArg, picker, renderer, command, json] = process.argv.slice(2);
      assert.equal(switchArg, '-c');
      assert.match(picker, /Python 3.10/);
      assert.ok(renderer.endsWith('/skills/bookforge/render_manuscript.py'));
      const root = ${JSON.stringify(root)};
      if (command === '--probe') {
        const ready = existsSync(join(root, 'ready'));
        console.log(JSON.stringify({ok: ready, why: ready ? null : 'Typst 0.14 or newer is required.'}));
        process.exit(ready ? 0 : 1);
      }
      assert.equal(command, '--input');
      const request = JSON.parse(json);
      appendFileSync(${JSON.stringify(trace)}, JSON.stringify(request) + String.fromCharCode(10));
      const bookDir = request.manuscript.endsWith('.md') ? join(request.outDir, 'book') : request.manuscript;
      const ok = request.title !== 'Fail QC';
      console.log(JSON.stringify({
        ok, pdf: ok ? join(bookDir, 'final', 'book.pdf') : null, pages: ok ? 3 : 0, qc_pass: ok,
        gate_report: join(bookDir, 'gate-report.json'), book_dir: bookDir,
        ...(!ok ? {why: 'Bookforge QC failed. Failing gates: G06, G12'} : {}),
      }));
      process.exit(ok ? 0 : 1);
    `);
    const cli = async (args: string[]) => {
      const child = spawnElanousBun(['--config-dir', root, 'elan', 'tool', ...args, '--json'],
        { stateDir: root, env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', timeout: 20_000 });
      child.stdin.end();
      const [code, stdout, stderr] = await Promise.all([
        child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
      ]);
      assert.ok(stdout.length, stderr);
      assert.equal(stdout.trim().split('\n').length, 1);
      return { code, result: JSON.parse(stdout) };
    };
    const probe = async () => {
      const { code, result } = await cli(['probe']);
      assert.equal(code, 0);
      return result.find((row: { tool: string }) => row.tool === 'bookforge');
    };
    assert.equal((await probe()).why, 'Typst 0.14 or newer is required.');
    write(join(root, 'ready'), '');
    assert.equal((await probe()).ready, true);

    const manuscript = join(root, 'manuscript.md');
    const folder = join(root, 'output');
    const bookDir = join(folder, 'book');
    const run = (input: Record<string, string>) =>
      cli(['run', 'bookforge', '--input', JSON.stringify(input), '--folder', folder]);
    const input = { manuscript, style: 'business', series: 'Proposal Library' };
    const declaration = skillTools(root).tools.get('bookforge')!;
    assert.equal(declaration.validate({ ...input, manuscript: String.raw`C:\books\proposal.md` }), true);
    assert.equal((await run({ ...input, book_dir: bookDir })).code, 1);
    assert.equal(existsSync(trace), false);

    const expected = {
      ok: true, pdf: join(bookDir, 'final/book.pdf'), pages: 3, qc_pass: true,
      gate_report: join(bookDir, 'gate-report.json'), book_dir: bookDir,
    };
    assert.deepEqual(await run(input), { code: 0, result: expected });
    const failing = { ...input, title: 'Fail QC' };
    assert.deepEqual(await run(failing), { code: 1, result: {
      ...expected, ok: false, pdf: null, pages: 0, qc_pass: false,
      why: 'Bookforge QC failed. Failing gates: G06, G12',
    } });
    const requests = readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(requests, [{ ...input, outDir: folder }, { ...failing, outDir: folder }]);
    return { capability: 'bookforge.pdf@1', rendererCalls: requests.length, pages: 3, failingGates: ['G06', 'G12'] };
  },
};

export async function runSkillToolScene(id: keyof typeof skillToolScenes) {
  // resolved temp root: the runner reports real paths (macOS /var → /private/var on gate hosts · 12-07 #43847 RED)
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'elan-skill-tool-')));
  try { return await skillToolScenes[id](dir); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = (Object.keys(skillToolScenes) as (keyof typeof skillToolScenes)[])
  .map<SimWorldScenario>(id => ({
    id,
    title: {
      'TOOL-SKILL-WRAP': 'Load and run a declared skill tool with privacy and receipts',
      'TOOL-SKILL-WRAP-PHONE-LIKE-COMPANY': 'Explain the refusal of a company name containing a phone-like number',
      'TOOL-BOOKFORGE-WRAP': 'Render a manuscript through the Bookforge plugin adapter',
    }[id],
    async run(ctx) {
      try {
        ctx.recorder.event('skill-tool.end', await runSkillToolScene(id));
        return { ok: true };
      } catch (error) {
        return { ok: false, diff: String(error) };
      }
    },
  })).concat({
    id: 'TOOL-SKILL-WRAP-E5',
    title: 'Assignment can require host readiness for a declared tool',
    async run(ctx) {
      const policy = loadAssignPolicy();
      if (!policy) throw new Error('Worker policy is unavailable');
      const cell = { id: 'tool-required', version: 'sim', requires: ['tool:bookforge'] };
      const { pairs } = planAssignments({
        policy, cells: [cell], rows: [], nowMs: 0, silenceMin: 1,
        workers: [{ id: 'worker', body: 'elan', seat: null, brain: null, host: null, area: null,
          state: 'idle', cell: null, heartbeatAt: null, stalled: false, parent: null }],
      });
      ctx.recorder.event('skill-tool.assignment', { assigned: pairs.length, requires: cell.requires });
      return pairs.length
        ? { ok: false, reason: 'Assignment has no tool readiness filter', diff: 'A worker without readiness evidence received the tool-required cell' }
        : { ok: true };
    },
  });
