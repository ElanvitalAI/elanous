import { expect, test } from 'bun:test';
import { renderLaunchdPlist } from '../../../nexus/install/launchd.js';
import { standbyHqServiceSpecs } from '../../../hq/standby-services.js';

const opts = { workingDirectory: '/tmp', stdoutPath: '/tmp/out', stderrPath: '/tmp/err' };

test('launchd renderer adds kill grace to an existing timeout without changing its command', () => {
  const plist = renderLaunchdPlist({ ...opts, command: ['/usr/bin/timeout', '30', 'eln', 'land', 'graph', 'status'] });
  expect(plist).toContain('<string>/usr/bin/timeout</string>\n    <string>-k</string>\n    <string>5</string>\n    <string>30</string>\n    <string>eln</string>\n    <string>land</string>\n    <string>graph</string>\n    <string>status</string>');
});

test('unbounded standby train manager and unrelated commands are preserved', () => {
  const spec = standbyHqServiceSpecs({ home: '/tmp/sim-home', platform: 'darwin' }).find(s => s.label === 'com.elanous.train-manager')!;
  expect(spec.programArguments).toEqual(['bun', '/tmp/sim-home/.local/share/elanous/current/node_modules/elanous/bin/elanous.mjs', '--config-dir', '/tmp/sim-home/.elanous-hqstate', 'loop', 'run', 'train-manager']);
  expect(renderLaunchdPlist({ ...opts, command: ['bun', 'app.js'] })).toContain('<string>bun</string>\n    <string>app.js</string>');
});

test('launchd replaces existing grace only before the duration and preserves the child flags', () => {
  for (const grace of [['-k5'], ['--kill-after=10'], ['--kill-after', '2'], ['-k', '5'], []]) {
    const plist = renderLaunchdPlist({ ...opts, command: ['gtimeout', '-s', 'TERM', ...grace, '--', '.5s', 'worker', '-k', '8'] });
    const argv = plist.split('<key>ProgramArguments</key>')[1]!.split('</array>')[0]!;
    expect(Array.from(argv.matchAll(/<string>(.*?)<\/string>/g), m => m[1])).toEqual([
      'gtimeout', '-k', '5', '-s', 'TERM', '--', '.5s', 'worker', '-k', '8',
    ]);
  }
});
