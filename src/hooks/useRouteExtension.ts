import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch } from 'react';
import type { Action } from '../state/store';
import { loadConfig } from '../services/config';
import { createRoutingProvider } from '../services/routing';
import {
  planRouteExtension,
  type RouteExtension,
  type RouteExtensionRequest,
} from '../services/routing/extend-route';
import { HttpCache } from '../services/cache';
import { fetchParkOutline, type Park } from '../services/places';
import { runsOutside } from '../services/places/overpass';
import type { ParkOutline } from '../core/park-loop';

export type RouteExtensionInput = Omit<RouteExtensionRequest, 'signal' | 'outline' | 'side'> & {
  /** Hồ/công viên đang chọn: đoạn nối bám theo ranh giới của nó. */
  park?: Park | null | undefined;
};

/**
 * Tìm đoạn nối thêm vào cuối tuyến khi người dùng tăng số km.
 *
 * Trả waypoint để tầng gọi nối vào tuyến như người dùng tự chấm; `useRoute`
 * tìm đường + lấy độ cao cho cả tuyến như thường (đoạn mới đã nằm trong cache).
 * Gọi lần mới thì huỷ lần cũ — người dùng gõ số km khác giữa chừng.
 *
 * Có hồ/công viên đang chọn thì tải ranh giới của nó (đã cache) để đoạn nối
 * bám đường ven hồ; tải không được thì vẫn nối, đi thẳng về phía trước.
 */
export function useRouteExtension(
  dispatch: Dispatch<Action>,
): (input: RouteExtensionInput) => Promise<RouteExtension | null> {
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  return useCallback(
    async ({ park, ...input }: RouteExtensionInput) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      dispatch({ type: 'setStatus', status: 'planning' });
      try {
        let outline: ParkOutline | undefined;
        if (park?.bounds) {
          try {
            outline = await fetchParkOutline(park.id, controller.signal);
          } catch {
            if (controller.signal.aborted) return null;
          }
        }
        const provider = createRoutingProvider(loadConfig());
        const result = await planRouteExtension(provider, new HttpCache(), {
          ...input,
          ...(outline && park ? { outline, side: runsOutside(park.kind) ? 'outside' : 'inside' } : {}),
          signal: controller.signal,
        });
        return controller.signal.aborted ? null : result;
      } catch (err) {
        if (controller.signal.aborted) return null;
        if (err instanceof Error && err.name === 'AbortError') return null;
        dispatch({
          type: 'setError',
          error: err instanceof Error ? err.message : 'Không tìm được đoạn nối thêm vào tuyến.',
        });
        return null;
      }
    },
    [dispatch],
  );
}
