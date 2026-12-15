import { expect, test } from 'bun:test';
import { SECRETS_VERSION, type SecretsFile } from '../types.js';
import { decodeSecrets, serializeSecrets } from './dpapi-envelope.js';

test('protected values round trip while legacy values preserve a literal envelope prefix', () => {
  const transform = (bytes: Uint8Array) => Buffer.from(bytes).reverse();
  const adapter = { available: () => true, protect: transform, unprotect: transform };
  const file: SecretsFile = { version: SECRETS_VERSION, secrets: { fixture: 'dpapi:v1:legacy-prefix' } };
  const protectedFile = JSON.parse(serializeSecrets(file, adapter));
  expect(protectedFile.secrets.fixture === file.secrets.fixture).toBe(false);
  expect(decodeSecrets(protectedFile.secrets, protectedFile.protection, adapter).fixture === file.secrets.fixture).toBe(true);
  expect(decodeSecrets(file.secrets, undefined)).toBe(file.secrets);
});
