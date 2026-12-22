import { fleetView, type FleetTelemetry } from '../../domains/fleet-view';
import type { WorkerRegistrySnapshot } from '../worker-registry/types';

export function handleFleetView(req: Request, deps: {
  authorize: () => boolean; snapshot?: () => WorkerRegistrySnapshot; telemetry?: () => FleetTelemetry;
}): Response {
  if (!deps.authorize()) return Response.json({ error: 'unauthorized' }, { status: 401 });
  if (req.method !== 'GET') return Response.json({ error: 'method-not-allowed' }, { status: 405 });
  const { snapshot, telemetry } = deps;
  try {
    if (!snapshot) return Response.json({ error: 'fleet-unavailable' }, { status: 503 });
    return Response.json(fleetView(snapshot(), telemetry?.()));
  } catch {
    // A failed read is not an empty fleet. The client offers retry and drops stale values.
    return Response.json({ error: 'fleet-unavailable' }, { status: 503 });
  }
}
