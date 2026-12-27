import { strict as assert } from 'node:assert';
import { test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { PAGE_SIGN_IN_EVIDENCE_SCRIPT } from './browser-signin-evidence.js';

test('the shipped page sign-in script is plain JavaScript and sees only document controls', () => {
  for (const [html, signIn, signOut] of [
    ['<a href="/login">Log in</a>', true, false],
    ['<a href="/auth/callback">Continue</a>', false, false],
    ['<button>Log out</button>', false, true],
    ['<p>Log in</p>', false, false],
  ] as const) {
    const dom = new JSDOM(`<main>${html}</main>`, { url: 'https://mail.example/inbox', runScripts: 'outside-only' });
    try {
      const evidence = dom.window.eval(PAGE_SIGN_IN_EVIDENCE_SCRIPT) as { signIn: boolean; signOut: boolean; anchors: string[] };
      assert.equal(evidence.signIn, signIn);
      assert.equal(evidence.signOut, signOut);
      assert(Array.isArray(evidence.anchors));
    } finally { dom.window.close(); }
  }
});
