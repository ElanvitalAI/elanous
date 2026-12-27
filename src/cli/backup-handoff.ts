// Desktop gives the child a one-use wrapping key over stdin. Even captured stdout contains only ciphertext.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export function wrapRecovery(text: string, input: string): string {
  if (!text) throw new Error('BACKUP_RECOVERY_INVALID');
  const key = Buffer.from(input.trim(), 'base64');
  if (key.length !== 32) throw new Error('BACKUP_RECOVERY_KEY_INVALID');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  return Buffer.concat([iv, cipher.update(text), cipher.final(), cipher.getAuthTag()]).toString('base64');
}

export function recoveryReceiver() {
  const key = randomBytes(32);
  return { input: key.toString('base64'), open(value: string) {
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length < 28) throw new Error('BACKUP_RECOVERY_INVALID');
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString();
  } };
}
