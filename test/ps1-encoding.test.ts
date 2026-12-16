import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { tmpdir } from 'node:os';
import { applyDoctorFixes } from '../src/cli/doctor-fix.js';
import { writeAdminScript } from '../src/cli/doctor-onboarding.js';
import { isPs1EncodingSafe, writePs1File } from '../src/platform/win-ps1-write.js';

const root = join(import.meta.dir, '..');
function gitFiles(...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
}

test('tracked non-ASCII PowerShell scripts carry a UTF-8 BOM', () => {
  const files = gitFiles('ls-files', '-z', '*.ps1');
  expect(files).toContain('scripts/windows-setup-pwsh.test.ps1');
  expect(files.filter(file => {
    const bytes = readFileSync(join(root, file));
    return !isPs1EncodingSafe(bytes);
  })).toEqual([]);
});

// Paths may travel through aliases. Review every raw call in a file mentioning .ps1.
function unguardedLines(source: string, file = 'input.ts'): number[] {
  if (!/\.ps1/i.test(source) || !/\b(?:writeFileSync|appendFileSync|writeFile|Bun)\b/.test(source)) return [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const lineAt = (pos: number) => tree.getLineAndCharacterOfPosition(pos).line + 1;
  const allowed = new Set<number>();
  const writes: number[] = [];

  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text
        : ts.isIdentifier(callee) ? callee.text : '';
      if (['writeFileSync', 'appendFileSync', 'writeFile'].includes(name)
        || (name === 'write' && ts.isPropertyAccessExpression(callee) && callee.expression.getText(tree) === 'Bun')) {
        writes.push(lineAt(callee.getStart(tree)));
      }
    }
    // Inspect token trivia so a string containing the annotation cannot authorize a write.
    if (ts.isToken(node)) {
      const leading = ts.getLeadingCommentRanges(source, node.pos) ?? [];
      const trailing = ts.getTrailingCommentRanges(source, node.pos) ?? [];
      for (const range of [...leading, ...trailing]) {
        if (/^\/\/ ps1-encoding: not-ps1\s+\S/.test(source.slice(range.pos, range.end))) {
          allowed.add(lineAt(range.pos));
        }
      }
    } else {
      node.getChildren(tree).forEach(visit);
    }
  }
  visit(tree);
  return writes.filter(line => !allowed.has(line) && !allowed.has(line - 1));
}

function unguardedPs1Write(source: string): boolean {
  return unguardedLines(source).length > 0;
}

for (const [name, source] of [
  ['alias', "const script = 'run.ps1'; const alias = script; writeFileSync(alias, data)"],
  ['split extension', "const ext = '.ps1'; appendFileSync(base + ext, data)"],
  ['template', 'Bun.write(`${dir}/run.ps1`, data)'],
] as const) {
  test(`reject unguarded .ps1 writes via ${name}`, () => {
    expect(unguardedPs1Write(source)).toBe(true);
  });
}

test('reject an alias write even alongside a writePs1File import', () => {
  expect(unguardedPs1Write(`
    import { writePs1File } from '../platform/win-ps1-write.js';
    const ext = '.ps1';
    const alias = base + ext;
    writeFileSync(alias, data);
  `)).toBe(true);
});

test('allow documented raw writes alongside a script', () => {
  expect(unguardedPs1Write(`
    writePs1File('run.ps1', data);
    // ps1-encoding: not-ps1 preserve original backup bytes
    writeFileSync(backup, bytes);
    writeFile(log, data); // ps1-encoding: not-ps1 diagnostic log
  `)).toBe(false);
});

test('runtime .ps1 writes go through writePs1File', () => {
  expect(unguardedPs1Write("fs.promises.writeFile('a.ps1', data)")).toBe(true);
  const files = gitFiles('grep', '-ilz', '-F', '.ps1', '--', 'src', 'apps', 'scripts');
  const unexpected = files.filter(file => /\.[cm]?[jt]sx?$/.test(file) && !file.includes('.test.'))
    .flatMap(file => unguardedLines(readFileSync(join(root, file), 'utf8'), file).map(line => `${file}:${line}`));
  expect(unexpected).toEqual([]);
});

