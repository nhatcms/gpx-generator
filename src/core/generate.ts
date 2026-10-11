import type {
  Activity,
  ActivityParams,
  RoutePoint,
  StopInterval,
  TrackPoint,
} from './types';
import { totalDistance, cumulativeDistance, haversine } from './geo';
import { simplifyTrack } from './simplify';
import type { DeviceProfile } from './gpx/devices';
import type { Rng } from './models/random';
import { createRng } from './models/random';
import { fromPhysical, generateOUSeries } from './models/ornstein-uhlenbeck';
import {
  smoothElevation,
  calculateGrades,
  calculateGain,
} from './models/elevation-smoothing';
import { runSpeedAtGrade, progressFactor, DEFAULT_RUN_PARAMS } from './models/pace-run';
import { runSurfaceFactor, bikeCrrFactor } from './models/surface';
import {
  bikeSpeedAtGrade,
  powerForFlatSpeed,
  DEFAULT_BIKE_PARAMS,
} from './models/pace-bike';
import { planStops, totalStopTime, DEFAULT_STOP_PARAMS, type Stop } from './models/stops';
import { resampleToIntegerSeconds, keepIndicesFor } from './models/resample';
import { addGpsNoise, getNoisePreset, DEFAULT_NOISE_PRESET } from './models/gps-noise';
import { AUTO_NOISE_PRESET, noiseAlongTrack, wayTypeCoverage } from './models/road-environment';

export interface GenerationSummary {
  /** Quãng đường đo trên chuỗi điểm cuối cùng sẽ ghi vào file, mét. */
  distance: number;
  /** Quãng đường trước khi thêm nhiễu, để đối chiếu. */
  distanceBeforeNoise: number;
  /** Quãng đường sau nhiễu nhưng trước thinning. */
  distanceAfterNoise: number;
  movingTime: number;
  elapsedTime: number;
  elevationGain: number;
  pointCount: number;
  stopCount: number;
  /** Số vòng hiệu chỉnh đã chạy. */
  iterations: number;
  /** Sai lệch quãng đường còn lại, dạng thập phân. */
  distanceError: number;
  /** Sai lệch thời gian còn lại, dạng thập phân. */
  durationError: number;
  /** Số điểm bị kéo về vì nhiễu đẩy ra quá xa đường gốc. */
  clampedCount: number;
  /**
   * Độ lệch chuẩn pace trên **mô hình pace**, trước khi thêm nhiễu GPS, dạng
   * thập phân của pace trung bình.
   *
   * Đây là đại lượng mà tiêu chí chấp nhận số 5 nói tới. Đo sau khi thêm nhiễu
   * sẽ ra con số lớn hơn nhiều ở các preset nhiễu mạnh — đó là đặc tính thật
   * của GPS đô thị chứ không phải lỗi mô hình, nhưng nó không trả lời được câu
   * hỏi "mô hình pace có biến thiên tự nhiên không".
   */
  paceVariability: number;
  /** Độ lệch chuẩn pace đo trên chuỗi cuối cùng, đã gồm nhiễu GPS. */
  paceVariabilityWithNoise: number;
  /** Cảnh báo cho tầng gọi — vòng lặp chưa hội tụ, điểm vượt giới hạn… */
  warnings: string[];
}

export interface GenerationResult {
  activity: Activity;
  summary: GenerationSummary;
  stopIntervals: StopInterval[];
}

/**
 * Cắt tuyến về đúng `targetLength` mét, nội suy điểm cuối.
 *
 * Dùng để hiệu chỉnh quãng đường: nhiễu GPS làm quãng đường đo được dài hơn
 * hình học thật, nên muốn con số Strava tính ra khớp mục tiêu thì phải đi
 * ngắn hơn một chút.
 */
