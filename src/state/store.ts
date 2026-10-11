import type {
  ActivityParams,
  Activity,
  GeoPoint,
  RoutePoint,
  StopInterval,
} from '../core/types';
import type { GenerationSummary } from '../core/generate';
import { DEFAULT_DEVICE_KEY } from '../core/gpx/devices';
import { AUTO_NOISE_PRESET } from '../core/models/road-environment';

export type Status = 'idle' | 'planning' | 'routing' | 'elevating' | 'generating' | 'error';

export interface AppState {
  waypoints: GeoPoint[];
  route: RoutePoint[] | null;
  /** Quãng đường của tuyến đã vẽ, mét. Dùng làm gợi ý cho form. */
  routeDistance: number;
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
  | { type: 'setWaypoints'; points: GeoPoint[] }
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
  | { type: 'clearGenerated' };

/** Tên gợi ý theo giờ trong ngày. */
export function suggestName(date: Date, mode: 'run' | 'bike'): string {
  const hour = date.getHours();
  const period =
    hour < 11 ? 'buổi sáng' : hour < 14 ? 'buổi trưa' : hour < 18 ? 'buổi chiều' : 'buổi tối';
  return `${mode === 'run' ? 'Chạy' : 'Đạp xe'} ${period}`;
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
      waypoints[action.index] = action.point;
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
        routeProvider: null,
        routeWarning: null,
        ...invalidateRoute(),
        status: 'idle',
        error: null,
      };

    case 'setWaypoints':
      return { ...state, waypoints: action.points, ...invalidateRoute() };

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

    default:
      return state;
  }
}

// ---- localStorage ----

const STORAGE_KEY = 'gpx-gen-session';

interface PersistedSession {
  waypoints: GeoPoint[];
  params: Omit<ActivityParams, 'startTime'> & { startTime: string };
}

/**
 * Lưu phiên làm việc dở. Không lưu `route` và `generated` vì chúng tính lại
 * được và chiếm nhiều dung lượng.
 */
export function persistSession(state: AppState, storage: Storage): void {
  try {
    const payload: PersistedSession = {
      waypoints: state.waypoints,
      params: { ...state.params, startTime: state.params.startTime.toISOString() },
    };
    storage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Hết dung lượng hoặc chế độ riêng tư — mất phiên không phải lỗi nghiêm trọng.
  }
}

/** Khôi phục phiên. Dữ liệu hỏng không được làm sập ứng dụng. */
export function restoreSession(storage: Storage, now = new Date()): AppState {
  const fallback = createInitialState(now);
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return fallback;

    const parsed = JSON.parse(raw) as Partial<PersistedSession>;
    if (!parsed || typeof parsed !== 'object') return fallback;

    const waypoints = Array.isArray(parsed.waypoints)
      ? parsed.waypoints.filter(
          (p): p is GeoPoint =>
            typeof p?.lat === 'number' &&
            typeof p?.lon === 'number' &&
            Number.isFinite(p.lat) &&
            Number.isFinite(p.lon),
        )
      : [];

    const params = { ...fallback.params };
    const saved = parsed.params;
    if (saved && typeof saved === 'object') {
      const startTime = new Date(saved.startTime ?? '');
      Object.assign(params, saved, {
        startTime: Number.isNaN(startTime.getTime()) ? fallback.params.startTime : startTime,
      });
    }

    return { ...fallback, waypoints, params };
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
