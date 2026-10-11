import type { ActivityMode, GeoPoint } from '../../core/types';
import { RoutingError, type RouteRequest, type RouteResponse, type RoutingProvider } from './types';

/** ORS nhận `[lon, lat]` theo quy ước GeoJSON, ngược với thứ tự `lat,lon` quen dùng. */
export function toOrsCoordinates(points: readonly GeoPoint[]): number[][] {
  return points.map((p) => [p.lon, p.lat]);
}

/** GeoJSON trả về `[lon, lat]`; đảo lại khi đọc. */
export function parseGeoJsonCoordinates(
  coordinates: readonly (readonly number[])[],
): GeoPoint[] {
  return coordinates.map((c) => {
    const [lon, lat] = c;
    if (typeof lon !== 'number' || typeof lat !== 'number') {
      throw new RoutingError('Toạ độ trong response không hợp lệ.', 'BadGeometry');
    }
    return { lat, lon };
  });
}

/**
 * Profile ORS theo môn. Trail và leo núi dùng `foot-hiking` để được đưa vào
 * đường mòn; đường trường, địa hình, xe điện có profile riêng ưu tiên đúng
 * loại đường cho từng loại xe.
 */
export const ORS_PROFILES: Record<ActivityMode, string> = {
  run: 'foot-walking',
  trail_run: 'foot-hiking',
  walk: 'foot-walking',
  hike: 'foot-hiking',
  bike: 'cycling-regular',
  bike_road: 'cycling-road',
  bike_mtb: 'cycling-mountain',
  ebike: 'cycling-electric',
};

/**
 * Bảng mã surface của ORS, theo tài liệu "extra info" của openrouteservice.
 * Tên chuỗi là khoá tra hệ số ma sát trong `core/models/surface.ts`.
 */
export const ORS_SURFACE_NAMES: Record<number, string> = {
  0: 'unknown',
  1: 'paved',
  2: 'unpaved',
  3: 'asphalt',
  4: 'concrete',
  5: 'cobblestone',
  6: 'metal',
  7: 'wood',
  8: 'compacted_gravel',
  9: 'fine_gravel',
  10: 'gravel',
  11: 'dirt',
  12: 'ground',
  13: 'ice',
  14: 'paving_stones',
  15: 'sand',
  16: 'woodchips',
  17: 'grass',
  18: 'grass_paver',
};

/**
 * Bảng mã `waytype` của ORS, suy từ tag `highway` của OSM. Tên chuỗi là khoá
 * tra bảng môi trường nhiễu trong `core/models/road-environment.ts`.
 */
export const ORS_WAYTYPE_NAMES: Record<number, string> = {
  0: 'unknown',
  1: 'state_road', // primary, trunk, motorway
  2: 'road', // secondary, tertiary, unclassified
  3: 'street', // residential, service, living_street
  4: 'path',
  5: 'track',
  6: 'cycleway',
  7: 'footway', // footway, pedestrian, crossing
  8: 'steps',
  9: 'ferry',
  10: 'construction',
};

/**
 * Trải các đoạn `[from, to, code]` của ORS thành mảng tên song song với
 * geometry. `from`/`to` là chỉ số điểm trong geometry, `to` là biên cuối của
 * đoạn nên điểm `to` thuộc về đoạn đó.
 */
export function expandExtraInfo(
  values: readonly (readonly number[])[] | undefined,
  pointCount: number,
  names: Record<number, string>,
): (string | undefined)[] | undefined {
  if (!values || values.length === 0) return undefined;

  const out: (string | undefined)[] = new Array(pointCount).fill(undefined);
  for (const triple of values) {
    const [from, to, code] = triple;
    if (typeof from !== 'number' || typeof to !== 'number' || typeof code !== 'number') {
      continue;
    }
    const name = names[code];
    if (!name) continue;
    const start = Math.max(0, from);
    const end = Math.min(pointCount - 1, to);
    for (let i = start; i <= end; i += 1) out[i] = name;
  }
  return out;
}

export function expandSurfaces(
  values: readonly (readonly number[])[] | undefined,
  pointCount: number,
): (string | undefined)[] | undefined {
  return expandExtraInfo(values, pointCount, ORS_SURFACE_NAMES);
}

interface OrsGeoJsonResponse {
  features?: {
    geometry?: { coordinates?: number[][] };
    properties?: {
      summary?: { distance?: number };
      extras?: {
        surface?: { values?: number[][] };
        waytype?: { values?: number[][] };
      };
    };
  }[];
  error?: { code?: number; message?: string } | string;
}

export interface OrsOptions {
  baseUrl: string;
  /**
   * API key của openrouteservice. Trong trình duyệt để trống — dev server
   * proxy gắn khoá từ .env.local, nên khoá không bao giờ vào bundle client.
   * Script Node gọi thẳng thì truyền khoá vào đây.
   */
  apiKey?: string;
  fetchFn?: typeof fetch;
}