function truncateRoute(route: readonly RoutePoint[], targetLength: number): RoutePoint[] {
  const last = route[route.length - 1];
  if (!last || targetLength >= last.distance) return [...route];

  const out: RoutePoint[] = [];
  for (let i = 0; i < route.length; i += 1) {
    const p = route[i]!;
    if (p.distance <= targetLength) {
      out.push(p);
      continue;
    }
    // Nội suy điểm cuối tại đúng targetLength.
    const prev = route[i - 1];
    if (prev) {
      const span = p.distance - prev.distance;
      const t = span > 0 ? (targetLength - prev.distance) / span : 0;
      out.push({
        lat: prev.lat + (p.lat - prev.lat) * t,
        lon: prev.lon + (p.lon - prev.lon) * t,
        distance: targetLength,
        elevation: (prev.elevation ?? 0) + ((p.elevation ?? 0) - (prev.elevation ?? 0)) * t,
      });
    }
    break;
  }
  return out.length >= 2 ? out : [...route];
}

/** Độ lệch chuẩn tốc độ tức thời, chia cho tốc độ trung bình. */
function speedVariability(points: readonly TrackPoint[]): number {
  const speeds: number[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const dt = (points[i]!.time.getTime() - points[i - 1]!.time.getTime()) / 1000;
    if (dt > 0) speeds.push(haversine(points[i - 1]!, points[i]!) / dt);
  }
  if (speeds.length < 2) return 0;

  const mean = speeds.reduce((a, b) => a + b, 0) / speeds.length;
  if (mean <= 0) return 0;
  const variance = speeds.reduce((a, b) => a + (b - mean) ** 2, 0) / speeds.length;
  return Math.sqrt(variance) / mean;
}

const MAX_ITERATIONS = 8;
const DISTANCE_TOLERANCE = 0.005;

/** Dao động pace tự nhiên: OU với thời gian tương quan 30–90 giây. */
function buildPaceVariation(
  sampleCount: number,
  rng: Rng,
  relativeSd = 0.03,
): number[] {
  return generateOUSeries(sampleCount, 1, fromPhysical(60, relativeSd), rng);
}

/**
 * Sinh một hoạt động hoàn chỉnh từ tuyến đường và tham số người dùng.
 *
 * Thứ tự các bước là một ràng buộc, không phải tuỳ chọn:
 *
 *  1. Làm mượt elevation — phải xong trước khi tính độ dốc, vì elevation thô
 *     cho độ dốc giả hàng chục phần trăm giữa hai điểm cách nhau vài mét.
 *  2. Tính độ dốc và hàm tốc độ.
 *  3. Chèn khoảng dừng, hiệu chỉnh để tổng thời gian khớp mục tiêu.
 *  4. Lượng tử hoá về lưới giây chẵn — phải xong **trước** khi thêm nhiễu, vì
 *     nội suy sau khi thêm nhiễu sẽ làm phẳng chính phần nhiễu vừa thêm.
 *  5. Thêm nhiễu GPS.
 *  6. RDP thinning, giữ biên các khoảng dừng.
 *  7. Đo quãng đường trên **chuỗi cuối cùng** — sau nhiễu (làm tăng quãng
 *     đường) và sau thinning (làm giảm) — rồi hiệu chỉnh nếu lệch.
 */
