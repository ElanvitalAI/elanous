// The Nexus process publishes its own memory, not a sum of host process RSS.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface NexusMemoryFact {
  pid: number;
  at: string;
  startedAt: string;
  rssBytes: number;
  heapUsedBytes: number;
  heapTotalBytes: number;
}

export function writeNexusMemoryFact(root: string, startedAt: string): void {
  const memory = process.memoryUsage();
  const fact: NexusMemoryFact = { pid: process.pid, at: new Date().toISOString(), startedAt,
    rssBytes: memory.rss, heapUsedBytes: memory.heapUsed, heapTotalBytes: memory.heapTotal };
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const path = join(root, 'memory-fact.json');
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(fact), { mode: 0o600 });
  renameSync(tmp, path);
}

export function startNexusMemoryPublisher(root: string, startedAt: string): () => void {
  const publish = () => { try { writeNexusMemoryFact(root, startedAt); } catch { /* best effort */ } };
  publish();
  const timer = setInterval(publish, 60_000);
  timer.unref();
  return () => { clearInterval(timer); try { removeNexusMemoryFact(root); } catch { /* best effort */ } };
}

export function readNexusMemoryFact(root: string, now: Date): NexusMemoryFact | null {
  try {
    const fact = JSON.parse(readFileSync(join(root, 'memory-fact.json'), 'utf8')) as NexusMemoryFact;
    const age = now.getTime() - Date.parse(fact.at);
    if (!Number.isFinite(age) || age < 0 || age > 120_000 || !Number.isInteger(fact.pid) || fact.pid <= 0 ||
        !Number.isFinite(Date.parse(fact.startedAt)) || Date.parse(fact.startedAt) > Date.parse(fact.at) ||
        ![fact.rssBytes, fact.heapUsedBytes, fact.heapTotalBytes].every(n => Number.isFinite(n) && n >= 0)) return null;
    return fact;
  } catch { return null; }
}

export function removeNexusMemoryFact(root: string): void {
  rmSync(join(root, 'memory-fact.json'), { force: true });
}
