import { expect, test } from 'bun:test';
import { estimate, parseShotlist, shots, type Brief } from './shotlist.js';
import { directorPolicy, type BrainPort } from './brain-codex.js';
import { createDirector, type DirectorProvider } from './director.js';

const brief: Brief = {
  goal: '신상품 15초 세로 광고',
  seconds: 15,
  aspect: '9:16',
  photo: 'product.png',
  brand: {
    primary: '#113355',
    secondary: '#224466',
    highlight: '#ffaa00',
    titleFont: 'Pretendard',
    bodyFont: 'Noto Sans',
  },
  locale: 'ko',
};

const providers: DirectorProvider[] = [
  { provider: 'higgsfield', source: 'own-key', rate: 0.04, durations: [4, 5, 8, 10, 15] },
];

function makeReply(durs: number[], overrides?: { provider?: string; est_usd?: number }) {
  const provider = overrides?.provider ?? 'higgsfield';
  let idx = 0;
  return JSON.stringify({
    scenes: [1, 2, 3].map((s) => ({
      id: `s${s}`,
      shots: [1, 2].map((k) => {
        const n = idx++;
        return {
          id: `s${s}-${k}`,
          dur_s: durs[n]!,
          camera: { move: 'push-in', lens: '35mm', framing: 'close-up' },
          action: `장면 ${s} 샷 ${k} 연출`,
          vo: `내레이션 ${s}-${k}`,
          prompt: `Cinematic product shot ${s}-${k} for Higgsfield`,
          pick: { provider, est_usd: overrides?.est_usd ?? 999.99 },
        };
      }),
    })),
  });
}

test('retries once when first length sum is wrong, then accepts valid board and recomputes est_usd locally', async () => {
  const prompts: string[] = [];
  const attemptsSeen: [number, number][] = [];
  const replies = [makeReply([2, 2, 2.5, 2.5, 2.5, 2.5]), makeReply([2, 2.5, 2.5, 3, 2, 3])];
  const brain: BrainPort = async (prompt) => {
    prompts.push(prompt);
    return { status: 'ready', text: replies.shift()! };
  };

  const director = createDirector({ brain, policy: directorPolicy });
  const outcome = await director.direct(brief, providers, new AbortController().signal, {
    onAttempt: (n, max) => attemptsSeen.push([n, max]),
  });

  expect(outcome.status).toBe('directed');
  if (outcome.status !== 'directed') throw new Error('expected directed');
  expect(outcome.attempts).toBe(2);
  expect(attemptsSeen).toEqual([
    [1, directorPolicy.max_attempts],
    [2, directorPolicy.max_attempts],
  ]);
  expect(prompts[0]).toContain(brief.goal);
  expect(prompts[0]).toContain('#113355');
  expect(prompts[0]).toContain('Pretendard');
  expect(prompts[0]).toContain('higgsfield');
  expect(prompts[1]).toContain('brief.seconds');

  const parsed = parseShotlist(outcome.board);
  expect(parsed.ok).toBe(true);
  expect(outcome.board.scenes).toHaveLength(directorPolicy.scenes);
  const allShots = shots(outcome.board);
  expect(allShots).toHaveLength(directorPolicy.shots);
  expect(allShots.reduce((sum, s) => sum + s.dur_s, 0)).toBe(15);
  expect(allShots[0]!.prompt).toBe('Cinematic product shot 1-1 for Higgsfield');
  expect(allShots[0]!.vo).toBe('내레이션 1-1');
  for (const shot of allShots) {
    expect(shot.pick.est_usd).toBe(estimate('own-key', shot.dur_s, 0.04));
    expect(shot.pick.est_usd).not.toBe(999.99);
  }
});

test('accepts higgsfield shot blocks through skill-bridge and marks malformed blocks for human review', async () => {
  const block = (index: number, valid = true) => `### Shot ${index}
## 장르 식별
Product launch

## 5축 분석 (한국어)
**① 톤·감정**: 집중 / 기대
**③ 구조**: ${index === 1 ? 'hook' : index === 4 ? 'climax' : 'buildup'}
**④ 후킹 포인트**: The product catches the light
**⑤ 시네마틱 디테일**:
  - 카메라: push-in / close-up
  - 렌즈: 50mm
  - 조명: soft daylight
  - 색감: clean neutral
  - 텍스처: fine grain

## English Prompt (Higgsfield-ready)
A product launch shot ${index}

## Higgsfield 설정
${valid ? `- **모델**: model-${index}\n` : ''}- **Aspect ratio**: 9:16
- **Duration**: 5s
- **Audio**: No
`;
  const brain: BrainPort = async () => ({
    status: 'ready',
    text: [block(1), block(2), block(3), block(4, false)].join('\n'),
  });
  const outcome = await createDirector({ brain, policy: directorPolicy }).direct(
    brief,
    providers,
    new AbortController().signal,
  );

  expect(outcome.status).toBe('directed');
  if (outcome.status !== 'directed') throw new Error('expected directed');
  expect(outcome.board.shotlist).toBe(1);
  expect(shots(outcome.board)).toHaveLength(3);
  expect(shots(outcome.board).every((shot) => shot.capture?.kind === 'generated')).toBe(true);
  expect(outcome.excludedShots).toEqual([{ index: 4, reason: '모델' }]);
  expect(outcome.humanConfirmationRequired).toBe(true);
  expect(parseShotlist(outcome.board).ok).toBe(true);
});

