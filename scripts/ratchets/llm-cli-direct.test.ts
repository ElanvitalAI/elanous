// LLM-CLI-DIRECT ratchet (GRAPH-SCRIPT-LOGIC-RATCHET) — scanner literals + the tree may not grow over the frozen baseline.
// Runs on every land through the ratchet preflight (scripts/ratchets/*.test.ts).
import { describe, expect, test, setDefaultTimeout } from 'bun:test';
// 출처: PREGATE-RED 44577·44564·44576 (12-09) — repo 전체 스캔 래칫이 부하 호스트에서 5.7~11s · bun 기본 5s 거짓 RED · 동작 무변경 · 상한만
setDefaultTimeout(60_000);
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BASELINE_PATH, countSource, growth, loadPolicy, parsePolicy, readBaseline, scanRepo, shrink, total } from './llm-cli-direct';

const P = {
  clis: { claude: ['-p', '--print'], codex: ['exec'], gemini: ['-p', '--prompt'], agy: ['-p', '--prompt', '--print'] },
  flagWindow: 4,
};

describe('llm-cli-direct scanner', () => {
  test('counts prompt-mode LLM CLI starts, one per line', () => {
    expect(countSource('out=$(claude -p "summarize $f")', P)).toBe(1);
    expect(countSource('claude --print --model opus "x" > out.txt', P)).toBe(1);
    expect(countSource('codex exec --full-auto "fix the test"', P)).toBe(1);
    expect(countSource('codex -p seat exec "do it"', P)).toBe(1);
    expect(countSource('/usr/local/bin/gemini --prompt "hi"', P)).toBe(1);
    expect(countSource("agy -p 'plan the cell'", P)).toBe(1);
    expect(countSource("const r = spawnSync('claude', ['-p', prompt]);", P)).toBe(1);
    expect(countSource('subprocess.run(["codex", "exec", task])', P)).toBe(1);
    expect(countSource('  - run: claude -p "review"\n  - run: codex exec "fix"', P)).toBe(2);
  });

  test('ignores comments, interactive / login / version calls and look-alike names', () => {
    expect(countSource('# claude -p "explain"', P)).toBe(0);
    expect(countSource('// codex exec "x"', P)).toBe(0);
    expect(countSource(' * gemini -p "x"', P)).toBe(0);
    expect(countSource('codex -p seat', P)).toBe(0);
    expect(countSource('claude --dangerously-skip-permissions', P)).toBe(0);
    expect(countSource('codex login --device-auth', P)).toBe(0);
    expect(countSource('claude --version', P)).toBe(0);
    expect(countSource('codex debug models', P)).toBe(0);
    expect(countSource('claudette -p "x"', P)).toBe(0);
    expect(countSource('ls ~/.codex/sessions | head -p', P)).toBe(0);
    expect(countSource('exec "$SS/OP/tools/codex-mirror-push.sh" "$host"', P)).toBe(0);
    expect(countSource('codex a b c d e exec', P)).toBe(0);
  });

  test('growth and shrink are per file', () => {
    expect(growth({ 'scripts/a.sh': 2, 'scripts/new.sh': 1 }, { 'scripts/a.sh': 2 })).toEqual(['scripts/new.sh 1 > 0']);
    expect(growth({ 'scripts/a.sh': 3 }, { 'scripts/a.sh': 2 })).toEqual(['scripts/a.sh 3 > 2']);
    expect(growth({ 'scripts/a.sh': 1 }, { 'scripts/a.sh': 2 })).toEqual([]);
    expect(shrink({ 'scripts/a.sh': 1, 'scripts/new.sh': 4 }, { 'scripts/a.sh': 2, 'scripts/gone.sh': 1 })).toEqual({ 'scripts/a.sh': 1 });
  });

  test('policy loader lists every missing key', () => {
    const { policy, errors } = parsePolicy('scopes: [scripts]\nclis: {}\nflag_window: 0\n');
    expect(policy).toBeNull();
    expect(errors).toEqual([
      'extensions: a non-empty string list is required',
      'skip_name_markers: a non-empty string list is required',
      'clis: a mapping of cli → prompt-mode args is required',
      'flag_window: a positive integer is required',
      'door: a sentence naming the door is required',
    ]);
  });

  test('scan walks the declared scopes only and skips tests', () => {
    const root = mkdtempSync(join(tmpdir(), 'llm-cli-direct-'));
    try {
      const put = (rel: string, text: string) => { mkdirSync(join(root, rel, '..'), { recursive: true }); writeFileSync(join(root, rel), text); };
      put('scripts/demo/run.sh', 'claude -p "a"\ncodex exec "b"\n');
      put('graphs/loop-agents/x/workflow.yaml', 'run: gemini -p "c"\n');
      put('scripts/demo/run.test.ts', "spawnSync('claude', ['-p', 'x'])\n");
      put('src/ok.ts', "spawnSync('claude', ['-p', 'x'])\n");
      put('scripts/notes.md', 'claude -p "doc"\n');
      const policy = { ...loadPolicy(), scopes: ['scripts', 'graphs/loop-agents'] };
      expect(scanRepo(root, policy)).toEqual({ 'graphs/loop-agents/x/workflow.yaml': 1, 'scripts/demo/run.sh': 2 });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('llm-cli-direct tree', () => {
  test('no file starts a prompt-mode LLM CLI more often than the frozen baseline', () => {
    const now = scanRepo();
    const base = readBaseline(BASELINE_PATH);
    expect(base.schema).toBe(1);
    expect(growth(now, base.counts)).toEqual([]);
    expect(total(now)).toBeLessThanOrEqual(total(base.counts));
  });
});
