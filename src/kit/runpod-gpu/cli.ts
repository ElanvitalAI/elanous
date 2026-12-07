import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { parse } from 'yaml';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import type { GpuApproval, GpuPolicy } from './contract.js';
import { runImageTo3d } from './run.js';

const policyPath = resolve(import.meta.dir, '../../../graphs/policies/runpod-mcp-gpu.yaml');

export function registerRunpodGpuCommands(program: Command): void {
  program.command('image-to-3d <image>')
    .description('Generate a Booth Studio GLB on a budget-approved RunPod Serverless endpoint')
    .requiredOption('--approval <line>', 'Approved budget row ID in this Elanous instance')
    .action(async (file: string, options: { approval: string }) => {
      const line = options.approval;
      const root = join(effectiveInstanceRoot(), 'runpod-mcp-gpu');
      const stopped = new AbortController();
      const stop = () => stopped.abort();
      let lease: string | undefined;
      let hold = false;
      try {
        if (!/^[\w-]{1,128}$/.test(line)) throw new Error('invalid approval ID');
        const approval = parse(readFileSync(join(root, 'approved', line + '.yaml'), 'utf8')) as GpuApproval;
        if (approval?.line !== line || !/^[\w-]{1,128}$/.test(approval.endpoint)) throw new Error('approval mismatch');
        const policy = parse(readFileSync(policyPath, 'utf8')) as GpuPolicy;
        const image = Bun.file(file);
        // RunPod /run accepts 10 MB including JSON and base64 overhead.
        if (image.size <= 0 || image.size > 7_000_000) throw new Error('invalid image size');
        const { getSecretAsync } = await import('../../nexus/config/secrets/index.js');
        mkdirSync(join(root, 'consumed'), { recursive: true, mode: 0o700 });
        const leasePath = join(root, 'active-' + approval.endpoint);
        writeFileSync(leasePath, line, { flag: 'wx', mode: 0o600, flush: true });
        lease = leasePath;
        process.on('SIGINT', stop);
        process.on('SIGTERM', stop);
        const result = await runImageTo3d(policy, approval, Buffer.from(await image.arrayBuffer()).toString('base64'), {
          signal: stopped.signal,
          readSecret: async ref => (await getSecretAsync(ref)) ?? null,
          reserve: id => {
            try {
              writeFileSync(join(root, 'consumed', id), '', { flag: 'wx', mode: 0o600, flush: true });
              hold = true;
              return true;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
              throw error;
            }
          },
          record: event => appendFileSync(join(root, 'events.jsonl'), JSON.stringify({ ...event, at: new Date().toISOString(), approval: line }) + '\n', { mode: 0o600, flush: true }),
        });
        hold = !result.ok && result.reason === 'unconfirmed';
        process.stdout.write(JSON.stringify(result) + '\n');
        if (!result.ok) process.exitCode = 1;
      } catch {
        process.stderr.write('RunPod image-to-3D could not run. Check the approved budget row, image and instance ledger.\n');
        process.exitCode = 1;
      } finally {
        if (lease && !hold) rmSync(lease, { force: true });
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
      }
    });
}
