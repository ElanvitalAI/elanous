// Apply only to the isolated mutation worker, never to the checkout or the normal scene.
import { plugin } from 'bun';
plugin({
  name: 'win-arm-remove-retry-wait',
  setup(build) {
    build.onLoad({ filter: /[\\/]platform[\\/]windows-uv\.ts$/ }, async ({ path }) => {
      const source = await Bun.file(path).text();
      const line = 'Bun.sleepSync(MOVE_WAIT.everyMs);';
      if (!source.includes(line)) throw new Error('retry wait mutation target missing');
      return { loader: 'ts', contents: source.replace(line, '/* mutation: no retry wait */') };
    });
  },
});
