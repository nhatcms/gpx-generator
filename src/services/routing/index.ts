import type { RoutePoint } from '../../core/types';
import { cumulativeDistance } from '../../core/geo';
import { loadConfig, type ServiceConfig } from '../config';
import { OrsProvider } from './openrouteservice';
import type { RouteRequest, RouteResponse, RoutingProvider } from './types';
import { routeCacheKey, type CacheStore, MemoryCache } from '../cache';

export {
  OrsProvider,
  ORS_PROFILES,
  ORS_SURFACE_NAMES,
  ORS_WAYTYPE_NAMES,
  expandExtraInfo,
  expandSurfaces,
  parseGeoJsonCoordinates,
  toOrsCoordinates,
} from './openrouteservice';
export * from './types';

export function createRoutingProvider(config: ServiceConfig = loadConfig()): RoutingProvider {
  return new OrsProvider({
    baseUrl: config.orsUrl,
    ...(config.orsApiKey ? { apiKey: config.orsApiKey } : {}),
  });
}

/** Tìm đường có cache. Cache route không hết hạn — mạng đường đổi rất chậm. */
export async function routeWithCache(
  provider: RoutingProvider,
  req: RouteRequest,
  cache: CacheStore = new MemoryCache(),
): Promise<RouteResponse> {
  const key = routeCacheKey(req.waypoints, req.mode, provider.name);
  const cached = await cache.get<RouteResponse>('routes', key);
  if (cached) return cached;

  const result = await provider.route(req);
  await cache.set('routes', key, result);
  return result;
}

/** Chuyển geometry thành RoutePoint có khoảng cách tích luỹ và surface. */
export function toRoutePoints(response: RouteResponse): RoutePoint[] {
  const distances = cumulativeDistance(response.geometry);
  return response.geometry.map((p, i) => {
    const surface = response.surfaces?.[i];
    const wayType = response.wayTypes?.[i];
    return {
      lat: p.lat,
      lon: p.lon,
      distance: distances[i]!,
      ...(surface ? { surface } : {}),
      ...(wayType ? { wayType } : {}),
    };
  });
}
