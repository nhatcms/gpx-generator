import type { ActivityMode, GeoPoint, RoutePoint } from '../core/types';
import type { Action } from '../state/store';
import { isAbortError } from '../services/rate-limiter';

export interface ResolvedRoute {
  route: RoutePoint[];
  distance: number;
  provider: string;
  warning?: string | undefined;
}

/**
 * Tìm đường + lấy độ cao cho một chuỗi waypoint. `onPhase` báo khi chuyển
 * sang bước lấy độ cao để giao diện hiện đúng trạng thái.
 */
export type RouteResolver = (
  waypoints: GeoPoint[],
  mode: ActivityMode,
  signal: AbortSignal,
  onPhase: (phase: 'elevating') => void,
) => Promise<ResolvedRoute>;

export const ROUTE_DEBOUNCE_MS = 300;

/**
 * Vòng đời request tìm đường, tách khỏi React để test được.
 *
 * Mỗi lần waypoint đổi là một **thế hệ** mới: request đang bay bị huỷ ngay
 * (không đợi hết debounce), và mọi dispatch đều kiểm tra thế hệ trước khi
 * ghi — kết quả của thế hệ cũ về muộn không bao giờ ghi đè trạng thái mới,
 * kể cả khi provider phớt lờ AbortSignal.
 */
export class RouteRunner {
  private generation = 0;
  private controller: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly resolve: RouteResolver,
    private readonly dispatch: (action: Action) => void,
    private readonly debounceMs = ROUTE_DEBOUNCE_MS,
  ) {}

  /** Gọi mỗi khi waypoint hoặc môn đổi. */
  update(waypoints: readonly GeoPoint[], mode: ActivityMode): void {
    const hadInFlight = this.cancel();
    const generation = this.generation;

    if (waypoints.length < 2) {
      // Không còn gì để tìm: trả trạng thái về nghỉ nếu vừa huỷ request
      // đang chạy, không thì nút "Tạo file" bị khoá ở "Đang tìm đường…".
      if (hadInFlight) this.dispatch({ type: 'setStatus', status: 'idle' });
      return;
    }

    const snapshot = [...waypoints];
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run(snapshot, mode, generation);
    }, this.debounceMs);
  }

  /**
   * Huỷ debounce và request đang bay, mở thế hệ mới. Trả true nếu thực sự
   * có request đang bay bị huỷ.
   */
  cancel(): boolean {
    this.generation += 1;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const inFlight = this.controller !== null;
    this.controller?.abort();
    this.controller = null;
    return inFlight;
  }

  dispose(): void {
    this.cancel();
  }

  private async run(
    points: GeoPoint[],
    mode: ActivityMode,
    generation: number,
  ): Promise<void> {
    const controller = new AbortController();
    this.controller = controller;
    const current = (): boolean =>
      generation === this.generation && !controller.signal.aborted;

    try {
      this.dispatch({ type: 'setStatus', status: 'routing' });
      const result = await this.resolve(points, mode, controller.signal, (phase) => {
        if (current()) this.dispatch({ type: 'setStatus', status: phase });
      });
      if (!current()) return;

      this.dispatch({
        type: 'setRoute',
        route: result.route,
        distance: result.distance,
        provider: result.provider,
        warning: result.warning,
      });
    } catch (err) {
      if (!current() || isAbortError(err)) return;
      this.dispatch({
        type: 'setError',
        error: err instanceof Error ? err.message : 'Không tìm được đường.',
      });
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }
}
