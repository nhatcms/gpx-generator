import type { BiometricParams, GeoPoint } from '../types';
import { haversine } from '../geo';
import { minettiCost } from './pace-run';
import { powerRequired, type BikeParams } from './pace-bike';
import { fromPhysical, generateOUSeries } from './ornstein-uhlenbeck';
import type { Gait } from './locomotion';
import { createRng, type Rng } from './random';

/**
 * Nhịp tim và cadence suy từ nỗ lực tức thời.
 *
 * Bản trước cho nhịp tim tăng tuyến tính theo tiến độ và nhảy theo độ dốc
 * ngay tại chỗ — tim thật không làm vậy. Tim đáp ứng nỗ lực **có trễ**: lên
 * nhanh hơn xuống (τ ~30s khi tăng sức, ~60s khi giảm), hạ dần khi dừng đèn
 * đỏ, và trôi lên chậm trong buổi dài (cardiac drift) dù pace không đổi.
 * Cadence bám tốc độ, rơi hẳn khi đi bộ, bằng 0 khi đứng hoặc thả trôi xe.
 */
export interface BiometricContext {
  /** Chuyển động thật, mỗi giây một điểm (trước nhiễu GPS). */
  points: readonly GeoPoint[];
  /** Độ dốc tại từng điểm. */
  grades: readonly number[];
  /** Kiểu di chuyển tại từng điểm. */
  gaits: readonly Gait[];
  /** Điểm đang đứng yên (trong khoảng dừng). */
  stopped: readonly boolean[];
  family: 'foot' | 'cycle';
  /** Tham số xe, khi `family` là `cycle`. */
  bike?: BikeParams;
  bio: BiometricParams;
  rng: Rng;
}

export interface BiometricSeries {
  heartRate?: number[];
  /** `undefined` ở điểm không có nhịp bước/đạp (dắt xe). */
  cadence?: (number | undefined)[];
}

/** Hằng số thời gian đáp ứng của tim, giây. */
const HR_TAU_UP = 30;
const HR_TAU_DOWN = 60;
/** Mức trôi nhịp tim qua cả buổi (cardiac drift), dạng thập phân. */
const CARDIAC_DRIFT = 0.05;
/** Mức nhịp tim khi nghỉ trong buổi, so với nhịp tim trung bình người dùng nhập. */
const RECOVERY_FLOOR = 0.62;
/** Tốc độ thả trôi xe đạp, m/s: dốc xuống và nhanh hơn mức này thì không đạp. */
const COAST_SPEED = 8;
const COAST_GRADE = -0.03;

/** Tốc độ tức thời (m/s) mỗi điểm, làm mượt nhẹ 5 giây. */
function speedsOf(points: readonly GeoPoint[]): number[] {
  const n = points.length;
  const raw = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i += 1) raw[i] = haversine(points[i - 1]!, points[i]!);
  if (n > 1) raw[0] = raw[1]!;
  return raw.map((_, i) => {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j += 1) {
      sum += raw[j]!;
      count += 1;
    }
    return sum / count;
  });
}

/**
 * Nỗ lực tức thời theo đơn vị tuỳ ý (chỉ tỉ lệ có nghĩa).
 *
 * Đi bộ/chạy: công suất chuyển hoá ∝ tốc độ × chi phí năng lượng mỗi mét theo
 * dốc (Minetti); đi bộ tốn khoảng một nửa chạy ở cùng tốc độ. Đạp xe: công
 * suất cơ học từ phương trình cân bằng lực, âm (đổ dốc) thì bằng 0.
 */
function effortSeries(ctx: BiometricContext, speeds: readonly number[]): number[] {
  return speeds.map((v, i) => {
    if (ctx.stopped[i]) return 0;
    const grade = ctx.grades[i] ?? 0;
    if (ctx.family === 'cycle' && ctx.bike) {
      if (ctx.gaits[i] === 'walk') return v * minettiCost(grade) * 0.55 * 30;
      return Math.max(0, powerRequired(v, grade, ctx.bike));
    }
    const walking = ctx.gaits[i] === 'walk';
    return v * minettiCost(grade) * (walking ? 0.55 : 1);
  });
}

