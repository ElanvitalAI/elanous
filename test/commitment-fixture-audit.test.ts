import { expect, test } from 'bun:test';

interface FixtureConsumer {
  readonly path: string;
  readonly reference: string;
}

// The extraction and turn-outcome suites both exercise the shared corpus.
const fixtureImport = "import { NEGATIVE_COMMITMENTS, POSITIVE_COMMITMENTS } from './commitment-extract" +
  ".fixtures.js';";
const recordedConsumers: readonly FixtureConsumer[] = [
  { path: 'src/commitment/commitment-extract.test.ts', reference: fixtureImport },
  { path: 'src/commitment/turn-outcome-shadow.test.ts', reference: fixtureImport },
];

test('the commitment fixture reference audit matches the recorded consumers', () => {
  const audit = Bun.spawnSync(
    ['rg', '--sort', 'path', '--no-heading', '--color=never', '-n', 'commitment-extract[.]fixtures', 'src', 'scripts', 'test', 'bin', 'apps', '--type', 'ts'],
    { cwd: import.meta.dir + '/..', stdout: 'pipe', stderr: 'pipe' },
  );
  expect(audit.stderr.toString()).toBe('');
  expect([0, 1]).toContain(audit.exitCode);

  const output = audit.stdout.toString().trimEnd();
  const consumers: readonly FixtureConsumer[] = output ? output.split('\n').map(line => {
    const match = /^([^:]+):\d+:(.*)$/.exec(line);
    if (!match) throw new Error(`Unexpected rg output: ${line}`);
    return { path: match[1]!, reference: match[2]! };
  }) : [];
  expect(consumers).toEqual(recordedConsumers);
});
