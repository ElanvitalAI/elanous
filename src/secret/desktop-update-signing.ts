import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';

export interface DesktopUpdateSigningVault {
  get(id: string): Promise<string | undefined>;
  set(id: string, privateKey: string): Promise<void>;
}

export interface DesktopUpdateSigningReceipt {
  cellId: 'UPDATE-SIGN-KEY-ED25519';
  secretId: string;
  algorithm: 'ed25519';
  publicKey: string;
  manifest: {
    v: 1;
    channels: { dev: { version: string } };
    published_at: string;
    kid: string;
    signature: string;
  };
  verified: true;
}

const secretPrefix = 'desktop-update-signing-';

export async function proveDesktopUpdateSigning(
  vault: DesktopUpdateSigningVault,
  existingId?: string,
): Promise<DesktopUpdateSigningReceipt> {
  let secretId: string;
  if (existingId === undefined) {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const fingerprint = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
    // Each issued key has an immutable slot. Concurrent issuances cannot replace each other's keys.
    secretId = secretPrefix + fingerprint;
    await vault.set(secretId, privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'));
  } else {
    if (!/^desktop-update-signing-[a-f0-9]{64}$/.test(existingId)) throw new Error('Invalid desktop update signing key ID');
    secretId = existingId;
  }

  const stored = await vault.get(secretId);
  if (!stored) throw new Error('Desktop update signing key is unavailable');
  const privateKey = createPrivateKey({ key: Buffer.from(stored, 'base64'), type: 'pkcs8', format: 'der' });
  const publicKey = createPublicKey(privateKey);
  const kid = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
  if (publicKey.asymmetricKeyType !== 'ed25519' || secretId !== secretPrefix + kid) {
    throw new Error('Stored desktop update signing key does not match its ID');
  }

  // Fixed synthetic pointer in the feed contract's recursively sorted key order.
  const body = {
    channels: { dev: { version: '0.0.0-synthetic' } },
    kid,
    published_at: '2000-01-01T00:00:00.000Z',
    v: 1 as const,
  };
  const bytes = Buffer.from(JSON.stringify(body));
  const signature = sign(null, bytes, privateKey);
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
  if (!verify(null, bytes, publicPem, signature)) throw new Error('Desktop update signature verification failed');

  return {
    cellId: 'UPDATE-SIGN-KEY-ED25519',
    secretId,
    algorithm: 'ed25519',
    publicKey: publicPem,
    manifest: { ...body, signature: signature.toString('base64') },
    verified: true,
  };
}

const keyIdPattern = /^desktop-update-signing-[a-f0-9]{64}$/;

/** Existing vault key slots only. Never issues: an empty result means the key has not been issued yet. */
export function findDesktopUpdateKeyId(ids: readonly string[]): string | undefined {
  return ids.filter((id) => keyIdPattern.test(id)).sort()[0];
}

/** Sign pointer bytes inside the vault boundary. The private key never leaves; callers get kid and signature only. */
export async function signDesktopUpdatePointer(
  vault: Pick<DesktopUpdateSigningVault, 'get'>,
  secretId: string,
  bytes: Buffer,
): Promise<{ kid: string; signature: string }> {
  if (!keyIdPattern.test(secretId)) throw new Error('Invalid desktop update signing key ID');
  const stored = await vault.get(secretId);
  if (!stored) throw new Error('Desktop update signing key is unavailable');
  const privateKey = createPrivateKey({ key: Buffer.from(stored, 'base64'), type: 'pkcs8', format: 'der' });
  const kid = createHash('sha256').update(createPublicKey(privateKey).export({ type: 'spki', format: 'der' })).digest('hex');
  if (privateKey.asymmetricKeyType !== 'ed25519' || secretId !== secretPrefix + kid) throw new Error('Stored desktop update signing key does not match its ID');
  return { kid, signature: sign(null, bytes, privateKey).toString('base64') };
}
