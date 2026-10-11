import type { RoutePoint } from '../../core/types';
import { loadConfig, type ServiceConfig } from '../config';
import { OpenTopoDataProvider, selectSamplePoints, interpolateElevations } from './opentopodata';
import type { ElevationProvider } from './types';
import type { CacheStore } from '../cache';

export * from './types';
export {
  OpenTopoDataProvider,
  OPENTOPO_RATE_LIMITER,
  selectSamplePoints,
  interpolateElevations,
} from './opentopodata';

export function createElevationProvider(
  config: ServiceConfig = loadConfig(),
  cache?: CacheStore,
): ElevationProvider {
  return new OpenTopoDataProvider({
    baseUrl: config.elevationUrl,
    dataset: config.elevationDataset,
    fallbackDataset: config.elevationFallbackDataset,
    gridSize: config.elevationGridSize,
    ...(cache ? { cache } : {}),
  });
}

/**
 * Gắn độ cao thật vào một tuyến đường.
 *
 * Lấy mẫu thưa rồi nội suy thay vì hỏi từng điểm: quota public rất chặt
 * (1000 điểm/ngày) và độ phân giải DEM 30m khiến việc hỏi dày hơn 50m không
 * thêm thông tin thật.
 *
 * `signal` huỷ được cả lúc đang chờ lượt gọi — waypoint đổi giữa chừng thì
 * không đốt thêm quota cho tuyến đã bỏ.
 */
export async function attachElevation(
  route: readonly RoutePoint[],
  provider: ElevationProvider,
  spacingMeters: number,
  signal?: AbortSignal,
): Promise<RoutePoint[]> {
  if (route.length === 0) return [];

  const sampleIndices = selectSamplePoints(route, spacingMeters);
  const samplePoints = sampleIndices.map((i) => ({
    lat: route[i]!.lat,
    lon: route[i]!.lon,
  }));

  const sampleElevations = await provider.lookup(samplePoints, signal);
  const elevations = interpolateElevations(route, sampleIndices, sampleElevations);

  return route.map((p, i) => ({ ...p, elevation: elevations[i]! }));
}
