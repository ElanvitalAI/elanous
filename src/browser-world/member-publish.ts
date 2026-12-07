import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
// DESKTOP-STARTUP-LAZY-PUBLISH: the desktop main bundle imports this port; a static import pulled the CLI → user-config → llm
// chain into Electron's module load, where Bun-only `import.meta.dir` is undefined and the app died before its first window.
import type { MemberFilePublishDeps } from '../cli/member-file-quick-publish.js';
import type { WorldPorts } from './bridge.js';

export function memberPagePublishPort(configDir: string, deps?: MemberFilePublishDeps): NonNullable<WorldPorts['publishMemberPage']> {
  return async ({ handle, text }) => {
    const staging = await mkdtemp(join(configDir, 'member-page-'));
    try {
      const filePath = join(staging, 'page.txt');
      await writeFile(filePath, text, { mode: 0o600 });
      const { publishMemberFile } = await import('../cli/member-file-quick-publish.js');
      const result = await publishMemberFile({ configDir, filePath, handle, deps });
      return { ok: true, text: result.url };
    } catch {
      return { ok: false, code: 'member-publish-failed', text: 'Member file publishing failed. Check the test handle, page content, and publisher configuration.' };
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  };
}
