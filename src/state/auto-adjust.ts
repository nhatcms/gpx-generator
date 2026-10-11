import type { ActivityParams, RoutePoint } from '../core/types';
import { estimateTypicalDuration } from '../core/activities';
import { clampLaps } from './store';
import { formatDuration, formatTempo, isPaceReasonable, paceFromDistance } from './format';

/**
 * Số vòng ít nhất để phủ `distance`. Thiếu dưới 3% vẫn tính là đủ: nhiễu GPS
 * làm quãng đường đo được dài hơn hình học vài phần trăm.
 */
export function lapsToCover(distance: number, lapDistance: number): number {
  return clampLaps(Math.ceil((distance * (1 - SHORT_ROUTE_TOLERANCE)) / lapDistance));
}

export interface AdjustInput {
  params: ActivityParams;
  /** Tuyến một vòng (để ước lượng thời gian theo địa hình). */
  route: readonly RoutePoint[] | null;
  /** Chiều dài một vòng tuyến đã vẽ, mét. */
  lapDistance: number;
  /** Tuyến khép vòng — đổi được số vòng. */
  closedLoop: boolean;
  laps: number;
}

export interface Adjustment {
  /** Thay đổi tham số cần áp dụng. */
  patch: Partial<ActivityParams>;
  /** Số vòng mới, khi đổi. */
  laps?: number;
  /** Mô tả từng thay đổi, để người dùng thấy trước khi bấm. */
  changes: string[];
}

/**
 * Tuyến ngắn hơn quãng đường nhập quá mức này thì không sinh nổi: chuỗi sinh
 * cắt bớt tuyến được (khi tuyến dài), nhưng không kéo dài được.
 */
const SHORT_ROUTE_TOLERANCE = 0.03;

const km = (meters: number): string => `${(meters / 1000).toFixed(2).replace('.', ',')} km`;

/**
 * Đề xuất chỉnh tham số cho hợp lý, theo thứ tự ưu tiên giữ con số người dùng
 * nhớ:
 *
 *  1. Tuyến khép vòng: đủ **số vòng** để phủ quãng đường — quãng đường và
 *     thời gian người dùng nhập giữ nguyên; buổi chạy dừng giữa vòng cuối
 *     đúng ở số km đã nhập, như khi đồng hồ chạm mốc thì người ta dừng.
 *  2. Vẫn ngắn (tuyến không phải vòng, hoặc đã tới số vòng tối đa): lấy quãng đường
 *     theo tuyến đã vẽ, và co giãn thời gian để **giữ nguyên nhịp độ** người
 *     dùng định chạy.
 *  3. Nhịp độ vô lý với môn: thay bằng thời gian của người tập bình thường.
 *  4. Nhịp tim trung bình vượt nhịp tim tối đa: nâng tối đa.
 *
 * Không có gì cần chỉnh thì trả `null`.
 */
export function proposeAdjustment(input: AdjustInput): Adjustment | null {
  const { params, lapDistance } = input;
  if (!(lapDistance > 0) || !(params.targetDistance > 0)) return null;

  const patch: Partial<ActivityParams> = {};
  const changes: string[] = [];
  let laps = input.closedLoop ? input.laps : 1;
  let distance = params.targetDistance;
  let duration = params.targetDuration;

  // 1. Số vòng: chỉ thêm khi thiếu. Thừa vòng không hại gì — chuỗi sinh dừng
  //    ở đúng số km đã nhập.
  if (input.closedLoop) {
    const needed = lapsToCover(distance, lapDistance);
    if (needed > laps) {
      changes.push(
        `Số vòng ${laps} → ${needed} (${needed} × ${km(lapDistance)} = ${km(needed * lapDistance)}, ` +
          `dừng ở ${km(distance)} như bạn nhập)`,
      );
      laps = needed;
    }
  }

  // 2. Quãng đường theo tuyến, giữ nhịp độ.
  const total = lapDistance * laps;
  if (total < distance * (1 - SHORT_ROUTE_TOLERANCE)) {
    const newDistance = Math.round(total / 10) * 10;
    const newDuration = Math.max(60, Math.round((duration * newDistance) / distance));
    changes.push(
      `Quãng đường ${km(distance)} → ${km(newDistance)} theo tuyến đã vẽ`,
      `Thời gian ${formatDuration(duration)} → ${formatDuration(newDuration)} để giữ nhịp độ ` +
        formatTempo(params.mode, distance, duration),
    );
    distance = newDistance;
    duration = newDuration;
    patch.targetDistance = newDistance;
    patch.targetDuration = newDuration;
  }

  // 3. Nhịp độ hợp lý với môn.
  if (!isPaceReasonable(params.mode, paceFromDistance(distance, duration))) {
    const typical = estimateTypicalDuration(params.mode, distance, input.route ? input.route : null);
    if (typical > 0 && typical !== duration) {
      changes.push(
        `Nhịp độ ${formatTempo(params.mode, distance, duration)} không hợp lý với môn này — ` +
          `thời gian ${formatDuration(duration)} → ${formatDuration(typical)} (người tập bình thường)`,
      );
      duration = typical;
      patch.targetDuration = typical;
    }
  }

  // 4. Nhịp tim.
  const bio = params.biometrics;
  if (bio?.averageHeartRate !== undefined && bio.maxHeartRate !== undefined && bio.maxHeartRate <= bio.averageHeartRate) {
    const max = Math.min(220, Math.round(bio.averageHeartRate * 1.12));
    changes.push(`Nhịp tim tối đa ${bio.maxHeartRate} → ${max} (phải lớn hơn nhịp tim trung bình)`);
    patch.biometrics = { ...bio, maxHeartRate: max };
  }

  if (changes.length === 0) return null;
  return { patch, ...(laps !== input.laps && input.closedLoop ? { laps } : {}), changes };
}
