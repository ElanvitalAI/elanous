import { describe, expect, test } from 'bun:test';
import {
  resolveSelfImplementEngine,
  SELF_IMPLEMENT_ENGINE_ENV,
} from '../../self-implement/stages/si-engine.js';
import {
  normalizeMainShaPin,
  POD_IMAGE_MAIN_SHA_ENV,
  podJobManifest,
  podMainShaPinGate,
  resolvePodSelfImplementEngine,
  verifyPodMainShaImagePin,
} from './self-implement-pod.js';

describe('SI-POD-ENGINE-ENV-PIN (H7 engine env forwarding + main SHA image pin)', () => {
  test('resolveSelfImplementEngine prioritizes explicit > env > configured > legacy', () => {
    expect(resolveSelfImplementEngine('graph', 'legacy', { [SELF_IMPLEMENT_ENGINE_ENV]: 'legacy' })).toBe('graph');
    expect(resolveSelfImplementEngine(undefined, 'legacy', { [SELF_IMPLEMENT_ENGINE_ENV]: 'graph' })).toBe('graph');
    expect(resolveSelfImplementEngine(undefined, 'graph', {})).toBe('graph');
    expect(resolveSelfImplementEngine(undefined, undefined, {})).toBe('legacy');
  });

  test('resolvePodSelfImplementEngine validates explicit and env values fail-closed', () => {
    expect(resolvePodSelfImplementEngine('graph', {})).toBe('graph');
    expect(resolvePodSelfImplementEngine(undefined, { [SELF_IMPLEMENT_ENGINE_ENV]: 'graph' })).toBe('graph');
    expect(resolvePodSelfImplementEngine(undefined, {})).toBeUndefined();
    expect(() =>
      resolvePodSelfImplementEngine(undefined, { [SELF_IMPLEMENT_ENGINE_ENV]: 'typo' }),
    ).toThrow(/invalid ELANOUS_SELF_IMPLEMENT_ENGINE/);
  });

  test('main SHA image pin validates format, matches exact or prefix commits, and fails closed on mismatch or missing commit', () => {
    const fullSha = '03dbcbf7fff91234567890abcdef1234567890ab';
    expect(normalizeMainShaPin(null)).toBeNull();
    expect(normalizeMainShaPin('')).toBeNull();
    expect(normalizeMainShaPin('03dbcbf7fff9')).toBe('03dbcbf7fff9');
    expect(() => normalizeMainShaPin('NOT-A-SHA')).toThrow(/형식 불량/);

    expect(podMainShaPinGate(verifyPodMainShaImagePin(null, null))).toBeNull();
    expect(verifyPodMainShaImagePin('03dbcbf7fff9', fullSha).verdict).toBe('match');
    expect(podMainShaPinGate(verifyPodMainShaImagePin('03dbcbf7fff9', fullSha))).toBeNull();

    const mismatch = verifyPodMainShaImagePin('03dbcbf7fff9', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(mismatch.verdict).toBe('mismatch');
    expect(podMainShaPinGate(mismatch)).toContain('불일치');

    const unobserved = verifyPodMainShaImagePin('03dbcbf7fff9', null);
    expect(unobserved.verdict).toBe('unobserved');
    expect(podMainShaPinGate(unobserved)).toContain('미관측');
  });

  test('podJobManifest carries ELANOUS_SELF_IMPLEMENT_ENGINE and ELANOUS_POD_IMAGE_MAIN_SHA in container env', () => {
    const manifest = podJobManifest({
      name: 'si-h7-test',
      namespace: 'elanous-harness',
      image: 'elanous-harness:local',
      repoUrl: 'https://github.com/example/repo.git',
      args: ['--feature', 'demo'],
      passEnv: [],
      deadlineSeconds: 600, // 출처: unit test fixture
      imageCommit: '03dbcbf7fff91234567890abcdef1234567890ab',
      selfImplementEngine: 'graph',
      imageMainShaPin: '03dbcbf7fff9',
    }) as {
      spec: { template: { spec: { containers: Array<{ env: Array<{ name: string; value?: string }> }> } } };
    };

    const envEntries = manifest.spec.template.spec.containers[0]!.env;
    expect(envEntries).toContainEqual({ name: SELF_IMPLEMENT_ENGINE_ENV, value: 'graph' });
    expect(envEntries).toContainEqual({ name: POD_IMAGE_MAIN_SHA_ENV, value: '03dbcbf7fff9' });
  });
});
