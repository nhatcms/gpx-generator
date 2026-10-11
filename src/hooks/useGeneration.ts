import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch } from 'react';
import type { ActivityParams, RoutePoint } from '../core/types';
import type { Action } from '../state/store';
import { GenerationRunner, type WorkerLike } from './generation-runner';

export interface Generation {
  /** Sinh với tham số hiện tại; `override` để sinh ngay với tham số vừa đổi. */
  generate: (override?: Partial<ActivityParams>) => void;
  /** Có yêu cầu sinh đang chạy. */
  running: boolean;
}

function createWorker(): WorkerLike {
  // Viết nguyên dạng `new Worker(new URL(...), …)` để Vite nhận ra và đóng gói worker.
  return new Worker(new URL('../workers/generate.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as WorkerLike;
}

/**
 * Sinh hoạt động từ tuyến và tham số, ngoài luồng chính.
 *
 * Marathon ở 1Hz mất vài giây trong lõi; chạy trên luồng chính thì bản đồ và
 * form đứng hình suốt thời gian đó. Kết quả của yêu cầu cũ, hoặc của tuyến /
 * tham số đã đổi trong lúc chờ, bị bỏ (xem `GenerationRunner`).
 */
export function useGeneration(
  route: RoutePoint[] | null,
  params: ActivityParams,
  dispatch: Dispatch<Action>,
): Generation {
  const [running, setRunning] = useState(false);

  // Đầu vào mới nhất, gán trong lúc render để kết quả về ngay sau một lần
  // dispatch (ví dụ "Tính lại" đổi hạt giống rồi sinh) được so với giá trị mới.
  const latestRef = useRef({ route, params });
  latestRef.current = { route, params };

  const runnerRef = useRef<GenerationRunner | null>(null);

  useEffect(() => {
    const runner = new GenerationRunner(
      typeof Worker === 'undefined' ? null : createWorker,
      {
        latest: () => latestRef.current,
        onResult: (result) =>
          dispatch({
            type: 'setGenerated',
            activity: result.activity,
            summary: result.summary,
            stopIntervals: result.stopIntervals,
          }),
        onError: (message) => dispatch({ type: 'setError', error: message }),
        onCancelled: () => dispatch({ type: 'generationCancelled' }),
        onRunning: setRunning,
      },
    );
    runnerRef.current = runner;
    return () => {
      runner.dispose();
      if (runnerRef.current === runner) runnerRef.current = null;
      setRunning(false);
    };
  }, [dispatch]);

  // Tuyến hoặc tham số đổi giữa chừng: bỏ ngay yêu cầu đang chạy.
  useEffect(() => {
    runnerRef.current?.invalidateIfStale();
  }, [route, params]);

  const generate = useCallback(
    (override?: Partial<ActivityParams>) => {
      if (!route || route.length < 2) {
        dispatch({ type: 'setError', error: 'Hãy vẽ tuyến đường trước khi tạo file.' });
        return;
      }
      const runner = runnerRef.current;
      if (!runner) return;
      dispatch({ type: 'setStatus', status: 'generating' });
      runner.start(route, override ? { ...params, ...override } : params);
    },
    [route, params, dispatch],
  );

  return { generate, running };
}
