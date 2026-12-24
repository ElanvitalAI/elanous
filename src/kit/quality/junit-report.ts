import { readFileSync } from 'node:fs';
import { XMLParser, XMLValidator } from 'fast-xml-parser';

export interface TestResult { file: string; name: string; result: 'passed' | 'failed' | 'skipped'; seconds: number }

/** Read an actual Bun JUnit artifact. Missing or incomplete measurements are errors, not passes. */
export function readTestResults(path: string): TestResult[] {
  let xml: string;
  try { xml = readFileSync(path, 'utf8'); } catch (error) { throw new Error(`Could not read test report: ${path}`, { cause: error }); }
  if (XMLValidator.validate(xml) !== true) throw new Error('Invalid test report XML');
  const document = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseAttributeValue: false }).parse(xml);
  if (!document.testsuites || typeof document.testsuites !== 'object') throw new Error('Invalid test report root');
  const array = (value: unknown): any[] => value === undefined ? [] : Array.isArray(value) ? value : [value];
  const results: TestResult[] = [];
  for (const suite of array(document.testsuites.testsuite)) {
    if (!suite || typeof suite !== 'object') throw new Error('Invalid test suite');
    for (const test of array(suite.testcase)) {
      const file = test['@_file'] ?? suite['@_file'];
      const name = test['@_name'];
      const time = test['@_time'];
      if (typeof file !== 'string' || !file || typeof name !== 'string' || !name || typeof time !== 'string' || !/^(?:\d+\.?\d*|\.\d+)$/.test(time) || !Number.isFinite(Number(time))) throw new Error('Incomplete test result');
      results.push({ file, name, seconds: Number(time), result: test.failure !== undefined || test.error !== undefined ? 'failed' : test.skipped !== undefined ? 'skipped' : 'passed' });
    }
  }
  if (!results.length) throw new Error('Test report contains no results');
  return results;
}

if (import.meta.main) {
  const [path] = process.argv.slice(2);
  try {
    if (!path || process.argv.length !== 3) throw new Error('Usage: bun src/kit/quality/junit-report.ts <junit-report.xml>');
    for (const row of readTestResults(path)) console.log(`${row.result}\t${row.seconds}s\t${row.file} > ${row.name}`);
  } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
