import { useEffect, useRef, useCallback, useState } from 'react';
import {
  Map as MapLibreMap,
  Marker,
  ScaleControl,
  LngLatBounds,
  type GeoJSONSource,
  type MapMouseEvent,
  type StyleSpecification,
} from 'maplibre-gl';
import type { Feature, FeatureCollection, LineString } from 'geojson';
import type { GeoPoint, RoutePoint } from '../core/types';
import type { RouteCoverage } from '../core/route';
import { waypointInsertIndex } from '../state/waypoint-slot';
import type { Bounds } from '../core/loop-planner';
import { loadConfig, type ServiceConfig } from '../services/config';
import { ArrowUpIcon, MinusIcon, PlusIcon, ViewfinderCircleIcon } from '@heroicons/react/20/solid';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

interface MapEditorProps {
  waypoints: GeoPoint[];
  route: RoutePoint[] | null;
  /**
   * Buổi chạy phủ tới đâu trên tuyến theo số km đang nhập: phần chạy qua vẽ
   * đậm, phần sau điểm về đích vẽ mờ, cắm cờ ở điểm về đích.
   */
  coverage: RouteCoverage | null;
  /**
   * Vệt GPS đã sinh (có nhiễu), vẽ mảnh đè lên tuyến để thấy ngay nhiễu ở
   * đoạn nào mạnh, đoạn nào nhẹ. null khi chưa sinh.
   */
  generatedTrack: readonly GeoPoint[] | null;
  /** Toạ độ trackpoint đang trỏ trên biểu đồ, để làm nổi bật trên bản đồ. */
  highlightPoint: GeoPoint | null;
  /**
   * Tăng giá trị này để yêu cầu khớp khung nhìn vào tuyến kế tiếp (sau khi
   * nhập file). Ngoài ra bản đồ chỉ tự khớp khi tuyến xuất hiện lần đầu.
   */
  fitRequest: number;
  onAddWaypoint: (point: GeoPoint) => void;
  onMoveWaypoint: (index: number, point: GeoPoint) => void;
  onRemoveWaypoint: (index: number) => void;
  onInsertWaypoint: (index: number, point: GeoPoint) => void;
  /** Vùng đang xem đổi — nguồn cho chức năng tự vẽ tuyến trong vùng. */
  onViewChange: (bounds: Bounds) => void;
  /**
   * Yêu cầu bay tới một nơi (công viên vừa chọn). `token` đổi là bay, kể cả
   * khi chọn lại đúng nơi cũ sau khi đã kéo bản đồ đi chỗ khác.
   */
  focus: MapFocus | null;
}

export interface MapFocus {
  center: GeoPoint;
  bounds?: Bounds;
  /** Mức zoom khi chỉ có tâm (mặc định 16 — cỡ một công viên). */
  zoom?: number;
  /** false: nhảy thẳng tới, không bay (lúc mở app). */
  animate?: boolean;
  token: number;
}

const SNAPPED_SOURCE = 'snapped-route';
/** Phần tuyến sau điểm về đích — không chạy tới. */
const UNCOVERED_SOURCE = 'uncovered-route';
const DIRECT_SOURCE = 'direct-route';
const GENERATED_SOURCE = 'generated-track';
const HIGHLIGHT_SOURCE = 'highlight-point';

/** Điểm cuối trùng điểm đầu (dưới 1m): vòng khép kín. */
export function isClosedWaypoints(points: readonly GeoPoint[]): boolean {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last || points.length < 3) return false;
  return Math.abs(first.lat - last.lat) < 1e-5 && Math.abs(first.lon - last.lon) < 1e-5;
}

function currentBounds(map: MapLibreMap): Bounds {
  const b = map.getBounds();
  return { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() };
}

/** Kiểu bản đồ vector theo cấu hình, hoặc ảnh nền raster khi đặt `raster`. */
function mapStyle(config: ServiceConfig): string | StyleSpecification {
  if (config.mapStyleUrl !== 'raster') return config.mapStyleUrl;
  return {
    version: 8,
    sources: {
      osm: {
        type: 'raster',
        tiles: [config.tileUrl],
        tileSize: 256,
        attribution: '© OpenStreetMap contributors',
      },
    },
    layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
  };
}

/** TP.HCM làm vị trí mặc định. */
const DEFAULT_CENTER: [number, number] = [106.7009, 10.7769];

function lineFeature(points: readonly GeoPoint[]): Feature<LineString> {
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'LineString', coordinates: points.map((p) => [p.lon, p.lat]) },
  };
}

/** Dữ liệu bản đồ cần vẽ, đọc qua ref để handler `load` thấy giá trị mới nhất. */
interface MapData {
  waypoints: readonly GeoPoint[];
  route: readonly RoutePoint[] | null;
  coverage: RouteCoverage | null;
  generatedTrack: readonly GeoPoint[] | null;
  highlightPoint: GeoPoint | null;
}

