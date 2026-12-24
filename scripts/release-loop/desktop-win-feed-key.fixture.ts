// Test fixture: a FeedKey minted through the real readWindowsFeedKey (receipt check + client-trust gate) over a
// synthetic in-memory vault. The private half stays in this fixture; stage callers only get the signer.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readWindowsFeedKey, type FeedKey, type Verifier } from './desktop-win-feed-stage.js';
import type { WinSignCommandRunner } from './desktop-win-sign-node.js';

/** The signature tool, bound: it answers for the file it is given, and only `signed` bytes carry the publisher's signature. */
export function fixtureVerifier(publisher: string, caBundle: string, signed: (bytes: string) => boolean = () => true): Verifier {
  return { platform: 'darwin', caBundle, run: (_tool, args) => signed(readFileSync(args[args.indexOf('-in') + 1]!, 'utf8'))
    ? { status: 0, stderr: '', stdout: `Signature Index: 0
Signer's certificate:
    Signer #0:
    Subject: CN=${publisher}
Timestamp Server Signature verification: ok
Signature verification: ok
Number of verified signatures: 1
Succeeded` } : { status: 1, stdout: 'No signature found', stderr: '' } };
}

export function fixtureFeedKey(): { signer: FeedKey; kid: string; publicPem: string; run: WinSignCommandRunner; trusted: Array<{ kid: string; spki: string }> } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const kid = createHash('sha256').update(spki).digest('hex');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const run: WinSignCommandRunner = (_command, args, _cwd, _timeout, input) => {
    if (args.includes('--sign')) return { status: 0, stderr: '', stdout: JSON.stringify({ kid, signature: sign(null, Buffer.from(input ?? '', 'utf8'), privateKey).toString('base64') }) };
    if (args.includes('--lookup')) return { status: 0, stderr: '', stdout: JSON.stringify({ secretId: 'desktop-update-signing-' + kid, publicKey: publicPem, manifest: { kid }, verified: true }) };
    throw new Error('unexpected fixture vault command ' + args.join(' '));
  };
  const trusted = [{ kid, spki: spki.toString('base64') }];
  return { signer: readWindowsFeedKey(run, trusted), kid, publicPem, run, trusted };
}
