import { describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { debug } from '../debug/log.js';
import type { LogRecord } from '../mss/logging/record.js';
import type { LogSink } from '../mss/logging/sink.js';
import { registerGraphCommands } from './graph-cli.js';
import {
  GRAPH_OBS_CATEGORIES,
  emitGraphDesignEvent,
  emitGraphLoopEvent,
  emitGraphObsEvent,
  emitGraphPublishEvent,
  emitPluginBundleEvent,
  loadGraphObsCategoriesPolicy,
  parseGraphObsCategoriesPolicy,
} from './graph-obs-categories.js';

function captureLogRecords(): { readonly records: LogRecord[]; readonly sink: LogSink } {
  const records: LogRecord[] = [];
  return {
    records,
    sink: {
      name: 'graph-obs-categories-test',
      emit: (rec) => {
        records.push(rec);
      },
    },
  };
}

describe('GRAPH-OBS-CATEGORIES (GAP row 37)', () => {
  test('loads declarative YAML policy for all four observation categories and rejects malformed policies', () => {
    const policy = loadGraphObsCategoriesPolicy();
    expect(Number.isInteger(policy.version)).toBe(true);
    expect([...GRAPH_OBS_CATEGORIES]).toEqual([
      'graph.publish',
      'graph.design',
      'graph.loop',
      'plugin.bundle',
    ]);
    expect(policy.categories['graph.publish']).toContain('validated');
    expect(policy.categories['graph.publish']).toContain('published');
    expect(policy.categories['graph.design']).toContain('revision-proposed');
    expect(policy.categories['graph.loop']).toContain('loop-started');
    expect(policy.categories['plugin.bundle']).toContain('loaded');
    expect(() => parseGraphObsCategoriesPolicy(null)).toThrow();
    expect(() => parseGraphObsCategoriesPolicy({ version: 1, categories: {} })).toThrow();
  });

  test('emits validated records across all four categories and fails closed on undeclared events', () => {
    const { records, sink } = captureLogRecords();
    const off = debug.registerSink(sink);
    try {
      emitGraphPublishEvent('validated', { plugin: 'demo-plugin' });
      emitGraphDesignEvent('revision-proposed', { kind: 'harness' });
      emitGraphLoopEvent('loop-started', { mode: 'fresh' });
      emitPluginBundleEvent('loaded', { bundle: 'demo' });

      expect(records.map((r) => `${r.category}:${r.event}`)).toEqual([
        'graph.publish:validated',
        'graph.design:revision-proposed',
        'graph.loop:loop-started',
        'plugin.bundle:loaded',
      ]);

      expect(() => emitGraphObsEvent('graph.publish', 'not-a-declared-event')).toThrow(
        /undeclared graph observation event/,
      );
      expect(() => emitGraphObsEvent('unknown.cat' as never, 'validated')).toThrow(
        /undeclared graph observation category/,
      );
    } finally {
      off();
    }
  });

  test('graph CLI emits graph.publish rejected on invalid plugin-dir and prints obs-categories JSON', async () => {
    const { records, sink } = captureLogRecords();
    const off = debug.registerSink(sink);
    const stdout: string[] = [];
    const stderr: string[] = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    const origErr = console.error;
    const prevExitCode = process.exitCode;
    process.stdout.write = ((chunk: unknown, encodingOrCb?: unknown, maybeCb?: unknown) => {
      stdout.push(String(chunk));
      const cb = typeof encodingOrCb === 'function' ? encodingOrCb : typeof maybeCb === 'function' ? maybeCb : undefined;
      if (cb) (cb as () => void)();
      return true;
    }) as typeof process.stdout.write;
    console.error = (...args: unknown[]) => {
      stderr.push(args.map(String).join(' '));
    };

    try {
      const program = new Command();
      program.exitOverride();
      registerGraphCommands(program);

      await program.parseAsync(['node', 'eln', 'graph', 'obs-categories', '--json']);
      const parsed = JSON.parse(stdout.join('')) as { version: number; categories: Record<string, string[]> };
      expect(Object.keys(parsed.categories).sort()).toEqual([
        'graph.design',
        'graph.loop',
        'graph.publish',
        'plugin.bundle',
      ]);

      await program.parseAsync(['node', 'eln', 'graph', 'policy-check', '/nonexistent-graph-plugin-dir-xyz']);
      expect(records.some((r) => r.category === 'graph.publish' && r.event === 'rejected')).toBe(true);
      expect(stderr.join('\n')).toContain('graph policy-check:');
    } finally {
      process.stdout.write = origWrite;
      console.error = origErr;
      process.exitCode = prevExitCode ?? 0;
      off();
    }
  });
});
