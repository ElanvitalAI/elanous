import { describe, expect, test } from 'bun:test';
import { simWorldScenarios, suiteIsGreen, junitIsGreen } from './goal-clear-suite-83d989c55718-proof.js';

const storePass = '(pass) listChannels · summary view > description set via setChannelDescription surfaces in list [1ms]';
const httpPass = '(pass) HTTP /v1/registry/bindings > channelDescription set via POST surfaces in list [1ms]';
const output = [storePass, httpPass, ...Array.from({ length: 39 }, (_, i) => `(pass) test ${i}`), ' 41 pass', ' 0 fail'].join('\n');

describe('GOAL-CLEAR-SUITE-83D989C55718-PROOF', () => {
  test('registers the cell scene', () => {
    expect(simWorldScenarios.map(s => s.id)).toEqual(['GOAL-CLEAR-SUITE-83D989C55718-PROOF']);
    expect(simWorldScenarios[0]?.title).toContain('channelDescription');
  });

  test('rejects incomplete, skipped, failed, and missing channelDescription runs', () => {
    expect(suiteIsGreen(0, output)).toBe(true);
    expect(suiteIsGreen(0, ' 0 pass\n 0 fail')).toBe(false);
    expect(suiteIsGreen(0, output.replace(storePass, '(skip) missing'))).toBe(false);
    expect(suiteIsGreen(0, output.replace(httpPass, '(pass) another test'))).toBe(false);
    expect(suiteIsGreen(0, output + '\n 1 skip')).toBe(false);
    expect(suiteIsGreen(0, output.replace(' 0 fail', ' 1 fail'))).toBe(false);
    expect(suiteIsGreen(1, output)).toBe(false);
  });

  test('rejects broken, incomplete, skipped, and failed JUnit reports', () => {
    const a = '<testcase classname="listChannels · summary view" name="description set via setChannelDescription surfaces in list" />';
    const b = '<testcase classname="HTTP /v1/registry/bindings" name="channelDescription set via POST surfaces in list" />';
    const xml = `<testsuites tests="41" failures="0" skipped="0"><testsuite>${a}${b}${'<testcase name="other" />'.repeat(39)}</testsuite></testsuites>`;
    expect(junitIsGreen(0, xml)).toBe(true);
    expect(junitIsGreen(null, xml)).toBe(false);
    expect(junitIsGreen(0, '')).toBe(false);
    expect(junitIsGreen(0, xml.slice(0, -3))).toBe(false);
    expect(junitIsGreen(0, xml.replace(a, ''))).toBe(false);
    expect(junitIsGreen(0, xml.replace('skipped="0"', 'skipped="1"'))).toBe(false);
    expect(junitIsGreen(0, xml.replace(a, a.replace(' />', '><failure /></testcase>')))).toBe(false);
  });

  test('runs the real registry suite through the registered scene', async () => {
    expect(simWorldScenarios.map(s => s.id)).toEqual(['GOAL-CLEAR-SUITE-83D989C55718-PROOF']);
    const events: unknown[] = [];
    const result = await simWorldScenarios[0]!.run({ recorder: { event: (_: string, data: unknown) => events.push(data) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([expect.objectContaining({ status: 0, passLine: ' 41 pass' })]);
  }, 120_000);
});