function heartRateSeries(
  ctx: BiometricContext,
  effort: readonly number[],
  rng: Rng,
): number[] | undefined {
  const average = ctx.bio.averageHeartRate;
  if (average === undefined) return undefined;
  const range = ctx.bio.heartRateRange;
  const max = range?.max ?? ctx.bio.maxHeartRate ?? average * 1.15;
  const lowest = range?.min ?? 50;
  const n = effort.length;

  const moving = effort.filter((_, i) => !ctx.stopped[i]);
  const meanEffort = moving.reduce((a, b) => a + b, 0) / Math.max(1, moving.length) || 1;
  const floor = range ? range.min : average * RECOVERY_FLOOR;

  // Nhịp tim mục tiêu theo nỗ lực (tương đối), cộng trôi theo thời gian.
  const target = effort.map((e, i) => {
    const relative = Math.min(1.6, e / meanEffort);
    const drift = 1 + CARDIAC_DRIFT * (i / Math.max(1, n - 1));
    return (floor + (average - floor) * relative ** 0.8) * drift;
  });

  // Đáp ứng bậc nhất có trễ, lên nhanh hơn xuống. Bắt đầu từ mức gần nghỉ:
  // đầu buổi tim chưa lên kịp.
  const hr = new Array<number>(n);
  let current = floor * 1.1;
  for (let i = 0; i < n; i += 1) {
    const tau = target[i]! > current ? HR_TAU_UP : HR_TAU_DOWN;
    current += (target[i]! - current) * (1 - Math.exp(-1 / tau));
    hr[i] = current;
  }

  // Dao động nhỏ quanh đường đáp ứng (nhịp thở, đo đạc của dây đeo).
  const wobble = generateOUSeries(n, 1, fromPhysical(20, 0.012), rng);
  const withWobble = hr.map((v, i) => v * (1 + wobble[i]!));

  // Tịnh tiến để trung bình khớp số người dùng nhập, rồi chặn tối đa — lặp
  // vài lượt vì chặn trần làm trung bình hụt đi.
  let shifted = withWobble;
  for (let pass = 0; pass < 4; pass += 1) {
    const mean = shifted.reduce((a, b) => a + b, 0) / n;
    const delta = average - mean;
    if (Math.abs(delta) < 0.05) break;
    shifted = shifted.map((v) => Math.max(lowest, Math.min(max, v + delta)));
  }
  return shifted.map((v) => Math.max(lowest, Math.min(max, Math.round(v))));
}

function cadenceSeries(
  ctx: BiometricContext,
  speeds: readonly number[],
  rng: Rng,
): (number | undefined)[] | undefined {
  const average = ctx.bio.averageCadence;
  if (average === undefined) return undefined;
  const n = speeds.length;
  const wobble = generateOUSeries(n, 1, fromPhysical(30, 1), rng);

  const moving = speeds.filter((_, i) => !ctx.stopped[i] && ctx.gaits[i] !== 'walk');
  const meanSpeed = moving.reduce((a, b) => a + b, 0) / Math.max(1, moving.length) || 1;

  const raw = speeds.map((v, i): number | undefined => {
    if (ctx.stopped[i]) return 0;
    const grade = ctx.grades[i] ?? 0;
    if (ctx.family === 'foot') {
      // Đi bộ ~55–60 bước/phút mỗi chân so với ~85 khi chạy.
      if (ctx.gaits[i] === 'walk') return average * 0.65 * (1 + 0.02 * wobble[i]!);
      // Cadence chạy tăng chậm theo tốc độ (sải chân gánh phần lớn).
      return average * Math.max(0.85, Math.min(1.15, (v / meanSpeed) ** 0.3)) * (1 + 0.01 * wobble[i]!);
    }
    if (ctx.gaits[i] === 'walk') return undefined; // dắt xe
    if (grade < COAST_GRADE && v > COAST_SPEED) return 0; // thả trôi
    // Leo dốc gắt thì guồng chậm lại.
    const climb = grade > 0.04 ? 1 - Math.min(0.2, (grade - 0.04) * 2) : 1;
    return average * climb * (1 + 0.04 * wobble[i]!);
  });

  // Hiệu chỉnh theo trung bình trên các điểm đang đạp/bước (Garmin và Strava
  // đều tính cadence trung bình không gồm số 0).
  const active = raw.filter((c): c is number => c !== undefined && c > 0);
  const mean = active.reduce((a, b) => a + b, 0) / Math.max(1, active.length) || average;
  const scale = average / mean;
  return raw.map((c) => (c === undefined ? undefined : c === 0 ? 0 : Math.round(c * scale)));
}

/** Nhịp tim và cadence theo nỗ lực. Không bật gì thì trả về rỗng. */
export function computeBiometrics(ctx: BiometricContext): BiometricSeries {
  const speeds = speedsOf(ctx.points);
  const effort = effortSeries(ctx, speeds);
  // Luồng ngẫu nhiên riêng: bật hay tắt nhịp tim không đổi chuỗi cadence.
  const hrRng = createRng(Math.floor(ctx.rng.next() * 4294967296));
  const cadenceRng = createRng(Math.floor(ctx.rng.next() * 4294967296));
  const out: BiometricSeries = {};
  const heartRate = heartRateSeries(ctx, effort, hrRng);
  if (heartRate) out.heartRate = heartRate;
  const cadence = cadenceSeries(ctx, speeds, cadenceRng);
  if (cadence) out.cadence = cadence;
  return out;
}