function geoJsonSource(map: MapLibreMap, id: string): GeoJSONSource | undefined {
  return map.getSource(id) as GeoJSONSource | undefined;
}

/** Hai lớp đường: nét đứt nối waypoint khi chưa snap, nét liền khi đã snap. */
function drawRoute(map: MapLibreMap, data: MapData): void {
  // Khi chưa có đường đã snap, hiện các đoạn thẳng nối waypoint để người
  // dùng thấy ngay rằng đường chưa bám vào lối đi thật.
  geoJsonSource(map, DIRECT_SOURCE)?.setData(lineFeature(data.route ? [] : data.waypoints));
  const covered = data.route && data.coverage ? data.coverage.covered : data.route;
  geoJsonSource(map, SNAPPED_SOURCE)?.setData(lineFeature(covered ?? []));
  geoJsonSource(map, UNCOVERED_SOURCE)?.setData(
    lineFeature(data.route && data.coverage ? data.coverage.uncovered : []),
  );
}

function drawGenerated(map: MapLibreMap, data: MapData): void {
  geoJsonSource(map, GENERATED_SOURCE)?.setData(lineFeature(data.generatedTrack ?? []));
}

function drawHighlight(map: MapLibreMap, data: MapData): void {
  const point = data.highlightPoint;
  const collection: FeatureCollection = {
    type: 'FeatureCollection',
    features: point
      ? [
          {
            type: 'Feature',
            properties: {},
            geometry: { type: 'Point', coordinates: [point.lon, point.lat] },
          },
        ]
      : [],
  };
  geoJsonSource(map, HIGHLIGHT_SOURCE)?.setData(collection);
}