test('falls back to template with named reason when both attempts fail or provider is unknown', async () => {
  let calls = 0;
  const badProviderBrain: BrainPort = async () => {
    calls++;
    return { status: 'ready', text: makeReply([2, 2.5, 2.5, 3, 2, 3], { provider: 'runway' }) };
  };

  const director = createDirector({ brain: badProviderBrain, policy: directorPolicy });
  const outcome = await director.direct(brief, providers, new AbortController().signal);
  expect(calls).toBe(directorPolicy.max_attempts);
  expect(outcome.status).toBe('fallback');
  if (outcome.status !== 'fallback') throw new Error('expected fallback');
  expect(outcome.reason).toBe('invalid');
  expect(parseShotlist(outcome.board).ok).toBe(true);
  expect(outcome.board.scenes).toHaveLength(directorPolicy.scenes);
  expect(shots(outcome.board)).toHaveLength(directorPolicy.shots);
});

test('enforces scene and shot count from policy and caps retries on wrong structure', async () => {
  const twoScenesBrain: BrainPort = async () => ({
    status: 'ready',
    text: JSON.stringify({
      scenes: [
        {
          id: 's1',
          shots: [
            {
              id: 's1-1',
              dur_s: 7.5,
              camera: { move: 'push-in', lens: '35mm', framing: 'wide' },
              action: '첫 장면',
              vo: '하나',
              prompt: 'First prompt',
              pick: { provider: 'higgsfield' },
            },
          ],
        },
        {
          id: 's2',
          shots: [
            {
              id: 's2-1',
              dur_s: 7.5,
              camera: { move: 'locked', lens: '50mm', framing: 'close-up' },
              action: '둘째 장면',
              vo: '둘',
              prompt: 'Second prompt',
              pick: { provider: 'higgsfield' },
            },
          ],
        },
      ],
    }),
  });
  const outcome = await createDirector({ brain: twoScenesBrain, policy: directorPolicy }).direct(
    brief,
    providers,
    new AbortController().signal,
  );
  expect(outcome.status).toBe('fallback');
  if (outcome.status === 'fallback') expect(outcome.reason).toBe('invalid');
});

test('returns cancelled when user aborts signal, and fallback timeout when director deadline expires', async () => {
  const ac = new AbortController();
  const hangingBrain: BrainPort = async (_p, _s, _i, signal) =>
    await new Promise((resolve) => {
      signal?.addEventListener('abort', () => resolve({ status: ac.signal.aborted ? 'cancelled' : 'timeout' }), {
        once: true,
      });
    });

  const cancelPromise = createDirector({ brain: hangingBrain, policy: directorPolicy }).direct(brief, providers, ac.signal);
  setTimeout(() => ac.abort(), 15);
  expect(await cancelPromise).toEqual({ status: 'cancelled' });

  const timeoutOutcome = await createDirector({
    brain: async () => ({ status: 'timeout' }),
    policy: directorPolicy,
  }).direct(brief, providers, new AbortController().signal);
  expect(timeoutOutcome.status).toBe('fallback');
  if (timeoutOutcome.status === 'fallback') expect(timeoutOutcome.reason).toBe('timeout');
});

test('director-timeout-fallback when the brain answers cancelled on deadline', async () => {
  const brain: BrainPort = (_prompt, _schema, _image, signal) =>
    new Promise((resolve) => {
      signal!.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true });
    });
  const result = await createDirector({ brain, policy: { ...directorPolicy, timeout_s: 1 } })
    .direct(brief, providers, new AbortController().signal);
  expect(result.status).toBe('fallback');
  if (result.status === 'fallback') {
    expect(result.reason).toBe('timeout');
    expect(parseShotlist(result.board).ok).toBe(true);
  }
});

test('empty video providers cannot authorize the first policy provider', async () => {
  let calls = 0;
  const brain: BrainPort = async () => {
    calls++;
    return { status: 'ready', text: makeReply([2, 2.5, 2.5, 3, 2, 3]) };
  };
  const result = await createDirector({ brain }).direct(brief, [], new AbortController().signal);
  expect(result.status).toBe('fallback');
  expect(calls).toBe(0);
  if (result.status === 'fallback') {
    expect(result.reason).toBe('no-provider');
    expect(parseShotlist(result.board).ok).toBe(true);
    expect(shots(result.board).every((shot) => shot.pick.est_usd === null)).toBe(true);
  }
});