export function generateActivity(
  route: readonly RoutePoint[],
  params: ActivityParams,
  device: DeviceProfile,
): GenerationResult {
  if (route.length < 2) {
    throw new Error('Tuyến đường cần ít nhất 2 điểm.');
  }

  const warnings: string[] = [];

  // Bước 1: làm mượt elevation.
  const rawElevations = route.map((p) => p.elevation ?? 0);
  const smoothedElevations = smoothElevation(rawElevations, 15);
  const distances = route.map((p) => p.distance);

  const smoothedRoute: RoutePoint[] = route.map((p, i) => ({
    ...p,
    elevation: smoothedElevations[i]!,
  }));

  // Bước 2: độ dốc từ elevation đã mượt.
  const grades = calculateGrades(smoothedElevations, distances);
  const routeLength = distances[distances.length - 1]!;
  if (routeLength <= 0) {
    throw new Error('Tuyến đường có chiều dài bằng 0.');
  }

  const gradeAt = (d: number): number => {
    const ratio = Math.max(0, Math.min(1, d / routeLength));
    const index = Math.min(grades.length - 1, Math.round(ratio * (grades.length - 1)));
    return grades[index] ?? 0;
  };

  // Hệ số ma sát theo mặt đường, tra theo quãng đường giống gradeAt. Tuyến
  // không có dữ liệu surface thì mọi hệ số bằng 1 và mô hình y hệt trước đây.
  const runSurfaceFactors = route.map((p) => runSurfaceFactor(p.surface));
  const bikeCrrFactors = route.map((p) => bikeCrrFactor(p.surface));

  const surfaceAt = (d: number, factors: readonly number[]): number => {
    const ratio = Math.max(0, Math.min(1, d / routeLength));
    const index = Math.min(factors.length - 1, Math.round(ratio * (factors.length - 1)));
    return factors[index] ?? 1;
  };

  // Chế độ tự động chọn môi trường theo loại đường của từng đoạn; preset nền
  // chỉ dùng cho đoạn thiếu dữ liệu. Không có dữ liệu nào thì cả tuyến chạy
  // trên preset nền và người dùng cần được biết điều đó.
  const autoNoise = params.noisePreset === AUTO_NOISE_PRESET;
  const noise = getNoisePreset(autoNoise ? DEFAULT_NOISE_PRESET : params.noisePreset);
  if (autoNoise && wayTypeCoverage(route) < 0.5) {
    warnings.push(
      'Tuyến thiếu dữ liệu loại đường nên nhiễu GPS dùng preset ngoại ô cho ' +
        'phần lớn tuyến. Vẽ lại tuyến để tải lại dữ liệu từ dịch vụ tìm đường.',
    );
  }

  // Mục tiêu moving time: nếu người dùng nhập elapsed thì trừ thời gian dừng.
  const tolerance = params.simplifyTolerance ?? device.simplifyTolerance;

  // Hạt giống giữ nguyên qua mọi vòng lặp hiệu chỉnh: đổi hạt giống mỗi vòng
  // sẽ cho một hình dạng nhiễu khác và vòng lặp không hội tụ.
  const stopRng = createRng(params.seed ^ 0x5f3a);
  const estimatedMovingTime =
    params.durationBasis === 'moving' ? params.targetDuration : params.targetDuration * 0.95;

  const stops: Stop[] = params.simulateStops
    ? planStops(smoothedRoute, DEFAULT_STOP_PARAMS, stopRng, estimatedMovingTime)
    : [];
  const stopTime = totalStopTime(stops);

  const targetMovingTime =
    params.durationBasis === 'moving'
      ? params.targetDuration
      : Math.max(60, params.targetDuration - stopTime);

  // Hai hệ số hiệu chỉnh, tinh chỉnh qua các vòng lặp.
  //
  // `speedScale` chỉnh tổng thời gian. `travelFraction` chỉnh quãng đường: nó
  // quyết định đi hết bao nhiêu phần của tuyến. Cần tới nó vì nhiễu GPS làm
  // quãng đường **đo được** dài hơn quãng đường hình học — ở preset nhiều
  // nhiễu mức tăng lên tới hơn 10% — mà hình học tuyến thì cố định. Không có
  // cách nào chỉnh quãng đường bằng tốc độ.
  let speedScale = 1;
  let travelFraction = 1;
  // Cặp (travelFraction, quãng đường đo được) của vòng trước, cho phép cập
  // nhật kiểu dây cung (secant). Quan hệ giữa hai đại lượng này không tuyến
  // tính khi nhiễu không đồng đều dọc tuyến — cắt bớt phần cuối là hẻm nhiễu
  // mạnh làm hệ số phình quãng đường đổi theo — nên nhân theo tỉ lệ sai lệch
  // thuần tuý hội tụ chậm hoặc dao động.
  let previous: { fraction: number; distance: number } | null = null;

  let best: {
    points: TrackPoint[];
    stopIntervals: StopInterval[];
    movingTime: number;
    elapsedTime: number;
    distance: number;
    distanceBeforeNoise: number;
    distanceAfterNoise: number;
    clampedCount: number;
    paceVariability: number;
    paceVariabilityWithNoise: number;
  } | null = null;

  let iterations = 0;

  for (let iter = 0; iter < MAX_ITERATIONS; iter += 1) {
    iterations = iter + 1;

    // Hạt giống cố định cho mỗi vòng — xem ghi chú trên.
    const paceRng = createRng(params.seed);
    const noiseRng = createRng(params.seed ^ 0x9e37);

    const variationSamples = Math.max(16, Math.ceil(targetMovingTime) + 16);
    const variation = buildPaceVariation(variationSamples, paceRng);

    // Bước 3: hàm tốc độ theo quãng đường.
    const baseSpeed = (routeLength / targetMovingTime) * speedScale;

    const bikeParams = {
      ...DEFAULT_BIKE_PARAMS,
      ...(params.totalMassKg !== undefined ? { totalMass: params.totalMassKg } : {}),
    };
    const bikePower = powerForFlatSpeed(baseSpeed, bikeParams);

    let lastBikeSpeed = baseSpeed;

    const speedAt = (d: number): number => {
      const grade = gradeAt(d);

      let speed: number;
      if (params.mode === 'run') {
        // Mặt đường mềm/thô hấp thụ lực đạp — giảm tốc độ ở cùng nỗ lực.
        speed = runSpeedAtGrade(baseSpeed, grade) * surfaceAt(d, runSurfaceFactors);
      } else {
        // Mặt đường thô tăng cản lăn; giữ nguyên công suất, giải lại tốc độ.
        const crrFactor = surfaceAt(d, bikeCrrFactors);
        const segmentParams =
          crrFactor === 1 ? bikeParams : { ...bikeParams, crr: bikeParams.crr * crrFactor };
        speed = bikeSpeedAtGrade(bikePower, grade, segmentParams, lastBikeSpeed);
        lastBikeSpeed = speed;
      }

      speed *= progressFactor(d, routeLength, {
        ...DEFAULT_RUN_PARAMS,
        fatigueFactor: params.fatigueFactor,
      });

      // Dao động tự nhiên, lấy mẫu theo tiến độ quãng đường.
      const vIndex = Math.min(
        variation.length - 1,
        Math.floor((d / routeLength) * (variation.length - 1)),
      );
      speed *= 1 + variation[vIndex]!;

      return Math.max(0.3, speed);
    };

    // Bước 4: lưới giây chẵn, trên phần tuyến đã cắt theo travelFraction.
    const travelRoute = truncateRoute(smoothedRoute, routeLength * travelFraction);
    const resampled = resampleToIntegerSeconds(
      travelRoute,
      speedAt,
      params.startTime,
      stops,
    );

    if (resampled.points.length < 2) {
      throw new Error('Không sinh được trackpoint nào — kiểm tra tham số thời gian.');
    }

    const distanceBeforeNoise = totalDistance(resampled.points);
    const paceVariability = speedVariability(resampled.points);

    // Bước 5: nhiễu GPS. Chạy sau lượng tử hoá thời gian, trước thinning.
    // Ở chế độ tự động, mỗi trackpoint mang môi trường của đoạn đường nó đang
    // đi qua — đại lộ thoáng ít nhiễu, hẻm hẹp nhiễu mạnh.
    const noiseParams = autoNoise
      ? noiseAlongTrack(resampled.points, travelRoute, noise)
      : noise;
    const noised = addGpsNoise(resampled.points, noiseParams, noiseRng, travelRoute);
    const distanceAfterNoise = totalDistance(noised.points);

    // Làm mượt lại độ cao sau khi thêm nhiễu đứng.
    //
    // Thiết bị thật lọc độ cao trong firmware (khí áp kế kết hợp bộ lọc
    // Kalman) trước khi ghi, nên file thật không mang nhiễu đứng thô. Bỏ bước
    // này thì chênh lệch độ cao giữa hai điểm liên tiếp lên tới vài mét và
    // Strava cộng dồn thành elevation gain phóng đại: đo trên một tuyến thật
    // ở quận 1 có biên độ độ cao 31,8m, gain ghi ra là 287m thay vì khoảng 60m.
    //
    // Phải chạy sau bước nhiễu chứ không thay thế nó: nhiễu đứng vẫn cần có
    // mặt để chuỗi độ cao không trơn một cách giả tạo.
    // Cửa sổ rộng hơn cửa sổ khử nhiễu bậc thang DEM ở bước 1 (15 điểm), vì
    // nhiễu đứng GPS có thời gian tương quan dài gấp khoảng 2,5 lần nhiễu
    // ngang nên cần cửa sổ dài tương ứng mới cắt được. Đo trên tuyến quận 1:
    // cửa sổ 15 cho gain 125m, cửa sổ 41 cho 68m, trong khi biên độ địa hình
    // thật chỉ giảm từ 26,4m xuống 23,3m.
    const refinedElevations = smoothElevation(
      noised.points.map((p) => p.elevation),
      41,
    );
    const noisedPoints = noised.points.map((p, i) => ({
      ...p,
      elevation: refinedElevations[i]!,
    }));

    // Bước 6: thêm sinh trắc nếu người dùng bật.
    const withBiometrics = applyBiometrics(noisedPoints, params, grades, routeLength);

    // Bước 7: RDP thinning, giữ biên khoảng dừng.
    const keep = keepIndicesFor(withBiometrics.length, resampled.stopIntervals);
    const thinned = simplifyTrack(withBiometrics, tolerance, keep);

    // Chỉ số khoảng dừng phải ánh xạ lại sang chuỗi đã thinning.
    const remap = new Map<number, number>();
    let cursor = 0;
    for (let i = 0; i < withBiometrics.length; i += 1) {
      if (cursor < thinned.length && thinned[cursor] === withBiometrics[i]) {
        remap.set(i, cursor);
        cursor += 1;
      }
    }
    const remappedStops: StopInterval[] = resampled.stopIntervals.flatMap((s) => {
      const start = remap.get(s.startIndex);
      const end = remap.get(s.endIndex);
      return start !== undefined && end !== undefined
        ? [{ startIndex: start, endIndex: end }]
        : [];
    });

    // Bước 8: đo trên chuỗi cuối cùng — đây là con số Strava sẽ tính.
    const finalDistance = totalDistance(thinned);

    const distanceError = (finalDistance - params.targetDistance) / params.targetDistance;
    const movingError = (resampled.movingTime - targetMovingTime) / targetMovingTime;

    // Giữ vòng tốt nhất chứ không phải vòng cuối: quãng đường đo được là hàm
    // có nhiễu của travelFraction, vòng sau không chắc tốt hơn vòng trước.
    const score = Math.abs(distanceError) + Math.abs(movingError);
    const bestScore = best
      ? Math.abs((best.distance - params.targetDistance) / params.targetDistance) +
        Math.abs((best.movingTime - targetMovingTime) / targetMovingTime)
      : Number.POSITIVE_INFINITY;

    if (score < bestScore) best = {
      points: thinned,
      stopIntervals: remappedStops,
      movingTime: resampled.movingTime,
      elapsedTime: resampled.elapsedTime,
      distance: finalDistance,
      distanceBeforeNoise,
      distanceAfterNoise,
      clampedCount: noised.clampedCount,
      paceVariability,
      paceVariabilityWithNoise: speedVariability(thinned),
    };

    if (
      Math.abs(distanceError) <= DISTANCE_TOLERANCE &&
      Math.abs(movingError) <= 0.01
    ) {
      break;
    }

    // Hiệu chỉnh travelFraction: dây cung khi đã có hai điểm đo, tỉ lệ khi
    // chưa. Giữ trong miền hợp lệ — vượt 1 thì không còn tuyến để đi.
    let nextFraction = travelFraction * (1 - distanceError);
    if (previous && Math.abs(travelFraction - previous.fraction) > 1e-4) {
      const slope = (finalDistance - previous.distance) / (travelFraction - previous.fraction);
      if (slope > 0) {
        nextFraction = travelFraction + (params.targetDistance - finalDistance) / slope;
      }
    }
    previous = { fraction: travelFraction, distance: finalDistance };
    travelFraction = Math.max(0.5, Math.min(1, nextFraction));
    speedScale *= 1 + movingError * 0.8;
  }

  if (!best) throw new Error('Không sinh được hoạt động.');

  const finalDistanceError =
    (best.distance - params.targetDistance) / params.targetDistance;
  const finalDurationError = (best.movingTime - targetMovingTime) / targetMovingTime;

  if (Math.abs(finalDistanceError) > 0.01) {
    warnings.push(
      `Quãng đường lệch ${(finalDistanceError * 100).toFixed(2)}% so với mục tiêu. ` +
        'Tuyến đường vẽ có thể ngắn hoặc dài hơn quãng đường bạn nhập.',
    );
  }
  if (Math.abs(finalDurationError) > 0.02) {
    warnings.push(
      `Thời gian lệch ${(finalDurationError * 100).toFixed(2)}% so với mục tiêu.`,
    );
  }
  if (best.points.length > 25_000) {
    warnings.push(
      `File có ${best.points.length} điểm, vượt giới hạn 25.000 của Strava. ` +
        'Tăng ngưỡng thinning hoặc rút ngắn hoạt động.',
    );
  }

  const finalElevations = best.points.map((p) => p.elevation);

  return {
    activity: { mode: params.mode, name: params.name, points: best.points },
    stopIntervals: best.stopIntervals,
    summary: {
      distance: best.distance,
      distanceBeforeNoise: best.distanceBeforeNoise,
      distanceAfterNoise: best.distanceAfterNoise,
      movingTime: best.movingTime,
      elapsedTime: best.elapsedTime,
      // Đo trên đúng chuỗi sẽ ghi vào file, không làm mượt thêm lần nữa —
      // nếu không con số báo cho người dùng sẽ khác con số Strava tính ra.
      elevationGain: calculateGain(finalElevations, 3),
      pointCount: best.points.length,
      stopCount: stops.length,
      iterations,
      distanceError: finalDistanceError,
      durationError: finalDurationError,
      clampedCount: best.clampedCount,
      paceVariability: best.paceVariability,
      paceVariabilityWithNoise: best.paceVariabilityWithNoise,
      warnings,
    },
  };
}

