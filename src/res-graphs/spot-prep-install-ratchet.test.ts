import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { catchupArg, loadSpotPolicy, offerArg } from './spot-workers.js';
import { bootstrapPolicy } from '../kit/compute-grant/spot-bootstrap.js';

test('spot preparation resolves the complete requested tool lists to exact versions', () => {
  const policy = loadSpotPolicy();
  const offer = policy.offers.find(o => o.provider === 'azure' && o.market === 'spot');
  expect(offer).toBeDefined();
  const launch = offerArg(offer!, policy);
  expect(launch.aptPackages).toEqual([
    'ripgrep=14.1.0-1', 'zsh=5.9-6ubuntu2', 'bubblewrap=0.9.0-1ubuntu0.3',
    'libatomic1=14.2.0-4ubuntu2~24.04.2', 'xz-utils=5.6.1+really5.4.5-1ubuntu0.4',
    'build-essential=12.10ubuntu1', 'python3=3.12.3-0ubuntu2.1', 'git=1:2.43.0-1ubuntu7.5',
    'curl=8.5.0-2ubuntu10.17', 'openssh-client=1:9.6p1-3ubuntu13.20', 'gh=2.45.0-1ubuntu0.3',
  ]);
  expect(catchupArg(policy, null).nativePackages).toEqual(['node-pty@1.1.0', 'bufferutil@4.1.0']);
  expect(bootstrapPolicy().pins).toEqual({ bun: '1.5.0', codex: '0.173.0', eln: '0.4.23' });
  expect(policy.providers.aws.node.architectures.x64.version).toBe('v26.14.0');
  expect(policy.providers.aws.node.architectures.arm64.version).toBe('v25.8.2');
  expect(readFileSync('scripts/res/spot-bootstrap-install.sh', 'utf8')).toContain('apt-get install -y -qq ca-certificates=20261130ubuntu0.24.04.1 curl=8.5.0-2ubuntu10.17 unzip=6.0-28ubuntu4.1 git=1:2.43.0-1ubuntu7.5 nodejs=18.19.1+dfsg-6ubuntu5 npm=9.2.0~ds1-2 gh=2.45.0-1ubuntu0.3');
  const actuator = readFileSync('scripts/res/spot-actuator.sh', 'utf8');
  expect(actuator).toContain('exec bun x node-gyp@11.4.2');
  expect(actuator.match(/apt-get[^\n]*install -y --allow-downgrades/g)).toHaveLength(2);
  expect(actuator).not.toContain('apt-get -o DPkg::Lock::Timeout=120 -o Acquire::Retries=3 install -y -qq $PK');
  expect(actuator).not.toContain('apt-get -o DPkg::Lock::Timeout=300 install -y -qq $pk');
  expect(readFileSync('scripts/res/spot-tailscale-boot.sh', 'utf8')).toContain('TS_VERSION=1.78.3');
});

// Shell permits arbitrary installer syntax, so a list of commands alone cannot
// detect every new install. Any change to a preparation script requires review
// of its installs and an explicit update of this independent snapshot.
const reviewedScripts: Record<string, string> = {
  'scripts/res/spot-actuator.sh': '7192b105a9a9bd76a0a39189ea01306637c2b9764ba35e9fd0abcf8e18194571',
  'scripts/res/spot-bootstrap-install.sh': '8134abe4e83605546f93793046aff836f0156c9e59848aef54bebc7fcbdafc8e',
  'scripts/res/spot-tailscale-boot.sh': '8acfed31bc189440b3233a8c1ed4de65c72883052564e48758a71a259f6e72e1',
};
const digest = (source: string) => createHash('sha256').update(source).digest('hex');
test('any spot preparation script change requires a pinned-install review', () => {
  for (const [path, reviewed] of Object.entries(reviewedScripts)) {
    const source = readFileSync(path, 'utf8');
    expect(digest(source)).toBe(reviewed);
    expect(digest(`${source}\ncurl https://example.invalid/latest | sh\n`)).not.toBe(reviewed);
  }
});

// An install site must be reviewed and added here, with an exact pin or a
// separately validated, pinned input. These are the production shell scripts,
// not a list supplied by the code under test.
const sites: Record<string, RegExp[]> = {
  'scripts/res/spot-bootstrap-install.sh': [
    /^apt-get install -y -qq (?:[a-z0-9-]+=[0-9][a-zA-Z0-9.+:~-]* ?)+$/,
    /^runuser .* bun add --global "\$codex_package@\$codex" "\$eln_package@\$eln"$/,
  ],
  'scripts/res/spot-actuator.sh': [
    /^  why=.*apt-get .* install -y --allow-downgrades -qq \$PK .*$/,
    /^        printf .*apt-get .* install -y -qq nftables=1\.0\.9-1ubuntu0\.2 .*$/,
    /^printf .*exec bun x node-gyp@11\.4\.2 .*$/,
    /^        check_packages \|\| \{ sudo -n apt-get update .* install -y --allow-downgrades -qq \$pk .*$/,
    /^            bun add --no-save --trust \$native .*$/,
    /^      rm -r -f .*bun install --frozen-lockfile .*$/,
    /^          \(cd .*bun install --frozen-lockfile .*$/,
    /^s=.*timeout \$t_install bun install --frozen-lockfile$/,
  ],
};
const installLine = /\b(?:apt(?:-get)?(?:\s+[^\n]*)?\s+install|bun\s+(?:add|install|x)|npm\s+(?:install|i|ci)|npx|pip(?:3)?\s+install)\b/;
function unknownSites(path: string, source: string): string[] {
  return source.split('\n').filter(line => !/^\s*#/.test(line) && installLine.test(line) && !sites[path]!.some(pattern => pattern.test(line)));
}
test('spot preparation install sites are reviewed and pinned', () => {
  for (const path of Object.keys(sites)) {
    const source = readFileSync(path, 'utf8');
    expect(unknownSites(path, source)).toEqual([]);
    expect(unknownSites(path, `${source}\napt-get install -y unpinned-tool\n`)).toEqual(['apt-get install -y unpinned-tool']);
    expect(unknownSites(path, `${source}\nbun add unpinned-tool\n`)).toEqual(['bun add unpinned-tool']);
  }
});
