import type {
  Activity,
  ActivityParams,
  RoutePoint,
  StopInterval,
  TrackPoint,
} from './types';
import { totalDistance, haversine } from './geo';
import { densifyRoute, indexAtDistance, valueAtDistance } from './route';
import { buildHumanPath, type PathPoint } from './models/trajectory';
import { applyKinematics, curvatureAlong, speedFromProfile } from './models/kinematics';
import { lagFilter, planGaits, toblerFactor, type Gait } from './models/locomotion';
import { planEffort, segmentAt } from './models/workout';
import { computeBiometrics } from './models/biometrics';
import type { BikeParams } from './models/pace-bike';
import { enforceMaxGap, simplifyTrack } from './simplify';
import { measureActivity } from './measure';
import type { DeviceProfile } from './gpx/devices';
import type { Rng } from './models/random';
import { createRng } from './models/random';
import { fromPhysical, generateOUSeries } from './models/ornstein-uhlenbeck';
import {
  smoothElevation,
  calculateGrades,
  calculateGain,
} from './models/elevation-smoothing';
import { progressFactor } from './models/pace-run';
import { planStops, totalStopTime, type Stop } from './models/stops';
import { getProfile, makeSpeedAtGrade } from './activities';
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
  /**
   * Chuyển động thật của người trước khi thêm nhiễu GPS, mỗi giây một điểm.
   * Để đối chiếu và kiểm tra (gia tốc, góc cua) — không ghi vào file.
   * Tầng giao diện không cần thì bỏ qua được.
   */
  groundTruth?: TrackPoint[];
}

/**
 * Hành lang quanh tim đường mà tổng độ lệch (quỹ đạo + nhiễu) không được
 * vượt, mét. Trục chính rộng hơn hẳn nên hành lang rộng hơn; nơi khác giữ
 * 15m — tiêu chí chấp nhận số 4 của kế hoạch gốc.
 */
const CORRIDOR_METERS: Record<string, number> = { state_road: 18 };
const DEFAULT_CORRIDOR_METERS = 15;
/** Nhiễu luôn được phép lệch ít nhất chừng này quanh quỹ đạo, mét. */
const MIN_NOISE_ALLOWANCE = 4;

/**
 * Cắt tuyến về đúng `targetLength` mét, nội suy điểm cuối.
 *
 * Dùng để hiệu chỉnh quãng đường: nhiễu GPS làm quãng đường đo được dài hơn
 * hình học thật, nên muốn con số Strava tính ra khớp mục tiêu thì phải đi
 * ngắn hơn một chút.
 */
