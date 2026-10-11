import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch } from 'react';
import type { GeoPoint, ActivityMode } from '../core/types';
import type { Action } from '../state/store';
import { loadConfig } from '../services/config';
import { createRoutingProvider, routeWithCache, toRoutePoints } from '../services/routing';
import { createElevationProvider, attachElevation } from '../services/elevation';
import { HttpCache } from '../services/cache';

const DEBOUNCE_MS = 300;

/**
 * Tìm đường và lấy độ cao cho chuỗi waypoint hiện tại.
 *
 * Chống gọi API dồn dập bằng debounce và huỷ request cũ bằng AbortController —
 * kéo một marker có thể sinh hàng chục sự kiện mỗi giây.
 */
export function useRoute(
  waypoints: readonly GeoPoint[],
  mode: ActivityMode,
  dispatch: Dispatch<Action>,
): void {
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const run = useCallback(
    async (points: readonly GeoPoint[], activityMode: ActivityMode) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const config = loadConfig();
      const cache = new HttpCache();

      try {
        dispatch({ type: 'setStatus', status: 'routing' });

        const provider = createRoutingProvider(config);
        const response = await routeWithCache(
          provider,
          { waypoints: [...points], mode: activityMode, signal: controller.signal },
          cache,
        );
        if (controller.signal.aborted) return;

        const routePoints = toRoutePoints(response);

        dispatch({ type: 'setStatus', status: 'elevating' });
        const elevationProvider = createElevationProvider(config, cache);
        const withElevation = await attachElevation(
          routePoints,
          elevationProvider,
          config.elevationSampleSpacing,
        );
        if (controller.signal.aborted) return;

        dispatch({
          type: 'setRoute',
          route: withElevation,
          distance: response.distance,
          provider: response.provider,
          warning: response.warning,
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        dispatch({
          type: 'setError',
          error: err instanceof Error ? err.message : 'Không tìm được đường.',
        });
      }
    },
    [dispatch],
  );

  useEffect(() => {
    if (waypoints.length < 2) return;

    if (timerRef.current) clearTimeout(timerRef.current);
    const snapshot = [...waypoints];
    timerRef.current = setTimeout(() => {
      void run(snapshot, mode);
    }, DEBOUNCE_MS);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [waypoints, mode, run]);

  // Huỷ request đang bay khi component unmount.
  useEffect(() => () => abortRef.current?.abort(), []);
}
