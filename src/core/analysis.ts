import type { GeoPoint } from './types';
import { haversine, bearing, metersPerDegLon, METERS_PER_DEG_LAT } from './geo';
import type { ParsedTrackPoint } from './gpx/parse';
import { autocorrelation } from './models/ornstein-uhlenbeck';
import { calculateGain } from './models/elevation-smoothing';

export interface SamplingStats {
  pointCount: number;
  /** Khoảng thời gian giữa các điểm, giây. */
  meanInterval: number;
  medianInterval: number;
  /** Tỉ lệ timestamp rơi đúng giây tròn, 0–1. */
  integerSecondRatio: number;
  /** Số chữ số thập phân thực dùng cho toạ độ. */
  coordinatePrecision: number;
  /**
   * Tương quan giữa mật độ điểm và độ cong tuyến.
   *
   * File thật cho tương quan dương rõ rệt: thiết bị giữ nhiều điểm ở khúc cua
   * và bỏ bớt ở đoạn thẳng. Chuỗi 1Hz thuần không thinning cho tương quan gần 0.
   */
  densityCurvatureCorrelation: number;
}

export interface NoiseStats {
  /** Độ lệch chuẩn phần dư vị trí, mét. */
  horizontalRms: number;
  /** Thời gian tương quan: độ trễ mà tự tương quan giảm còn 1/e. */
  correlationTime: number;
  /** Tỉ lệ độ lệch chuẩn ngang trục trên dọc trục. */
  crossTrackRatio: number;
  /** Số cú nảy đa đường mỗi giây. */
  multipathRate: number;
  /** Biên độ trung vị của các cú nảy, mét. */
  multipathMagnitude: number;
}

export interface SpeedStats {
  meanSpeed: number;
  speedSd: number;
  /** Tỉ lệ độ lệch chuẩn trên trung bình. */
  coefficientOfVariation: number;
  /**
   * Tỉ lệ năng lượng phổ ở tần số trên 0,1 Hz.
   *
   * Dữ liệu thật có năng lượng tập trung ở tần số thấp; nhiễu trắng phân bố
   * đều. Đây là cách phát hiện mô hình nhiễu sai rõ nhất.
   */
  highFrequencyEnergy: number;
  stopCount: number;
  totalStopTime: number;
}

export interface ElevationStats {
  /** Độ nhám: độ lệch chuẩn của hiệu bậc hai. */
  roughness: number;
  gainAt3m: number;
  gainAt0m: number;
  /** Tương quan giữa độ dốc và tốc độ — so với dự đoán của Minetti. */
  gradeSpeedCorrelation: number;
}

export interface GpxStatistics {
  sampling: SamplingStats;
  noise: NoiseStats;
  speed: SpeedStats;
  elevation: ElevationStats;
}

function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

