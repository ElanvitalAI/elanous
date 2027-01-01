import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { makeScenario } from './fu-main-bd623b398ffec962f4d6.js';
import type { SimWorldScenarioContext } from '../types.js';

const FILE = 'sample.test.ts';
const NAME = 'designated target test';
const TARGET = createHash('sha256')
  .update(JSON.stringify(['test', `${FILE} > ${NAME}`, `${FILE} > ${NAME}`]))
  .digest('hex')
  .slice(0, 20)
  .toUpperCase();

function setupRepo(mainSource: string, checkoutSource?: string, mainRef: string | null = 'refs/remotes/origin/main') {
  const root = mkdtempSync(join(tmpdir(), 'corefix-49877-'));
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { cwd: repo, encoding: 'utf8' },
    ).trim();
  git('init', '-q', '-b', 'feature');
  writeFileSync(join(repo, FILE), mainSource);
  git('add', FILE);
  git('commit', '-qm', 'baseline');
  const mainSha = git('rev-parse', 'HEAD');
  if (mainRef) git('update-ref', mainRef, mainSha);
  if (checkoutSource !== undefined) writeFileSync(join(repo, FILE), checkoutSource);
  const events: Array<{ name: string; data: Record<string, unknown> }> = [];
  const ctx = {
    universeRoot: join(root, 'state'),
    recorder: { event: (name: string, data: Record<string, unknown>) => events.push({ name, data }) },
  } as unknown as SimWorldScenarioContext;
  mkdirSync(ctx.universeRoot, { recursive: true });
  return { root, repo, mainSha, events, ctx };
}

test('fails when designated test is skipped and another test passes', async () => {
  const { root, repo, ctx } = setupRepo(
    `import { test, expect } from 'bun:test';
test.skip(${JSON.stringify(NAME)}, () => { expect(1).toBe(1); });
test('other passing test', () => { expect(1).toBe(1); });
`,
  );
  try {
    const result = await makeScenario(repo, 1, FILE, NAME, TARGET).run(ctx);
    expect(result.ok).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('passes when designated test runs on verified main and records name + pass in main-run', async () => {
  const { root, repo, mainSha, events, ctx } = setupRepo(
    `import { test, expect } from 'bun:test';
test(${JSON.stringify(NAME)}, () => { expect(1).toBe(1); });
`,
    `import { test, expect } from 'bun:test';
test.skip(${JSON.stringify(NAME)}, () => { expect(1).toBe(1); });
`,
  );
  try {
    const result = await makeScenario(repo, 1, FILE, NAME, TARGET).run(ctx);
    expect(result.ok).toBe(true);
    const mainRun = events.find(e => e.name === 'main-run');
    expect(mainRun?.data.sha).toBe(mainSha);
    expect(mainRun?.data.test).toBe(NAME);
    expect(String(mainRun?.data.tail)).toContain(`(pass) ${NAME}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fails when main has fault even if current checkout fixed it', async () => {
  const { root, repo, ctx } = setupRepo(
    `import { test, expect } from 'bun:test';
test.skip(${JSON.stringify(NAME)}, () => { expect(1).toBe(1); });
test('other passing test', () => { expect(1).toBe(1); });
`,
    `import { test, expect } from 'bun:test';
test(${JSON.stringify(NAME)}, () => { expect(1).toBe(1); });
`,
  );
  try {
    const result = await makeScenario(repo, 1, FILE, NAME, TARGET).run(ctx);
    expect(result.ok).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fails when baseline main ref is missing', async () => {
  const { root, repo, ctx } = setupRepo(
    `import { test, expect } from 'bun:test';
test(${JSON.stringify(NAME)}, () => { expect(1).toBe(1); });
`,
    undefined,
    null,
  );
  try {
    const result = await makeScenario(repo, 1, FILE, NAME, TARGET).run(ctx);
    expect(result.ok).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
