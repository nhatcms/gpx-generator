import { useEffect, useRef } from 'react';
import type { Dispatch } from 'react';
import type { GeoPoint, ActivityMode } from '../core/types';
import type { Action } from '../state/store';
import { loadConfig } from '../services/config';
import { createRoutingProvider, routeWithCache, toRoutePoints } from '../services/routing';
import { createElevationProvider, attachElevation } from '../services/elevation';
import { HttpCache } from '../services/cache';
import { RouteRunner, type RouteResolver } from './route-runner';

/** Tìm đường qua ORS rồi gắn độ cao, cả hai bước đều huỷ được. */
const resolveRoute: RouteResolver = async (waypoints, mode, signal, onPhase) => {
  const config = loadConfig();
  const cache = new HttpCache();

  const provider = createRoutingProvider(config);
  const response = await routeWithCache(provider, { waypoints, mode, signal }, cache);
  signal.throwIfAborted();

  const routePoints = toRoutePoints(response);

  onPhase('elevating');
  // Provider mới mỗi lần nhưng bộ giới hạn tốc độ là của module, nên hai lần
  // chạy chồng nhau vẫn xếp chung một hàng 1 request/giây.
  const elevationProvider = createElevationProvider(config, cache);
  const withElevation = await attachElevation(
    routePoints,
    elevationProvider,
    config.elevationSampleSpacing,
    signal,
  );

  return {
    route: withElevation,
    distance: response.distance,
    provider: response.provider,
    warning: response.warning,
  };
};

/**
 * Tìm đường và lấy độ cao cho chuỗi waypoint hiện tại.
 *
 * Chống gọi API dồn dập bằng debounce; mỗi lần waypoint đổi là một thế hệ mới
 * — request cũ bị huỷ ngay và kết quả cũ về muộn bị bỏ (xem `RouteRunner`).
 * Kéo một marker có thể sinh hàng chục sự kiện mỗi giây.
 */
export function useRoute(
  waypoints: readonly GeoPoint[],
  mode: ActivityMode,
  dispatch: Dispatch<Action>,
): void {
  const runnerRef = useRef<RouteRunner | null>(null);

  // Tạo trong effect (không phải lúc render) để StrictMode mount–unmount–mount
  // dọn đúng runner cũ và dựng runner mới.
  useEffect(() => {
    const runner = new RouteRunner(resolveRoute, dispatch);
    runnerRef.current = runner;
    return () => {
      runner.dispose();
      if (runnerRef.current === runner) runnerRef.current = null;
    };
  }, [dispatch]);

  useEffect(() => {
    runnerRef.current?.update(waypoints, mode);
  }, [waypoints, mode, dispatch]);
}
