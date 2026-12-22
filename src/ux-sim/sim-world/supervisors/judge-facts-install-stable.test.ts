import { test } from 'bun:test';
import { installProof, evidenceProof, supersessionProof, contentionProof } from './judge-facts-install-stable.js';
test('registry installs preserve facts generations and publication', () => { installProof(); });
test('due evidence changes fail closed', () => { evidenceProof(); });
test('superseded writers and late bodies are fenced', () => { supersessionProof(); });
test('concurrent ticks wait for the cache lock and keep the newer job', contentionProof);
