import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { enrollmentPolicy } from './enrollment-policy.js';
/** Public keys are integrity-sensitive: reject symlinks, other owners and shared permissions. */
export function loadRelayIssuerPublicKeys(file: string): ReadonlyMap<string, string> {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const st = fstatSync(fd);
        if (!st.isFile() || (st.mode & 0o077) !== 0 || (process.getuid && st.uid !== process.getuid()) || st.nlink !== 1 || st.size > enrollmentPolicy.maxBodyBytes)
            throw new Error('issuer public keys require an owner-only regular file');
        const data = JSON.parse(readFileSync(fd, 'utf8'));
        if (!data || Array.isArray(data) || typeof data !== 'object')
            throw new Error('invalid issuer public keys');
        const result = new Map<string, string>();
        for (const [id, key] of Object.entries(data)) {
            if (!/^[A-Za-z0-9._-]{1,64}$/.test(id) || typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key) || Buffer.from(key, 'base64url').toString('base64url') !== key)
                throw new Error('invalid issuer public keys');
            result.set(id, key);
        }
        if (!result.size)
            throw new Error('issuer public keys are empty');
        return result;
    }
    finally {
        closeSync(fd);
    }
}