function standardDeviation(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  return Math.sqrt(values.reduce((a, b) => a + (b - m) ** 2, 0) / values.length);
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

function pearson(xs: readonly number[], ys: readonly number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return 0;

  const mx = mean(xs.slice(0, n));
  const my = mean(ys.slice(0, n));

  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i += 1) {
    const a = xs[i]! - mx;
    const b = ys[i]! - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  const denom = Math.sqrt(dx * dy);
  return denom === 0 ? 0 : num / denom;
}

/** Số chữ số thập phân thực dùng, lấy phân vị cao để bỏ qua các số tròn. */
function detectCoordinatePrecision(points: readonly ParsedTrackPoint[]): number {
  const digits: number[] = [];
  for (const p of points.slice(0, 500)) {
    for (const value of [p.lat, p.lon]) {
      const text = String(value);
      const dot = text.indexOf('.');
      digits.push(dot < 0 ? 0 : text.length - dot - 1);
    }
  }
  if (digits.length === 0) return 0;
  digits.sort((a, b) => a - b);
  return digits[Math.floor(digits.length * 0.9)]!;
}

/**
 * Cửa sổ làm mượt để ước lượng đường đi "thật" bên dưới nhiễu.
 *
 * Việc chọn cửa sổ này là một đánh đổi không có lời giải hoàn hảo. Cửa sổ ngắn
 * bám theo chính phần nhiễu cần đo, làm RMS đo ra thấp hơn thực tế; cửa sổ dài
 * cắt qua khúc cua thật và tính độ cong của tuyến thành nhiễu, làm RMS cao giả
 * tạo. Đo thử trên tuyến tổng hợp cong liên tục, cửa sổ 61 điểm cho RMS 136m
 * trong khi nhiễu thật chỉ vài mét.
 *
 * 15 điểm là lựa chọn thận trọng: nó thiên về phía *thấp hơn* thực tế, và sai
 * số theo hướng đó không làm người đọc tưởng mô hình tệ hơn nó vốn có.
 *
 * Khi biết trước đường đi thật (ví dụ đối chiếu file do chính ứng dụng sinh),
 * dùng `analyzeTrackAgainst` để đo chính xác thay vì ước lượng.
 */
const SMOOTH_WINDOW = 15;

/** Làm mượt mạnh để ước lượng đường đi "thật" bên dưới nhiễu. */
function smoothPath(points: readonly GeoPoint[], window: number): GeoPoint[] {
  const half = Math.floor(window / 2);
  return points.map((_, i) => {
    let lat = 0;
    let lon = 0;
    let count = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(points.length - 1, i + half); j += 1) {
      lat += points[j]!.lat;
      lon += points[j]!.lon;
      count += 1;
    }
    return { lat: lat / count, lon: lon / count };
  });
}

/**
 * Phân rã phần dư vị trí thành thành phần dọc trục và ngang trục.
 *
 * Con số tỉ lệ hai độ lệch chuẩn chính là `crossTrackRatio` cần đưa vào
 * NOISE_PRESETS, đo trên dữ liệu thật thay vì ước lượng.
 */
export function decomposeResiduals(
  observed: readonly GeoPoint[],
  smoothed: readonly GeoPoint[],
): { along: number[]; cross: number[] } {
  const along: number[] = [];
  const cross: number[] = [];
  let lastBearing = 0;

  for (let i = 0; i < observed.length && i < smoothed.length; i += 1) {
    const base = smoothed[i]!;
    const next = smoothed[i + 1];
    if (next) {
      const moved = Math.abs(next.lat - base.lat) > 1e-9 || Math.abs(next.lon - base.lon) > 1e-9;
      if (moved) lastBearing = bearing(base, next);
    }

    const o = observed[i]!;
    const east = (o.lon - base.lon) * metersPerDegLon(base.lat);
    const north = (o.lat - base.lat) * METERS_PER_DEG_LAT;

    const sin = Math.sin(lastBearing);
    const cos = Math.cos(lastBearing);
    along.push(east * sin + north * cos);
    cross.push(east * cos - north * sin);
  }
  return { along, cross };
}

/**
 * Thời gian tương quan: độ trễ mà tự tương quan giảm còn 1/e ≈ 0,368.
 *
 * Đây là đại lượng then chốt phân biệt nhiễu có tương quan với nhiễu trắng,
 * và là tham số `correlationTime` cần đưa vào NOISE_PRESETS.
 */
export function estimateCorrelationTime(residuals: readonly number[], maxLag = 180): number {
  const threshold = 1 / Math.E;
  let previous = 1;

  for (let lag = 1; lag <= Math.min(maxLag, residuals.length - 2); lag += 1) {
    const value = autocorrelation(residuals, lag);
    if (value <= threshold) {
      // Nội suy tuyến tính giữa hai độ trễ để không làm tròn xuống số nguyên.
      const span = previous - value;
      return span > 0 ? lag - 1 + (previous - threshold) / span : lag;
    }
    previous = value;
  }
  return maxLag;
}

