import { expect, test } from 'bun:test';
import { screenProofForPr } from './pr-screen-proof.js';

test('sensitive capture tags are refused regardless of case or surrounding whitespace', () => {
  const pr = { number: 42, head: 'head-commit', files: ['apps/web/page.tsx'] };
  for (const tag of [' LOGIN ', 'Login-Form', 'Key', 'PASSWORD', 'Passphrase', ' Token ', 'SECRET', 'PERSON', 'Personal-Data', 'PRIVATE-DATA']) {
    const proof = screenProofForPr(pr, {
      captureAtCommit: () => ({ fromCommit: 'head-commit', bytes: 10, tags: [tag] }),
    });
    expect(proof.attached).toBeNull();
    expect(proof.reason).toStartWith('sensitive:');
  }
});
