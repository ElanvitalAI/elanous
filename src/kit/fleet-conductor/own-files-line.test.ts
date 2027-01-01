import { expect, test } from 'bun:test';
import { loadFleetConductorPolicy, ownFilesLine, type ConductorPorts } from './graph-nodes.js';

const policy = loadFleetConductorPolicy();
const ports = (files: readonly string[] | undefined, read = true) => ({
  openPrs: () => { if (!read) throw new Error('the open list was not read'); return [{ number: 777, files: files?.map(path => ({ path })) }]; },
}) as unknown as ConductorPorts;

test('the goal of a repair names the files of its pull request and says they are its own', () => {
  const line = ownFilesLine({ ports: ports(['src/made-up/one.ts', 'src/made-up/two.test.ts']), policy }, 'LAND-REPAIR-777');
  expect(line).toContain('The files of #777. They are yours to change, and a cause in one of them is not «elsewhere»: src/made-up/one.ts, src/made-up/two.test.ts');
});

test('a goal that repairs no pull request, an unread list and a pull request without files get no line', () => {
  expect(ownFilesLine({ ports: ports(['src/made-up/one.ts']), policy }, 'SOME-CELL-OF-ITS-OWN')).toBe('');
  expect(ownFilesLine({ ports: ports(['src/made-up/one.ts'], false), policy }, 'LAND-REPAIR-777')).toBe('');
  expect(ownFilesLine({ ports: ports(undefined), policy }, 'LAND-REPAIR-777')).toBe('');
  expect(ownFilesLine({ ports: ports(['src/made-up/one.ts']), policy }, 'LAND-REPAIR-778')).toBe('');
});

test('a long list is cut at the goal\'s own limit and says how many more there are', () => {
  const many = Array.from({ length: 4000 }, (_, at) => `src/made-up/a-rather-long-folder-name/file-number-${at}.ts`); // source: #65509 follow-up (far more names than any goal's limit holds)
  const line = ownFilesLine({ ports: ports(many), policy }, 'LAND-REPAIR-777');
  expect(line.length).toBeLessThan(policy.write.factsMaxChars + 400); // source: #65509 follow-up (the limit plus the fixed words around the names)
  expect(line).toMatch(/\(and \d+ more: `gh pr diff 777 --name-only`\)$/u);
});