/**
 * Thêm nhịp tim và cadence — chỉ khi người dùng chủ động bật và cung cấp
 * thông số.
 *
 * Mặc định để trống là lựa chọn có chủ đích: đây là dữ liệu sinh trắc mà bạn
 * không có cách nào biết được giá trị thật, và một file GPX không có nhịp tim
 * hoàn toàn bình thường. Bịa ra một chuỗi có vẻ hợp lý nhưng sai sẽ làm nhiễu
 * dữ liệu huấn luyện dài hạn.
 */
function applyBiometrics(
  points: readonly TrackPoint[],
  params: ActivityParams,
  grades: readonly number[],
  routeLength: number,
): TrackPoint[] {
  const bio = params.biometrics;
  if (!bio || (bio.averageHeartRate === undefined && bio.averageCadence === undefined)) {
    return [...points];
  }

  const cumulative = cumulativeDistance(points);
  const rng = createRng(params.seed ^ 0x2f1b);
  const drift = generateOUSeries(points.length, 1, fromPhysical(90, 0.04), rng);

  return points.map((p, i) => {
    const progress = routeLength > 0 ? Math.min(1, cumulative[i]! / routeLength) : 0;
    const gradeIndex = Math.min(
      grades.length - 1,
      Math.floor(progress * (grades.length - 1)),
    );
    const grade = grades[gradeIndex] ?? 0;

    const out: TrackPoint = { ...p };

    if (bio.averageHeartRate !== undefined) {
      const max = bio.maxHeartRate ?? bio.averageHeartRate * 1.15;
      // Nhịp tim trôi lên theo thời gian (cardiac drift) và theo độ dốc.
      const base = bio.averageHeartRate * (0.95 + 0.1 * progress);
      const hr = base * (1 + grade * 1.5) * (1 + drift[i]!);
      out.heartRate = Math.round(Math.max(50, Math.min(max, hr)));
    }

    if (bio.averageCadence !== undefined) {
      // Cadence ổn định hơn nhịp tim nhiều.
      const cadence = bio.averageCadence * (1 + drift[i]! * 0.3);
      out.cadence = Math.round(Math.max(30, cadence));
    }

    return out;
  });
}
