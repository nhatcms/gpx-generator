import type { ActivityParams, RoutePoint } from '../core/types';
import { generateActivity, type GenerationResult } from '../core/generate';
import { getDevice } from '../core/gpx/devices';

/**
 * Giao thức giữa luồng chính và worker sinh hoạt động. Mọi trường đều qua
 * được structured clone — kể cả `Date` trong `params.startTime` và trong từng
 * trackpoint — nên không cần tự tuần tự hoá.
 */
export interface GenerateRequest {
  /** Mã thế hệ: luồng chính bỏ mọi phản hồi không mang mã mới nhất. */
  id: number;
  route: RoutePoint[];
  params: ActivityParams;
}

/**
 * Phần kết quả giao diện cần. Chỉ gửi đúng phần này qua ranh giới worker —
 * các trường phụ của lõi (như `groundTruth`, dùng để kiểm tra) nhân đôi dung
 * lượng clone mà giao diện không đọc.
 */
export type GeneratedActivity = Pick<GenerationResult, 'activity' | 'summary' | 'stopIntervals'>;

export type GenerateResponse =
  | { id: number; ok: true; result: GeneratedActivity }
  | { id: number; ok: false; error: string };

/**
 * Chạy một yêu cầu, không bao giờ ném: lỗi của lõi đổi thành thông điệp để
 * đi qua ranh giới worker nguyên vẹn (Error qua postMessage mất message ở
 * vài trình duyệt cũ).
 */
export function runGeneration(request: GenerateRequest): GenerateResponse {
  try {
    const device = getDevice(request.params.deviceKey);
    const { activity, summary, stopIntervals } = generateActivity(
      request.route,
      request.params,
      device,
    );
    return { id: request.id, ok: true, result: { activity, summary, stopIntervals } };
  } catch (err) {
    return {
      id: request.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Không sinh được hoạt động.',
    };
  }
}
