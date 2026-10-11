import type { RoutePoint, TrackPoint } from '../types';
import { cumulativeDistance } from '../geo';
import { DEFAULT_MAX_OFFSET, type GpsNoiseParams } from './gps-noise';

/**
 * Môi trường nhiễu GPS suy ra từ loại đường, thay vì một preset cho cả tuyến.
 *
 * Một buổi chạy trong phố đi qua nhiều môi trường: đại lộ thoáng, đường
 * tỉnh, rồi rẽ vào hẻm 4m giữa nhà 4–5 tầng. Máy GPS ghi khác hẳn ở từng
 * đoạn — trên đại lộ vệt gần như thẳng với trôi chậm vài mét, trong hẻm vệt
 * lắc ngang, có cú nảy vào tận trong nhà. Dùng một preset cho cả tuyến sẽ
 * cho ra đúng điều phi lý: đường thẳng thoáng mà nhiễu, hẻm nhỏ lại thẳng tắp.
 *
 * Tín hiệu phân loại là `waytype` của OpenRouteService, suy từ tag
 * `highway` của OSM: state_road (trục chính), road (đường cấp quận), street
 * (residential, service, living_street — ở Việt Nam phần lớn là hẻm), footway,
 * path, track, cycleway, steps. ORS cũng có chỉ số `green`/`noise` nhưng
 * thăm dò thực tế ở Sài Gòn chỉ trả về một hằng số cho cả tuyến, nên không
 * dùng.
 */

/** Khoá preset đặc biệt: chọn môi trường theo loại đường của từng đoạn. */
export const AUTO_NOISE_PRESET = 'auto';

/**
 * Bảng môi trường theo loại đường. Biên độ, dị hướng và đa đường tăng đơn
 * điệu từ trục chính rộng thoáng tới hẻm hẹp; `maxOffset` cũng nới ra ở hẻm
 * nhưng không vượt 15m — tiêu chí chấp nhận số 4.
 */
export const ROAD_NOISE: Record<string, GpsNoiseParams> = {
  /** Trục chính, mặt cắt 20m trở lên, nhà hai bên cách xa: gần như trời quang. */
  state_road: {
    correlationTime: 45, horizontalRms: 2.5, verticalRms: 1.0,
    crossTrackRatio: 1.1, multipathRate: 0.001, multipathMagnitude: 5, maxOffset: 10,
  },
  /** Đường cấp quận, 10–15m, nhà phố hai bên nhưng còn khoảng trời. */
  road: {
    correlationTime: 40, horizontalRms: 3.5, verticalRms: 1.3,
    crossTrackRatio: 1.3, multipathRate: 0.005, multipathMagnitude: 7, maxOffset: 12,
  },
  /** Làn xe đạp thường chạy ven đường lớn hoặc công viên. */
  cycleway: {
    correlationTime: 40, horizontalRms: 3.0, verticalRms: 1.2,
    crossTrackRatio: 1.2, multipathRate: 0.004, multipathMagnitude: 6, maxOffset: 12,
  },
  /** Đường đất, đường mòn rộng: trống trải, thỉnh thoảng có cây. */
  track: {
    correlationTime: 40, horizontalRms: 3.0, verticalRms: 1.2,
    crossTrackRatio: 1.1, multipathRate: 0.003, multipathMagnitude: 6, maxOffset: 12,
  },
  /** Lối mòn công viên dưới tán cây. */
  path: {
    correlationTime: 35, horizontalRms: 3.5, verticalRms: 1.4,
    crossTrackRatio: 1.2, multipathRate: 0.006, multipathMagnitude: 8, maxOffset: 12,
  },
  /** Vỉa hè, lối đi bộ: sát nhà hơn lòng đường, một bên là tường. */
  footway: {
    correlationTime: 35, horizontalRms: 4.0, verticalRms: 1.5,
    crossTrackRatio: 1.4, multipathRate: 0.008, multipathMagnitude: 8, maxOffset: 13,
  },
  /** Hẻm, đường nội bộ: 3–6m giữa nhà 3–5 tầng, đa đường mạnh. */
  street: {
    correlationTime: 28, horizontalRms: 5.5, verticalRms: 2.0,
    crossTrackRatio: 1.9, multipathRate: 0.015, multipathMagnitude: 10, maxOffset: 15,
  },
  /** Bậc thang thường kẹp giữa hai bức tường. */
  steps: {
    correlationTime: 28, horizontalRms: 5.0, verticalRms: 2.0,
    crossTrackRatio: 1.6, multipathRate: 0.012, multipathMagnitude: 10, maxOffset: 15,
  },
  /** Đường đang thi công: rào chắn, máy móc, coi như hẻm. */
  construction: {
    correlationTime: 28, horizontalRms: 5.0, verticalRms: 2.0,
    crossTrackRatio: 1.6, multipathRate: 0.012, multipathMagnitude: 10, maxOffset: 15,
  },
};

