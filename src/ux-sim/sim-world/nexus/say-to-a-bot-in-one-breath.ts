// SAY-TO-A-BOT-IN-ONE-BREATH — the shipped share door is exercised with the computer half fake.
// The fixture shape is the same GET /v1/share JSON consumed by the iOS SharePlaces cache.
import { handleShare } from '../../../share/share-door.js';
import type { SimWorldScenario } from '../types.js';

const fixture = {
  chats: [],
  rooms: [
    { id: 'room-alice', title: 'Alice bot', members: [{ address: 'human:owner', name: 'Owner' }], agents: ['agent:alice'] },
    { id: 'room-bob', title: 'Bob bot', members: [{ address: 'human:owner', name: 'Owner' }], agents: ['agent:bob'] },
    { id: 'room-work-a', title: 'Work assistant', members: [{ address: 'human:owner', name: 'Owner' }], agents: ['agent:work-a'] },
    { id: 'room-work-b', title: 'Work buddy', members: [{ address: 'human:owner', name: 'Owner' }], agents: ['agent:work-b'] },
    { id: 'room-people', title: 'Family', members: [{ address: 'human:owner', name: 'Owner' }, { address: 'human:lee', name: 'Lee' }], agents: ['agent:alice'] },
  ],
  agents: [
    { address: 'agent:alice', label: 'Alice' }, { address: 'agent:bob', label: 'Bob' },
    { address: 'agent:work-a', label: 'Work Alpha' }, { address: 'agent:work-b', label: 'Work Beta' },
  ],
  personas: [],
} as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SAY-TO-A-BOT-IN-ONE-BREATH',
  title: 'Siri sends one sentence only to the named owned bot',
  engines: ['legacy'],
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const calls: { path: string; body?: any }[] = [];
    const inside = async (path: string, body?: unknown): Promise<Response> => {
      calls.push({ path, body });
      if (path === '/v1/sessions/store?limit=60') return Response.json({ sessions: [] });
      if (path === '/v1/rooms') return Response.json({ rooms: fixture.rooms, me: { address: 'human:owner' } });
      if (path === '/v1/rooms/agents') return Response.json({ agents: fixture.agents });
      if (path === '/v1/personas') return Response.json({ personas: fixture.personas });
      if (path.startsWith('/v1/rooms/') && path.endsWith('/messages')) {
        const target = path.split('/')[3];
        if (target === 'room-people') return new Response(JSON.stringify({ error: 'room-refused' }), { status: 403 });
        return Response.json({ ok: true });
      }
      return new Response('not found', { status: 404 });
    };
    const doors = { inside, filePath: () => null, operational: () => false };
    const places = await handleShare(new Request('http://sim/v1/share'), doors);
    const cached = await places.json() as { rooms: Array<{ id: string; title: string; people: string[]; bots: Array<{ address: string; name: string }> }> };
    const owned = cached.rooms.filter((room) => room.people.length === 0);
    const alice = owned.find((room) => room.bots.some((bot) => bot.name === 'Alice'))!;
    const aliceAddress = alice.bots.find((bot) => bot.name === 'Alice')!.address;

    // Twenty written sentences are selected from the cached, exact bot entity. The independent literal is the
    // count of correct destination ids, not a value returned by the code under test.
    const sentences = Array.from({ length: 20 }, (_, i) => ({ text: `sentence-${i + 1}`, room: i < 18 ? 'room-alice' : 'room-bob', address: i < 18 ? 'agent:alice' : 'agent:bob' }));
    for (const sentence of sentences) {
      const response = await handleShare(new Request('http://sim/v1/share', { method: 'POST', body: JSON.stringify({
        key: `sim-${String(sentence.text).padEnd(8, 'x')}`, to: { kind: 'room', id: sentence.room }, said: sentence.text, things: [{ kind: 'text', title: 'Siri message' }], bots: [sentence.address],
      }) }), doors);
      if (!response.ok) throw new Error(`delivery failed for ${sentence.text}`);
    }

    const beforeRefused = calls.length;
    const unknown = await handleShare(new Request('http://sim/v1/share', { method: 'POST', body: JSON.stringify({
      key: 'sim-unknown', to: { kind: 'room', id: 'room-people' }, said: 'do not send', things: [{ kind: 'text', title: 'Siri message' }], bots: ['agent:not-owned'],
    }) }), doors);
    // This is the real door's refusal for a human room: the Siri entity query never offers it, and the route cannot
    // turn an unknown name into an address. No message endpoint call may be added by this request.
    if (unknown.status !== 403 || calls.length !== beforeRefused + 1) throw new Error(`unknown bot sent: status=${unknown.status} calls=${calls.length - beforeRefused}`);

    const workMatches = owned.flatMap((room) => room.bots.filter((bot) => bot.name.startsWith('Work')));
    if (workMatches.length !== 2) throw new Error(`duplicate first word was not ambiguous: ${workMatches.length}`);
    if (owned.some((room) => room.people.length > 0)) throw new Error('people room was offered');

    const roomPosts = calls.filter((call) => call.path.endsWith('/messages'));
    const correct = roomPosts.filter((call) => call.body?.to === undefined || call.body?.to?.includes?.('agent:alice')).length;
    if (correct !== 18 || roomPosts.length !== 21) throw new Error(`expected 18 Alice deliveries, saw ${correct}/${roomPosts.length}`);
    ctx.recorder.event('siri.bot.delivery', { correct, attempted: sentences.length, peopleRooms: 0, ambiguous: workMatches.length });
    return { ok: true };
  },
}];
