# @elanous/browser

Private preparation package; not published. Bun/TypeScript consumers get verb methods
and argument types generated from the existing desktop browser catalog schemas:

```ts
import { createBrowser } from './packages/elanous-browser/index.ts';
import { localBrowserTransport } from './src/browser-sdk/local.ts';
const browser = createBrowser(localBrowserTransport());
const result = await browser.state();
if (!result.ok) throw new Error(String(result.output ?? result.code));
```

Graph `code` nodes can use the same imports in their Bun script and print a single
JSON result. Installed package consumers use `@elanous/browser` and supply an
existing tool transport. The local adapter validates arguments and preserves
runtime consent, discovery, timeouts, receipts and failure codes. It does not retry
mutations or resume a human handoff. Inspect `ok` before the next step.

Regenerate with `bun scripts/generate-browser-sdk.ts`. Results remain runtime
records because the catalog currently declares input schemas only.