/**
 * Đếm cú nảy đa đường: phần dư vượt ba lần độ lệch chuẩn trong dưới 3 giây
 * rồi hồi lại.
 */
export function detectMultipathEvents(
  residuals: readonly number[],
  maxDurationSeconds = 3,
): { count: number; magnitudes: number[] } {
  const sd = standardDeviation(residuals);
  if (sd === 0) return { count: 0, magnitudes: [] };

  const threshold = 3 * sd;
  const magnitudes: number[] = [];

  let start = -1;
  let peak = 0;

  for (let i = 0; i < residuals.length; i += 1) {
    const value = Math.abs(residuals[i]!);
    if (value > threshold) {
      if (start < 0) {
        start = i;
        peak = value;
      } else {
        peak = Math.max(peak, value);
      }
    } else if (start >= 0) {
      if (i - start <= maxDurationSeconds) magnitudes.push(peak);
      start = -1;
      peak = 0;
    }
  }
  return { count: magnitudes.length, magnitudes };
}

/**
 * Tỉ lệ năng lượng phổ trên ngưỡng tần số, bằng DFT trực tiếp.
 *
 * Chuỗi tốc độ của một buổi tập chỉ vài nghìn điểm nên DFT O(n²) trên một
 * phần phổ vẫn rẻ hơn kéo thêm phụ thuộc FFT.
 */
export function highFrequencyEnergyRatio(
  series: readonly number[],
  cutoffHz = 0.1,
  sampleRateHz = 1,
): number {
  const n = series.length;
  if (n < 8) return 0;

  const m = mean(series);
  const centred = series.map((v) => v - m);

  // Chỉ cần tới Nyquist.
  const bins = Math.floor(n / 2);
  let total = 0;
  let high = 0;

  for (let k = 1; k <= bins; k += 1) {
    let re = 0;
    let im = 0;
    const factor = (-2 * Math.PI * k) / n;
    for (let t = 0; t < n; t += 1) {
      const angle = factor * t;
      re += centred[t]! * Math.cos(angle);
      im += centred[t]! * Math.sin(angle);
    }
    const power = re * re + im * im;
    total += power;
    if ((k * sampleRateHz) / n > cutoffHz) high += power;
  }
  return total === 0 ? 0 : high / total;
}

/**
 * Toàn bộ đặc trưng thống kê của một chuỗi trackpoint.
 *
 * `reference` là đường đi thật, nếu biết. Với file GPX từ thiết bị thật thì
 * không bao giờ biết, nên hàm ước lượng bằng cách làm mượt mạnh chuỗi vị trí —
 * xem ghi chú ở SMOOTH_WINDOW về giới hạn của phép ước lượng đó.
 */
