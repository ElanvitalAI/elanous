// RES-OPS-ZERO-LOGIC-RATCHET verification (proves the ratchet passes on repo and bites on injected logic).
import { afterEach, describe, expect, test, setDefaultTimeout } from 'bun:test';
// 출처: PREGATE-RED 44577·44564·44576 (12-09) — repo 전체 스캔 래칫이 부하 호스트에서 5.7~11s · bun 기본 5s 거짓 RED · 동작 무변경 · 상한만
setDefaultTimeout(60_000);
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkResOpsZeroLogicRatchet, countThinWrapperLogicLines } from './res-ops-zero-logic.js';

const REPO = resolve(import.meta.dir, '../..');
const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function copyMinimalRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'res-ops-ratchet-'));
  dirs.push(root);
  mkdirSync(join(root, 'graphs/policies'), { recursive: true });
  mkdirSync(join(root, 'scripts/res-ops'), { recursive: true });
  mkdirSync(join(root, 'src/kit/res-ops'), { recursive: true });
  cpSync(join(REPO, 'graphs/policies/res-ops-scripts-map.yaml'), join(root, 'graphs/policies/res-ops-scripts-map.yaml'));
  cpSync(join(REPO, 'scripts/res-ops'), join(root, 'scripts/res-ops'), { recursive: true });
  cpSync(join(REPO, 'src/kit/res-ops'), join(root, 'src/kit/res-ops'), { recursive: true });
  return root;
}

describe('RES-OPS-ZERO-LOGIC-RATCHET', () => {
  test('repository thin wrappers have 0 logic lines and all 4 script families map to kit modules', () => {
    expect(checkResOpsZeroLogicRatchet(REPO)).toEqual([]);
  });

  test('bites when a thin wrapper adds even 1 logic line', () => {
    const root = copyMinimalRepo();
    const wrapper = join(root, 'scripts/res-ops/vm-auto.ts');
    writeFileSync(
      wrapper,
      [
        '#!/usr/bin/env bun',
        "import { runResOpsCli } from '../../src/kit/res-ops/cli.js';",
        "if (process.argv.includes('--secret')) console.log('inline logic');",
        "process.exitCode = await runResOpsCli('vm-auto', process.argv.slice(2));",
      ].join('\n'),
      'utf8',
    );
    const violations = checkResOpsZeroLogicRatchet(root);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain('res-ops-wrapper:non-zero-logic:scripts/res-ops/vm-auto.ts:lines=1');
  });

  test('bites when an unregistered script appears under scripts/res-ops/', () => {
    const root = copyMinimalRepo();
    writeFileSync(join(root, 'scripts/res-ops/rogue-ops.sh'), '#!/usr/bin/env bash\necho rogue\n', 'utf8');
    const violations = checkResOpsZeroLogicRatchet(root);
    expect(violations).toEqual(['res-ops-wrapper:unregistered:scripts/res-ops/rogue-ops.sh']);
  });

  test('countThinWrapperLogicLines identifies clean vs non-zero logic accurately', () => {
    const clean = countThinWrapperLogicLines(
      "#!/usr/bin/env bun\n// comment\nimport { runResOpsCli } from '../../src/kit/res-ops/cli.js';\nprocess.exitCode = await runResOpsCli('host-maint', process.argv.slice(2));\n",
      'host-maint',
    );
    expect(clean.logicLines).toEqual([]);
    expect(clean.hasImport).toBe(true);
    expect(clean.hasDelegate).toBe(true);
  });
});
