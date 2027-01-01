// Partial evidence: the real desktop packaging hook rejects a mismatched bundled CLI before signing.
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { canonicalJson } from '../../../../apps/desktop/src/doctor-remedy.js';
import { checkOutsideUpdate } from '../../../../scripts/release-loop/release-outside-update-check-node.js';
import { loadFeedPolicy } from '../../../../scripts/release-loop/desktop-feed-publish.js';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const config = createRequire(import.meta.url)('../../../../apps/desktop/electron-builder.config.cjs');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-OUTSIDE-UPDATE-CHECK',
  title: 'Packaged CLI version guard',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'packaged-cli');
    const resources = join(root, 'resources');
    try {
      for (const dir of ['cli', 'studio-mcp', 'app.asar.unpacked/node_modules/sharp/lib', 'app.asar.unpacked/node_modules/@img/sharp-win32-x64/lib', '../package']) mkdirSync(join(resources, dir), { recursive: true });
      for (const f of ['studio-mcp/entry.cjs', 'app.asar.unpacked/node_modules/sharp/lib/index.js', 'app.asar.unpacked/node_modules/@img/sharp-win32-x64/package.json', 'app.asar.unpacked/node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64.node', 'app.asar.unpacked/node_modules/@img/sharp-win32-x64/lib/libvips-1.dll', 'app.asar.unpacked/node_modules/@img/sharp-win32-x64/lib/libvips-cpp-1.dll']) writeFileSync(join(resources, f), 'x');
      const context = { electronPlatformName: 'win32', arch: 1, appOutDir: root, packager: { appInfo: { version: '0.4.25' } } };
      const build = (version: string) => {
        writeFileSync(join(root, 'package/package.json'), JSON.stringify({ version }));
        execFileSync('tar', ['-czf', join(resources, 'cli/elanous.tgz'), '-C', root, 'package']);
      };
      build('0.4.22');
      let rejected = false;
      try { config.afterPack(context); } catch (e) { rejected = String(e).includes('Bundled CLI version'); }
      if (!rejected) return { ok: false, reason: 'mismatch accepted', diff: '0.4.22 CLI in 0.4.25 app' };
      build('0.4.25');
      config.afterPack(context);

      const policy = { ...loadFeedPolicy(), public_feed_base: 'https://public.example.test/' };
      const { publicKey, privateKey } = generateKeyPairSync('ed25519');
      const trustedKeys = [{ kid: 'scene', spki: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') }];
      const published = new Date('2026-12-22T12:00:00.000Z');
      const version = '0.4.25';
      const artifact = Buffer.from('synthetic signed installer');
      const sha256 = createHash('sha256').update(artifact).digest('hex');
      const sha512 = createHash('sha512').update(artifact).digest('base64');
      const unsigned = { v: 1, kid: 'scene', published_at: published.toISOString(), channels: { stable: { version, win32: { version, publisherName: 'Scene Publisher', sha256 } } } };
      const pointer = { ...unsigned, signature: sign(null, Buffer.from(canonicalJson(unsigned)), privateKey).toString('base64') };
      const caBundle = join(root, 'scene-ca.pem');
      writeFileSync(caBundle, 'synthetic system CA bundle');
      const signatureOutput = "Signature Index: 0\nSigner's certificate:\n\tSigner #0:\n\tSubject: CN=Scene Publisher\nTimestamp Server Signature verification: ok\nSignature verification: ok\nNumber of verified signatures: 1\nSucceeded\n";
      const expect = (condition: unknown, expected: string, observed: unknown) => {
        if (!condition) throw new Error(`expected ${expected}; observed ${JSON.stringify(observed)}`);
      };
      const cases = [
        { name: 'matching', cli: version, elapsed: 600_000, expected: 'OK' },
        { name: 'mismatched', cli: '0.4.22', elapsed: 60_000, expected: 'FAIL' },
        { name: 'late', cli: version, elapsed: 600_001, expected: 'FAIL' },
        { name: 'late-completion', cli: version, elapsed: 0, end: 600_001, expected: 'FAIL' },
        { name: 'wrong-latest', cli: version, elapsed: 60_000, expected: 'FAIL' },
        { name: 'wrong-sha512', cli: version, elapsed: 60_000, expected: 'FAIL' },
        { name: 'bad-signature', cli: version, elapsed: 60_000, expected: 'FAIL' },
      ];
      for (const test of cases) {
        const ledgerRoot = join(ctx.universeRoot, `outside-${test.name}`);
        rmSync(ledgerRoot, { recursive: true, force: true });
        const requests: string[] = [];
        let clockCalls = 0;
        const result = await checkOutsideUpdate(version, {
          ledgerRoot, policy, trustedKeys,
          now: () => new Date(published.getTime() + (test.end !== undefined && ++clockCalls >= 3 ? test.end : test.elapsed)),
          fetchFeed: async (url, init) => {
            const u = new URL(String(url));
            requests.push(u.href);
            expect(u.protocol === 'https:' && u.host === 'public.example.test' && !new Headers(init?.headers).has('authorization'), 'public HTTPS without authorization', u.href);
            if (u.pathname === '/pointer.json') return new Response(JSON.stringify(pointer));
            if (u.pathname === `/${policy.windows_stable_path}${policy.windows_manifest}`) return new Response(`version: ${test.name === 'wrong-latest' ? '0.4.22' : version}\npath: installer.exe\nsha512: ${test.name === 'wrong-sha512' ? 'invalid' : sha512}\n  size: ${artifact.length}\n`);
            if (u.pathname === `/${policy.windows_stable_path}installer.exe`) return new Response(artifact);
            return new Response('not found', { status: 404 });
          },
          verifier: { platform: 'linux', caBundle, run: () => ({ status: 0, stdout: test.name === 'bad-signature' ? 'invalid signature' : signatureOutput, stderr: '' }) },
          readCliVersion: installer => {
            expect(readFileSync(installer).equals(artifact), 'downloaded installer passed to CLI inspection', installer);
            return test.cli;
          },
        });
        const rows = readFileSync(result.ledgerPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
        expect(rows.length === 1 && rows[0].version === version && rows[0].outcome === test.expected, `${test.name}: one ${test.expected} ledger row for ${version}`, rows);
        expect(result.outcome === test.expected.toLowerCase(), `${test.name}: ${test.expected} result`, result);
        expect(rows[0].checkedAt === new Date(published.getTime() + (test.end ?? test.elapsed)).toISOString(), `${test.name}: recorded check time`, rows[0].checkedAt);
        if (test.expected === 'OK') {
          expect(Object.values(rows[0].checks).every(Boolean) && !result.opCard && !rows[0].opCard, 'all checks passed and no OP card', rows[0]);
          expect(requests.length === 3, 'pointer, latest.yml and installer fetched', requests);
        } else {
          const cardPath = join(ledgerRoot, 'decisions', 'decisions.jsonl');
          const cards = existsSync(cardPath) ? readFileSync(cardPath, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
          expect(!!result.opCard && rows[0].opCard === result.opCard && cards.some(card => card.type === 'raised' && card.entry?.id === result.opCard && card.entry?.raisedBy?.track === 'OP'), `${test.name}: matching durable OP card`, { result, cards });
          const error = String(rows[0].error);
          const expectedError = test.name === 'mismatched' ? 'bundled CLI version' : test.name.startsWith('late') ? 'within 10 minutes' : test.name === 'wrong-latest' ? 'latest.yml' : test.name === 'wrong-sha512' ? 'SHA-512' : 'signature';
          expect(error.includes(expectedError), `${test.name}: error mentioning ${expectedError}`, error);
          if (test.name === 'mismatched') expect(rows[0].checks.signature === true && rows[0].checks.cliVersion === false, 'mismatch detected after signature check', rows[0].checks);
        }
      }
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
