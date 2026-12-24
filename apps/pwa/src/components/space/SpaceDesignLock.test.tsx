import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { SpaceDesignLock } from './SpaceDesignLock';

test('the card names its purpose and shows loading rather than inventing a choice', () => {
  const client = { fetchResponse: async () => new Response('{}') };
  const html = renderToStaticMarkup(<SpaceDesignLock client={client} spaceId="team" />);
  expect(html).toContain('Design system of this space');
  expect(html).toContain('Loading design systems');
  expect(html).not.toContain('Use for this space');
});
