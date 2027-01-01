// A made-up phone whose secure chip signs: the same kind of key, bytes and signature that an iPhone gives.
import { generateKeyPairSync, sign } from 'node:crypto';
import { keyWords, yesWords, type FingerAsk } from '../../../auth/finger-proof.js';

export function fingerPhone() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' }), { x, y } = publicKey.export({ format: 'jwk' });
  const key = Buffer.concat([Buffer.from([4]), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]).toString('base64');
  const seal = (words: string) => sign('sha256', Buffer.from(words, 'utf8'), privateKey).toString('base64');
  return { given: { key, signature: seal(keyWords(key)) }, yes: (ask: FingerAsk) => ({ number: ask.number, signature: seal(yesWords(ask.number, ask)) }) };
}