export class OrsProvider implements RoutingProvider {
  readonly name = 'ors';
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly fetchFn: typeof fetch;

  constructor(options: OrsOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.apiKey = options.apiKey;
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  }

  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      ...(this.apiKey ? { Authorization: this.apiKey } : {}),
    };
  }

  async route(req: RouteRequest): Promise<RouteResponse> {
    if (req.waypoints.length < 2) {
      throw new RoutingError('Cần ít nhất 2 điểm để tìm đường.', 'TooFewWaypoints');
    }

    const profile = ORS_PROFILES[req.mode];
    const response = await this.fetchFn(
      `${this.baseUrl}/v2/directions/${profile}/geojson`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          coordinates: toOrsCoordinates(req.waypoints),
          // surface để tính hệ số ma sát, waytype để chọn môi trường nhiễu
          // GPS theo đoạn; instructions tắt cho nhẹ payload.
          extra_info: ['surface', 'waytype'],
          instructions: false,
        }),
        ...(req.signal ? { signal: req.signal } : {}),
      },
    );

    const data = (await response.json().catch(() => ({}))) as OrsGeoJsonResponse;

    if (!response.ok) {
      throw OrsProvider.toError(response.status, data);
    }

    const feature = data.features?.[0];
    const coordinates = feature?.geometry?.coordinates;
    if (!feature || !coordinates || coordinates.length === 0) {
      throw new RoutingError('Dịch vụ tìm đường không trả về tuyến nào.', 'EmptyResult');
    }

    const geometry = parseGeoJsonCoordinates(coordinates);
    const surfaces = expandSurfaces(
      feature.properties?.extras?.surface?.values,
      geometry.length,
    );
    const wayTypes = expandExtraInfo(
      feature.properties?.extras?.waytype?.values,
      geometry.length,
      ORS_WAYTYPE_NAMES,
    );

    return {
      geometry,
      distance: feature.properties?.summary?.distance ?? 0,
      provider: 'openrouteservice',
      ...(surfaces ? { surfaces } : {}),
      ...(wayTypes ? { wayTypes } : {}),
    };
  }

  /** Dịch lỗi HTTP/mã lỗi ORS thành thông điệp hành động được. */
  private static toError(status: number, data: OrsGeoJsonResponse): RoutingError {
    const error = typeof data.error === 'string' ? { message: data.error } : data.error;
    const code = typeof data.error === 'object' ? data.error?.code : undefined;

    // 2010: không có đường trong bán kính quanh một điểm; 2009: không nối được
    // các điểm với nhau. Cả hai đều sửa được bằng cách dời điểm.
    if (code === 2009 || code === 2010) {
      return new RoutingError(
        'Không tìm được đường giữa các điểm đã chọn. ' +
          'Thử dời điểm lại gần đường đi hơn — điểm có thể đang rơi giữa hồ, ' +
          'trong khu vực cấm, hoặc trên một đoạn đường không nối với mạng đường.',
        String(code),
      );
    }

    // ORS báo hết quota bằng 403 "Quota exceeded", không phải 429 — gộp chung
    // với lỗi khoá thì người dùng đi sửa một khoá vẫn đúng.
    if (status === 429 || /quota/i.test(error?.message ?? '')) {
      return new RoutingError(
        'OpenRouteService báo hết lượt cho khoá API này (gói miễn phí: 40 lượt/phút, ' +
          '2000 lượt/ngày). Vượt giới hạn phút thì một phút sau tự hết; vẫn báo lỗi ' +
          'sau vài phút là đã hết lượt trong ngày — đặt lại sau 24 giờ. Tuyến đã tìm ' +
          'trước đó vẫn dùng được vì nằm trong cache.',
        'RateLimited',
      );
    }

    if (status === 401 || status === 403) {
      return new RoutingError(
        'OpenRouteService từ chối khoá API. Kiểm tra ORS_API_KEY trong .env.local ' +
          '(đăng ký miễn phí tại openrouteservice.org) rồi khởi động lại npm run dev.',
        'Unauthorized',
      );
    }


    return new RoutingError(
      `Dịch vụ tìm đường báo lỗi: ${error?.message ?? `HTTP ${status}`}`,
      String(code ?? status),
    );
  }

  async healthCheck(): Promise<boolean> {
    try {
      const response = await this.fetchFn(`${this.baseUrl}/health`);
      return response.ok;
    } catch {
      // Không để lỗi mạng lan ra ngoài: healthCheck dùng để báo trạng thái,
      // nên nó phải luôn trả lời được.
      return false;
    }
  }
}
