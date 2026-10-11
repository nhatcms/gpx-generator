import type { ActivityMode } from '../types';
import { DEFAULT_BIKE_PARAMS, type BikeParams } from '../models/pace-bike';
import { DEFAULT_STOP_PARAMS, type StopParams } from '../models/stops';
import type { ActivityProfile } from './types';
import type { TrajectoryParams } from '../models/trajectory';

export type { ActivityProfile } from './types';
export { makeSpeedAtGrade } from './speed';
export { estimateTypicalDuration } from './estimate';

const kmh = (value: number): number => value / 3.6;

/** Khởi động và dao động pace cho môn có nhịp đều (chạy, đạp). */
const SHARED_PROGRESS = { warmupDistance: 400, warmupPenalty: 0.08 };
const SHARED_VARIATION = { sd: 0.03, tau: 60 };
/** Đi bộ, leo núi không có pha khởi động rõ rệt. */
const NO_WARMUP = { warmupDistance: 0, warmupPenalty: 0 };

/**
 * Người đi bộ và chạy: trên vỉa hè. Khoảng cách tính từ tim đường: trục
 * chính mặt cắt 20m+ thì vỉa hè cách tim ~7m, đường cấp quận ~4,5m; hẻm
 * 3–6m thì đi gần giữa; lối đi bộ, đường mòn đã là chỗ người đi.
 */
const FOOT_SIDE_OFFSET: Record<string, number> = {
  state_road: 7,
  road: 4.5,
  street: 1,
  cycleway: 1.5,
  track: 0.8,
  path: 0.3,
  footway: 0.5,
  steps: 0,
  construction: 1,
};

/** Xe đạp: làn sát lề theo chiều lưu thông. */
const CYCLE_SIDE_OFFSET: Record<string, number> = {
  state_road: 4,
  road: 3,
  street: 1.2,
  cycleway: 0.8,
  track: 0.6,
  path: 0.3,
  footway: 0.5,
  steps: 0,
  construction: 1,
};

/**
 * Né vật cản trên vỉa hè dày nhất: xe máy đỗ, hàng quán, cây, người đi
 * ngược chiều. Lối đi bộ riêng và đường mòn thoáng hơn nhiều.
 */
const FOOT_AVOID_PER_KM: Record<string, number> = {
  state_road: 2,
  road: 2.5,
  street: 1.5,
  footway: 1,
  path: 0.4,
  track: 0.3,
  cycleway: 0.5,
};

const RUN_TRAJECTORY: TrajectoryParams = {
  cornerSigma: 3,
  minTurnRadius: 2,
  sideOffset: FOOT_SIDE_OFFSET,
  defaultSideOffset: 1.5,
  keepSide: 'either',
  sideSwitchPerKm: 0.4,
  weaveSd: 0.35,
  weaveTau: 25,
  avoidPerKm: FOOT_AVOID_PER_KM,
  defaultAvoidPerKm: 0.8,
  avoidMagnitude: 1.6,
};

/** Đi bộ: cua gắt hơn, lắc nhiều hơn, sang đường thường xuyên hơn. */
const WALK_TRAJECTORY: TrajectoryParams = {
  ...RUN_TRAJECTORY,
  cornerSigma: 1.5,
  minTurnRadius: 1,
  sideSwitchPerKm: 0.7,
  weaveSd: 0.5,
  weaveTau: 15,
  avoidMagnitude: 1.3,
};

/** Đường mòn: bám sát lối, cua theo địa hình, ít vật cản kiểu phố. */
const TRAIL_TRAJECTORY: TrajectoryParams = {
  ...RUN_TRAJECTORY,
  cornerSigma: 2,
  minTurnRadius: 1.5,
  sideSwitchPerKm: 0.1,
  weaveSd: 0.4,
  weaveTau: 15,
  defaultAvoidPerKm: 0.3,
  avoidMagnitude: 1,
};

const BIKE_TRAJECTORY: TrajectoryParams = {
  cornerSigma: 6,
  minTurnRadius: 5,
  sideOffset: CYCLE_SIDE_OFFSET,
  defaultSideOffset: 1.5,
  keepSide: 'traffic',
  sideSwitchPerKm: 0,
  weaveSd: 0.25,
  weaveTau: 50,
  avoidPerKm: { state_road: 0.6, road: 0.8, street: 0.6 },
  defaultAvoidPerKm: 0.3,
  avoidMagnitude: 1.2,
};

