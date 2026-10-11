import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  reducer,
  restoreSession,
  persistSession,
  createInitialState,
  type AppState,
} from './state/store';
import { useRoute } from './hooks/useRoute';
import { useAutoRoute } from './hooks/useAutoRoute';
import { useGeneration } from './hooks/useGeneration';
import type { Bounds } from './core/loop-planner';
import { MapEditor } from './components/MapEditor';
import { ActivityForm } from './components/ActivityForm';
import { PreviewCharts } from './components/PreviewCharts';
import { ExportPanel } from './components/ExportPanel';
import { parseGpx } from './core/gpx/parse';
import type { ActivityParams, GeoPoint } from './core/types';

const STATUS_LABEL: Record<AppState['status'], string> = {
  idle: '',
  planning: 'Đang tìm vòng chạy phù hợp trong vùng đang xem…',
  routing: 'Đang tìm đường…',
  elevating: 'Đang lấy dữ liệu độ cao…',
  generating: 'Đang sinh dữ liệu…',
  error: '',
};

function initState(): AppState {
  if (typeof localStorage === 'undefined') return createInitialState();
  return restoreSession(localStorage);
}

export function App(): React.JSX.Element {
  const [state, dispatch] = useReducer(reducer, undefined, initState);
  const [highlightIndex, setHighlightIndex] = useState<number | null>(null);
  const [viewBounds, setViewBounds] = useState<Bounds | null>(null);
  /** Cảnh báo của lần tự vẽ gần nhất; sống độc lập với cảnh báo tìm đường. */
  const [autoRouteWarnings, setAutoRouteWarnings] = useState<string[]>([]);

  // Lịch sử waypoint cho Ctrl+Z.
  const historyRef = useRef<GeoPoint[][]>([]);

  useRoute(state.waypoints, state.params.mode, dispatch);
  const autoRoute = useAutoRoute(dispatch);
  const generate = useGeneration(state.route, state.params, dispatch);

  // Lưu phiên làm việc, debounce 500ms.
  useEffect(() => {
    if (typeof localStorage === 'undefined') return;
    const timer = setTimeout(() => persistSession(state, localStorage), 500);
    return () => clearTimeout(timer);
  }, [state]);

  const pushHistory = useCallback((points: GeoPoint[]) => {
    historyRef.current.push(points);
    if (historyRef.current.length > 50) historyRef.current.shift();
  }, []);

  const handleAddWaypoint = useCallback(
    (point: GeoPoint) => {
      pushHistory(state.waypoints);
      dispatch({ type: 'addWaypoint', point });
    },
    [state.waypoints, pushHistory],
  );

  const handleMoveWaypoint = useCallback(
    (index: number, point: GeoPoint) => {
      pushHistory(state.waypoints);
      dispatch({ type: 'moveWaypoint', index, point });
    },
    [state.waypoints, pushHistory],
  );

  const handleRemoveWaypoint = useCallback(
    (index: number) => {
      pushHistory(state.waypoints);
      dispatch({ type: 'removeWaypoint', index });
    },
    [state.waypoints, pushHistory],
  );

  const handleInsertWaypoint = useCallback(
    (index: number, point: GeoPoint) => {
      pushHistory(state.waypoints);
      dispatch({ type: 'insertWaypoint', index, point });
    },
    [state.waypoints, pushHistory],
  );

  // Ctrl+Z hoàn tác thao tác bản đồ cuối.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'z') {
        const previous = historyRef.current.pop();
        if (previous) {
          event.preventDefault();
          dispatch({ type: 'setWaypoints', points: previous });
        }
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

        pushHistory(state.waypoints);
        dispatch({ type: 'setWaypoints', points: waypoints });
        if (parsed.name) dispatch({ type: 'updateParams', patch: { name: parsed.name } });
      } catch (err) {
        dispatch({
          type: 'setError',
          error: err instanceof Error ? err.message : 'Không đọc được file GPX.',
        });
      }
    },
    [state.waypoints, pushHistory],
  );

  const handleParamsChange = useCallback((patch: Partial<ActivityParams>) => {
    dispatch({ type: 'updateParams', patch });
  }, []);

  const handleAutoRoute = useCallback(async () => {
    if (!viewBounds) return;
    setAutoRouteWarnings([]);
    const result = await autoRoute({
      bounds: viewBounds,
      start: state.waypoints[0],
      targetDistance: state.params.targetDistance,
      mode: state.params.mode,
      seed: state.params.seed,
    });
    if (!result) return;
    pushHistory(state.waypoints);
    dispatch({ type: 'setWaypoints', points: result.waypoints });
    setAutoRouteWarnings(result.warnings);
  }, [viewBounds, autoRoute, state.waypoints, state.params, pushHistory]);

  const handleClearWaypoints = useCallback(() => {
    setAutoRouteWarnings([]);
    dispatch({ type: 'clearWaypoints' });
  }, []);

  const busy = state.status !== 'idle' && state.status !== 'error';
  const statusLabel = STATUS_LABEL[state.status];

  return (
    <div className="app">
      <header>
        <h1>GPX Activity Generator</h1>
        <div className="toolbar">
          <button
            type="button"
            onClick={() => dispatch({ type: 'closeLoop' })}
            disabled={state.waypoints.length < 2}
            title="Thêm điểm cuối trùng điểm đầu"
          >
            Đóng vòng
          </button>
          <button
            type="button"
            onClick={handleClearWaypoints}
            disabled={state.waypoints.length === 0}
          >
            Xoá tuyến
          </button>
          <label className="file-button">
            Nhập file GPX
            <input
              type="file"
              accept=".gpx,application/gpx+xml"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImportGpx(file);
                e.target.value = '';
              }}
            />
          </label>
        </div>
      </header>

      <main>
        <section className="map-column">
          <MapEditor
            waypoints={state.waypoints}
            route={state.route}
            generatedTrack={state.generated?.points ?? null}
            highlightIndex={highlightIndex}
            onAddWaypoint={handleAddWaypoint}
            onMoveWaypoint={handleMoveWaypoint}
            onRemoveWaypoint={handleRemoveWaypoint}
            onInsertWaypoint={handleInsertWaypoint}
            onViewChange={setViewBounds}
          />

          {statusLabel && <div className="status">{statusLabel}</div>}

          {state.error && (
            <div className="notice error">
              {state.error}
              <button type="button" onClick={() => dispatch({ type: 'setError', error: null })}>
                Đóng
              </button>
            </div>
          )}

          {state.routeWarning && <div className="notice warn">{state.routeWarning}</div>}

          {autoRouteWarnings.length > 0 && (
            <ul className="notice warn">
              {autoRouteWarnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}

          {state.route && (
            <div className="route-info">
              Tuyến: <strong>{(state.routeDistance / 1000).toFixed(2)} km</strong>
              {' · '}
              {state.route.length.toLocaleString('vi-VN')} điểm
              {state.routeProvider && ` · ${state.routeProvider}`}
            </div>
          )}

          {state.waypoints.length === 0 && (
            <p className="hint empty-hint">
              Click trên bản đồ để thêm điểm. Sau điểm thứ hai, đường sẽ tự bám
              vào lối đi thật. Kéo điểm để di chuyển, click vào điểm để xoá,
              click trên đường để chèn điểm vào giữa. Hoặc kéo bản đồ tới khu
              bạn đã chạy, nhập quãng đường rồi bấm <em>Tự vẽ tuyến</em> ở cột
              bên phải.
            </p>
          )}

          {state.generated && (
            <PreviewCharts
              activity={state.generated}
              stopIntervals={state.stopIntervals}
              onHover={setHighlightIndex}
            />
          )}
        </section>

        <aside className="side-column">
          <ActivityForm
            params={state.params}
            routeDistance={state.routeDistance}
            canGenerate={state.route !== null && state.route.length >= 2}
            busy={busy}
            canAutoRoute={viewBounds !== null}
            hasStartPoint={state.waypoints.length > 0}
            onChange={handleParamsChange}
            onGenerate={generate}
            onAutoRoute={() => void handleAutoRoute()}
          />

          {state.generated && state.summary && (
            <ExportPanel
              activity={state.generated}
              summary={state.summary}
              params={state.params}
              onRegenerate={generate}
            />
          )}
        </aside>
      </main>
    </div>
  );
}
