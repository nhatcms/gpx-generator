import type {
  ActivityMode,
  ActivityParams,
  Activity,
  BiometricParams,
  GeoPoint,
  RoutePoint,
  StopInterval,
} from '../core/types';
import type { GenerationSummary } from '../core/generate';
import { DEFAULT_DEVICE_KEY, DEVICES } from '../core/gpx/devices';
import { ACTIVITY_MODES as ALL_ACTIVITY_MODES, getProfile } from '../core/activities';
import { parseWorkoutSpec } from '../core/models/workout';
import { NOISE_PRESETS } from '../core/models/gps-noise';
import { AUTO_NOISE_PRESET } from '../core/models/road-environment';

export type Status = 'idle' | 'planning' | 'routing' | 'elevating' | 'generating' | 'error';

export interface AppState {
  waypoints: GeoPoint[];
  route: RoutePoint[] | null;
  /** Quãng đường của tuyến đã vẽ, mét. Dùng làm gợi ý cho form. */
  routeDistance: number;
  /**
   * Số vòng chạy lặp lại trên tuyến khép kín (chạy nhiều vòng quanh công
   * viên). Bản đồ vẽ một vòng; chuỗi sinh nhận tuyến đã lặp đủ số vòng.
   */
  laps: number;
  routeProvider: string | null;
  routeWarning: string | null;
  params: ActivityParams;
  generated: Activity | null;
  summary: GenerationSummary | null;
  stopIntervals: StopInterval[];
  status: Status;
  error: string | null;
}

export type Action =
  | { type: 'addWaypoint'; point: GeoPoint }
  | { type: 'insertWaypoint'; index: number; point: GeoPoint }
  | { type: 'moveWaypoint'; index: number; point: GeoPoint }
  | { type: 'removeWaypoint'; index: number }
  | { type: 'closeLoop' }
  | { type: 'clearWaypoints' }
  /** Thay toàn bộ waypoint; `laps` thiếu thì là một vòng. */
  | { type: 'setWaypoints'; points: GeoPoint[]; laps?: number }
  | { type: 'setLaps'; laps: number }
  | { type: 'setStatus'; status: Status }
  | { type: 'setError'; error: string | null }
  | {
      type: 'setRoute';
      route: RoutePoint[];
      distance: number;
      provider: string;
      warning?: string | undefined;
    }
  | { type: 'updateParams'; patch: Partial<ActivityParams> }
  | {
      type: 'setGenerated';
      activity: Activity;
      summary: GenerationSummary;
      stopIntervals: StopInterval[];
    }
  | { type: 'clearGenerated' }
  /** Yêu cầu sinh bị bỏ vì đầu vào đổi; chỉ thoát trạng thái nếu vẫn đang sinh. */
  | { type: 'generationCancelled' };

/** Số vòng lặp tối đa trên một tuyến khép kín. */
export const MAX_LAPS = 40;

export function clampLaps(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.min(MAX_LAPS, Math.round(value))) : 1;
}

/** Tên gợi ý theo giờ trong ngày. */
export function suggestName(date: Date, mode: ActivityMode): string {
  const hour = date.getHours();
  const period =
    hour < 11 ? 'buổi sáng' : hour < 14 ? 'buổi trưa' : hour < 18 ? 'buổi chiều' : 'buổi tối';
  return `${getProfile(mode).namePrefix} ${period}`;
}

export function createInitialParams(now = new Date()): ActivityParams {
  const startTime = new Date(now);
  startTime.setHours(6, 30, 0, 0);

  return {
    mode: 'run',
    name: suggestName(startTime, 'run'),
    startTime,
    targetDistance: 10_000,
    targetDuration: 50 * 60,
    durationBasis: 'moving',
    noisePreset: AUTO_NOISE_PRESET,
    deviceKey: DEFAULT_DEVICE_KEY,
    fatigueFactor: 0.03,
    simulateStops: true,
    seed: Math.floor(Math.random() * 1_000_000),
  };
}

