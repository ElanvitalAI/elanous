#!/usr/bin/env bun
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import {
  GUIDE_IDENTITY_POLICY,
  produceWindowsSetupGuide,
  type GuideVideoAdapters,
} from '../src/video-pipeline/setup-guide.js';

const [policyFile, runId, ...extra] = process.argv.slice(2);
if (!policyFile || !runId || extra.length) {
  console.error('Usage: bun scripts/windows-setup-video.ts <policy.yaml> <run-id>');
  process.exit(2);
}

try {
  const policy = parse(readFileSync(policyFile, 'utf8')) as {
    maxCredits: number;
    adapterCommand: string[];
    timeoutMs: number;
  };
  if (!Array.isArray(policy?.adapterCommand) || policy.adapterCommand.length === 0 ||
      policy.adapterCommand.some(arg => typeof arg !== 'string' || !arg.trim()) ||
      !Number.isSafeInteger(policy.timeoutMs) || policy.timeoutMs <= 0) {
    throw new Error('Policy requires adapterCommand (an executable and optional arguments) and a positive timeoutMs.');
  }

  const [executable, ...args] = policy.adapterCommand;
  function call<K extends keyof GuideVideoAdapters>(
    operation: K,
    input: unknown,
  ): ReturnType<GuideVideoAdapters[K]> {
    const child = spawnSync(executable!, [...args, operation], {
      input: JSON.stringify({ runId, input }),
      encoding: 'utf8',
      timeout: policy.timeoutMs,
      killSignal: 'SIGKILL',
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    if (child.error || child.status !== 0) {
      throw new Error(`${operation} adapter failed (${child.error?.name ?? child.signal ?? child.status}). Check the adapter logs.`);
    }
    try {
      return Promise.resolve(JSON.parse(child.stdout)) as ReturnType<GuideVideoAdapters[K]>;
    } catch {
      throw new Error(`${operation} adapter returned invalid JSON.`);
    }
  }

  const result = await produceWindowsSetupGuide({
    script: (sources) => call('script', { sources, identityPolicy: GUIDE_IDENTITY_POLICY }),
    firecrawl: (script) => call('firecrawl', script),
    recordBrowser: (script) => call('recordBrowser', script),
    recordPty: (script) => call('recordPty', script),
    quoteClip: (prompt) => call('quoteClip', { prompt }),
    generateClip: (prompt, maxCredits, clipIndex) => call('generateClip', { prompt, maxCredits, clipIndex }),
    narrate: (text) => call('narrate', { text }),
    assemble: (input) => call('assemble', input),
    approve: (card) => call('approve', card),
    publish: (input) => call('publish', input),
  }, { maxCredits: policy.maxCredits, runId }, (stage) => console.error(JSON.stringify({ runId, stage })));
  console.log(JSON.stringify(result));
  process.exitCode = result.status === 'published' ? 0 : 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
