// Test fixture: a FeedKey minted through the real readWindowsFeedKey (receipt check + client-trust gate) over a
// synthetic in-memory vault. The private half stays in this fixture; stage callers only get the signer.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readWindowsFeedKey, type FeedKey } from './desktop-win-feed-stage.js';
import type { WinSignCommandRunner } from './desktop-win-sign-node.js';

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
