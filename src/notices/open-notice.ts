// What the phone does with a locked notice, for tests: the same steps as apps/ios/ElanousiOS/NoticeOpener/LockedNotice.swift (RFC 8291).
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';

export function phoneKey(privateKey?: Buffer, auth = randomBytes(16)) {
  const key = createECDH('prime256v1');
  if (privateKey) key.setPrivateKey(privateKey); else key.generateKeys();
  const mine = key.getPublicKey();
  const derive = (secret: Uint8Array, salt: Uint8Array, info: Buffer, bytes: number) => Buffer.from(hkdfSync('sha256', secret, salt, info, bytes));
  return {
    keys: { p256dh: mine.toString('base64url'), auth: auth.toString('base64url') },
    open(block: string): string {
      const all = Buffer.from(block, 'base64url'), salt = all.subarray(0, 16), length = all[20]!, theirs = all.subarray(21, 21 + length), body = all.subarray(21 + length);
      const secret = derive(key.computeSecret(theirs), auth, Buffer.concat([Buffer.from('WebPush: info\0'), mine, theirs]), 32);
      const lock = createDecipheriv('aes-128-gcm', derive(secret, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), derive(secret, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
      lock.setAuthTag(body.subarray(-16));
      const plain = Buffer.concat([lock.update(body.subarray(0, -16)), lock.final()]);
      return plain.subarray(0, plain.lastIndexOf(2)).toString('utf8');
    },
  };
}
