import type { ActivityParams, GeoPoint, RoutePoint } from './types';
import { generateActivity, type GenerationResult } from './generate';
import type { DeviceProfile } from './gpx/devices';
import { bearing, cumulativeDistance, destination } from './geo';
import { densifyRoute } from './route';
import { createRng, type Rng } from './models/random';
import { fromPhysical, generateOUSeries } from './models/ornstein-uhlenbeck';

/**
 * Chế độ "Chạy đôi": hai người chạy cùng nhau trên cùng một tuyến gốc, mỗi
 * người một file GPX. Không có engine riêng — mỗi người là một lần gọi
 * `generateActivity` với tham số và tuyến đã được biến thể hoá ở đây.
 */

export interface HeartRateRange {
  min: number;
  max: number;
}

export interface PairRunConfig {
  /** B xuất phát sau A trong khoảng này, giây. Chọn ngẫu nhiên trong [min, max]. */
  startOffset: { min: number; max: number };
  /** Biên độ lệch ngang của B so với tuyến gốc, mét. Mỗi ngày chọn một biên độ trong [min, max]. */
  lateral: { min: number; max: number };
  /** Chênh pace tối đa giữa hai người, dạng thập phân (0,05 = 5%). */
  maxPaceGap: number;
  heartRateA: HeartRateRange;
  heartRateB: HeartRateRange;
  /** Hạt giống chung: cùng cấu hình + cùng hạt giống ra đúng kết quả cũ. */
  seed: number;
}

export const DEFAULT_PAIR_CONFIG: PairRunConfig = {
  startOffset: { min: 5, max: 90 },
  lateral: { min: 1, max: 4 },
  maxPaceGap: 0.05,
  heartRateA: { min: 135, max: 168 },
  heartRateB: { min: 140, max: 172 },
  seed: 1,
};

/** Một ngày chạy đôi. Tuyến do tầng gọi truyền vào theo từng ngày. */
export interface PairDayInput {
  /** Giờ xuất phát của A. */
  startTime: Date;
  /** Quãng đường, mét. */
  targetDistance: number;
  /** Thời gian của A, giây. */
  targetDuration: number;
}

/** Những giá trị ngẫu nhiên đã chọn cho một ngày — để hiển thị và kiểm tra. */
export interface PairPlan {
  /** B xuất phát sau A bao nhiêu giây. */
  startOffsetSec: number;
  /** (durationB − durationA) / durationA. Âm nghĩa là B nhanh hơn. */
  paceGap: number;
  /** Biên độ lệch ngang đã chọn, mét. */
  lateralAmplitude: number;
  paramsA: ActivityParams;
  paramsB: ActivityParams;
}

export interface PairDayResult {
  plan: PairPlan;
  a: GenerationResult;
  b: GenerationResult;
}

/** Giữ pace trung bình của hai người khác nhau rõ rệt: tối thiểu chừng này của mức tối đa. */
const MIN_GAP_SHARE = 0.3;
/** Nhịp tim trung bình nằm ở chừng này của khoảng [min, max]. */
const HR_AVERAGE_SHARE = 0.6;
/** Thời gian tương quan của độ lệch ngang theo quãng đường, mét. */
const LATERAL_TAU_METERS = 120;
const LATERAL_STEP_METERS = 2;
/** Khoảng cách giữa hai mốc của dao động ngang; giữa các mốc nội suy smoothstep. */
const LATERAL_KNOT_METERS = 30;

const HR_FLOOR = 40;
const HR_CEILING = 230;

/** Danh sách lỗi cấu hình; rỗng là hợp lệ. */
export function validatePairConfig(config: PairRunConfig): string[] {
  const errors: string[] = [];
  const { startOffset, lateral, maxPaceGap } = config;
  if (!(startOffset.min >= 0) || !(startOffset.max >= startOffset.min)) {
    errors.push('Khoảng lệch giờ không hợp lệ (cần 0 ≤ tối thiểu ≤ tối đa).');
  }
  if (!(lateral.min >= 0) || !(lateral.max >= lateral.min) || lateral.max > 12) {
    errors.push('Biên độ lệch ngang không hợp lệ (cần 0 ≤ tối thiểu ≤ tối đa ≤ 12 m).');
  }
  if (!(maxPaceGap >= 0) || maxPaceGap > 0.3) {
    errors.push('Chênh pace tối đa phải trong khoảng 0–30%.');
  }
  for (const [label, hr] of [['A', config.heartRateA], ['B', config.heartRateB]] as const) {
    if (!(hr.min >= HR_FLOOR) || !(hr.max <= HR_CEILING) || !(hr.max - hr.min >= 5)) {
      errors.push(`Khoảng nhịp tim của ${label} không hợp lệ (${HR_FLOOR}–${HR_CEILING}, rộng ít nhất 5 bpm).`);
    }
  }
  return errors;
}

/** Số nguyên 31-bit từ một luồng ngẫu nhiên, dùng làm hạt giống con. */
function subSeed(rng: Rng): number {
  return Math.floor(rng.next() * 2_147_483_647);
}

function uniform(rng: Rng, min: number, max: number): number {
  return min + (max - min) * rng.next();
}

function biometricsFor(range: HeartRateRange, base: ActivityParams): NonNullable<ActivityParams['biometrics']> {
  return {
    ...base.biometrics,
    averageHeartRate: Math.round(range.min + (range.max - range.min) * HR_AVERAGE_SHARE),
    maxHeartRate: range.max,
    heartRateRange: { min: range.min, max: range.max },
  };
}