export function createInitialState(now = new Date()): AppState {
  return {
    waypoints: [],
    route: null,
    routeDistance: 0,
    laps: 1,
    routeProvider: null,
    routeWarning: null,
    params: createInitialParams(now),
    generated: null,
    summary: null,
    stopIntervals: [],
    status: 'idle',
    error: null,
  };
}

/** Thay đổi tuyến làm kết quả đã sinh hết hiệu lực. */
function invalidateRoute(): Pick<AppState, 'route' | 'generated' | 'summary' | 'stopIntervals'> {
  return { route: null, generated: null, summary: null, stopIntervals: [] };
}

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'addWaypoint':
      return {
        ...state,
        waypoints: [...state.waypoints, action.point],
        ...invalidateRoute(),
      };

    case 'insertWaypoint': {
      const waypoints = [...state.waypoints];
      waypoints.splice(action.index, 0, action.point);
      return { ...state, waypoints, ...invalidateRoute() };
    }

    case 'moveWaypoint': {
      if (action.index < 0 || action.index >= state.waypoints.length) return state;
      const waypoints = [...state.waypoints];
      const last = waypoints.length - 1;
      // Vòng khép kín: điểm 1 vừa là xuất phát vừa là về đích — dời một đầu
      // thì dời cả đầu kia, vòng vẫn khép.
      const first = waypoints[0];
      const end = waypoints[last];
      const closed =
        last >= 2 &&
        first !== undefined &&
        end !== undefined &&
        Math.abs(first.lat - end.lat) < 1e-5 &&
        Math.abs(first.lon - end.lon) < 1e-5;
      waypoints[action.index] = action.point;
      if (closed && action.index === 0) waypoints[last] = action.point;
      if (closed && action.index === last) waypoints[0] = action.point;
      return { ...state, waypoints, ...invalidateRoute() };
    }

    case 'removeWaypoint': {
      if (action.index < 0 || action.index >= state.waypoints.length) return state;
      const waypoints = state.waypoints.filter((_, i) => i !== action.index);
      return { ...state, waypoints, ...invalidateRoute() };
    }

    case 'closeLoop': {
      const first = state.waypoints[0];
      if (!first || state.waypoints.length < 2) return state;
      return {
        ...state,
        waypoints: [...state.waypoints, { ...first }],
        ...invalidateRoute(),
      };
    }

    case 'clearWaypoints':
      return {
        ...state,
        waypoints: [],
        routeDistance: 0,
        laps: 1,
        routeProvider: null,
        routeWarning: null,
        ...invalidateRoute(),
        status: 'idle',
        error: null,
      };

    case 'setWaypoints':
      return {
        ...state,
        waypoints: action.points,
        laps: clampLaps(action.laps ?? 1),
        ...invalidateRoute(),
      };

    case 'setLaps': {
      const laps = clampLaps(action.laps);
      if (laps === state.laps) return state;
      // Đổi số vòng làm kết quả đã sinh hết hiệu lực; tuyến một vòng giữ nguyên.
      return { ...state, laps, generated: null, summary: null, stopIntervals: [] };
    }

    case 'setStatus':
      return { ...state, status: action.status };

    case 'setError':
      return {
        ...state,
        error: action.error,
        status: action.error === null ? 'idle' : 'error',
      };

    case 'setRoute':
      return {
        ...state,
        route: action.route,
        routeDistance: action.distance,
        routeProvider: action.provider,
        routeWarning: action.warning ?? null,
        status: 'idle',
        error: null,
        generated: null,
        summary: null,
        stopIntervals: [],
      };

    case 'updateParams': {
      const params = { ...state.params, ...action.patch };
      // Đổi quãng đường (từ bất kỳ nơi nào: ô nhập, nút dùng tuyến, cắt/nối
      // tuyến) mà không kèm thời gian thì giữ nguyên nhịp độ: thời gian tính
      // lại, để km, thời gian và pace luôn khớp nhau.
      const { targetDistance, targetDuration } = action.patch;
      if (
        targetDistance !== undefined &&
        targetDuration === undefined &&
        state.params.targetDistance > 0 &&
        targetDistance > 0
      ) {
        params.targetDuration = Math.max(
          1,
          Math.round((state.params.targetDuration * targetDistance) / state.params.targetDistance),
        );
      }
      // Đổi tham số làm kết quả đã sinh hết hiệu lực, nhưng giữ nguyên route.
      return { ...state, params, generated: null, summary: null, stopIntervals: [] };
    }

    case 'setGenerated':
      return {
        ...state,
        generated: action.activity,
        summary: action.summary,
        stopIntervals: action.stopIntervals,
        status: 'idle',
        error: null,
      };

    case 'clearGenerated':
      return { ...state, generated: null, summary: null, stopIntervals: [] };

    case 'generationCancelled':
      // Trạng thái đã chuyển sang việc khác (đang tìm đường…) thì giữ nguyên.
      return state.status === 'generating' ? { ...state, status: 'idle' } : state;

    default:
      return state;
  }
}

