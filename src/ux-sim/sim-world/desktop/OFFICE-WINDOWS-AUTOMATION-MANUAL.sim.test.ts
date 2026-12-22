import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkWindowsOfficeManual, manualPath } from '../../../../scripts/check-windows-office-manual.js';
import { simWorldScenarios } from './GOAL-OFFICE-WINDOWS-AUTOMATION-MANUAL-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

const markdown = readFileSync(resolve(import.meta.dir, '../../../../', manualPath), 'utf8');
test.each([...simWorldScenarios])('$id', async scene => {
  const events: unknown[] = [];
  const ctx = { recorder: { event: (...args: unknown[]) => events.push(args) } } as unknown as SimWorldScenarioContext;
  expect(await scene.run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(1);
});

test('mutation: removing the new safety guidance turns the same document gate RED', async () => {
  expect(await checkWindowsOfficeManual(markdown.replace('UAC / secure desktop = needs-human', 'Continue input')))
    .toContain('safety-drift');
});

test.each(['-ComputerName fixture', 'hostname: fixture.invalid', '-ComputerName "192.0.2.1"', '\\\\fixture.invalid\\share'])
  ('reject literal target %s', async target => {
    expect(await checkWindowsOfficeManual(`${markdown}\n${target}`)).toContain('host-literal');
  });

test('missing CLI block and broken document link are RED', async () => {
  expect(await checkWindowsOfficeManual(markdown.replace(/```office-cli[\s\S]*?```/u, ''))).toContain('cli-drift');
  expect(await checkWindowsOfficeManual(`${markdown}\n[missing](./absent-office-fixture.md)`)).toContain('broken-link');
});