/**
 * Chọn các giá trị ngẫu nhiên của một ngày và dựng tham số cho A và B.
 * Hàm thuần theo `(config.seed, dayIndex)`: không phụ thuộc thứ tự các ngày.
 */
export function planPairDay(
  config: PairRunConfig,
  day: PairDayInput,
  dayIndex: number,
  base: ActivityParams,
): PairPlan {
  const rng = createRng(config.seed * 1_000_003 + dayIndex * 7919 + 17);

  const startOffsetSec = Math.round(uniform(rng, config.startOffset.min, config.startOffset.max));

  // Dấu ngẫu nhiên, độ lớn trong [MIN_GAP_SHARE·max, max]: hai người luôn có
  // pace riêng nhưng không bao giờ vượt mức tối đa.
  const sign = rng.next() < 0.5 ? -1 : 1;
  const paceGap = sign * uniform(rng, config.maxPaceGap * MIN_GAP_SHARE, config.maxPaceGap);

  const lateralAmplitude = uniform(rng, config.lateral.min, config.lateral.max);

  const shared: ActivityParams = {
    ...base,
    startTime: day.startTime,
    targetDistance: day.targetDistance,
    durationBasis: base.durationBasis,
  };

  const paramsA: ActivityParams = {
    ...shared,
    name: `${base.name} (A)`,
    targetDuration: day.targetDuration,
    seed: subSeed(rng),
    biometrics: biometricsFor(config.heartRateA, base),
  };
  const paramsB: ActivityParams = {
    ...shared,
    name: `${base.name} (B)`,
    startTime: new Date(day.startTime.getTime() + startOffsetSec * 1000),
    targetDuration: day.targetDuration * (1 + paceGap),
    seed: subSeed(rng),
    biometrics: biometricsFor(config.heartRateB, base),
  };

  return { startOffsetSec, paceGap, lateralAmplitude, paramsA, paramsB };
}

/**
 * Dịch tuyến sang ngang một độ lệch thay đổi mượt theo quãng đường.
 *
 * Độ lệch = `amplitude · tanh(x / amplitude)` với x là một bên cố định (nửa
 * biên độ) cộng dao động OU: liên tục, không bao giờ vượt `amplitude`, và
 * đủ chậm (mốc 30 m, τ ≈ 120 m) để không thấy giật. Dịch tuyến đầu vào chứ không dịch
 * điểm đầu ra, nên quỹ đạo người và nhiễu GPS của engine vẫn chạy trên nó.
 */
export function offsetRouteLaterally(
  route: readonly RoutePoint[],
  amplitude: number,
  rng: Rng,
): RoutePoint[] {
  const dense = densifyRoute(route, LATERAL_STEP_METERS);
  if (amplitude <= 0 || dense.length < 2) return dense;

  const side = rng.next() < 0.5 ? -1 : 1;
  // OU lấy mẫu mỗi 2 m là bước ngẫu nhiên thô (giật cỡ 1 m giữa hai điểm kề
  // nhau): lấy mẫu thưa theo mốc rồi nội suy mượt giữa các mốc.
  const knotEvery = Math.max(1, Math.round(LATERAL_KNOT_METERS / LATERAL_STEP_METERS));
  const knots = generateOUSeries(
    Math.ceil(dense.length / knotEvery) + 2,
    LATERAL_KNOT_METERS,
    fromPhysical(LATERAL_TAU_METERS, amplitude * 0.3),
    rng,
  );
  const wobble = dense.map((_, i) => {
    const k = Math.floor(i / knotEvery);
    const t = (i - k * knotEvery) / knotEvery;
    const eased = t * t * (3 - 2 * t);
    return knots[k]! * (1 - eased) + knots[k + 1]! * eased;
  });

  const shifted: RoutePoint[] = dense.map((p, i) => {
    const prev: GeoPoint = dense[Math.max(0, i - 1)]!;
    const next: GeoPoint = dense[Math.min(dense.length - 1, i + 1)]!;
    const heading = bearing(prev, next);
    const x = side * amplitude * 0.5 + wobble[i]!;
    const offset = amplitude * Math.tanh(x / amplitude);
    const moved = destination(p, heading + Math.PI / 2, offset);
    return { ...p, lat: moved.lat, lon: moved.lon };
  });

  const distances = cumulativeDistance(shifted);
  return shifted.map((p, i) => ({ ...p, distance: distances[i]! }));
}

/** Sinh cặp hoạt động của một ngày. */
export function generatePairDay(
  route: readonly RoutePoint[],
  config: PairRunConfig,
  day: PairDayInput,
  dayIndex: number,
  base: ActivityParams,
  device: DeviceProfile,
): PairDayResult {
  const errors = validatePairConfig(config);
  if (errors.length > 0) throw new Error(errors[0]);

  const plan = planPairDay(config, day, dayIndex, base);
  const lateralRng = createRng(plan.paramsB.seed ^ 0x51ed);
  const routeB = offsetRouteLaterally(route, plan.lateralAmplitude, lateralRng);

  const a = generateActivity(route, plan.paramsA, device);
  const b = generateActivity(routeB, plan.paramsB, device);
  return { plan, a, b };
}