/** Đường trường: tốc độ cao, vào cua rộng, giữ line ổn định. */
const ROAD_BIKE_TRAJECTORY: TrajectoryParams = {
  ...BIKE_TRAJECTORY,
  cornerSigma: 8,
  minTurnRadius: 8,
  weaveSd: 0.15,
  weaveTau: 80,
};

/** Địa hình: line ngoằn ngoèo theo đá, rễ, vào cua gắt ở tốc độ thấp. */
const MTB_TRAJECTORY: TrajectoryParams = {
  ...BIKE_TRAJECTORY,
  cornerSigma: 3,
  minTurnRadius: 2.5,
  weaveSd: 0.45,
  weaveTau: 20,
  defaultAvoidPerKm: 0.8,
};

/** Tham số xe đạp theo loại xe; người + xe 80kg là mặc định chung. */
const ROAD_BIKE: BikeParams = {
  ...DEFAULT_BIKE_PARAMS,
  totalMass: 75,
  crr: 0.004,
  cda: 0.27,
  maxDescentSpeed: kmh(70),
};
const MTB: BikeParams = {
  ...DEFAULT_BIKE_PARAMS,
  totalMass: 85,
  crr: 0.009,
  cda: 0.42,
  maxDescentSpeed: kmh(45),
  minClimbSpeed: kmh(4),
};
const EBIKE: BikeParams = {
  ...DEFAULT_BIKE_PARAMS,
  totalMass: 100,
  crr: 0.006,
  cda: 0.4,
  maxDescentSpeed: kmh(45),
};

/** Đi bộ: dừng ngắn dày — nhìn đường, chờ đèn, ngắm cảnh. */
const WALK_STOPS: StopParams = {
  ...DEFAULT_STOP_PARAMS,
  intersectionProbability: 0.4,
  discretionaryInterval: 15 * 60,
  discretionaryDuration: [10, 30, 90],
};

/** Leo núi: nghỉ theo nhịp, khoảng 50 phút đi thì nghỉ 5–15 phút. */
const HIKE_STOPS: StopParams = {
  ...DEFAULT_STOP_PARAMS,
  intersectionProbability: 0.05,
  discretionaryInterval: 50 * 60,
  discretionaryDuration: [180, 420, 900],
};

/** Trail: trạm tiếp nước, chụp ảnh, ít giao lộ. */
const TRAIL_STOPS: StopParams = {
  ...DEFAULT_STOP_PARAMS,
  intersectionProbability: 0.08,
  discretionaryInterval: 30 * 60,
  discretionaryDuration: [20, 60, 180],
};

/** Đường trường: ít dừng tự chọn, nhưng có quán cà phê giữa đường. */
const ROAD_BIKE_STOPS: StopParams = {
  ...DEFAULT_STOP_PARAMS,
  intersectionProbability: 0.25,
  discretionaryInterval: 60 * 60,
  discretionaryDuration: [30, 120, 600],
};

