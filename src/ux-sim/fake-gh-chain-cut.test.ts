import { expect, test } from 'bun:test';
import ts from 'typescript';
import { readFileSync } from 'node:fs';

test('fake GitHub uses the leaf merged-PR contract without loading the release checklist graph', () => {
  const importsOf = (file: string) => ts.preProcessFile(
    readFileSync(new URL(file, import.meta.url), 'utf8'),
  ).importedFiles.map(({ fileName }) => fileName);

  const imports = importsOf('./fake-gh.ts');
  expect(imports).toContain('../release-loop/merged-pr-runner-contract.js');
  expect(imports).not.toContain('../release-loop/landed-but-yellow.js');
  expect(importsOf('../release-loop/merged-pr-runner-contract.ts')).toEqual([]);
});
