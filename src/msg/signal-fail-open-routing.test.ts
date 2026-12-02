import { describe, expect, test } from 'bun:test';
import {
  auditAllowlistFiltersNoSilentDrop,
  loadSignalFailOpenRoutingPolicy,
  routeSignalFailOpen,
  routeSignalsBatchFailOpen,
} from './signal-fail-open-routing.js';

describe('SIGNAL-FAIL-OPEN-ROUTING', () => {
  test('loads declarative policy and enforces allowSilentDropOnUnknown=false', () => {
    const policy = loadSignalFailOpenRoutingPolicy();
    expect(policy.schema).toBe(1);
    expect(policy.unknownRouteBucket).toBe('top_priority_check');
    expect(policy.unknownWakeRetryCount).toBe(2);
    expect(policy.unknownWakeAlertEnabled).toBe(true);
    expect(policy.allowSilentDropOnUnknown).toBe(false);
  });

  test('routes unknown source and agent_status=unknown to top_priority_check (never dropped) and unknown wake to retry_and_alert', () => {
    const unknownSrc = routeSignalFailOpen({
      id: 'sig-1',
      source: 'new-channel-v2',
      agentStatus: 'working',
      wakeResult: 'delivered',
    });
    expect(unknownSrc.dropped).toBe(false);
    expect(unknownSrc.action).toBe('top_priority_check');
    expect(unknownSrc.routeBucketKo).toBe('최우선 확인');
    expect(unknownSrc.reasons).toEqual(['unknown_source']);

    const unknownStatus = routeSignalFailOpen({
      id: 'sig-2',
      source: 'msg-bus',
      agentStatus: 'unknown',
      wakeResult: 'delivered',
    });
    expect(unknownStatus.dropped).toBe(false);
    expect(unknownStatus.action).toBe('top_priority_check');
    expect(unknownStatus.reasons).toEqual(['unknown_agent_status']);

    const unknownWake = routeSignalFailOpen({
      id: 'sig-3',
      source: 'els',
      agentStatus: 'idle',
      wakeResult: 'unknown',
    });
    expect(unknownWake.dropped).toBe(false);
    expect(unknownWake.action).toBe('retry_and_alert');
    expect(unknownWake.retryCount).toBe(2);
    expect(unknownWake.emitAlert).toBe(true);
    expect(unknownWake.reasons).toEqual(['unknown_wake_outcome']);

    const known = routeSignalFailOpen({
      id: 'sig-4',
      source: 'nexus',
      agentStatus: 'working',
      wakeResult: 'delivered',
    });
    expect(known.dropped).toBe(false);
    expect(known.action).toBe('normal_dispatch');
  });

  test('batch router drops zero signals and prioritizes retry_and_alert and top_priority_check ahead of normal_dispatch', () => {
    const batch = routeSignalsBatchFailOpen([
      { id: 'sig-normal', source: 'nexus', agentStatus: 'idle', wakeResult: 'delivered' },
      { id: 'sig-unknown-status', source: 'msg-bus', agentStatus: 'unknown', wakeResult: 'delivered' },
      { id: 'sig-unknown-wake', source: 'els', agentStatus: 'waiting', wakeResult: 'unknown' },
    ]);

    expect(batch.total).toBe(3);
    expect(batch.droppedCount).toBe(0);
    expect(batch.retryAndAlertCount).toBe(1);
    expect(batch.topPriorityCount).toBe(1);
    expect(batch.normalCount).toBe(1);
    expect(batch.orderedIds).toEqual([
      'sig-unknown-wake',
      'sig-unknown-status',
      'sig-normal',
    ]);
  });

  test('static allowlist audit flags drop/ignore dispositions and passes fail-open routing dispositions', () => {
    const audit = auditAllowlistFiltersNoSilentDrop([
      { filterName: 'inbox-source-filter', allowedValues: ['msg-bus'], onUnmatched: 'route_top_priority' },
      { filterName: 'wake-outcome-filter', allowedValues: ['delivered'], onUnmatched: 'retry_and_alert' },
      { filterName: 'bad-drop-filter', allowedValues: ['cli'], onUnmatched: 'drop' },
      { filterName: 'bad-ignore-filter', allowedValues: ['pwa'], onUnmatched: 'ignore' },
    ]);

    expect(audit.ok).toBe(false);
    expect(audit.violations.map((v) => v.filterName)).toEqual([
      'bad-drop-filter',
      'bad-ignore-filter',
    ]);

    const clean = auditAllowlistFiltersNoSilentDrop([
      { filterName: 'inbox-source-filter', allowedValues: ['msg-bus'], onUnmatched: 'route_top_priority' },
    ]);
    expect(clean.ok).toBe(true);
    expect(clean.violations).toEqual([]);
  });
});
