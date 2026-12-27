import { describe, expect, test } from 'bun:test';
import { joinImports } from './import-join.js';
import { validSyntax } from '../../kit/smart-merge/syntax-check.js';

describe('import join', () => {
  test('joins repeated named imports and pass-on exports and preserves module evaluation', () => {
    const input = `import { autopsyCause } from './autopsy.js';
import { autopsyCause, another } from './autopsy.js';
export { autopsyCause, another };
export { autopsyCause };
import './side-effect.js';\n`;
    const result = joinImports('file.ts', input);
    expect(result.names).toEqual(['autopsyCause']);
    expect(validSyntax('file.ts', result.text)).toBe(true);
    expect(result.text).toContain("import './side-effect.js'");
    expect(result.text).toContain('another');
  });
  test('value wins over type, regardless of order', () => {
    for (const input of ["import type { A } from 'x';\nimport { A } from 'x';", "import { A } from 'x';\nimport type { A } from 'x';"]) {
      const result = joinImports('file.ts', input);
      expect(result.text).toContain('import { A }');
      expect(result.text).not.toContain('import type');
      expect(validSyntax('file.ts', result.text)).toBe(true);
    }
  });
  test('does not conflate different modules, aliases, or commented statements', () => {
    for (const input of ["import { A } from 'x';\nimport { A } from 'y';", "import { B as A } from 'x';\nimport { C as A } from 'x';", "import { /* important */ A } from 'x';\nimport { A } from 'x';"]) {
      expect(joinImports('file.ts', input).text).toBe(input);
    }
  });
  test('main re-export wins over local export only with type checking', () => {
    const main = "import { autopsyCause, unverifiedHosts, verifyStep } from './host-readiness-report.js';\nexport { autopsyCause, verifyStep } from './host-readiness-report.js';";
    const input = `${main}\nimport { autopsyCause, verifyStep } from './host-readiness-live.js';\nexport { autopsyCause, verifyStep };`;
    expect(joinImports('host-readiness.ts', input, main, false).text).toBe(input);
    const result = joinImports('host-readiness.ts', input, main, true);
    expect(validSyntax('host-readiness.ts', result.text)).toBe(true);
    expect(result.text).toContain("export { autopsyCause, verifyStep } from './host-readiness-report.js'");
    expect(result.collisions).toEqual(['autopsyCause', 'verifyStep']);
  });
  test('does not conflate distinct functions and imports', () => {
    const input = "import { salvageTree } from './new.js';\nfunction salvageTree() {}";
    expect(joinImports('file.ts', input).text).toBe(input);
  });
});
