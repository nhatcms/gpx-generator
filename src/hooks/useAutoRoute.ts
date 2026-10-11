import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch } from 'react';
import type { GeoPoint, ActivityMode } from '../core/types';
import type { Bounds } from '../core/loop-planner';
import type { Action } from '../state/store';
import { loadConfig } from '../services/config';
import { createRoutingProvider } from '../services/routing';
import { planLoopRoute } from '../services/routing/auto-route';
import { HttpCache } from '../services/cache';

export interface AutoRouteInput {
  bounds: Bounds;
  start?: GeoPoint | undefined;
  targetDistance: number;
  mode: ActivityMode;
  seed: number;
}

export interface AutoRouteOutcome {
  /** Waypoint của một vòng. */
  waypoints: GeoPoint[];
  /** Số vòng chạy lặp lại. */
  laps: number;
  warnings: string[];
}

/**
 * Tự vẽ một vòng chạy trong vùng bản đồ đang xem.
 *
 * Kết quả trả về là waypoint; tầng gọi đưa chúng vào store như người dùng tự
 * chấm, và `useRoute` sẽ tìm đường + lấy độ cao như thường (lượt tìm đường
 * cuối đã nằm trong cache nên không tốn thêm quota).
 */
export function useAutoRoute(
  dispatch: Dispatch<Action>,
): (input: AutoRouteInput) => Promise<AutoRouteOutcome | null> {
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  return useCallback(
    async (input: AutoRouteInput) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      dispatch({ type: 'setStatus', status: 'planning' });
      try {
        const provider = createRoutingProvider(loadConfig());
        const result = await planLoopRoute(provider, new HttpCache(), {
          ...input,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return null;
        return { waypoints: result.waypoints, laps: result.laps, warnings: result.warnings };
      } catch (err) {
        if (controller.signal.aborted) return null;
        if (err instanceof Error && err.name === 'AbortError') return null;
        dispatch({
          type: 'setError',
          error: err instanceof Error ? err.message : 'Không tự vẽ được tuyến.',
        });
        return null;
      }
    },
    [dispatch],
  );
}
