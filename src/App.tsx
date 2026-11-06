import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  MAX_LAPS,
  reducer,
  restoreSession,
  persistSession,
  createInitialState,
  type AppState,
} from './state/store';
import { useRoute } from './hooks/useRoute';
import { useAutoRoute } from './hooks/useAutoRoute';
import { useGeneration } from './hooks/useGeneration';
import { containsPoint, type Bounds } from './core/loop-planner';
import { MapEditor, type MapFocus } from './components/MapEditor';
import { useParkRoute } from './hooks/useParkRoute';
import { isClosedLoop, pointAtDistance, repeatRoute, routeCoverage } from './core/route';
import { bearing } from './core/geo';
import { PlacePicker } from './components/PlacePicker';
import { AdjustSuggestion } from './components/AdjustSuggestion';
import { lapsToCover, proposeAdjustment } from './state/auto-adjust';
import { cutWaypointsAt } from './state/waypoint-slot';
import { useRouteExtension } from './hooks/useRouteExtension';
import { DISTANCE_TOLERANCE } from './services/routing/auto-route';
import type { Park } from './services/places';
import { ActivityForm } from './components/ActivityForm';
import { PreviewCharts } from './components/PreviewCharts';
import { ExportPanel } from './components/ExportPanel';
import { PairRunPanel } from './components/PairRunPanel';
import { parseGpx } from './core/gpx/parse';
import type { ActivityParams, GeoPoint } from './core/types';
import {
  ArrowPathIcon,
  ArrowPathRoundedSquareIcon,
  ArrowUpTrayIcon,
  CursorArrowRaysIcon,
  ExclamationTriangleIcon,
  MapIcon,
  TrashIcon,
  XCircleIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { BoltIcon, MinusIcon, PlusIcon } from '@heroicons/react/20/solid';
import { formatTempo } from './state/format';
import { getProfile } from './core/activities';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';

const STATUS_LABEL: Record<AppState['status'], string> = {
  idle: '',
  planning: 'Đang tìm vòng chạy phù hợp…',
  routing: 'Đang tìm đường…',
  elevating: 'Đang lấy dữ liệu độ cao…',
  generating: 'Đang sinh dữ liệu…',
  error: '',
};

/** Ô nhập liệu tự xử lý Ctrl+Z của nó. */
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/** Hạt giống ngẫu nhiên mới, khác hạt giống hiện tại. */
function newSeed(current: number): number {
  let seed = current;
  while (seed === current) seed = Math.floor(Math.random() * 2_000_000_000);
  return seed;
}

function initState(): AppState {
  if (typeof localStorage === 'undefined') return createInitialState();
  return restoreSession(localStorage);
}

/**
 * Công viên còn trong vùng bản đồ đang xem: khung bao (hoặc tâm, với công
 * viên chỉ có toạ độ điểm) giao với vùng đang xem.
 */
function parkVisible(park: Park, view: Bounds): boolean {
  const b = park.bounds;
  if (!b) return containsPoint(view, park.center);
  return !(b.east < view.west || b.west > view.east || b.north < view.south || b.south > view.north);
}

/** Đợi người dùng gõ xong số km rồi mới cắt/nối tuyến, mili giây. */
const FIT_DEBOUNCE_MS = 800;
/** Hướng đang chạy ở cuối tuyến lấy trên đoạn cuối dài chừng này, mét. */
const END_HEADING_SPAN_M = 60;

export function App(): React.JSX.Element {
  const [state, dispatch] = useReducer(reducer, undefined, initState);
  const [highlightPoint, setHighlightPoint] = useState<GeoPoint | null>(null);
  /** Tăng mỗi lần nhập file để bản đồ khớp khung nhìn vào tuyến mới. */
  const [fitRequest, setFitRequest] = useState(0);
  const [viewBounds, setViewBounds] = useState<Bounds | null>(null);
  // Công viên vừa chọn ở ô chọn khu vực: bản đồ bay tới đó.
  const [mapFocus, setMapFocus] = useState<MapFocus | null>(null);
  /** Công viên đang chọn — để vẽ lại vòng với cổng/chiều khác. */
  const [selectedPark, setSelectedPark] = useState<Park | null>(null);
  /** Cảnh báo của lần tự vẽ gần nhất; sống độc lập với cảnh báo tìm đường. */
  const [autoRouteWarnings, setAutoRouteWarnings] = useState<string[]>([]);

  // Lịch sử waypoint (kèm số vòng) cho Ctrl+Z.
  const historyRef = useRef<{ waypoints: GeoPoint[]; laps: number }[]>([]);

  // Trạng thái mới nhất cho các handler bất đồng bộ: giá trị bắt trong
  // closure trước `await` đã cũ khi await xong.
  const stateRef = useRef(state);
  stateRef.current = state;

  useRoute(state.waypoints, state.params.mode, dispatch);
  const autoRoute = useAutoRoute(dispatch);
  const parkRoute = useParkRoute(dispatch);
  const extendRoute = useRouteExtension(dispatch);

  // Tuyến khép kín thì lặp đủ số vòng; bản đồ vẫn vẽ một vòng để sửa được.
  const closedLoop = state.route !== null && isClosedLoop(state.route);
  const laps = closedLoop ? state.laps : 1;
  const fullRoute = useMemo(
    () => (state.route ? repeatRoute(state.route, laps) : null),
    [state.route, laps],
  );
  const totalRouteDistance = state.routeDistance * laps;
  // Điểm về đích trên bản đồ: buổi chạy dừng đúng ở số km đang nhập.
  const coverage = useMemo(
    () => (state.route ? routeCoverage(state.route, state.params.targetDistance, laps) : null),
    [state.route, state.params.targetDistance, laps],
  );
  const { generate, running: generating } = useGeneration(fullRoute, state.params, dispatch);

  // Đề xuất tự chỉnh thông số khi tuyến và con số người dùng nhập không khớp.
  const adjustment = useMemo(
    () =>
      state.route
        ? proposeAdjustment({
            params: state.params,
            route: state.route,
            lapDistance: state.routeDistance,
            closedLoop,
            laps: state.laps,
          })
        : null,
    [state.route, state.params, state.routeDistance, closedLoop, state.laps],
  );
  // Áp dụng xong thì tạo lại — nhưng phải đợi state mới vào `generate`.
  const [regenerateAfterAdjust, setRegenerateAfterAdjust] = useState(false);
  useEffect(() => {
    if (!regenerateAfterAdjust) return;
    setRegenerateAfterAdjust(false);
    // Hạt giống mới mỗi lần tạo: cùng tuyến, cùng quãng đường vẫn ra file khác.
    const seed = newSeed(stateRef.current.params.seed);
    dispatch({ type: 'updateParams', patch: { seed } });
    generate({ seed });
  }, [regenerateAfterAdjust, generate]);
  const handleApplyAdjustment = useCallback(() => {
    if (!adjustment) return;
    if (Object.keys(adjustment.patch).length > 0) {
      dispatch({ type: 'updateParams', patch: adjustment.patch });
    }
    if (adjustment.laps !== undefined) dispatch({ type: 'setLaps', laps: adjustment.laps });
    setRegenerateAfterAdjust(true);
  }, [adjustment]);

  // Biểu đồ biến mất cùng kết quả cũ thì chấm nổi bật trên bản đồ cũng phải tắt.
  useEffect(() => {
    if (!state.generated) setHighlightPoint(null);
  }, [state.generated]);

  // Lưu phiên làm việc, debounce 500ms.
  useEffect(() => {
    if (typeof localStorage === 'undefined') return;
    const timer = setTimeout(() => persistSession(state, localStorage), 500);
    return () => clearTimeout(timer);
  }, [state]);

  /** Lưu waypoint hiện tại vào lịch sử trước khi đổi. */
  const pushHistory = useCallback(() => {
    historyRef.current.push({ waypoints: stateRef.current.waypoints, laps: stateRef.current.laps });
    if (historyRef.current.length > 50) historyRef.current.shift();
  }, []);

  const handleAddWaypoint = useCallback(
    (point: GeoPoint) => {
      pushHistory();
      dispatch({ type: 'addWaypoint', point });
    },
    [pushHistory],
  );

  const handleMoveWaypoint = useCallback(
    (index: number, point: GeoPoint) => {
      pushHistory();
      dispatch({ type: 'moveWaypoint', index, point });
    },
    [pushHistory],
  );

  const handleRemoveWaypoint = useCallback(
    (index: number) => {
      pushHistory();
      dispatch({ type: 'removeWaypoint', index });
    },
    [pushHistory],
  );

  const handleInsertWaypoint = useCallback(
    (index: number, point: GeoPoint) => {
      pushHistory();
      dispatch({ type: 'insertWaypoint', index, point });
    },
    [pushHistory],
  );

  const handleCloseLoop = useCallback(() => {
    if (stateRef.current.waypoints.length < 2) return;
    pushHistory();
    dispatch({ type: 'closeLoop' });
  }, [pushHistory]);

  // Ctrl+Z hoàn tác thao tác bản đồ cuối. Trong ô nhập liệu thì để trình
  // duyệt hoàn tác chữ đang gõ — không nuốt phím và xoá mất waypoint.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== 'z') return;
      if (isEditableTarget(event.target)) return;
      const previous = historyRef.current.pop();
      if (previous) {
        event.preventDefault();
        dispatch({ type: 'setWaypoints', points: previous.waypoints, laps: previous.laps });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleImportGpx = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const parsed = parseGpx(text);
        if (parsed.points.length < 2) {
          dispatch({ type: 'setError', error: 'File GPX không có trackpoint nào đọc được.' });
          return;
        }

        // Lấy thưa làm waypoint: routing sẽ snap lại vào mạng đường.
        const step = Math.max(1, Math.floor(parsed.points.length / 25));
        const waypoints: GeoPoint[] = [];
        for (let i = 0; i < parsed.points.length; i += step) {
          waypoints.push({ lat: parsed.points[i]!.lat, lon: parsed.points[i]!.lon });
        }
        const last = parsed.points[parsed.points.length - 1]!;
        waypoints.push({ lat: last.lat, lon: last.lon });

        pushHistory();
        dispatch({ type: 'setWaypoints', points: waypoints });
        setFitRequest((n) => n + 1);
        if (parsed.name) dispatch({ type: 'updateParams', patch: { name: parsed.name } });
      } catch (err) {
        dispatch({
          type: 'setError',
          error: err instanceof Error ? err.message : 'Không đọc được file GPX.',
        });
      }
    },
    [pushHistory],
  );

  const handleParamsChange = useCallback((patch: Partial<ActivityParams>) => {
    dispatch({ type: 'updateParams', patch });
  }, []);

  /**
   * Số km vừa gõ đang chờ áp vào tuyến: giữ mảng waypoint lúc gõ xong. Tuyến
   * chưa tìm đường xong thì đợi `route` về; người dùng đổi waypoint trước đó
   * thì bỏ — không cắt/nối vào một tuyến khác.
   */
  const fitPendingRef = useRef<GeoPoint[] | null>(null);
  const fitTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Tăng mỗi lần gõ số km — kết quả tìm đoạn nối của lần gõ cũ thì bỏ. */
  const fitVersionRef = useRef(0);
  useEffect(() => () => clearTimeout(fitTimerRef.current), []);

  /**
   * Chỉnh tuyến cho dài đúng số km mà phần cũ giữ nguyên hình: ngắn hơn thì
   * cắt bỏ phần thừa, dài hơn thì đi tiếp về phía trước từ điểm cuối theo
   * đường thật, tự đặt điểm mới. Tuyến nhiều vòng thì thôi lặp vòng — tuyến
   * trên bản đồ là đúng đường chạy.
   */
  const fitRouteToDistance = useCallback(async () => {
    const pending = fitPendingRef.current;
    if (!pending) return;
    const version = fitVersionRef.current;
    const { route, waypoints, laps, params } = stateRef.current;
    if (pending !== waypoints) {
      fitPendingRef.current = null;
      return;
    }
    const last = route?.[route.length - 1];
    if (!route || !last || waypoints.length < 2) return;
    fitPendingRef.current = null;

    const target = params.targetDistance;
    const lapLength = last.distance;
    const closed = isClosedLoop(route);
    const total = lapLength * (closed ? laps : 1);
    // Đã khớp trong sai số tự vẽ thì để nguyên (kể cả tuyến nhiều vòng).
    if (Math.abs(total - target) <= target * DISTANCE_TOLERANCE) return;

    // Vòng khép kín mà số km đủ một vòng: đổi **số vòng** cho vừa, không nối
    // thêm đường — nối sẽ phá vòng (và số vòng) mà người dùng đang chạy.
    if (closed && target >= lapLength * 0.97) {
      const needed = lapsToCover(target, lapLength);
      if (needed !== laps) dispatch({ type: 'setLaps', laps: needed });
      return;
    }

    if (target < lapLength) {
      pushHistory();
      setAutoRouteWarnings([]);
      dispatch({ type: 'setWaypoints', points: cutWaypointsAt(route, waypoints, target) });
      return;
    }

    const result = await extendRoute({
      from: waypoints[waypoints.length - 1]!,
      heading: bearing(pointAtDistance(route, Math.max(0, lapLength - END_HEADING_SPAN_M)), last),
      distance: target - lapLength,
      mode: params.mode,
      seed: params.seed,
      // Tuyến quanh hồ/công viên đang chọn: đi tiếp dọc ranh giới của nó.
      park: selectedPark,
    });
    if (!result) return;
    // Trong lúc chờ, người dùng đã sửa tuyến hoặc gõ số km khác: bỏ kết quả.
    if (stateRef.current.waypoints !== waypoints || fitVersionRef.current !== version) {
      if (stateRef.current.status === 'planning') dispatch({ type: 'setStatus', status: 'idle' });
      return;
    }
    pushHistory();
    dispatch({ type: 'setWaypoints', points: [...waypoints, ...result.waypoints] });
    setAutoRouteWarnings(result.warnings);
  }, [extendRoute, pushHistory, selectedPark]);

  // Tuyến tìm đường xong: áp số km còn chờ (nếu có).
  useEffect(() => {
    void fitRouteToDistance();
  }, [state.route, fitRouteToDistance]);

  /** Bấm +/- vòng: ô km đổi theo tổng tuyến, thời gian tính lại giữ pace. */
  const changeLaps = useCallback((next: number) => {
    const { route: current } = stateRef.current;
    const lap = current?.[current.length - 1]?.distance ?? 0;
    dispatch({ type: 'setLaps', laps: next });
    if (lap > 0) {
      fitPendingRef.current = null;
      fitVersionRef.current += 1;
      clearTimeout(fitTimerRef.current);
      dispatch({ type: 'updateParams', patch: { targetDistance: Math.round((lap * next) / 10) * 10 } });
    }
  }, []);

  /** Gõ số km: đợi gõ xong rồi cắt/nối tuyến cho khớp. */
  const handleDistanceInput = useCallback(
    (meters: number) => {
      dispatch({ type: 'updateParams', patch: { targetDistance: meters } });
      fitPendingRef.current = null;
      fitVersionRef.current += 1;
      clearTimeout(fitTimerRef.current);
      fitTimerRef.current = setTimeout(() => {
        fitPendingRef.current = stateRef.current.waypoints;
        void fitRouteToDistance();
      }, FIT_DEBOUNCE_MS);
    },
    [fitRouteToDistance],
  );

  /**
   * Hạt giống cho lần vẽ tuyến kế tiếp: ngẫu nhiên mới mỗi lần, và ghi vào
   * tham số để ô "hạt giống" luôn là hạt giống đã tạo ra tuyến đang xem.
   */
  const nextDrawSeed = useCallback((): number => {
    // Mỗi lần vẽ một hạt giống ngẫu nhiên mới — không bao giờ lặp lại vòng cũ.
    const seed = newSeed(stateRef.current.params.seed);
    dispatch({ type: 'updateParams', patch: { seed } });
    return seed;
  }, []);

  /** Đặt tuyến mới (một vòng + số vòng), giữ lịch sử để Ctrl+Z. */
  const applyDrawnRoute = useCallback(
    (result: { waypoints: GeoPoint[]; laps: number; warnings: string[] }) => {
      // pushHistory đọc waypoint *sau* await: người dùng có thể đã sửa tuyến
      // trong lúc chờ, hoàn tác phải về đúng trạng thái ngay trước khi thay.
      pushHistory();
      dispatch({ type: 'setWaypoints', points: result.waypoints, laps: result.laps });
      setAutoRouteWarnings(result.warnings);
    },
    [pushHistory],
  );

  /**
   * Dựng vòng chạy quanh công viên: xuất phát ở cổng, chạy theo mép trong
   * công viên, lặp đủ số vòng cho quãng đường đang nhập. `keepStart`: dùng
   * điểm người dùng đã chấm sát công viên làm xuất phát; vẽ lại thì bỏ để
   * được rút cổng khác.
   */
  const runParkRoute = useCallback(
    async (park: Park, seed: number, keepStart: boolean) => {
      setAutoRouteWarnings([]);
      const { waypoints, params } = stateRef.current;
      const result = await parkRoute({
        park,
        targetDistance: params.targetDistance,
        mode: params.mode,
        seed,
        ...(keepStart ? { preferredStart: waypoints[0] } : {}),
      });
      if (result) applyDrawnRoute(result);
    },
    [parkRoute, applyDrawnRoute],
  );

  /** Công viên đang chọn còn nằm trong vùng bản đồ đang xem. */
  const parkInView =
    selectedPark !== null && viewBounds !== null && parkVisible(selectedPark, viewBounds);

  /**
   * Nút "Tự vẽ": công viên đang chọn còn trong vùng đang xem thì vẽ vòng quanh
   * công viên (cùng service với lúc chọn công viên); không thì vẽ vòng trong
   * vùng đang xem.
   */
  const handleAutoRoute = useCallback(async () => {
    if (!viewBounds) return;
    const seed = nextDrawSeed();
    if (selectedPark && parkVisible(selectedPark, viewBounds)) {
      await runParkRoute(selectedPark, seed, false);
      return;
    }
    setAutoRouteWarnings([]);
    const { waypoints, params } = stateRef.current;
    // Điểm 1 cũ nằm ngoài vùng đang xem (tuyến ở chỗ khác, vừa kéo bản đồ đi)
    // thì không neo vòng mới vào nó.
    const first = waypoints[0];
    const start = first && containsPoint(viewBounds, first) ? first : undefined;
    const result = await autoRoute({
      bounds: viewBounds,
      start,
      targetDistance: params.targetDistance,
      mode: params.mode,
      seed,
    });
    if (result) applyDrawnRoute(result);
  }, [viewBounds, selectedPark, autoRoute, runParkRoute, nextDrawSeed, applyDrawnRoute]);

  /**
   * Đổi khu vực: bản đồ bay tới trung tâm khu vực, cỡ zoom nhìn được cả nội
   * thành. Lúc mở app mà đã có tuyến (phiên khôi phục) thì giữ bản đồ ở tuyến.
   */
  const handleRegionFocus = useCallback((center: GeoPoint, initial: boolean) => {
    if (initial && stateRef.current.waypoints.length > 0) return;
    setMapFocus((prev) => ({ center, zoom: 13, animate: !initial, token: (prev?.token ?? 0) + 1 }));
  }, []);

  const handlePickPark = useCallback(
    (park: Park) => {
      setSelectedPark(park);
      setMapFocus((prev) => ({
        center: park.center,
        ...(park.bounds ? { bounds: park.bounds } : {}),
        token: (prev?.token ?? 0) + 1,
      }));
      // Chọn công viên: xuất phát luôn ở một cổng, không neo vào điểm 1 cũ.
      void runParkRoute(park, nextDrawSeed(), false);
    },
    [runParkRoute, nextDrawSeed],
  );

  /** Vẽ lại vòng quanh công viên đang chọn — bay về công viên nếu đã kéo đi. */
  const handleRedrawPark = useCallback(() => {
    if (!selectedPark) return;
    setMapFocus((prev) => ({
      center: selectedPark.center,
      ...(selectedPark.bounds ? { bounds: selectedPark.bounds } : {}),
      token: (prev?.token ?? 0) + 1,
    }));
    void runParkRoute(selectedPark, nextDrawSeed(), false);
  }, [selectedPark, runParkRoute, nextDrawSeed]);

  const handleClearWaypoints = useCallback(() => {
    if (stateRef.current.waypoints.length === 0) return;
    pushHistory();
    setAutoRouteWarnings([]);
    dispatch({ type: 'clearWaypoints' });
  }, [pushHistory]);

  const handleGenerate = useCallback(() => {
    const seed = newSeed(stateRef.current.params.seed);
    dispatch({ type: 'updateParams', patch: { seed } });
    generate({ seed });
  }, [generate]);

  /** "Tính lại": hạt giống mới, không thì ra đúng file vừa bị chê. */
  const handleRegenerate = useCallback(() => {
    const seed = newSeed(stateRef.current.params.seed);
    dispatch({ type: 'updateParams', patch: { seed } });
    generate({ seed });
  }, [generate]);

  const busy = generating || (state.status !== 'idle' && state.status !== 'error');
  const statusLabel = STATUS_LABEL[state.status];
  const fileInputRef = useRef<HTMLInputElement>(null);


  return (
    // Màn rộng: khung cao đúng màn hình, hai cột cuộn độc lập — cuộn cột thông số
    // thì bản đồ đứng yên. Màn hẹp: xếp dọc, cuộn cả trang như thường.
    <div className="flex min-h-screen flex-col min-[900px]:h-screen">
      <header className="bg-card/95 supports-[backdrop-filter]:bg-card/80 sticky top-0 z-30 shrink-0 border-b backdrop-blur">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 md:px-5">
          <div className="flex items-center gap-3">
            <div className="bg-primary text-primary-foreground grid size-9 place-items-center rounded-lg shadow-sm">
              <MapIcon className="size-5" aria-hidden="true" />
            </div>
            <h1 className="text-base font-semibold">GPX Activity Generator</h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCloseLoop}
              disabled={state.waypoints.length < 2}
              title="Thêm điểm cuối trùng điểm đầu"
            >
              <ArrowPathRoundedSquareIcon aria-hidden="true" />
              Đóng vòng
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleClearWaypoints}
              disabled={state.waypoints.length === 0}
            >
              <TrashIcon aria-hidden="true" />
              Xoá tuyến
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => fileInputRef.current?.click()}>
              <ArrowUpTrayIcon aria-hidden="true" />
              Nhập file GPX
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".gpx,application/gpx+xml"
              className="hidden"
              aria-label="Nhập file GPX"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImportGpx(file);
                e.target.value = '';
              }}
            />
          </div>
        </div>
      </header>

      <main className="grid grid-cols-[minmax(0,1fr)] gap-4 p-4 min-[900px]:min-h-0 min-[900px]:flex-1 min-[900px]:grid-cols-[minmax(0,1fr)_420px] min-[900px]:grid-rows-[minmax(0,1fr)] min-[900px]:gap-0 min-[900px]:p-0">
        <section className="flex min-w-0 flex-col gap-4 min-[900px]:overflow-y-auto min-[900px]:p-5 min-[900px]:pr-2.5">
          <Card className="gap-0 overflow-hidden py-0">
            <MapEditor
              waypoints={state.waypoints}
              route={state.route}
              coverage={coverage}
              generatedTrack={state.generated?.points ?? null}
              highlightPoint={highlightPoint}
              fitRequest={fitRequest}
              onAddWaypoint={handleAddWaypoint}
              onMoveWaypoint={handleMoveWaypoint}
              onRemoveWaypoint={handleRemoveWaypoint}
              onInsertWaypoint={handleInsertWaypoint}
              onViewChange={setViewBounds}
              focus={mapFocus}
            />

            {state.route && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-4 py-2.5">
                <span className="text-muted-foreground flex items-center gap-1.5">
                  <MapIcon className="text-primary size-4" aria-hidden="true" />
                  Tuyến
                  <strong className="text-foreground tabular-nums">
                    {(state.routeDistance / 1000).toFixed(2)} km
                  </strong>
                </span>
                {closedLoop && (
                  <span className="flex items-center gap-1.5">
                    <span className="text-muted-foreground">×</span>
                    <span className="flex items-center rounded-md border bg-white">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label="Bớt một vòng"
                        disabled={laps <= 1}
                        onClick={() => changeLaps(laps - 1)}
                      >
                        <MinusIcon aria-hidden="true" />
                      </Button>
                      <strong className="min-w-14 text-center tabular-nums" aria-live="polite">
                        {laps} vòng
                      </strong>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label="Thêm một vòng"
                        disabled={laps >= MAX_LAPS}
                        onClick={() => changeLaps(laps + 1)}
                      >
                        <PlusIcon aria-hidden="true" />
                      </Button>
                    </span>
                    {laps > 1 && (
                      <>
                        <span className="text-muted-foreground">=</span>
                        <strong className="text-primary tabular-nums">
                          {(totalRouteDistance / 1000).toFixed(2)} km
                        </strong>
                        {Math.abs(totalRouteDistance - state.params.targetDistance) > 10 && (
                          <span className="text-muted-foreground">
                            (chạy {(state.params.targetDistance / 1000).toFixed(2)} km)
                          </span>
                        )}
                      </>
                    )}
                  </span>
                )}
                <span className="text-muted-foreground flex items-center gap-1.5">
                  <BoltIcon className="text-primary size-4" aria-hidden="true" />
                  {getProfile(state.params.mode).family === 'cycle' ? 'Tốc độ' : 'Pace'}
                  <strong className="text-foreground tabular-nums">
                    {formatTempo(state.params.mode, state.params.targetDistance, state.params.targetDuration)}
                  </strong>
                </span>
                <span className="ml-auto flex items-center gap-2">
                  <Badge variant="muted">{state.route.length.toLocaleString('vi-VN')} điểm</Badge>
                  {state.routeProvider && <Badge variant="outline">{state.routeProvider}</Badge>}
                </span>
              </div>
            )}
          </Card>

          {/* Vùng live luôn có trong DOM để trình đọc màn hình bắt được thay đổi. */}
          <div
            className="bg-secondary text-secondary-foreground flex items-center gap-2 rounded-lg border border-primary/20 px-3 py-2 data-[hidden=true]:hidden"
            role="status"
            aria-live="polite"
            data-hidden={!statusLabel}
          >
            <ArrowPathIcon className="size-4 animate-spin" aria-hidden="true" />
            {statusLabel}
          </div>

          {state.error && (
            <Alert variant="destructive" className="has-[>svg]:grid-cols-[calc(var(--spacing)*4)_1fr_auto]">
              <XCircleIcon aria-hidden="true" />
              <AlertDescription>{state.error}</AlertDescription>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive row-start-1 col-start-3 -my-0.5"
                aria-label="Đóng"
                onClick={() => dispatch({ type: 'setError', error: null })}
              >
                <XMarkIcon aria-hidden="true" />
              </Button>
            </Alert>
          )}

          {state.routeWarning && (
            <Alert variant="warning" role="status">
              <ExclamationTriangleIcon aria-hidden="true" />
              <AlertDescription>{state.routeWarning}</AlertDescription>
            </Alert>
          )}

          {autoRouteWarnings.length > 0 && (
            <Alert variant="warning" role="status">
              <ExclamationTriangleIcon aria-hidden="true" />
              <AlertDescription>
                <ul className="list-disc space-y-0.5 pl-4">
                  {autoRouteWarnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}

          {state.waypoints.length === 0 && (
            <Alert variant="info" role="note" className="max-w-3xl">
              <CursorArrowRaysIcon aria-hidden="true" />
              <AlertTitle>Bắt đầu vẽ tuyến</AlertTitle>
              <AlertDescription className="text-muted-foreground">
                <p>
                  Click trên bản đồ để thêm điểm. Sau điểm thứ hai, đường sẽ tự bám vào lối đi
                  thật. Kéo điểm để di chuyển, click vào điểm để xoá, click trên đường để chèn
                  điểm vào giữa. Hoặc kéo bản đồ tới khu bạn đã chạy, nhập quãng đường rồi bấm{' '}
                  <em className="text-foreground">Tự vẽ tuyến</em> ở cột bên phải.
                </p>
              </AlertDescription>
            </Alert>
          )}

          {state.generated && (
            <PreviewCharts
              activity={state.generated}
              stopIntervals={state.stopIntervals}
              onHover={setHighlightPoint}
            />
          )}
        </section>

        <aside className="flex min-w-0 flex-col gap-4 min-[900px]:overflow-y-auto min-[900px]:p-5 min-[900px]:pl-2.5">
          <PlacePicker
            mode={state.params.mode}
            onRegionFocus={handleRegionFocus}
            onPick={handlePickPark}
            onRedraw={handleRedrawPark}
            busy={state.status === 'planning' || state.status === 'routing'}
          />

          <ActivityForm
            params={state.params}
            routeDistance={totalRouteDistance}
            route={fullRoute}
            canGenerate={state.route !== null && state.route.length >= 2}
            busy={busy}
            canAutoRoute={viewBounds !== null}
            parkName={parkInView ? selectedPark.name : null}
            onChange={handleParamsChange}
            onDistanceInput={handleDistanceInput}
            onGenerate={handleGenerate}
            onAutoRoute={() => void handleAutoRoute()}
          />

          <PairRunPanel route={fullRoute} params={state.params} />

          {adjustment && (
            <AdjustSuggestion
              adjustment={adjustment}
              busy={busy}
              onApply={handleApplyAdjustment}
            />
          )}

          {state.generated && state.summary && (
            <ExportPanel
              activity={state.generated}
              summary={state.summary}
              params={state.params}
              onRegenerate={handleRegenerate}
            />
          )}
        </aside>
      </main>
    </div>
  );
}