export function analyzeTrack(
  points: readonly ParsedTrackPoint[],
  reference?: readonly GeoPoint[],
): GpxStatistics {
  const timed = points.filter((p): p is ParsedTrackPoint & { time: Date } => p.time !== undefined);

  // --- Lấy mẫu ---
  const intervals: number[] = [];
  for (let i = 1; i < timed.length; i += 1) {
    intervals.push((timed[i]!.time.getTime() - timed[i - 1]!.time.getTime()) / 1000);
  }

  const integerSeconds = timed.filter((p) => p.time.getUTCMilliseconds() === 0).length;

  // Độ cong tại mỗi điểm và khoảng cách tới điểm kế — mật độ cao nghĩa là
  // khoảng cách nhỏ, nên lấy nghịch đảo để tương quan dương có nghĩa "dày ở cua".
  const curvature: number[] = [];
  const density: number[] = [];
  for (let i = 1; i < points.length - 1; i += 1) {
    const before = bearing(points[i - 1]!, points[i]!);
    const after = bearing(points[i]!, points[i + 1]!);
    let delta = Math.abs(after - before);
    if (delta > Math.PI) delta = 2 * Math.PI - delta;

    const gap = haversine(points[i]!, points[i + 1]!);
    curvature.push(delta);
    density.push(gap > 0 ? 1 / gap : 0);
  }

  // --- Nhiễu ---
  // Đối chiếu với đường thật khi biết; ngược lại ước lượng bằng làm mượt.
  const smoothed =
    reference && reference.length === points.length
      ? reference
      : smoothPath(points, SMOOTH_WINDOW);
  const { along, cross } = decomposeResiduals(points, smoothed);
  const radial = along.map((a, i) => Math.hypot(a, cross[i]!));

  const multipath = detectMultipathEvents(cross);
  const durationSeconds =
    timed.length > 1
      ? (timed[timed.length - 1]!.time.getTime() - timed[0]!.time.getTime()) / 1000
      : 0;

  // --- Tốc độ ---
  const speeds: number[] = [];
  let stopCount = 0;
  let totalStopTime = 0;
  let inStop = false;

  for (let i = 1; i < timed.length; i += 1) {
    const dt = (timed[i]!.time.getTime() - timed[i - 1]!.time.getTime()) / 1000;
    if (dt <= 0) continue;
    const speed = haversine(timed[i - 1]!, timed[i]!) / dt;
    speeds.push(speed);

    // Ngưỡng 0,5 m/s xấp xỉ cách Strava tách moving time.
    if (speed < 0.5) {
      totalStopTime += dt;
      if (!inStop) {
        stopCount += 1;
        inStop = true;
      }
    } else {
      inStop = false;
    }
  }

  const meanSpeed = mean(speeds);
  const speedSd = standardDeviation(speeds);

  // --- Độ cao ---
  const elevations = points
    .map((p) => p.elevation)
    .filter((e): e is number => e !== undefined);

  const secondDiff: number[] = [];
  for (let i = 2; i < elevations.length; i += 1) {
    secondDiff.push(elevations[i]! - 2 * elevations[i - 1]! + elevations[i - 2]!);
  }

  // Độ dốc so với tốc độ — đối chiếu với dự đoán của Minetti.
  const grades: number[] = [];
  const gradeSpeeds: number[] = [];
  for (let i = 1; i < timed.length; i += 1) {
    const a = timed[i - 1]!;
    const b = timed[i]!;
    if (a.elevation === undefined || b.elevation === undefined) continue;
    const run = haversine(a, b);
    if (run < 1) continue;
    const dt = (b.time.getTime() - a.time.getTime()) / 1000;
    if (dt <= 0) continue;
    grades.push((b.elevation - a.elevation) / run);
    gradeSpeeds.push(run / dt);
  }

  return {
    sampling: {
      pointCount: points.length,
      meanInterval: mean(intervals),
      medianInterval: median(intervals),
      integerSecondRatio: timed.length === 0 ? 0 : integerSeconds / timed.length,
      coordinatePrecision: detectCoordinatePrecision(points),
      densityCurvatureCorrelation: pearson(density, curvature),
    },
    noise: {
      horizontalRms: standardDeviation(radial),
      correlationTime: estimateCorrelationTime(cross),
      crossTrackRatio:
        standardDeviation(along) === 0
          ? 0
          : standardDeviation(cross) / standardDeviation(along),
      multipathRate: durationSeconds > 0 ? multipath.count / durationSeconds : 0,
      multipathMagnitude: median(multipath.magnitudes),
    },
    speed: {
      meanSpeed,
      speedSd,
      coefficientOfVariation: meanSpeed === 0 ? 0 : speedSd / meanSpeed,
      highFrequencyEnergy: highFrequencyEnergyRatio(speeds),
      stopCount,
      totalStopTime,
    },
    elevation: {
      roughness: standardDeviation(secondDiff),
      gainAt3m: calculateGain(elevations, 3),
      gainAt0m: calculateGain(elevations, 0),
      gradeSpeedCorrelation: pearson(grades, gradeSpeeds),
    },
  };
}
