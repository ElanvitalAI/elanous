// The installed CLI forwards only a live, locally verified Claude OP session.
// The receiver checks the signature, arguments, expiration and nonce before granting authority.
import { spawnElanousSshSync } from '../instance/spawn-elanous.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PROXY_PRINCIPAL, proxyStateRoot, readProxyGrant, revokeProxyGrant, verifyProxyCaller } from './proxy-identity.js';
import { proxySshDir, readProxySshFile, revokeProxySshGrant, signProxySshCall, SSH_PROOF_ENV } from './ssh-proof.js';

export function forwardClaudeOp(args: readonly string[]): number | undefined {
  if (!args[0] || args[0].startsWith('-') || process.env.ELANOUS_TEST || process.env.ELANOUS_STATE_DIR || process.env.ELANOUS_CONFIG_DIR) return undefined;
  const dir = proxySshDir();
  if (process.env[SSH_PROOF_ENV] || !existsSync(join(dir, 'ssh-target'))) return undefined;
  try {
    const host = readProxySshFile(dir, 'ssh-target').trim();
    if (args[0] === 'proxy' && args[1] === 'revoke' && (args.length === 2 || args.length === 3)) {
      const principal = (args[2] ?? PROXY_PRINCIPAL).toUpperCase();
      if (principal === PROXY_PRINCIPAL) {
        const { grant } = readProxyGrant(proxyStateRoot(), principal);
        if (!grant) return undefined;
        const revokeArgs = ['proxy', 'ssh-revoke', grant.grantId];
        const proof = signProxySshCall(dir, revokeArgs, Date.now(), grant.grantId);
        const child = spawnElanousSshSync(host, revokeArgs, { [SSH_PROOF_ENV]: proof, ELANOUS_TRACK: PROXY_PRINCIPAL });
        if (child.status !== 0) {
          process.stderr.write('eln proxy revoke: remote revocation was not confirmed; local grant remains active.\n');
          return child.status ?? 1;
        }
        revokeProxyGrant(proxyStateRoot(), principal, Date.now());
        process.stdout.write(`revoked ${principal} locally and remotely\n`);
        return 0;
      }
    }
    const verdict = verifyProxyCaller({ stateRoot: proxyStateRoot() });
    if (!verdict.ok) return undefined;
    const proof = signProxySshCall(dir, args, Date.now(), verdict.grant.grantId);
    const child = spawnElanousSshSync(host, args, { [SSH_PROOF_ENV]: proof, ELANOUS_TRACK: PROXY_PRINCIPAL });
    return child.status ?? 1;
  } catch {
    process.stderr.write('eln: could not forward the Claude OP call over SSH; check the proxy configuration.\n');
    return 1;
  }
}