export const ACTIVITY_PROFILES: Record<ActivityMode, ActivityProfile> = {
  run: {
    key: 'run',
    label: 'Chạy bộ',
    namePrefix: 'Chạy',
    family: 'foot',
    gpxType: 'running',
    speed: { kind: 'minetti' },
    surface: 'foot',
    progress: SHARED_PROGRESS,
    paceVariation: SHARED_VARIATION,
    stops: DEFAULT_STOP_PARAMS,
    trajectory: RUN_TRAJECTORY,
    // Người chạy phong trào: 0→3 m/s trong ~4 giây, phanh nhanh hơn tăng tốc.
    kinematics: { accel: 0.8, brake: 1.2, lateralAccel: 2.5 },
    locomotion: {
      gradeLagSeconds: 15,
      walkEnterGrade: 0.15,
      walkExitGrade: 0.1,
      walkFlatSpeed: 1.6,
      minSegment: 30,
    },
    reasonableSpeed: [1000 / 720, 1000 / 150],
    typicalPace: { speed: 1000 / 380, referenceDistance: 5000, riegelExponent: 1.06 },
    movingSpeedThreshold: 0.5,
  },
  trail_run: {
    key: 'trail_run',
    label: 'Chạy trail',
    namePrefix: 'Chạy trail',
    family: 'foot',
    gpxType: 'running',
    // Xuống dốc kỹ thuật bị chặn bởi chỗ đặt chân, không bởi năng lượng.
    speed: { kind: 'minetti', downhillCap: 1.1, surfaceExponent: 2 },
    surface: 'foot',
    progress: SHARED_PROGRESS,
    paceVariation: { sd: 0.05, tau: 45 },
    stops: TRAIL_STOPS,
    trajectory: TRAIL_TRAJECTORY,
    kinematics: { accel: 0.7, brake: 1.0, lateralAccel: 2 },
    locomotion: {
      gradeLagSeconds: 12,
      // Dân trail đi bộ leo dốc sớm hơn nhiều so với chạy phố — tiết kiệm sức.
      walkEnterGrade: 0.12,
      walkExitGrade: 0.08,
      walkFlatSpeed: 1.5,
      minSegment: 20,
    },
    reasonableSpeed: [1000 / 1200, 1000 / 200],
    typicalPace: { speed: 1000 / 540, referenceDistance: 10_000, riegelExponent: 1.06 },
    movingSpeedThreshold: 0.35,
  },
  walk: {
    key: 'walk',
    label: 'Đi bộ',
    namePrefix: 'Đi bộ',
    family: 'foot',
    gpxType: 'walking',
    speed: { kind: 'tobler' },
    surface: 'foot',
    progress: NO_WARMUP,
    paceVariation: { sd: 0.05, tau: 40 },
    stops: WALK_STOPS,
    trajectory: WALK_TRAJECTORY,
    kinematics: { accel: 0.5, brake: 1.0, lateralAccel: 1.5 },
    // Đã là đi bộ: không có kiểu phụ.
    locomotion: {
      gradeLagSeconds: 8,
      walkEnterGrade: 0,
      walkExitGrade: 0,
      walkFlatSpeed: 1.3,
      minSegment: 30,
    },
    reasonableSpeed: [kmh(2), kmh(8)],
    typicalPace: { speed: kmh(4.8) },
    movingSpeedThreshold: 0.3,
  },
  hike: {
    key: 'hike',
    label: 'Leo núi',
    namePrefix: 'Leo núi',
    family: 'foot',
    gpxType: 'hiking',
    speed: { kind: 'tobler', surfaceExponent: 1.5 },
    surface: 'foot',
    progress: NO_WARMUP,
    paceVariation: { sd: 0.07, tau: 90 },
    stops: HIKE_STOPS,
    trajectory: TRAIL_TRAJECTORY,
    kinematics: { accel: 0.4, brake: 0.8, lateralAccel: 1.2 },
    // Dốc trên 40% thì leo bằng cả tay chân — chậm hẳn.
    locomotion: {
      gradeLagSeconds: 10,
      walkEnterGrade: 0.4,
      walkExitGrade: 0.32,
      walkFlatSpeed: 0.5,
      minSegment: 15,
    },
    reasonableSpeed: [kmh(1), kmh(7)],
    typicalPace: { speed: kmh(4) },
    movingSpeedThreshold: 0.2,
  },
  bike: {
    key: 'bike',
    label: 'Đạp xe',
    namePrefix: 'Đạp xe',
    family: 'cycle',
    gpxType: 'cycling',
    speed: { kind: 'power', bike: DEFAULT_BIKE_PARAMS },
    surface: 'cycle',
    progress: SHARED_PROGRESS,
    paceVariation: SHARED_VARIATION,
    stops: DEFAULT_STOP_PARAMS,
    trajectory: BIKE_TRAJECTORY,
    // Xe đạp phổ thông: tăng tốc chậm (0→7 m/s mất ~12 giây), phanh mạnh.
    kinematics: { accel: 0.6, brake: 2.0, lateralAccel: 3 },
    locomotion: {
      gradeLagSeconds: 8,
      walkEnterGrade: 0.18,
      walkExitGrade: 0.13,
      walkFlatSpeed: 1.3,
      minSegment: 30,
    },
    reasonableSpeed: [kmh(8), kmh(60)],
    typicalPace: { speed: kmh(17) },
    movingSpeedThreshold: 0.5,
  },
  bike_road: {
    key: 'bike_road',
    label: 'Đạp xe đường trường',
    namePrefix: 'Đạp xe đường trường',
    family: 'cycle',
    gpxType: 'cycling',
    speed: { kind: 'power', bike: ROAD_BIKE },
    surface: 'cycle',
    progress: SHARED_PROGRESS,
    paceVariation: { sd: 0.025, tau: 90 },
    stops: ROAD_BIKE_STOPS,
    trajectory: ROAD_BIKE_TRAJECTORY,
    kinematics: { accel: 0.8, brake: 2.5, lateralAccel: 4 },
    locomotion: {
      gradeLagSeconds: 6,
      walkEnterGrade: 0.22,
      walkExitGrade: 0.16,
      walkFlatSpeed: 1.2,
      minSegment: 30,
    },
    reasonableSpeed: [kmh(15), kmh(55)],
    typicalPace: { speed: kmh(26) },
    movingSpeedThreshold: 0.5,
  },
  bike_mtb: {
    key: 'bike_mtb',
    label: 'Xe đạp địa hình',
    namePrefix: 'Đạp xe địa hình',
    family: 'cycle',
    gpxType: 'cycling',
    speed: { kind: 'power', bike: MTB },
    surface: 'cycle',
    progress: SHARED_PROGRESS,
    paceVariation: { sd: 0.06, tau: 30 },
    stops: TRAIL_STOPS,
    trajectory: MTB_TRAJECTORY,
    kinematics: { accel: 0.7, brake: 2.0, lateralAccel: 2.5 },
    // Dốc trên 22% thì xuống dắt hoặc vác xe.
    locomotion: {
      gradeLagSeconds: 6,
      walkEnterGrade: 0.22,
      walkExitGrade: 0.16,
      walkFlatSpeed: 1.0,
      minSegment: 15,
    },
    reasonableSpeed: [kmh(5), kmh(35)],
    typicalPace: { speed: kmh(13) },
    movingSpeedThreshold: 0.4,
  },
  ebike: {
    key: 'ebike',
    label: 'Xe đạp điện',
    namePrefix: 'Xe đạp điện',
    family: 'cycle',
    gpxType: 'cycling',
    speed: {
      kind: 'power',
      bike: EBIKE,
      assist: { riderShare: 0.6, maxMotorPower: 250, cutoffSpeed: kmh(25) },
    },
    surface: 'cycle',
    progress: { warmupDistance: 150, warmupPenalty: 0.05 },
    paceVariation: { sd: 0.02, tau: 60 },
    stops: DEFAULT_STOP_PARAMS,
    trajectory: BIKE_TRAJECTORY,
    // Motor đẩy ngay từ vòng đạp đầu: tăng tốc nhanh hơn xe thường.
    kinematics: { accel: 1.0, brake: 2.0, lateralAccel: 3 },
    // Có trợ lực thì gần như không phải xuống dắt.
    locomotion: {
      gradeLagSeconds: 6,
      walkEnterGrade: 0.25,
      walkExitGrade: 0.18,
      walkFlatSpeed: 1.3,
      minSegment: 30,
    },
    reasonableSpeed: [kmh(10), kmh(35)],
    typicalPace: { speed: kmh(20) },
    movingSpeedThreshold: 0.5,
  },
};

/** Mọi môn, theo thứ tự hiển thị. */
export const ACTIVITY_MODES = Object.keys(ACTIVITY_PROFILES) as ActivityMode[];

/** Khoá hợp lệ của một môn — để kiểm dữ liệu từ phiên lưu hay file nhập. */
export function isActivityMode(value: unknown): value is ActivityMode {
  return typeof value === 'string' && Object.hasOwn(ACTIVITY_PROFILES, value);
}

/** Hồ sơ của một môn. Khoá lạ (phiên cũ, dữ liệu hỏng) ném lỗi rõ ràng. */
export function getProfile(mode: ActivityMode): ActivityProfile {
  const profile = isActivityMode(mode) ? ACTIVITY_PROFILES[mode] : undefined;
  if (!profile) throw new Error(`Không có hồ sơ cho môn "${String(mode)}".`);
  return profile;
}
