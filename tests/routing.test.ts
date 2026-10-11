import { describe, it, expect, vi } from 'vitest';
import {
  OrsProvider,
  ORS_PROFILES,
  ORS_SURFACE_NAMES,
  ORS_WAYTYPE_NAMES,
  expandSurfaces,
  parseGeoJsonCoordinates,
  toOrsCoordinates,
} from '../src/services/routing/openrouteservice';
import { RoutingError } from '../src/services/routing/types';
import { routeWithCache, toRoutePoints } from '../src/services/routing';
import { MemoryCache } from '../src/services/cache';

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
  } as Response;
}

const okRoute = {
  features: [
    {
      geometry: {
        coordinates: [
          [106.7009, 10.7769],
          [106.7019, 10.7779],
          [106.7029, 10.7789],
        ],
      },
      properties: {
        summary: { distance: 5000 },
        extras: {
          // asphalt (3) hai điểm đầu, gravel (10) điểm cuối.
          surface: {
            values: [
              [0, 1, 3],
              [1, 2, 10],
            ],
          },
          // state road (1) đoạn đầu, street (3) đoạn cuối.
          waytype: {
            values: [
              [0, 1, 1],
              [1, 2, 3],
            ],
          },
        },
      },
    },
  ],
};

const twoWaypoints = [
  { lat: 10.77, lon: 106.7 },
  { lat: 10.78, lon: 106.71 },
];

describe('ORS — chuyển đổi toạ độ', () => {
  it('gửi [lon, lat] chứ không phải [lat, lon]', () => {
    // Nhầm thứ tự sẽ cho ra đường đi ở một lục địa khác.
    expect(toOrsCoordinates([{ lat: 10.7769, lon: 106.7009 }])).toEqual([
      [106.7009, 10.7769],
    ]);
  });

  it('parse GeoJSON [lon, lat] thành {lat, lon} đúng thứ tự', () => {
    const points = parseGeoJsonCoordinates([
      [106.7009, 10.7769],
      [106.71, 10.78],
    ]);
    expect(points[0]).toEqual({ lat: 10.7769, lon: 106.7009 });
    expect(points[1]).toEqual({ lat: 10.78, lon: 106.71 });
  });

  it('ném lỗi khi toạ độ không phải số', () => {
    expect(() => parseGeoJsonCoordinates([[106.7]])).toThrow(RoutingError);
  });

  it('ánh xạ profile: run → foot-walking, bike → cycling-regular', () => {
    expect(ORS_PROFILES.run).toBe('foot-walking');
    expect(ORS_PROFILES.bike).toBe('cycling-regular');
  });
});

describe('ORS — trải surface', () => {
  it('trải các đoạn [from, to, code] thành mảng tên song song với geometry', () => {
    const surfaces = expandSurfaces(
      [
        [0, 1, 3],
        [1, 2, 10],
      ],
      3,
    );
    expect(surfaces).toEqual(['asphalt', 'gravel', 'gravel']);
  });

  it('mã lạ hoặc thiếu dữ liệu cho undefined thay vì bịa tên', () => {
    const surfaces = expandSurfaces([[0, 0, 999]], 2);
    expect(surfaces).toEqual([undefined, undefined]);
  });

  it('không có values thì trả undefined', () => {
    expect(expandSurfaces(undefined, 3)).toBeUndefined();
    expect(expandSurfaces([], 3)).toBeUndefined();
  });

  it('bảng mã khớp tài liệu ORS ở các giá trị hay gặp', () => {
    expect(ORS_SURFACE_NAMES[1]).toBe('paved');
    expect(ORS_SURFACE_NAMES[3]).toBe('asphalt');
    expect(ORS_SURFACE_NAMES[10]).toBe('gravel');
    expect(ORS_SURFACE_NAMES[15]).toBe('sand');
  });
});