export function MapEditor({
  waypoints,
  route,
  coverage,
  generatedTrack,
  highlightPoint,
  fitRequest,
  onAddWaypoint,
  onMoveWaypoint,
  onRemoveWaypoint,
  onInsertWaypoint,
  onViewChange,
  focus,
}: MapEditorProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef<Marker[]>([]);
  const readyRef = useRef(false);
  /** Góc xoay bản đồ — nút la bàn chỉ hiện khi đã xoay. */
  const [bearing, setBearing] = useState(0);

  // Callback mới nhất, để handler gắn một lần vẫn gọi đúng phiên bản hiện tại.
  const handlers = useRef({
    onAddWaypoint, onMoveWaypoint, onRemoveWaypoint, onInsertWaypoint, onViewChange,
  });
  handlers.current = {
    onAddWaypoint, onMoveWaypoint, onRemoveWaypoint, onInsertWaypoint, onViewChange,
  };

  // Dữ liệu mới nhất cho handler gắn một lần (load, click trên tuyến).
  const dataRef = useRef<MapData>({ waypoints, route, coverage, generatedTrack, highlightPoint });
  dataRef.current = { waypoints, route, coverage, generatedTrack, highlightPoint };

  /**
   * Khớp khung nhìn chỉ khi tuyến xuất hiện lần đầu (kể cả phiên khôi phục)
   * hoặc sau khi nhập file. Khớp lại mỗi lần tuyến cập nhật thì mỗi lần kéo
   * một điểm, bản đồ lại nhảy khỏi chỗ người dùng đang sửa.
   */
  const fitRef = useRef({ fitted: false, handledRequest: fitRequest });
  const fitRequestRef = useRef(fitRequest);
  fitRequestRef.current = fitRequest;

  const fitIfNeeded = useCallback((map: MapLibreMap) => {
    const current = dataRef.current.route;
    if (!current || current.length < 2) return;
    const state = fitRef.current;
    if (state.fitted && state.handledRequest === fitRequestRef.current) return;
    state.fitted = true;
    state.handledRequest = fitRequestRef.current;

    const bounds = new LngLatBounds();
    for (const p of current) bounds.extend([p.lon, p.lat]);
    map.fitBounds(bounds, { padding: 60, maxZoom: 16, duration: 400 });
  }, []);

  // Bay tới nơi được chọn. Vùng nhỏ không phóng quá mức 17 — vẫn thấy đường
  // xung quanh để tự vẽ tuyến có chỗ đi.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focus) return;
    const duration = focus.animate === false ? 0 : 800;
    if (focus.bounds) {
      const b = focus.bounds;
      map.fitBounds(
        new LngLatBounds([b.west, b.south], [b.east, b.north]),
        { padding: 40, maxZoom: 17, duration },
      );
    } else {
      map.flyTo({ center: [focus.center.lon, focus.center.lat], zoom: focus.zoom ?? 16, duration });
    }
  }, [focus]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const config = loadConfig();
    const map = new MapLibreMap({
      container: containerRef.current,
      style: mapStyle(config),
      center: DEFAULT_CENTER,
      zoom: 14,
    });

    map.addControl(new ScaleControl(), 'bottom-left');

    map.on('load', () => {
      const empty: Feature<LineString> = lineFeature([]);

      map.addSource(DIRECT_SOURCE, { type: 'geojson', data: empty });
      map.addLayer({
        id: DIRECT_SOURCE,
        type: 'line',
        source: DIRECT_SOURCE,
        paint: {
          'line-color': '#9aa0a6',
          'line-width': 2,
          // Nét đứt xám: đường chưa bám vào lối đi thật.
          'line-dasharray': [2, 2],
        },
      });

      map.addSource(UNCOVERED_SOURCE, { type: 'geojson', data: empty });
      map.addLayer({
        id: UNCOVERED_SOURCE,
        type: 'line',
        source: UNCOVERED_SOURCE,
        // Vẫn là tuyến (sửa được), chỉ là đoạn buổi chạy không tới: nhạt, nét đứt.
        paint: { 'line-color': '#fc5200', 'line-width': 4, 'line-opacity': 0.35, 'line-dasharray': [1, 1.5] },
        layout: { 'line-join': 'round' },
      });

      map.addSource(SNAPPED_SOURCE, { type: 'geojson', data: empty });
      map.addLayer({
        id: SNAPPED_SOURCE,
        type: 'line',
        source: SNAPPED_SOURCE,
        paint: { 'line-color': '#fc5200', 'line-width': 4 },
        layout: { 'line-cap': 'round', 'line-join': 'round' },
      });

      map.addSource(GENERATED_SOURCE, { type: 'geojson', data: empty });
      map.addLayer({
        id: GENERATED_SOURCE,
        type: 'line',
        source: GENERATED_SOURCE,
        paint: { 'line-color': '#1a73e8', 'line-width': 1.5, 'line-opacity': 0.9 },
        layout: { 'line-cap': 'round', 'line-join': 'round' },
      });

      const emptyCollection: FeatureCollection = { type: 'FeatureCollection', features: [] };
      map.addSource(HIGHLIGHT_SOURCE, { type: 'geojson', data: emptyCollection });
      map.addLayer({
        id: HIGHLIGHT_SOURCE,
        type: 'circle',
        source: HIGHLIGHT_SOURCE,
        paint: {
          'circle-radius': 7,
          'circle-color': '#1a73e8',
          'circle-stroke-width': 2,
          'circle-stroke-color': '#fff',
        },
      });

      // Click vào đường đã snap chèn waypoint vào giữa hai waypoint kẹp chỗ click.
      map.on('click', [SNAPPED_SOURCE, UNCOVERED_SOURCE], (event: MapMouseEvent) => {
        event.preventDefault();
        const { route: snapped, waypoints: current } = dataRef.current;
        if (!snapped || snapped.length === 0) return;

        const { lng, lat } = event.lngLat;
        const point = { lat, lon: lng };
        handlers.current.onInsertWaypoint(waypointInsertIndex(snapped, current, point), point);
      });

      map.on('mouseenter', [SNAPPED_SOURCE, UNCOVERED_SOURCE], () => {
        map.getCanvas().style.cursor = 'copy';
      });
      map.on('mouseleave', [SNAPPED_SOURCE, UNCOVERED_SOURCE], () => {
        map.getCanvas().style.cursor = '';
      });

      readyRef.current = true;

      // Dữ liệu có thể đã về trước khi style nạp xong (phiên khôi phục, cache
      // route) — effect lúc đó bỏ qua vì chưa sẵn sàng, nên vẽ bù ở đây.
      const data = dataRef.current;
      drawRoute(map, data);
      drawGenerated(map, data);
      drawHighlight(map, data);
      fitIfNeeded(map);

      handlers.current.onViewChange(currentBounds(map));
    });

    map.on('rotate', () => setBearing(map.getBearing()));

    map.on('moveend', () => {
      handlers.current.onViewChange(currentBounds(map));
    });

    map.on('click', (event: MapMouseEvent) => {
      // Click trên đường đã gọi preventDefault ở handler riêng.
      if (event.defaultPrevented) return;
      handlers.current.onAddWaypoint({ lat: event.lngLat.lat, lon: event.lngLat.lng });
    });

    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      readyRef.current = false;
    };
  }, [fitIfNeeded]);

  // Vẽ lại marker khi danh sách waypoint đổi.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    for (const marker of markersRef.current) marker.remove();
    markersRef.current = [];

    // Vòng khép kín (điểm cuối trùng điểm 1 — vòng công viên, vòng tự vẽ):
    // không vẽ marker cho điểm cuối. Vẽ thì số cuối đè lên đúng chỗ số 1 và
    // người dùng không thấy điểm xuất phát đâu.
    const closed = isClosedWaypoints(waypoints);
    const visible = closed ? waypoints.slice(0, -1) : waypoints;
    visible.forEach((point, index) => {
      const element = document.createElement('div');
      const isStart = index === 0;
      element.className = isStart ? 'waypoint-marker start' : 'waypoint-marker';
      element.textContent = String(index + 1);
      element.title = isStart
        ? closed
          ? 'Xuất phát và về đích — kéo để dời cả hai, click để xoá'
          : 'Điểm xuất phát — kéo để di chuyển, click để xoá'
        : 'Kéo để di chuyển, click để xoá';

      const marker = new Marker({ element, draggable: true })
        .setLngLat([point.lon, point.lat])
        .addTo(map);

      // Chỉ gọi routing khi thả, không gọi trong lúc kéo.
      marker.on('dragend', () => {
        const { lng, lat } = marker.getLngLat();
        handlers.current.onMoveWaypoint(index, { lat, lon: lng });
      });

      element.addEventListener('click', (event) => {
        event.stopPropagation();
        handlers.current.onRemoveWaypoint(index);
      });

      markersRef.current.push(marker);
    });
  }, [waypoints]);

  // Cập nhật hai lớp đường.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    drawRoute(map, dataRef.current);
    fitIfNeeded(map);
  }, [route, coverage, waypoints, fitRequest, fitIfNeeded]);

  // Cờ về đích: dịch theo số km đang nhập.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !route || !coverage) return;
    const { finish, finishLap, finishDistance } = coverage;
    const km = (finishDistance / 1000).toFixed(2).replace('.', ',');
    const element = document.createElement('div');
    element.className = 'finish-flag';
    element.title = finishLap > 1 ? `Về đích: ${km} km (vòng ${finishLap})` : `Về đích: ${km} km`;
    const marker = new Marker({ element }).setLngLat([finish.lon, finish.lat]).addTo(map);
    return () => {
      marker.remove();
    };
  }, [route, coverage]);

  // Vệt GPS đã sinh.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    drawGenerated(map, dataRef.current);
  }, [generatedTrack]);

  // Điểm nổi bật theo vị trí chuột trên biểu đồ.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    drawHighlight(map, dataRef.current);
  }, [highlightPoint]);

  const handleKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (waypoints.length > 0) {
        handlers.current.onRemoveWaypoint(waypoints.length - 1);
      }
    }
  }, [waypoints.length]);

  /** Khớp khung nhìn vào cả tuyến (nút điều khiển, không đợi tuyến đổi). */
  const handleFitRoute = useCallback(() => {
    const map = mapRef.current;
    const current = route ?? waypoints;
    if (!map || current.length === 0) return;
    const bounds = new LngLatBounds();
    for (const p of current) bounds.extend([p.lon, p.lat]);
    map.fitBounds(bounds, { padding: 60, maxZoom: 16, duration: 400 });
  }, [route, waypoints]);

  return (
    <div className="relative">
      <div
        ref={containerRef}
        className="h-[380px] w-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset min-[900px]:h-[520px]"
        tabIndex={0}
        onKeyDown={handleKeyDown}
        aria-label="Bản đồ vẽ tuyến đường"
      />

      <div className="absolute top-3 right-3 flex flex-col gap-2">
        <div className="bg-card flex flex-col overflow-hidden rounded-lg border shadow-sm">
          <MapControl label="Phóng to" onClick={() => mapRef.current?.zoomIn()}>
            <PlusIcon />
          </MapControl>
          <div className="bg-border h-px" />
          <MapControl label="Thu nhỏ" onClick={() => mapRef.current?.zoomOut()}>
            <MinusIcon />
          </MapControl>
        </div>
        <div className="bg-card flex flex-col overflow-hidden rounded-lg border shadow-sm">
          <MapControl
            label="Xem toàn bộ tuyến"
            disabled={waypoints.length === 0}
            onClick={handleFitRoute}
          >
            <ViewfinderCircleIcon />
          </MapControl>
        </div>
        {Math.abs(bearing) > 0.5 && (
          <div className="bg-card flex flex-col overflow-hidden rounded-lg border shadow-sm">
            <MapControl label="Quay về hướng Bắc" onClick={() => mapRef.current?.resetNorth()}>
              <ArrowUpIcon className="text-primary" style={{ transform: `rotate(${-bearing}deg)` }} />
            </MapControl>
          </div>
        )}
      </div>
    </div>
  );
}

/** Một nút điều khiển bản đồ kiểu shadcn, tooltip hiện bên trái. */
function MapControl({
  label,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="rounded-none"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="left">{label}</TooltipContent>
    </Tooltip>
  );
}
