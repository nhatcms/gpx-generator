import { useCallback } from 'react';
import type { Dispatch } from 'react';
import type { ActivityParams, RoutePoint } from '../core/types';
import type { Action } from '../state/store';
import { generateActivity } from '../core/generate';
import { getDevice } from '../core/gpx/devices';

/**
 * Sinh hoạt động từ tuyến và tham số.
 *
 * Chạy đồng bộ trong lõi TypeScript thuần — một tuyến 10km ở 1Hz mất vài trăm
 * mili giây, chưa đủ để cần Web Worker.
 */
export function useGeneration(
  route: RoutePoint[] | null,
  params: ActivityParams,
  dispatch: Dispatch<Action>,
): () => void {
  return useCallback(() => {
    if (!route || route.length < 2) {
      dispatch({ type: 'setError', error: 'Hãy vẽ tuyến đường trước khi tạo file.' });
      return;
    }

    dispatch({ type: 'setStatus', status: 'generating' });

    // Nhường một frame để giao diện kịp vẽ trạng thái đang xử lý.
    setTimeout(() => {
      try {
        const device = getDevice(params.deviceKey);
        const result = generateActivity(route, params, device);
        dispatch({
          type: 'setGenerated',
          activity: result.activity,
          summary: result.summary,
          stopIntervals: result.stopIntervals,
        });
      } catch (err) {
        dispatch({
          type: 'setError',
          error: err instanceof Error ? err.message : 'Không sinh được hoạt động.',
        });
      }
    }, 0);
  }, [route, params, dispatch]);
}