describe('ORS — gọi dịch vụ', () => {
  it('POST tới /v2/directions/{profile}/geojson với extra_info surface', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(okRoute));
    const provider = new OrsProvider({ baseUrl: 'http://ors.test', fetchFn: fetchFn as never });

    await provider.route({ waypoints: twoWaypoints, mode: 'run' });

    const url = fetchFn.mock.calls[0]![0] as string;
    expect(url).toContain('/v2/directions/foot-walking/geojson');

    const body = JSON.parse((fetchFn.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.coordinates).toEqual([
      [106.7, 10.77],
      [106.71, 10.78],
    ]);
    expect(body.extra_info).toContain('surface');
  });

  it('bike dùng profile cycling-regular', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(okRoute));
    const provider = new OrsProvider({ baseUrl: 'http://ors.test', fetchFn: fetchFn as never });

    await provider.route({ waypoints: twoWaypoints, mode: 'bike' });
    expect(fetchFn.mock.calls[0]![0] as string).toContain('/v2/directions/cycling-regular/');
  });

  it('gắn Authorization khi có apiKey, bỏ trống khi đi qua proxy', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(okRoute));

    const direct = new OrsProvider({
      baseUrl: 'http://ors.test',
      apiKey: 'khoá-test',
      fetchFn: fetchFn as never,
    });
    await direct.route({ waypoints: twoWaypoints, mode: 'run' });
    const headers = (fetchFn.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe('khoá-test');

    const proxied = new OrsProvider({ baseUrl: 'http://ors.test', fetchFn: fetchFn as never });
    await proxied.route({ waypoints: twoWaypoints, mode: 'run' });
    const proxiedHeaders = (fetchFn.mock.calls[1]![1] as RequestInit).headers as Record<
      string,
      string
    >;
    expect(proxiedHeaders.Authorization).toBeUndefined();
  });

  it('trả về geometry, distance và surfaces đã parse', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(okRoute));
    const provider = new OrsProvider({ baseUrl: 'http://ors.test', fetchFn: fetchFn as never });

    const result = await provider.route({ waypoints: twoWaypoints, mode: 'run' });

    expect(result.distance).toBe(5000);
    expect(result.geometry).toHaveLength(3);
    expect(result.geometry[0]).toEqual({ lat: 10.7769, lon: 106.7009 });
    expect(result.provider).toBe('openrouteservice');
    expect(result.surfaces).toEqual(['asphalt', 'gravel', 'gravel']);
  });

  it('mã 2010 (không có đường gần điểm) ném lỗi với thông điệp hành động được', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse({ error: { code: 2010, message: 'Could not find routable point' } }, false, 404),
    );
    const provider = new OrsProvider({ baseUrl: 'http://ors.test', fetchFn: fetchFn as never });

    await expect(
      provider.route({ waypoints: twoWaypoints, mode: 'run' }),
    ).rejects.toThrow(/dời điểm lại gần đường/i);
  });

  it('HTTP 403 nhắc kiểm tra ORS_API_KEY', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse({ error: 'Access to this API has been disallowed' }, false, 403),
    );
    const provider = new OrsProvider({ baseUrl: 'http://ors.test', fetchFn: fetchFn as never });

    await expect(
      provider.route({ waypoints: twoWaypoints, mode: 'run' }),
    ).rejects.toThrow(/ORS_API_KEY/);
  });

  it('HTTP 429 báo chạm giới hạn truy vấn', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse({ error: { code: 4003, message: 'Quota exceeded' } }, false, 429),
    );
    const provider = new OrsProvider({ baseUrl: 'http://ors.test', fetchFn: fetchFn as never });

    await expect(
      provider.route({ waypoints: twoWaypoints, mode: 'run' }),
    ).rejects.toThrow(/báo hết lượt/i);
  });

  it('HTTP 403 "Quota exceeded" (cách ORS thật báo) là hết lượt, không phải khoá sai', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse({ error: 'Quota exceeded' }, false, 403),
    );
    const provider = new OrsProvider({ baseUrl: 'http://ors.test', fetchFn: fetchFn as never });
    const error = await provider.route({ waypoints: twoWaypoints, mode: 'run' }).catch((e: unknown) => e);
    expect(String(error)).toMatch(/báo hết lượt/i);
    expect(String(error)).not.toMatch(/ORS_API_KEY/);
  });

  it('response không có tuyến nào ném EmptyResult', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse({ features: [] }),
    );
    const provider = new OrsProvider({ baseUrl: 'http://ors.test', fetchFn: fetchFn as never });

    await expect(
      provider.route({ waypoints: twoWaypoints, mode: 'run' }),
    ).rejects.toThrow(/không trả về tuyến nào/i);
  });

  it('từ chối khi dưới 2 waypoint', async () => {
    const provider = new OrsProvider({
      baseUrl: 'http://ors.test',
      fetchFn: (async () => jsonResponse(okRoute)) as never,
    });
    await expect(
      provider.route({ waypoints: [{ lat: 10, lon: 106 }], mode: 'run' }),
    ).rejects.toThrow(/ít nhất 2 điểm/);
  });

  it('healthCheck trả false khi fetch ném lỗi, không để lỗi lan ra', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => {
      throw new Error('mạng hỏng');
    });
    const provider = new OrsProvider({ baseUrl: 'http://ors.test', fetchFn: fetchFn as never });
    await expect(provider.healthCheck()).resolves.toBe(false);
  });
});

