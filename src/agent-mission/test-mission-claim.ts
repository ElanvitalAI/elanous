// External HQ stand-in for mission tests that exercise other behaviour.
export const testMissionClaim = {
  relay: { relay: { url: () => 'http://hq.invalid', token: () => 'synthetic', fetch: (async () => Response.json({ ok: true })) as unknown as typeof fetch } },
};