// ---- localStorage ----

const STORAGE_KEY = 'gpx-gen-session';

/**
 * Phiên bản định dạng phiên lưu. Tăng khi đổi cấu trúc; phiên không có
 * `version` (bản trước khi có trường này) vẫn đọc được vì mọi trường đều được
 * kiểm riêng. Phiên của phiên bản *mới hơn* (mở bản cũ của app) bị bỏ qua.
 */
export const SESSION_VERSION = 1;

/** Các môn mà store chấp nhận khi khôi phục phiên — mọi môn có hồ sơ. */
export const ACTIVITY_MODES: readonly ActivityMode[] = ALL_ACTIVITY_MODES;

interface PersistedSession {
  version: number;
  waypoints: GeoPoint[];
  laps?: number;
  params: Omit<ActivityParams, 'startTime'> & { startTime: string };
}

/**
 * Lưu phiên làm việc dở. Không lưu `route` và `generated` vì chúng tính lại
 * được và chiếm nhiều dung lượng.
 */
export function persistSession(state: AppState, storage: Storage): void {
  try {
    const payload: PersistedSession = {
      version: SESSION_VERSION,
      waypoints: state.waypoints,
      laps: state.laps,
      params: { ...state.params, startTime: state.params.startTime.toISOString() },
    };
    storage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Hết dung lượng hoặc chế độ riêng tư — mất phiên không phải lỗi nghiêm trọng.
  }
}

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

const isPositive = (v: unknown): v is number => isFiniteNumber(v) && v > 0;

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

/** Sinh trắc hợp lệ: chỉ giữ trường là số dương trong khoảng sinh lý. */
function restoreBiometrics(value: unknown): BiometricParams | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const out: BiometricParams = {};
  const inRange = (v: unknown, min: number, max: number): v is number =>
    isFiniteNumber(v) && v >= min && v <= max;
  if (inRange(raw.averageHeartRate, 30, 240)) out.averageHeartRate = raw.averageHeartRate;
  if (inRange(raw.maxHeartRate, 30, 240)) out.maxHeartRate = raw.maxHeartRate;
  if (inRange(raw.averageCadence, 10, 250)) out.averageCadence = raw.averageCadence;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Kiểm từng trường tham số đã lưu với bảng hợp lệ; trường nào sai thì về mặc
 * định, các trường còn lại giữ nguyên. Khoá thiết bị hay preset nhiễu đã bị
 * đổi tên giữa hai phiên bản sẽ làm `getDevice` ném lỗi lúc sinh — phải chặn
 * ngay từ lúc đọc.
 */