/** Loại đường không có trong bảng (unknown, ferry…) dùng preset nền. */
export function noiseForWayType(
  wayType: string | undefined,
  fallback: GpsNoiseParams,
): GpsNoiseParams {
  return (wayType && ROAD_NOISE[wayType]) || fallback;
}

/**
 * Thời gian bộ lọc trong máy thu thích nghi khi đổi môi trường, giây.
 *
 * Ra khỏi hẻm lên đại lộ, sai số không co lại tức thì: bộ lọc Kalman cần vài
 * chục giây để tin tín hiệu mới. Biên độ nhiễu vì thế được làm mượt qua một
 * cửa sổ ±ENVIRONMENT_ADAPTATION_SECONDS quanh ranh giới.
 */
export const ENVIRONMENT_ADAPTATION_SECONDS = 20;

const SMOOTHED_FIELDS = [
  'correlationTime',
  'horizontalRms',
  'verticalRms',
  'crossTrackRatio',
  'multipathRate',
  'multipathMagnitude',
  'maxOffset',
] as const;

function movingAverage(series: readonly number[], half: number): number[] {
  const n = series.length;
  const out = new Array<number>(n);
  // Tổng tích luỹ để cửa sổ rộng không thành O(n·w).
  const prefix = new Array<number>(n + 1);
  prefix[0] = 0;
  for (let i = 0; i < n; i += 1) prefix[i + 1] = prefix[i]! + series[i]!;
  for (let i = 0; i < n; i += 1) {
    const lo = Math.max(0, i - half);
    const hi = Math.min(n - 1, i + half);
    out[i] = (prefix[hi + 1]! - prefix[lo]!) / (hi - lo + 1);
  }
  return out;
}

/**
 * Gán môi trường nhiễu cho từng trackpoint theo loại đường của đoạn tuyến
 * nó đang đi qua.
 *
 * Trackpoint đã lượng tử hoá về lưới giây nhưng chưa nhiễu, nên khoảng cách
 * tích luỹ của nó trùng với thước đo `distance` trên tuyến; tra đoạn tuyến
 * bằng con trỏ đơn điệu.
 *
 * Cạnh j→j+1 lấy loại đường của điểm **đầu** j: trong bảng `extra_info` của
 * ORS, điểm biên giữa hai đoạn được gán mã của đoạn sau, nên điểm đầu cạnh
 * luôn mang đúng mã của đoạn chứa cạnh đó.
 */
export function noiseAlongTrack(
  points: readonly TrackPoint[],
  route: readonly RoutePoint[],
  fallback: GpsNoiseParams,
): GpsNoiseParams[] {
  const n = points.length;
  if (n === 0) return [];

  const fallbackWithOffset: GpsNoiseParams = {
    ...fallback,
    maxOffset: fallback.maxOffset ?? DEFAULT_MAX_OFFSET,
  };

  const travelled = cumulativeDistance(points);
  const raw: GpsNoiseParams[] = new Array(n);
  let j = 0;
  let uniform = true;

  for (let i = 0; i < n; i += 1) {
    const d = travelled[i]!;
    while (j < route.length - 2 && route[j + 1]!.distance <= d) j += 1;
    const wayType = route[j]?.wayType ?? route[j + 1]?.wayType;
    const p = noiseForWayType(wayType, fallbackWithOffset);
    raw[i] = p.maxOffset === undefined ? { ...p, maxOffset: DEFAULT_MAX_OFFSET } : p;
    if (i > 0 && raw[i] !== raw[0]) uniform = false;
  }

  // Cả tuyến một môi trường: không có ranh giới nào để làm mượt.
  if (uniform) return raw;

  const smoothed: Record<string, number[]> = {};
  for (const field of SMOOTHED_FIELDS) {
    smoothed[field] = movingAverage(
      raw.map((p) => p[field] ?? DEFAULT_MAX_OFFSET),
      ENVIRONMENT_ADAPTATION_SECONDS,
    );
  }

  const out: GpsNoiseParams[] = new Array(n);
  for (let i = 0; i < n; i += 1) {
    out[i] = {
      correlationTime: smoothed.correlationTime![i]!,
      horizontalRms: smoothed.horizontalRms![i]!,
      verticalRms: smoothed.verticalRms![i]!,
      crossTrackRatio: smoothed.crossTrackRatio![i]!,
      multipathRate: smoothed.multipathRate![i]!,
      multipathMagnitude: smoothed.multipathMagnitude![i]!,
      maxOffset: smoothed.maxOffset![i]!,
    };
  }
  return out;
}

/** Tỉ lệ chiều dài tuyến có dữ liệu loại đường, dạng thập phân. */
export function wayTypeCoverage(route: readonly RoutePoint[]): number {
  const last = route[route.length - 1];
  if (!last || last.distance <= 0) return 0;
  let known = 0;
  for (let i = 1; i < route.length; i += 1) {
    const start = route[i - 1]!;
    if (start.wayType && start.wayType !== 'unknown') {
      known += route[i]!.distance - start.distance;
    }
  }
  return known / last.distance;
}
