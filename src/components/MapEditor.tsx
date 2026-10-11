import { useEffect, useRef, useCallback } from 'react';
import {
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  ScaleControl,
  LngLatBounds,
  type GeoJSONSource,
  type MapMouseEvent,
} from 'maplibre-gl';
import type { Feature, FeatureCollection, LineString } from 'geojson';
import type { GeoPoint, RoutePoint } from '../core/types';
import type { Bounds } from '../core/loop-planner';
import { loadConfig } from '../services/config';

interface MapEditorProps {
  waypoints: GeoPoint[];
  route: RoutePoint[] | null;
  /**
   * Vệt GPS đã sinh (có nhiễu), vẽ mảnh đè lên tuyến để thấy ngay nhiễu ở
   * đoạn nào mạnh, đoạn nào nhẹ. null khi chưa sinh.
   */
  generatedTrack: readonly GeoPoint[] | null;
  /** Vị trí đang trỏ trên biểu đồ, để làm nổi bật trên bản đồ. */
  highlightIndex: number | null;
  onAddWaypoint: (point: GeoPoint) => void;
  onMoveWaypoint: (index: number, point: GeoPoint) => void;
  onRemoveWaypoint: (index: number) => void;
  onInsertWaypoint: (index: number, point: GeoPoint) => void;
  /** Vùng đang xem đổi — nguồn cho chức năng tự vẽ tuyến trong vùng. */
  onViewChange: (bounds: Bounds) => void;
}

const SNAPPED_SOURCE = 'snapped-route';
const DIRECT_SOURCE = 'direct-route';
const GENERATED_SOURCE = 'generated-track';
const HIGHLIGHT_SOURCE = 'highlight-point';

function currentBounds(map: MapLibreMap): Bounds {
  const b = map.getBounds();
  return { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() };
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

export function MapEditor({
  waypoints,
  route,
  generatedTrack,
  highlightIndex,
  onAddWaypoint,
  onMoveWaypoint,
  onRemoveWaypoint,
  onInsertWaypoint,
  onViewChange,
}: MapEditorProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef<Marker[]>([]);
  const readyRef = useRef(false);

  // Callback mới nhất, để handler gắn một lần vẫn gọi đúng phiên bản hiện tại.
  const handlers = useRef({
    onAddWaypoint, onMoveWaypoint, onRemoveWaypoint, onInsertWaypoint, onViewChange,
  });
  handlers.current = {
    onAddWaypoint, onMoveWaypoint, onRemoveWaypoint, onInsertWaypoint, onViewChange,
  };

  const routeRef = useRef<RoutePoint[] | null>(route);
  routeRef.current = route;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const config = loadConfig();
    const map = new MapLibreMap({
      container: containerRef.current,
      style: {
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
      },
      center: DEFAULT_CENTER,
      zoom: 14,
    });

    map.addControl(new NavigationControl(), 'top-right');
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

      // Click vào đường đã snap chèn waypoint vào đúng vị trí đó.
      map.on('click', SNAPPED_SOURCE, (event: MapMouseEvent) => {
        event.preventDefault();
        const snapped = routeRef.current;
        if (!snapped || snapped.length === 0) return;

        const { lng, lat } = event.lngLat;
        const nearest = findNearestIndex(snapped, { lat, lon: lng });
        const insertAt = estimateWaypointSlot(snapped, nearest);
        handlers.current.onInsertWaypoint(insertAt, { lat, lon: lng });
      });

      map.on('mouseenter', SNAPPED_SOURCE, () => {
        map.getCanvas().style.cursor = 'copy';
      });
      map.on('mouseleave', SNAPPED_SOURCE, () => {
        map.getCanvas().style.cursor = '';
      });

      readyRef.current = true;
      handlers.current.onViewChange(currentBounds(map));
    });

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
  }, []);

  // Vẽ lại marker khi danh sách waypoint đổi.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    for (const marker of markersRef.current) marker.remove();
    markersRef.current = [];

    waypoints.forEach((point, index) => {
      const element = document.createElement('div');
      element.className = 'waypoint-marker';
      element.textContent = String(index + 1);
      element.title = 'Kéo để di chuyển, click để xoá';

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

    const direct = map.getSource(DIRECT_SOURCE) as GeoJSONSource | undefined;
    const snapped = map.getSource(SNAPPED_SOURCE) as GeoJSONSource | undefined;
    if (!direct || !snapped) return;

    // Khi chưa có đường đã snap, hiện các đoạn thẳng nối waypoint để người
    // dùng thấy ngay rằng đường chưa bám vào lối đi thật.
    direct.setData(lineFeature(route ? [] : waypoints));
    snapped.setData(lineFeature(route ?? []));

    if (route && route.length > 1) {
      const bounds = new LngLatBounds();
      for (const p of route) bounds.extend([p.lon, p.lat]);
      map.fitBounds(bounds, { padding: 60, maxZoom: 16, duration: 400 });
    }
  }, [route, waypoints]);

  // Vệt GPS đã sinh.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    const source = map.getSource(GENERATED_SOURCE) as GeoJSONSource | undefined;
    source?.setData(lineFeature(generatedTrack ?? []));
  }, [generatedTrack]);

  // Điểm nổi bật theo vị trí chuột trên biểu đồ.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;

    const source = map.getSource(HIGHLIGHT_SOURCE) as GeoJSONSource | undefined;
    if (!source) return;

    const point = highlightIndex !== null && route ? route[highlightIndex] : undefined;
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
    source.setData(collection);
  }, [highlightIndex, route]);

  const handleKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (waypoints.length > 0) {
        handlers.current.onRemoveWaypoint(waypoints.length - 1);
      }
    }
  }, [waypoints.length]);

  return (
    <div
      ref={containerRef}
      className="map-editor"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label="Bản đồ vẽ tuyến đường"
    />
  );
}

function findNearestIndex(route: readonly GeoPoint[], target: GeoPoint): number {
  let best = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < route.length; i += 1) {
    const p = route[i]!;
    const d = (p.lat - target.lat) ** 2 + (p.lon - target.lon) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

/**
 * Ước lượng chèn waypoint mới vào vị trí nào trong danh sách.
 *
 * Tuyến đã snap dày hơn danh sách waypoint nhiều, nên dùng tỉ lệ vị trí dọc
 * tuyến để suy ra khoảng waypoint tương ứng.
 */
function estimateWaypointSlot(route: readonly RoutePoint[], routeIndex: number): number {
  const last = route[route.length - 1];
  if (!last || last.distance === 0) return 1;
  const ratio = (route[routeIndex]?.distance ?? 0) / last.distance;
  return Math.max(1, Math.round(ratio * 100) === 0 ? 1 : Math.ceil(ratio * 2));
}
