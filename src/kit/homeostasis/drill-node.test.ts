// HOMEOSTASIS-DRILL-TEST-ROOT (12-06): the weekly drill names its own test universe — a bare `--test` refused under the trigger
// runner (cwd outside any git tree) and drill.json kept one empty line.
import { describe, expect, test } from 'bun:test';
import { drillArgv, drillLines, drillUniverseDir } from './nodes.js';

describe('homeostasis drill node', () => {
  test('passes an explicit isolated root, never a bare --test', () => {
    const u = drillUniverseDir('/state/homeostasis');
    expect(u).toBe('/state/homeostasis/drill-universe');
    const argv = drillArgv(u);
    expect(argv[0]).toBe('--test=/state/homeostasis/drill-universe');
    expect(argv).not.toContain('--test');
    expect(argv.slice(1)).toEqual(['sim', 'run', '--pack', 'homeostasis']);
  });

  test('an empty stdout keeps the stderr reason in drill.json', () => {
    expect(drillLines('', '[--test] 격리 루트를 정할 수 없습니다\n')).toEqual(['[--test] 격리 루트를 정할 수 없습니다']);
    expect(drillLines('PASS A\nOK homeostasis\n', 'noise')).toEqual(['PASS A', 'OK homeostasis']);
    expect(drillLines('', '')).toEqual([]);
  });
});