test('elevated script preserves Korean paths, CRLF and one BOM', () => {
  const dir = mkdtempSync(join(tmpdir(), '홍길동-'));
  try {
    const file = join(dir, 'elevated.ps1');
    writeAdminScript(file, ['echo 한글'], "C:\\Users\\홍길동\\Temp\\result.txt");
    const bytes = readFileSync(file);
    expect(bytes.subarray(0, 3).toString('hex')).toBe('efbbbf');
    expect(bytes.includes(Buffer.from("Set-Content -LiteralPath 'C:\\Users\\홍길동\\Temp\\result.txt'"))).toBe(true);
    expect(bytes.toString()).toContain('\r\ncmd /d /s /c "echo 한글"');
    expect(isPs1EncodingSafe(bytes.subarray(3))).toBe(false);
    writePs1File(file, bytes.toString());
    expect(readFileSync(file)).toEqual(bytes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('doctor creates a BOM profile and preserves existing profile and backup bytes', () => {
  const wide = Buffer.from('\uFEFF# 한글\r\n', 'utf16le');
  for (const original of [undefined, Buffer.from([0x23, 0xb0, 0xa1]), Buffer.from('\uFEFF# 한글'), wide, Buffer.from(wide).swap16()]) {
    const dir = mkdtempSync(join(tmpdir(), 'profile-'));
    try {
      const file = join(dir, 'profile.ps1');
      if (original) writeFileSync(file, original);
      const deps = {
        env: { ...process.env, ELANOUS_POWERSHELL_PROFILE: file },
        home: dir, cacheDir: dir, keyNames: [],
        readiness: { platform: 'win32' as const, installPrefix: 'C:\\홍길동', pathEntries: [] },
      };
      const run = () => applyDoctorFixes(deps, true, new Set(['install-path'])).items.find(i => i.id === 'install-path');
      const first = run();
      expect(first?.result, first?.reason ?? 'missing install-path').toBe('fixed');
      const saved = readFileSync(file);
      expect(readFileSync(file + '.elanous-doctor.bak')).toEqual(original ?? Buffer.alloc(0));
      const prefix = original ?? Buffer.from([0xef, 0xbb, 0xbf]);
      expect(saved.subarray(0, prefix.length)).toEqual(prefix);
      if (original?.[0] === 0x23) expect(saved.subarray(prefix.length).toString()).toContain('[char]54861');
      else if (original?.[0] === 0xfe) expect(saved.swap16().toString('utf16le')).toContain('홍길동');
      else expect(saved.toString(original === wide ? 'utf16le' : 'utf8')).toContain('홍길동');
      const second = run();
      expect(second?.result, second?.reason ?? 'missing install-path').toBe('skipped');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('doctor creates missing Documents/WindowsPowerShell before exclusive profile creation', () => {
  const home = mkdtempSync(join(tmpdir(), '홍길동-'));
  try {
    const file = join(home, 'Documents', 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1');
    const result = applyDoctorFixes({
      home, cacheDir: home, keyNames: [],
      // Windows reports writable files as 0666 even after chmod(0600).
      lstat(path) {
        const stat = lstatSync(path);
        if (stat.isFile()) stat.mode = (stat.mode & ~0o777) | 0o666;
        return stat;
      },
      env: { ...process.env, USERPROFILE: home, ELANOUS_POWERSHELL_PROFILE: file },
      readiness: { platform: 'win32', installPrefix: 'C:\\홍길동', pathEntries: [] },
    }, true, new Set(['install-path']));
    const item = result.items.find(item => item.id === 'install-path');
    expect(item?.result, item?.reason ?? 'missing install-path').toBe('fixed');
    expect(readFileSync(file).subarray(0, 3).toString('hex')).toBe('efbbbf');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
