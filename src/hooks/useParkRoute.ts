import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch } from 'react';
import type { ActivityMode, GeoPoint } from '../core/types';
import type { Bounds } from '../core/loop-planner';
import type { ParkOutline } from '../core/park-loop';
import type { Action } from '../state/store';
import { loadConfig } from '../services/config';
import { createRoutingProvider } from '../services/routing';
import { planParkRoute } from '../services/routing/park-route';
import { planLoopRoute } from '../services/routing/auto-route';
import { HttpCache } from '../services/cache';
import { fetchParkOutline, type Park } from '../services/places';
import { runsOutside } from '../services/places/overpass';

export interface ParkRouteInput {
  park: Park;
  targetDistance: number;
  mode: ActivityMode;
  seed: number;
  preferredStart?: GeoPoint | undefined;
}

export interface ParkRouteOutcome {
  waypoints: GeoPoint[];
  laps: number;
  warnings: string[];
}

/** Nửa cạnh tối thiểu của vùng quanh địa điểm chỉ có toạ độ điểm, mét. */
const POINT_MIN_HALF_SPAN = 270;

/**
 * Vùng để tự vẽ vòng quanh một điểm: đủ rộng cho một vòng dài bằng quãng
 * đường (bán kính vòng ≈ quãng đường / 2π, thêm 30% cho đường vòng vèo) —
 * không thì 10 km bị nhồi vào ô 540m thành hàng chục vòng nhỏ.
 */
function boundsAround(center: GeoPoint, targetDistance: number): Bounds {
  const half = Math.max(POINT_MIN_HALF_SPAN, (targetDistance / (2 * Math.PI)) * 1.3);
  const dLat = half / 111_320;
  const dLon = half / (111_320 * Math.cos((center.lat * Math.PI) / 180));
  return { south: center.lat - dLat, west: center.lon - dLon, north: center.lat + dLat, east: center.lon + dLon };
}

/**
 * Dựng tuyến chạy vòng quanh một công viên.
 *
 * Công viên vẽ thành vùng: lấy ranh giới thật và cổng vào từ OSM, chạy theo
 * mép trong công viên, lặp đủ số vòng. Công viên chỉ là một điểm trên bản đồ
 * (không có ranh giới): rơi về cách tự vẽ vòng thường trong một ô nhỏ quanh
 * điểm đó, xuất phát tại đó.
 */
export function useParkRoute(
  dispatch: Dispatch<Action>,
): (input: ParkRouteInput) => Promise<ParkRouteOutcome | null> {
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  return useCallback(
    async (input: ParkRouteInput) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const { park } = input;

      dispatch({ type: 'setStatus', status: 'planning' });
      try {
        const provider = createRoutingProvider(loadConfig());
        const cache = new HttpCache();

        /** Vòng quanh toạ độ địa điểm, khi không có (hoặc không tải được) ranh giới. */
        const pointLoop = async (reason: string): Promise<ParkRouteOutcome> => {
          const result = await planLoopRoute(provider, cache, {
            bounds: boundsAround(park.center, input.targetDistance),
            start: input.preferredStart ?? park.center,
            targetDistance: input.targetDistance,
            mode: input.mode,
            seed: input.seed,
            signal: controller.signal,
          });
          return { waypoints: result.waypoints, laps: result.laps, warnings: [reason, ...result.warnings] };
        };

        if (!park.bounds) {
          const result = await pointLoop(
            park.suggested
              ? `Chưa có ranh giới của ${park.name} — tuyến là một vòng quanh điểm tham chiếu ` +
                  '(toạ độ gần đúng, nên xem lại trên bản đồ).'
              : `OSM chỉ có toạ độ của ${park.name}, không có ranh giới — tuyến là một vòng ` +
                  'quanh điểm đó, có thể ra ngoài công viên.',
          );
          return controller.signal.aborted ? null : result;
        }

        let outline: ParkOutline;
        try {
          outline = await fetchParkOutline(park.id, controller.signal);
        } catch (err) {
          if (controller.signal.aborted) return null;
          // Overpass quá tải/không vào được: vẫn có tuyến, chỉ không theo ranh giới.
          const result = await pointLoop(
            `Không tải được ranh giới ${park.name} (${(err as Error).message}) — tạm vẽ một ` +
              'vòng quanh địa điểm; bấm "Vẽ lại vòng khác" sau ít phút để thử lại.',
          );
          return controller.signal.aborted ? null : result;
        }
        const result = await planParkRoute(provider, cache, {
          outline,
          parkName: park.name,
          targetDistance: input.targetDistance,
          mode: input.mode,
          seed: input.seed,
          preferredStart: input.preferredStart,
          // Hồ, sân vận động: chạy vòng quanh phía ngoài.
          side: runsOutside(park.kind) ? 'outside' : 'inside',
          signal: controller.signal,
        });
        if (controller.signal.aborted) return null;
        return { waypoints: result.waypoints, laps: result.laps, warnings: result.warnings };
      } catch (err) {
        if (controller.signal.aborted) return null;
        if (err instanceof Error && err.name === 'AbortError') return null;
        dispatch({
          type: 'setError',
          error: err instanceof Error ? err.message : `Không dựng được vòng quanh ${park.name}.`,
        });
        return null;
      }
    },
    [dispatch],
  );
}
