import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAgentMission, resolveBackend, setAgentMissionTimingForTest, terminateMissionProcessTree } from '../../../agent-mission/driver.js';
import type { PtyHandle } from '../../../pty-shell/registry.js';
import type { SimWorldScenario } from '../types.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';

// Only filesystem access is mapped into the private cwd. The PTY must receive the original drive path.
async function exercise(name: 'codex' | 'claude' | 'agy', mode: 'installed' | 'missing' | 'stop' | 'darwin') {
  const workdir = 'C:\\Users\\tester\\한글 프로젝트';
  const cmd = 'C:\\Program Files\\npm\\' + name + '.cmd';
  const root = join(process.cwd(), 'project');
  const file = join(root, 'hello.txt');
  const controller = new AbortController();
  const receipts: boolean[] = [];
  const stops: string[] = [];
  let argv: string[] = [];
  let screen = 'Ready';
  let submitted = '';
  let observed = '';
  let now = 0;
  const restore = setAgentMissionTimingForTest({ now: () => now, sleep: async ms => { now += ms; } });
  mkdirSync(root);
  try {
    const result = await runAgentMission({
      workdir, mission: 'hello.txt 만들어', agent: resolveBackend(name), signal: controller.signal,
      memory: false, resources: 'off', enhance: false, commit: false, maxRounds: 1,
      evidence: { kind: 'doc', dirRel: '.', glob: /^hello\.txt$/ }, screensDir: join(process.cwd(), 'screens'),
    }, {
      codexModel: account => { assert.equal(account, 'team'); return 'fixture-model'; },
      filesystemRoot: path => { assert.equal(path, workdir); return root; },
      platform: mode === 'darwin' ? 'darwin' : 'win32',
      which: (tool: string) => mode !== 'missing' && tool === name + '.cmd' ? cmd : null,
      runClaudeStatus(tool, args) {
        assert.equal(tool, cmd);
        assert.deepEqual(args, ['auth', 'status', '--json']);
        return { status: 0, stdout: '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}' };
      },
      emitWorkerEvent(event) { if (event.kind === 'result') receipts.push(event.ok); },
      startPty(opts) {
        assert.equal(opts.workdir, workdir);
        if (name === 'codex') {
          assert.equal(opts.env?.CODEX_HOME, join(process.cwd(), 'codex-team'));
          assert.equal(opts.env?.ELANOUS_CODEX_ACCOUNT, 'team');
        }
        argv = [opts.cmd!, ...opts.args ?? []];
        let alive = true;
        return {
          id: opts.id, kind: opts.kind, pid: mode === 'stop' ? 43210 : undefined,
          isAlive: () => alive, canWrite: () => true, drainDelta: () => '',
          renderScreen: async () => screen, renderScreenPng: async () => null,
          write(text: string) {
            submitted += text;
            if (submitted !== 'hello.txt 만들어\r') return;
            if (mode === 'stop') { controller.abort(); return; }
            writeFileSync(file, 'hello');
            screen = 'hello.txt created\r\nMISSION-COMPLETE\r\n';
          },
          kill() { alive = false; stops.push('pty'); },
        } as unknown as PtyHandle;
      },
      terminateProcessTree: pid => terminateMissionProcessTree(pid, {
        platform: 'win32', taskkill: (root: number, force: boolean) => {
          stops.push('tree:' + root + ':' + force);
          return { ok: true };
        },
      }),
      controlStream: async messages => {
        observed = String(messages.at(-1)?.content);
        return observed.includes('MISSION-COMPLETE') ? '{"action":"verify"}' : '{"action":"wait"}';
      },
    });
    if (mode === 'missing') {
      assert.deepEqual(argv, []);
      assert.equal(result.ok, false);
      assert.match(result.detail, name === 'agy' ? /doctor --onboarding/ : /npm install -g/);
      assert.deepEqual(receipts, [false]);
    } else {
      assert.equal(argv[0], mode === 'darwin' ? 'codex' : cmd);
      if (name === 'codex') assert.deepEqual(argv.slice(1, 6), ['-m', 'fixture-model', '--yolo', '-c', 'check_for_update_on_startup=false']);
      if (mode === 'stop') {
        assert.equal(result.reason, 'aborted');
        assert.deepEqual(stops, ['tree:43210:true', 'pty']);
        assert.deepEqual(receipts, [false]);
      } else {
        assert.ok(observed.endsWith('hello.txt created\nMISSION-COMPLETE\n'), JSON.stringify(observed));
        assert.equal(readFileSync(file, 'utf8'), 'hello');
        assert.equal(result.worktree, workdir);
        assert.equal(result.evidencePath, file);
        assert.equal(result.ok, true);
        assert.deepEqual(receipts, [true]);
      }
    }
    return { name, mode, command: argv[0], receipts, stops, detail: result.detail };
  } finally {
    restore();
    rmSync(root, { recursive: true, force: true });
  }
}

const main = 'WIN-MISSION-NATIVE';
const edges = 'WIN-MISSION-NATIVE-EDGES';
if (import.meta.main && process.argv[2] === '--fixture') {
  const rows = [];
  for (const name of ['codex', 'claude', 'agy'] as const) {
    rows.push(await exercise(name, process.argv[3] === main ? 'installed' : 'missing'));
  }
  if (process.argv[3] === edges) rows.push(await exercise('codex', 'stop'), await exercise('codex', 'darwin'));
  console.log(JSON.stringify(rows));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [main, edges].map(id => ({
  id, title: id === main ? 'Windows PTY mission evidence and receipt' : 'Missing CLI, tree cancellation and Darwin argv',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'win-mission-'));
    try {
      const login = join(root, 'codex-team');
      mkdirSync(login);
      writeFileSync(join(login, 'auth.json'), '{}');
      writeFileSync(join(root, 'pack.yaml'), llmAccountsViewYaml());
      const child = Bun.spawnSync({
        cmd: [process.execPath, import.meta.path, '--fixture', id], cwd: root,
        env: { ...process.env, HOME: root, USERPROFILE: root, CODEX_HOME: join(root, 'codex'),
          ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit',
          LLM_ACCOUNT_POLICY_PACK: join(root, 'pack.yaml'), LLM_ACCOUNT_POLICY_OVERLAY: join(root, 'overlay.yaml'),
          RESOURCE_FACTS_LEDGER: join(root, 'events.jsonl'), ELANOUS_CODEX_ACCOUNT: 'team', ELANOUS_CODEX_ACCOUNT_HOME: login },
      });
      assert.equal(child.exitCode, 0, child.stderr.toString());
      const rows = JSON.parse(child.stdout.toString().trim().split('\n').at(-1)!);
      ctx.recorder.event('mission.native', { rows });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}));
