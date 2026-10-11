import locationsData from '../../data/locations.json';
import type { Bounds } from '../../core/loop-planner';
import type { ActivityMode } from '../../core/types';
import type { Park, PlaceKind, Region } from './overpass';

/**
 * Một địa điểm trong danh sách soạn tay `src/data/locations.json` (tên tỉnh
 * theo đơn vị hành chính sau sáp nhập 1/7/2025). Toạ độ là điểm tham chiếu
 * gần đúng; `osm` (nếu có) nối địa điểm với vùng thật trên OpenStreetMap để
 * dựng vòng theo ranh giới và cổng vào.
 */
export interface Location {
  id: string;
  name: string;
  /** Loại hoạt động theo `sport_type` của Strava: Run, Ride, Hike… */
  activities: string[];
  province: string;
  province_old: string | null;
  region: string;
  lat: number;
  lng: number;
  terrain: string;
  distance_km: number | null;
  elevation_gain_m: number | null;
  difficulty: string;
  best_season: string | null;
  description: string;
  tips: string | null;
  osm?: {
    /** `w123`, `r456` — vùng OSM của địa điểm (công viên, hồ, sân vận động). */
    id: string;
    kind: PlaceKind;
    center: { lat: number; lon: number };
    bounds: Bounds;
  };
}

/** Hoạt động Strava → chế độ của ứng dụng. Golf, bơi, chèo thuyền… không có. */
export const STRAVA_MODES: Readonly<Record<string, readonly ActivityMode[]>> = {
  Run: ['run'],
  TrailRun: ['trail_run'],
  Walk: ['walk'],
  Hike: ['hike'],
  Ride: ['bike', 'bike_road'],
  GravelRide: ['bike'],
  MountainBikeRide: ['bike_mtb'],
  EBikeRide: ['ebike'],
};

/** Các chế độ của ứng dụng mà địa điểm hợp, theo thứ tự trong file. */
export function modesOf(location: Pick<Location, 'activities'>): ActivityMode[] {
  return [...new Set(location.activities.flatMap((a) => STRAVA_MODES[a] ?? []))];
}

/** Bỏ dấu, bỏ tiền tố cấp hành chính: "Thành phố Hà Nội", "Hà Nội", "TP. Hà Nội" → "ha noi". */
export function provinceKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/^(tinh|thanh pho|tp\.?)\s+/, '')
    .trim();
}

/** Địa điểm dùng được trong ứng dụng: có ít nhất một hoạt động ứng dụng mô phỏng được. */
export const LOCATIONS: readonly Location[] = (locationsData.locations as Location[]).filter(
  (l) => modesOf(l).length > 0,
);

/** Địa điểm của một tỉnh/thành, hợp `mode` xếp trước, giữ thứ tự trong file. */
export function locationsInRegion(region: Region, mode?: ActivityMode): Location[] {
  const key = provinceKey(region.name);
  const list = LOCATIONS.filter((l) => provinceKey(l.province) === key);
  if (!mode) return list;
  const fits = (l: Location): number => (modesOf(l).includes(mode) ? 0 : 1);
  return list.map((l, i) => ({ l, i })).sort((a, b) => fits(a.l) - fits(b.l) || a.i - b.i).map(({ l }) => l);
}

/**
 * Địa điểm dưới dạng `Park` để dựng tuyến như công viên chọn từ OSM: có vùng
 * OSM thì vòng theo ranh giới, xuất phát ở cổng; không thì vòng quanh toạ độ.
 */
export function locationToPark(location: Location): Park {
  const { osm } = location;
  return {
    id: osm?.id ?? location.id,
    name: location.name,
    kind: osm?.kind ?? guessKind(location.name),
    center: osm?.center ?? { lat: location.lat, lon: location.lng },
    ...(osm ? { bounds: osm.bounds } : {}),
    areaHa: 0,
    suggested: {
      modes: modesOf(location),
      ...(location.distance_km !== null ? { distanceKm: location.distance_km } : {}),
      difficulty: location.difficulty,
      description: location.description,
    },
  };
}

/** Loại địa điểm đoán theo tên, khi chưa nối được với vùng OSM. */
function guessKind(name: string): PlaceKind {
  if (/^(Hồ|Đầm|Biển Hồ)\s/u.test(name)) return 'lake';
  if (/^(Công viên|Khu đô thị)\s/u.test(name)) return 'park';
  if (/^Sân\s/u.test(name)) return 'stadium';
  return 'nature';
}
