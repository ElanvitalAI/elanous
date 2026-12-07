import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { RemoteBrowserConnect } from './browser-fleet-remote.js';
import { BROWSER_FLEET_LINE, type RemoteBrowserEvent } from './browser-fleet-watch.js';

export const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

export type BrowserActorWireEvent =
  | Extract<RemoteBrowserEvent, { type: 'progress' }>
  | { readonly type: 'frame'; readonly png: string }
  | { readonly type: 'result'; readonly ok: boolean; readonly summary: string };

export function createSshBrowserConnect(opts: {
  screenshotDir: string;
  timeoutMs: number;
  maxScreenshotBytes: number;
}): RemoteBrowserConnect {
  return (host, input) => {
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(host)) throw new Error('Invalid browser host SSH alias.');
    const child = spawn('ssh', ['-T', '-o', 'BatchMode=yes', host, 'elanous work browser actor'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let failure: Error | undefined;
    child.on('error', (error) => { failure = error; });
    child.stdin.on('error', (error) => { failure = error; });
    child.stdin.write(JSON.stringify({ url: input.url, goal: input.goal }) + '\n');
    const timer = setTimeout(() => {
      failure = new Error('Remote browser actor timed out.');
      child.kill();
    }, opts.timeoutMs);
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });

    async function* events(): AsyncGenerator<RemoteBrowserEvent> {
      let artifact: { path: string; sha256: string } | undefined;
      try {
        for await (const line of lines) {
          if (!line.startsWith(BROWSER_FLEET_LINE)) continue;
          if (line.length > Math.ceil(opts.maxScreenshotBytes * 4 / 3) + 1024) throw new Error('Remote browser frame exceeded the policy limit.');
          const event = JSON.parse(line.slice(BROWSER_FLEET_LINE.length)) as BrowserActorWireEvent;
          if (event.type === 'progress') {
            yield event;
          } else if (event.type === 'frame' && typeof event.png === 'string') {
            const bytes = Buffer.from(event.png, 'base64');
            if (bytes.length > opts.maxScreenshotBytes || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
              throw new Error('Invalid remote browser PNG frame.');
            }
            await mkdir(opts.screenshotDir, { recursive: true, mode: 0o700 });
            const path = join(opts.screenshotDir, `${randomUUID()}.png`);
            await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
            artifact = { path, sha256: createHash('sha256').update(bytes).digest('hex') };
            yield { type: 'frame', path };
          } else if (event.type === 'result' && typeof event.ok === 'boolean' && typeof event.summary === 'string') {
            yield {
              type: 'result',
              result: {
                ok: event.ok && !!artifact,
                summary: event.ok && !artifact ? 'Remote browser returned no screenshot.' : event.summary,
                ...(artifact ? { artifacts: [artifact], evidence: [artifact.path] } : {}),
              },
            };
            return;
          } else {
            throw new Error('Invalid remote browser event.');
          }
        }
        if (failure) throw failure;
      } finally {
        clearTimeout(timer);
        lines.close();
        child.stdin.end();
        child.kill();
      }
    }

    return {
      events: events(),
      inbox(command) {
        if (child.stdin.writable) child.stdin.write(JSON.stringify(command) + '\n');
      },
    };
  };
}