export function restoreParams(saved: unknown, fallback: ActivityParams): ActivityParams {
  const params: ActivityParams = { ...fallback };
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return params;
  const raw = saved as Record<string, unknown>;

  if (oneOf(raw.mode, ACTIVITY_MODES)) params.mode = raw.mode;
  if (typeof raw.name === 'string') params.name = raw.name;

  const startTime = new Date(typeof raw.startTime === 'string' ? raw.startTime : Number.NaN);
  if (!Number.isNaN(startTime.getTime())) params.startTime = startTime;

  if (isPositive(raw.targetDistance)) params.targetDistance = raw.targetDistance;
  if (isPositive(raw.targetDuration)) params.targetDuration = raw.targetDuration;
  // Form không còn ô chọn: luôn là thời gian di chuyển (phiên cũ có thể lưu 'elapsed').
  params.durationBasis = 'moving';

  if (
    typeof raw.noisePreset === 'string' &&
    (raw.noisePreset === AUTO_NOISE_PRESET || Object.hasOwn(NOISE_PRESETS, raw.noisePreset))
  ) {
    params.noisePreset = raw.noisePreset;
  }
  if (typeof raw.deviceKey === 'string' && Object.hasOwn(DEVICES, raw.deviceKey)) {
    params.deviceKey = raw.deviceKey;
  }

  if (isFiniteNumber(raw.fatigueFactor) && Math.abs(raw.fatigueFactor) <= 0.5) {
    params.fatigueFactor = raw.fatigueFactor;
  }
  if (typeof raw.simulateStops === 'boolean') params.simulateStops = raw.simulateStops;
  if (isFiniteNumber(raw.simplifyTolerance) && raw.simplifyTolerance >= 0) {
    params.simplifyTolerance = raw.simplifyTolerance;
  }
  if (isFiniteNumber(raw.seed)) params.seed = Math.trunc(raw.seed);
  if (isPositive(raw.totalMassKg)) params.totalMassKg = raw.totalMassKg;

  // Buổi tập có cấu trúc: kiểu lạ hay hỏng thì về buổi đều. Chạy xen đi bộ
  // chỉ giữ khi môn đi bằng chân.
  const workout = parseWorkoutSpec(raw.workout);
  if (workout && workout.kind !== 'steady' &&
      !(workout.kind === 'run_walk' && getProfile(params.mode).family !== 'foot')) {
    params.workout = workout;
  }
  if (raw.finishKick === true) params.finishKick = true;

  // Sinh trắc tắt mặc định: chỉ bật lại khi phiên lưu có số hợp lệ.
  const biometrics = restoreBiometrics(raw.biometrics);
  if (biometrics) {
    params.biometrics = biometrics;
  } else {
    delete params.biometrics;
  }

  return params;
}

/** Khôi phục phiên. Dữ liệu hỏng không được làm sập ứng dụng. */
export function restoreSession(storage: Storage, now = new Date()): AppState {
  const fallback = createInitialState(now);
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return fallback;

    const parsed = JSON.parse(raw) as Partial<Record<keyof PersistedSession, unknown>>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;

    const version = parsed.version ?? 0;
    if (!isFiniteNumber(version) || version > SESSION_VERSION) return fallback;

    const waypoints = Array.isArray(parsed.waypoints)
      ? parsed.waypoints
          .filter(
            (p): p is GeoPoint =>
              isFiniteNumber((p as GeoPoint | null)?.lat) &&
              isFiniteNumber((p as GeoPoint | null)?.lon) &&
              Math.abs((p as GeoPoint).lat) <= 90 &&
              Math.abs((p as GeoPoint).lon) <= 180,
          )
          .map((p) => ({ lat: p.lat, lon: p.lon }))
      : [];

    const laps =
      isFiniteNumber(parsed.laps) && Number.isInteger(parsed.laps) ? clampLaps(parsed.laps) : 1;
    return { ...fallback, waypoints, laps, params: restoreParams(parsed.params, fallback.params) };
  } catch {
    return fallback;
  }
}

export function clearSession(storage: Storage): void {
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    // Không làm gì — xoá thất bại không ảnh hưởng luồng chính.
  }
}