describe('cache route', () => {
  it('lần gọi thứ hai đọc hoàn toàn từ cache, không có request mạng', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(okRoute));
    const provider = new OrsProvider({ baseUrl: 'http://ors.test', fetchFn: fetchFn as never });
    const cache = new MemoryCache();
    const req = { waypoints: twoWaypoints, mode: 'run' as const };

    await routeWithCache(provider, req, cache);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    await routeWithCache(provider, req, cache);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('waypoint khác cho khoá cache khác', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(okRoute));
    const provider = new OrsProvider({ baseUrl: 'http://ors.test', fetchFn: fetchFn as never });
    const cache = new MemoryCache();

    await routeWithCache(
      provider,
      { waypoints: [{ lat: 10.77, lon: 106.7 }, { lat: 10.78, lon: 106.71 }], mode: 'run' },
      cache,
    );
    await routeWithCache(
      provider,
      { waypoints: [{ lat: 10.77, lon: 106.7 }, { lat: 10.79, lon: 106.72 }], mode: 'run' },
      cache,
    );
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});

describe('toRoutePoints', () => {
  it('gắn khoảng cách tích luỹ, phần tử đầu bằng 0', () => {
    const points = toRoutePoints({
      geometry: [
        { lat: 10.77, lon: 106.7 },
        { lat: 10.771, lon: 106.7 },
        { lat: 10.772, lon: 106.7 },
      ],
      distance: 222,
      provider: 'openrouteservice',
    });
    expect(points[0]!.distance).toBe(0);
    expect(points[2]!.distance).toBeGreaterThan(points[1]!.distance);
  });

  it('gắn surface theo từng điểm khi response có', () => {
    const points = toRoutePoints({
      geometry: [
        { lat: 10.77, lon: 106.7 },
        { lat: 10.771, lon: 106.7 },
      ],
      distance: 111,
      provider: 'openrouteservice',
      surfaces: ['asphalt', undefined],
    });
    expect(points[0]!.surface).toBe('asphalt');
    expect(points[1]!.surface).toBeUndefined();
  });
});

describe('ORS — loại đường (waytype)', () => {
  it('yêu cầu waytype trong extra_info và trải thành tên theo điểm', async () => {
    let body: { extra_info?: string[] } = {};
    const fetchFn = vi.fn(async (_url: unknown, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as typeof body;
      return jsonResponse(okRoute);
    });
    const provider = new OrsProvider({ baseUrl: 'https://ors.test', fetchFn: fetchFn as unknown as typeof fetch });
    const response = await provider.route({ waypoints: twoWaypoints, mode: 'run' });

    expect(body.extra_info).toContain('waytype');
    // Điểm biên (1) thuộc đoạn sau, cùng quy ước với surface.
    expect(response.wayTypes).toEqual(['state_road', 'street', 'street']);
  });

  it('toRoutePoints mang wayType sang RoutePoint, bỏ qua khi thiếu', () => {
    const points = toRoutePoints({
      geometry: [{ lat: 1, lon: 2 }, { lat: 1.001, lon: 2 }],
      distance: 100,
      provider: 'x',
      wayTypes: ['road', undefined],
    });
    expect(points[0]!.wayType).toBe('road');
    expect('wayType' in points[1]!).toBe(false);
  });

  it('mã waytype 0 là unknown — core coi như thiếu dữ liệu', () => {
    expect(ORS_WAYTYPE_NAMES[0]).toBe('unknown');
    expect(ORS_WAYTYPE_NAMES[3]).toBe('street');
  });
});
