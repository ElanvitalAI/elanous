// CLI-ARGV-CONTRACT ratchet — every literal `eln` argv in src (spawnElanous*) and graphs (command strings · argv arrays) is parsed by
// the REAL commander program; unknown subcommands / options may not grow over the frozen baseline. Runs on every land through the
// ratchet preflight (scripts/ratchets/*.test.ts). Expected values are literals (rule 11).
import { describe, expect, test, setDefaultTimeout } from 'bun:test';
// 출처: PREGATE-RED 44577·44564·44576 (12-09) — repo 전체 스캔 래칫이 부하 호스트에서 5.7~11s · bun 기본 5s 거짓 RED · 동작 무변경 · 상한만
setDefaultTimeout(60_000);
import { ensureSimRegistered, program } from '../../src/index.js';
import { DYN, extractTsSites, extractYamlSites, fresh, readBaseline, scanViolations, shellWords, violationKey, walkArgv } from './cli-argv-contract';

describe('cli-argv-contract scanner', () => {
  test('extracts spawnElanous* array literals · a dynamic token is a placeholder · a leading spread (root flags) is skipped', () => {
    const src = [
      "spawnElanous(['fed', 'snapshot', '--quiet'], { stdio: 'ignore' });",
      "spawnElanousSync([...(dir ? ['--config-dir', dir] : []), 'msg', 'wait-for', cond, '--notify', seat]);",
      "spawnElanous(['loop', ...rest]);",
      "spawn('eln', ['not', 'scanned']);",
    ].join('\n');
    expect(extractTsSites('src/x.ts', src).map(s => [s.line, s.argv.join(' '), s.partial])).toEqual([
      [1, 'fed snapshot --quiet', false],
      [2, `msg wait-for ${DYN} --notify ${DYN}`, false],
      [3, 'loop', true],
    ]);
  });
  test('extracts `eln …` command strings (up to the first shell operator) and argv arrays from YAML', () => {
    const y = "a:\n  run: 'eln rail ledger --json | jq .x'\n  b: { argv: [~/.local/share/elanous/bin/elanous, provider, codex, account, list] }\n  c: not a command\n";
    expect(extractYamlSites('graphs/x.yaml', y).map(s => [s.argv.join(' '), s.partial])).toEqual([
      ['rail ledger --json', true],
      ['provider codex account list', false],
    ]);
    expect(shellWords(`graph step llm --arg '한 줄로: 무엇' --x $HOME`).words).toEqual(['graph', 'step', 'llm', '--arg', '한 줄로: 무엇', '--x', DYN]);
    expect(shellWords('release checklist green-triage --version <v> --json')).toEqual({ words: ['release', 'checklist', 'green-triage', '--version', DYN, '--json'], partial: false });
    expect(shellWords('rail ledger 의 마지막 줄과 eln --version 을 대조')).toEqual({ words: ['rail', 'ledger'], partial: true });
    expect(extractYamlSites('graphs/y.yaml', 'why: eln OP 침묵 — 20분\n')).toEqual([]);
  });
  test('data lists and prose keys are not calls · a real bad call under a command key still turns RED', () => {
    const data = "reserved_namespaces: [elanous, core, system]\nprocesses: [eln, els, codex]\ncost: { source: 'eln hand tab ~350MB' }\n";
    expect(extractYamlSites('graphs/d.yaml', data)).toEqual([]);
    expect(extractYamlSites('graphs/probe.yaml', 'candidates: [~/.local/bin/elanous, /usr/local/bin/elanous]\n')).toEqual([]);
    expect(extractYamlSites('graphs/argv.yaml', 'argv: [~/.local/bin/elanous, no-such-verb]\n').map(s => s.argv)).toEqual([['no-such-verb']]);
    const bad = extractYamlSites('graphs/bad.yaml', "check: 'eln self review 42101 --remote h --json'\n");
    const keys = bad.flatMap(s => { const k = violationKey(s, walkArgv(program, s.argv)); return k ? [k] : []; });
    expect(fresh(keys, readBaseline().violations)).toEqual(['graphs/bad.yaml :: eln self review 42101 --remote «dyn» --json :: unknown option --remote'.replace('«dyn»', 'h')]);
    const good = extractYamlSites('graphs/ok.yaml', "check: 'eln self review 42101 --json'\n");
    expect(good.flatMap(s => violationKey(s, walkArgv(program, s.argv)) ?? [])).toEqual([]);
  });
  test('the real program: the 12-02 capsule argv is a violation · the fixed one is not · an unknown subcommand is named', () => {
    expect(walkArgv(program, ['self', 'review', '42101', '--remote', 'h', '--json']).unknownOptions).toEqual(['--remote']);
    expect(walkArgv(program, ['self', 'review', '42101', '--json'])).toEqual({ path: ['self', 'review'], unknownOptions: [], unknownCommand: null });
    expect(walkArgv(program, ['--config-dir', DYN, 'release', 'checklist', 'evidence', 'run', 'CELL', '--host', 'h']).path).toEqual(['release', 'checklist', 'evidence', 'run']);
    expect(walkArgv(program, ['release', 'checklist', 'no-such-verb']).unknownCommand).toBe('no-such-verb');
  });
});

describe('cli-argv-contract tree', () => {
  test('no new eln argv the CLI parser rejects (frozen baseline)', () => {
    ensureSimRegistered();
    expect(walkArgv(program, ['sim', 'run', 'land/SCENE', '--seeds', '1', '--json']).unknownOptions).toEqual([]);
    expect(walkArgv(program, ['sim', 'run', 'land/SCENE', '--not-an-option']).unknownOptions).toEqual(['--not-an-option']);
    const now = scanViolations(program);
    const base = readBaseline();
    expect(base.schema).toBe(1);
    expect(now.sites).toBeGreaterThan(0);
    expect(fresh(now.keys, base.violations)).toEqual([]);
  });
});