function truncateRoute<T extends RoutePoint>(route: readonly T[], targetLength: number): T[] {
  const last = route[route.length - 1];
  if (!last || targetLength >= last.distance) return [...route];

  const out: T[] = [];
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
        ...prev,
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

/**
 * Độ lệch chuẩn tốc độ tức thời, chia cho tốc độ trung bình.
 *
 * Bỏ qua đoạn đầu và cuối buổi: tăng tốc từ đứng yên lúc xuất phát và giảm
 * tốc về đích là chuyển động thật, nhưng không phải "dao động tự nhiên" mà
 * đại lượng này đo — để vào, vài giây đầu có tốc độ gần 0 đủ đẩy độ lệch
 * chuẩn lên gần một điểm phần trăm.
 */
function speedVariability(points: readonly TrackPoint[]): number {
  const speeds: number[] = [];
  const first = points[0]?.time.getTime() ?? 0;
  const last = points[points.length - 1]?.time.getTime() ?? 0;
  const edge = VARIABILITY_EDGE_SECONDS * 1000;
  for (let i = 1; i < points.length; i += 1) {
    const t = points[i]!.time.getTime();
    if (t - first < edge || last - t < edge) continue;
    const dt = (t - points[i - 1]!.time.getTime()) / 1000;
    if (dt > 0) speeds.push(haversine(points[i - 1]!, points[i]!) / dt);
  }
  if (speeds.length < 2) return 0;

  const mean = speeds.reduce((a, b) => a + b, 0) / speeds.length;
  if (mean <= 0) return 0;
  const variance = speeds.reduce((a, b) => a + (b - mean) ** 2, 0) / speeds.length;
  return Math.sqrt(variance) / mean;
}

/** Giới hạn số điểm một file tải lên. */
const MAX_UPLOAD_POINTS = 25_000;
/** Khoảng tối đa giữa hai điểm ghi không nới quá mức Smart Recording, giây. */
const MAX_GAP_CEILING = 8;

const MAX_ITERATIONS = 8;
/**
 * Phần tuyến đi tối thiểu. Tuyến dài hơn quãng đường nhập thì phải cắt được
 * sâu — ngưỡng 0,5 cũ làm 40 vòng thừa ra file dài gấp đôi mục tiêu, pace sai.
 */
const MIN_TRAVEL_FRACTION = 0.02;
const DISTANCE_TOLERANCE = 0.002;
/** Sai lệch thời gian chấp nhận để dừng hiệu chỉnh, dạng thập phân. */
const TIME_TOLERANCE = 0.003;
/** Đoạn đầu/cuối buổi bỏ qua khi đo dao động pace, giây. */
const VARIABILITY_EDGE_SECONDS = 15;

/** Bước chia đều tuyến, mét. */
const ROUTE_STEP_METERS = 2;
/**
 * Cửa sổ làm mượt độ cao DEM, mét. DEM 30m có nhiễu bậc thang theo ô lưới,
 * cửa sổ phải phủ vài ô mới khử được mà không bẹt đồi thật.
 */
const ELEVATION_WINDOW_METERS = 400;
/** Khoảng lấy sai phân khi tính độ dốc, mét. */
const GRADE_BASELINE_METERS = 20;

/** Số điểm lẻ phủ `meters` mét trên chuỗi cách đều `step` mét. */
function windowPoints(meters: number, step: number): number {
  const points = Math.max(5, Math.round(meters / step));
  return points % 2 === 0 ? points + 1 : points;
}

/** Dao động pace tự nhiên: OU với thời gian tương quan 30–90 giây. */
function buildPaceVariation(
  sampleCount: number,
  rng: Rng,
  relativeSd: number,
  tau: number,
): number[] {
  return generateOUSeries(sampleCount, 1, fromPhysical(tau, relativeSd), rng);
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
  inputRoute: readonly RoutePoint[],
  params: ActivityParams,
  device: DeviceProfile,
): GenerationResult {
  if (inputRoute.length < 2) {
    throw new Error('Tuyến đường cần ít nhất 2 điểm.');
  }

  const warnings: string[] = [];

  // Bước 0: chia đều tuyến theo mét. Mọi bộ lọc và phép tra phía sau tính
  // theo quãng đường; trên chuỗi điểm không đều của ORS chúng phủ những đoạn
  // dài ngắn khác hẳn nhau.
  const route = densifyRoute(inputRoute, ROUTE_STEP_METERS);

  // Bước 1: làm mượt elevation.
  const rawElevations = route.map((p) => p.elevation ?? 0);
  const smoothedElevations = smoothElevation(
    rawElevations,
    windowPoints(ELEVATION_WINDOW_METERS, ROUTE_STEP_METERS),
  );
  const distances = route.map((p) => p.distance);

  const smoothedRoute: RoutePoint[] = route.map((p, i) => ({
    ...p,
    elevation: smoothedElevations[i]!,
  }));

  if (distances[distances.length - 1]! <= 0) {
    throw new Error('Tuyến đường có chiều dài bằng 0.');
  }

  // Mọi khác biệt giữa các môn nằm trong hồ sơ hành vi.
  const profile = getProfile(params.mode);
  const humanPath = !params.disableHumanPath;

  // Bước 1b: quỹ đạo người — đi trên vỉa hè/lề, vào cua theo cung, lắc ngang,
  // né vật cản. Từ đây mọi thứ đo dọc quỹ đạo này chứ không dọc tim đường.
  // Dựng một lần, không phụ thuộc vòng hiệu chỉnh.
  const path: PathPoint[] = humanPath
    ? buildHumanPath(
        smoothedRoute,
        profile.trajectory,
        createRng(params.seed ^ 0x3c6e),
        params.trafficSide ?? 'right',
      )
    : smoothedRoute.map((p) => ({ ...p, centerDistance: p.distance, lateral: 0 }));
  const pathDistances = path.map((p) => p.distance);
  const pathLength = pathDistances[pathDistances.length - 1]!;
  const centerDistances = path.map((p) => p.centerDistance);
  const laterals = path.map((p) => p.lateral);

  // Bước 2: độ dốc từ elevation đã mượt, đo dọc quỹ đạo.
  const grades = calculateGrades(
    path.map((p) => p.elevation ?? 0),
    pathDistances,
    GRADE_BASELINE_METERS,
  );

  // Tra theo quãng đường thật bằng tìm nhị phân, không suy chỉ số từ tỉ lệ
  // quãng đường — phép suy đó chỉ đúng khi các điểm cách đều.
  const gradeAt = (d: number): number => grades[indexAtDistance(pathDistances, d)] ?? 0;

  // Đổi kiểu di chuyển (chạy → đi bộ, đạp → dắt xe) theo độ dốc đã qua bộ lọc
  // trễ: người ta chuyển sau khi đã leo một đoạn, không phải đúng chân dốc.
  const nominalSpeed = pathLength / Math.max(1, params.targetDuration);
  const gaits: Gait[] = humanPath
    ? planGaits(
        pathDistances,
        lagFilter(pathDistances, grades, profile.locomotion.gradeLagSeconds * nominalSpeed),
        profile.locomotion,
      )
    : grades.map(() => 'primary');
  const curvature = humanPath ? curvatureAlong(path, pathDistances) : grades.map(() => 0);

  // Kế hoạch buổi tập: các đoạn nhanh/chậm, đoạn đi bộ, đứng nghỉ. Hệ số là
  // tương đối — vòng hiệu chỉnh vẫn co giãn để tổng thời gian khớp mục tiêu.
  const effortPlan = planEffort(
    pathLength,
    params.workout ?? { kind: 'steady' },
    nominalSpeed,
    profile.locomotion.walkFlatSpeed,
    createRng(params.seed ^ 0x7a11),
    params.finishKick ?? false,
  );
  warnings.push(...effortPlan.warnings);
  // Đoạn đi bộ của bài tập (hồi bằng đi bộ, nhịp đi trong run–walk) chỉ có
  // nghĩa với môn đi bằng chân; xe đạp coi như đạp nhẹ.
  if (profile.family === 'foot') {
    const hint = { index: 0 };
    for (let k = 0; k < gaits.length; k += 1) {
      if (segmentAt(effortPlan, pathDistances[k]!, hint)?.walk) gaits[k] = 'walk';
    }
  }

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

  // Điểm dừng lập trên tim đường (giao lộ nhận ra từ hình học tim đường) rồi
  // chuyển sang vị trí tương ứng trên quỹ đạo.
  const plannedStops: Stop[] = params.simulateStops
    ? planStops(smoothedRoute, profile.stops, stopRng, estimatedMovingTime).map((s) => ({
        ...s,
        distance: valueAtDistance(centerDistances, pathDistances, s.distance),
      }))
    : [];
  // Đứng nghỉ giữa các đoạn interval là một phần của bài tập: có cả khi người
  // dùng tắt mô phỏng dừng đèn đỏ.
  const stops: Stop[] = [
    ...plannedStops,
    ...effortPlan.standStops.map((s) => ({ ...s, reason: 'workout' as const })),
  ].sort((a, b) => a.distance - b.distance);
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
  // Bắt đầu từ phần tuyến ước theo quãng đường nhập: tuyến dài gấp nhiều lần
  // (nhiều vòng thừa) thì tốc độ nền ở vòng đầu mới đúng cỡ, vòng hiệu chỉnh
  // chỉ cần tinh chỉnh chứ không phải cắt từ 100% xuống.
  let travelFraction =
    pathLength > params.targetDistance * 1.25
      ? Math.max(MIN_TRAVEL_FRACTION, params.targetDistance / pathLength)
      : 1;
  // Cặp (travelFraction, quãng đường đo được) của vòng trước, cho phép cập
  // nhật kiểu dây cung (secant). Quan hệ giữa hai đại lượng này không tuyến
  // tính khi nhiễu không đồng đều dọc tuyến — cắt bớt phần cuối là hẻm nhiễu
  // mạnh làm hệ số phình quãng đường đổi theo — nên nhân theo tỉ lệ sai lệch
  // thuần tuý hội tụ chậm hoặc dao động.
  let previous: { fraction: number; distance: number } | null = null;

  let best: {
    points: TrackPoint[];
    groundTruth: TrackPoint[];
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

  // Những thứ không đổi giữa các vòng hiệu chỉnh — dựng một lần.
  const variationSamples = Math.max(16, Math.ceil(targetMovingTime) + 16);
  const variation = buildPaceVariation(
    variationSamples,
    createRng(params.seed),
    profile.paceVariation.sd,
    profile.paceVariation.tau,
  );
  // Buổi tập có cấu trúc tự mang khởi động/thả lỏng của nó — không chồng thêm
  // pha khởi động chung lên trên.
  const structured = params.workout !== undefined && params.workout.kind !== 'steady';
  const progressParams = {
    ...profile.progress,
    ...(structured ? { warmupPenalty: 0 } : {}),
    fatigueFactor: params.fatigueFactor,
  };
  const speedOverrides =
    params.totalMassKg !== undefined ? { totalMassKg: params.totalMassKg } : {};
  // Tham số xe cho mô hình nỗ lực của nhịp tim (công suất đạp).
  const bikeParams: BikeParams | undefined =
    profile.speed.kind === 'power'
      ? { ...profile.speed.bike, ...(params.totalMassKg !== undefined ? { totalMass: params.totalMassKg } : {}) }
      : undefined;

  // Sai lệch thời gian theo đúng đại lượng người dùng nhập. Ở chế độ elapsed,
  // khoảng dừng nằm sau điểm cắt tuyến bị bỏ, nên so moving time với "mục
  // tiêu trừ thời gian dừng dự kiến" sẽ cho elapsed hụt mà không ai biết.
  const timeErrorOf = (movingTime: number, elapsedTime: number): number =>
    params.durationBasis === 'elapsed'
      ? (elapsedTime - params.targetDuration) / params.targetDuration
      : (movingTime - targetMovingTime) / targetMovingTime;

  for (let iter = 0; iter < MAX_ITERATIONS; iter += 1) {
    iterations = iter + 1;

    // Hạt giống cố định cho mỗi vòng — xem ghi chú trên.
    const noiseRng = createRng(params.seed ^ 0x9e37);

    // Bước 3: hồ sơ tốc độ trên lưới quãng đường của quỹ đạo.
    // Tốc độ nền tính theo phần quỹ đạo thật sự đi, không theo cả quỹ đạo:
    // nếu không, mỗi lần vòng lặp cắt bớt tuyến để bù quãng đường nhiễu thổi
    // phồng thì thời gian cũng tụt theo, và hai hệ số hiệu chỉnh kéo nhau.
    const travelLength = pathLength * travelFraction;
    const baseSpeed = (travelLength / targetMovingTime) * speedScale;
    const terrainSpeed = makeSpeedAtGrade(profile, baseSpeed, speedOverrides);

    // Hệ số địa hình (dốc, mặt đường) qua bộ lọc trễ: pace đổi dần ở chân
    // dốc và còn chậm một quãng sau đỉnh.
    const terrainRatio = path.map((p, k) => terrainSpeed(grades[k]!, p.surface) / baseSpeed);
    const laggedRatio = humanPath
      ? lagFilter(pathDistances, terrainRatio, profile.locomotion.gradeLagSeconds * baseSpeed)
      : terrainRatio;

    const target = new Array<number>(path.length);
    const segmentHint = { index: 0 };
    for (let k = 0; k < path.length; k += 1) {
      const d = pathDistances[k]!;
      let speed = baseSpeed * laggedRatio[k]!;
      speed *= segmentAt(effortPlan, d, segmentHint)?.multiplier ?? 1;
      if (gaits[k] === 'walk') {
        speed = Math.min(speed, profile.locomotion.walkFlatSpeed * toblerFactor(grades[k]!));
      }
      speed *= progressFactor(d, pathLength, progressParams);

      // Dao động tự nhiên, lấy mẫu theo tiến độ quãng đường.
      const vIndex = Math.min(
        variation.length - 1,
        Math.floor((d / pathLength) * (variation.length - 1)),
      );
      speed *= 1 + variation[vIndex]!;
      target[k] = Math.max(0.3, speed);
    }

    // Giới hạn động học: chậm lại ở cua, tăng tốc dần sau điểm dừng và lúc
    // xuất phát, phanh dần trước điểm dừng và về đích.
    const speeds = humanPath
      ? applyKinematics(pathDistances, target, curvature, profile.kinematics, {
          stopDistances: [...stops.map((s) => s.distance), travelLength],
          startSpeed: 0,
          endSpeed: 0,
        })
      : target;
    const hint = { index: 0 };
    const speedAt = (d: number): number => speedFromProfile(pathDistances, speeds, hint, d);

    // Bước 4: lưới giây chẵn, trên phần quỹ đạo đã cắt theo travelFraction.
    const travelRoute = truncateRoute(path, travelLength);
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
    // Nhiễu dao quanh quỹ đạo người, nhưng tổng độ lệch khỏi tim đường vẫn
    // nằm trong hành lang của loại đường: người đi sát vỉa hè 7m thì nhiễu
    // chỉ còn được phép đẩy thêm phần còn lại của hành lang.
    const maxOffsets = humanPath
      ? resampled.distances.map((d) => {
          const k = indexAtDistance(pathDistances, d);
          const corridor = CORRIDOR_METERS[path[k]?.wayType ?? ''] ?? DEFAULT_CORRIDOR_METERS;
          return Math.max(MIN_NOISE_ALLOWANCE, corridor - Math.abs(laterals[k] ?? 0));
        })
      : undefined;
    const noised = addGpsNoise(resampled.points, noiseParams, noiseRng, travelRoute, undefined, {
      pointDistances: resampled.distances,
      routeDistances: travelRoute.map((p) => p.distance),
      ...(maxOffsets ? { maxOffsets } : {}),
    });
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
    const withBiometrics = applyBiometrics(noisedPoints, resampled.points, {
      params,
      family: profile.family,
      bike: bikeParams,
      gradeAt,
      gaitAt: (d) => gaits[indexAtDistance(pathDistances, d)] ?? 'primary',
      alongDistances: resampled.distances,
      stopIntervals: resampled.stopIntervals,
    });

    // Bước 7: RDP thinning, giữ biên khoảng dừng.
    const keep = keepIndicesFor(withBiometrics.length, resampled.stopIntervals);
    // Đồng hồ thật không để khoảng trống dài giữa hai điểm ghi; nền tảng tập
    // luyện coi khoảng trống dài là đứng yên. File quá 25.000 điểm (giới hạn
    // tải lên) thì nới khoảng tối đa dần.
    const simplified = simplifyTrack(withBiometrics, tolerance, keep);
    let maxGap = tolerance <= 0 ? 1 : device.maxGapSeconds;
    let thinned = enforceMaxGap(withBiometrics, simplified, maxGap);
    while (thinned.length > MAX_UPLOAD_POINTS && maxGap < MAX_GAP_CEILING) {
      maxGap = Math.min(MAX_GAP_CEILING, maxGap * 2);
      thinned = enforceMaxGap(withBiometrics, simplified, maxGap);
    }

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
    //
    // Đo như nền tảng tập luyện đo (rung GPS không thành quãng đường, đứng
    // yên không thành thời gian di chuyển) — để con số người dùng nhập là con
    // số họ thấy sau khi tải lên, không lệch vài phần trăm.
    const measured = measureActivity(thinned, profile.movingSpeedThreshold);
    const finalDistance = measured.distance;

    const distanceError = (finalDistance - params.targetDistance) / params.targetDistance;
    const timeError = timeErrorOf(measured.movingTime, resampled.elapsedTime);

    // Giữ vòng tốt nhất chứ không phải vòng cuối: quãng đường đo được là hàm
    // có nhiễu của travelFraction, vòng sau không chắc tốt hơn vòng trước.
    const score = Math.abs(distanceError) + Math.abs(timeError);
    const bestScore = best
      ? Math.abs((best.distance - params.targetDistance) / params.targetDistance) +
        Math.abs(timeErrorOf(best.movingTime, best.elapsedTime))
      : Number.POSITIVE_INFINITY;

    if (score < bestScore) best = {
      points: thinned,
      groundTruth: resampled.points,
      stopIntervals: remappedStops,
      movingTime: measured.movingTime,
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
      Math.abs(timeError) <= TIME_TOLERANCE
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
    travelFraction = Math.max(MIN_TRAVEL_FRACTION, Math.min(1, nextFraction));
    // Tốc độ chỉ tác động lên phần di chuyển. Ở chế độ elapsed, quy sai lệch
    // về phần di chuyển để bước hiệu chỉnh không bị nhỏ đi theo tỉ lệ dừng.
    const movingShare =
      params.durationBasis === 'elapsed' && resampled.movingTime > 0
        ? resampled.elapsedTime / resampled.movingTime
        : 1;
    speedScale *= 1 + timeError * movingShare * 0.8;
  }

  if (!best) throw new Error('Không sinh được hoạt động.');

  const finalDistanceError =
    (best.distance - params.targetDistance) / params.targetDistance;
  const finalDurationError = timeErrorOf(best.movingTime, best.elapsedTime);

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
  if (best.points.length > MAX_UPLOAD_POINTS) {
    warnings.push(
      `File có ${best.points.length} điểm, vượt giới hạn 25.000 của Strava. ` +
        'Tăng ngưỡng thinning hoặc rút ngắn hoạt động.',
    );
  }

  const finalElevations = best.points.map((p) => p.elevation);

  return {
    activity: { mode: params.mode, name: params.name, points: best.points },
    stopIntervals: best.stopIntervals,
    groundTruth: best.groundTruth,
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
 *
 * Nỗ lực tính trên chuyển động thật (trước nhiễu GPS): nhiễu làm tốc độ tức
 * thời giật cục, và tim không đập theo sai số của máy thu.
 */
function applyBiometrics(
  points: readonly TrackPoint[],
  truth: readonly TrackPoint[],
  context: {
    params: ActivityParams;
    family: 'foot' | 'cycle';
    bike: BikeParams | undefined;
    gradeAt: (distance: number) => number;
    gaitAt: (distance: number) => Gait;
    alongDistances: readonly number[];
    stopIntervals: readonly StopInterval[];
  },
): TrackPoint[] {
  const bio = context.params.biometrics;
  if (!bio || (bio.averageHeartRate === undefined && bio.averageCadence === undefined)) {
    return [...points];
  }

  const stopped = new Array<boolean>(points.length).fill(false);
  for (const interval of context.stopIntervals) {
    // Điểm đầu khoảng là điểm cuối cùng còn đang di chuyển — không tính.
    for (let i = interval.startIndex + 1; i <= interval.endIndex && i < stopped.length; i += 1) {
      stopped[i] = true;
    }
  }
  const series = computeBiometrics({
    points: truth,
    grades: context.alongDistances.map((d) => context.gradeAt(d)),
    gaits: context.alongDistances.map((d) => context.gaitAt(d)),
    stopped,
    family: context.family,
    ...(context.bike ? { bike: context.bike } : {}),
    bio,
    rng: createRng(context.params.seed ^ 0x2f1b),
  });

  return points.map((p, i) => {
    const out: TrackPoint = { ...p };
    const hr = series.heartRate?.[i];
    if (hr !== undefined) out.heartRate = hr;
    const cadence = series.cadence?.[i];
    if (cadence !== undefined) out.cadence = cadence;
    return out;
  });
}
