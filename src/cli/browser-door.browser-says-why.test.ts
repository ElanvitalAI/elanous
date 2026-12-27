import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { browserCliOptions, executeBrowserDoor, mergeBrowserCliArgs, registerDesktopVerbs } from './browser-door.js';

test('browser CLI options come from the exported schema and omit secret-like fields', () => {
  const open = browserCliOptions('open');
  expect(open.find(option => option.property === 'url')).toMatchObject({ flag: '--url', type: 'string' });
  expect(open.find(option => option.property === 'newTab')).toMatchObject({ flag: '--new-tab', type: 'boolean' });
  expect(browserCliOptions('fill-credential').some(option => /password|secret|code/i.test(option.property))).toBe(false);
});

test('CLI and --args agree when equal and name a conflicting property when different', () => {
  expect(mergeBrowserCliArgs({ url: 'https://example.org' }, { url: 'https://example.org' })).toEqual({
    ok: true,
    args: { url: 'https://example.org' },
  });
  expect(mergeBrowserCliArgs({ url: 'https://one.example' }, { url: 'https://two.example' })).toMatchObject({
    ok: false,
    output: expect.stringContaining('--url'),
  });
});

test('executeBrowserDoor accepts the positional/option form and refuses a differing --args value by name', async () => {
  const same = await executeBrowserDoor('open', { wait: false, local: true, args: JSON.stringify({ url: 'https://example.org' }), cliArgs: { url: 'https://example.org' } }, {});
  expect(same.code).not.toBe('bad-request');
  const different = await executeBrowserDoor('open', { wait: false, local: true, args: JSON.stringify({ url: 'https://one.example' }), cliArgs: { url: 'https://two.example' } }, {});
  expect(different).toMatchObject({ ok: false, code: 'bad-request', output: expect.stringContaining('--url') });
});

test('the real command line: address, --url and --args are one argument, a second value is refused, a typing mistake gets the near name', async () => {
  const run = async (...argv: string[]) => {
    const sent: unknown[] = [], said: string[] = [];
    let error = '';
    let opened = 0;
    const browser = new Command('browser').exitOverride();
    registerDesktopVerbs(browser, line => said.push(line), () => {}, { openLog: async () => { opened += 1; }, remote: async (_host: string, verb: string, args: unknown) => { sent.push([verb, args]); return { ok: true, output: 'opened' }; } } as never);
    const open = browser.commands.find(command => command.name() === 'open')!;
    open.exitOverride().configureOutput({ ...open.configureOutput(), writeErr: (text: string) => { error += text; } });
    await browser.parseAsync(['open', '--host', 'far-pc', '--no-wait', ...argv], { from: 'user' }).catch(() => undefined);
    return { sent, opened, said: said.join('\n') + error };
  };
  const opened = [['open', { url: 'https://one.example' }]];
  expect((await run('https://one.example')).sent).toEqual(opened);
  expect((await run('https://one.example')).opened).toBe(1); // its log lines reach `elanous logs`
  expect((await run('--url', 'https://one.example')).sent).toEqual(opened);
  expect((await run('https://one.example', '--url', 'https://one.example', '--args', '{"url":"https://one.example"}')).sent).toEqual(opened);
  for (const two of [['https://one.example', '--url', 'https://two.example'], ['https://one.example', '--args', '{"url":"https://two.example"}'], ['--url', 'https://one.example', '--args', '{"url":"https://two.example"}']]) {
    const refused = await run(...two);
    expect(refused.sent).toEqual([]);
    expect(refused.said).toContain('--url');
  }
  const typo = await run('--urll', 'https://one.example');
  expect(typo.sent).toEqual([]);
  expect(typo.said).toContain('Did you mean --url?');
});

test('trusted script forwards the global workspace to every action', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'browser-space-'));
  try {
    const path = join(dir, 'script.ts');
    writeFileSync(path, 'await browser.open({url: "https://example.org"}); await browser.snapshot();');
    const sent: Array<Record<string, unknown>> = [];
    const browser = new Command('browser').exitOverride();
    registerDesktopVerbs(browser, () => {}, () => {}, { remote: async (_host: string, _verb: string, args: Record<string, unknown>) => { sent.push(args); return { ok: true }; } } as never);
    await browser.parseAsync(['--space', 'project', 'run', path, '--host', 'far-pc', '--no-wait'], { from: 'user' });
    expect(sent).toHaveLength(2);
    expect(sent.map(args => args.spaceMember)).toEqual(['workspace:project', 'workspace:project']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
