import { retireSpot } from './host-sanity.js';

// Internal child entry: the parent owns the journal and writes a receipt only for an explicit success.
const [host, provider, instance] = process.argv.slice(2);
try {
  if (!host || !provider || !instance) throw Error('Missing retirement identity');
  await retireSpot(host, provider, instance);
  console.log('SANITY_RETIRE_RESULT ' + JSON.stringify({ ok: true }));
} catch (error) {
  console.log('SANITY_RETIRE_RESULT ' + JSON.stringify({ ok: false, why: String(error) }));
  process.exitCode = 1;
}
