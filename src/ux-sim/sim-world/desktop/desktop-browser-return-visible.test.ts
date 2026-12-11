import { parse } from 'yaml';
import { simCli } from '../../in-process-cli.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-browser-return-visible.js';

const fixture = (parse(readFileSync(new URL('../../worlds/packs/desktop/desktop-browser-return-visible.yaml', import.meta.url), 'utf8')) as { fixture: { seed: number; cli_timeout_ms: number; test_timeout_ms: number } }).fixture;

test('desktop browser returns visible without a click', async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-return-scene-'));
  try {
    const pack = readFileSync(new URL('../../worlds/packs/desktop/desktop-browser-return-visible.yaml', import.meta.url), 'utf8');
    const expectations = JSON.parse(readFileSync(new URL('../../worlds/expect/desktop/desktop-browser-return-visible.json', import.meta.url), 'utf8'));
    expect(pack).toContain('id: DESKTOP-BROWSER-RETURN-VISIBLE');
    expect(expectations.entries['desktop/DESKTOP-BROWSER-RETURN-VISIBLE'].expect).toBe('green');
    const events: Array<{ actual: { staleChatIgnored: boolean; host: string; visible: boolean; sameViews: boolean } }> = [];
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: (_name: string, data: typeof events[number]) => events.push(data) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events[0]?.actual).toMatchObject({ staleChatIgnored: true, duplicateCheckHeld: true, host: 'side', visible: true, sameViews: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('isolated tree CLI runs the browser return scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-return-cli-'));
  try {
    const result = await simCli(['sim', 'world', 'run', 'desktop', '--only', 'DESKTOP-BROWSER-RETURN-VISIBLE', '--seed', String(fixture.seed), '--run-id', 'browser-return'],
      { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: fixture.cli_timeout_ms });
    if (result.exitCode !== 0) console.log(result.stdout, result.stderr);
    expect(result.exitCode).toBe(0);
    const summary = JSON.parse(readFileSync(join(root, 'sim-world', 'browser-return', 'summary.json'), 'utf8'));
    expect(summary.scenarios.map((row: { scenario: string; verdict: string }) => [row.scenario, row.verdict])).toEqual([['DESKTOP-BROWSER-RETURN-VISIBLE', 'pass']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, fixture.test_timeout_ms);
