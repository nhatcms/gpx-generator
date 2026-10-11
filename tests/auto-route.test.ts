import { describe, it, expect } from 'vitest';
import { planLoopRoute, MAX_ATTEMPTS, DISTANCE_TOLERANCE } from '../src/services/routing/auto-route';
import { planRouteExtension } from '../src/services/routing/extend-route';
import { RoutingError, type RouteRequest, type RouteResponse, type RoutingProvider } from '../src/services/routing/types';
import { MemoryCache } from '../src/services/cache';
import { distanceToPolyline, totalDistance } from '../src/core/geo';
import type { Bounds } from '../src/core/loop-planner';
import type { GeoPoint } from '../src/core/types';

const VIEW: Bounds = { south: 10.767, west: 106.685, north: 10.787, east: 106.715 };

/**
 * Engine giả: đường thật dài bằng chu vi đa giác nhân `detour`. Đủ để kiểm
 * vòng hiệu chỉnh bán kính mà không cần mạng.
 */
function fakeProvider(detour: number, failUntil = 0): RoutingProvider & { calls: GeoPoint[][] } {
  let calls = 0;
  const log: GeoPoint[][] = [];
  return {
    name: 'fake',
    calls: log,
    async healthCheck() {
      return true;
    },
    async route(req: RouteRequest): Promise<RouteResponse> {
      calls += 1;
      log.push(req.waypoints);
      if (calls <= failUntil) {
        throw new RoutingError('không snap được', '2010');
      }
      return {
        geometry: req.waypoints,
        distance: totalDistance(req.waypoints) * detour,
        provider: 'fake',
      };
    },
  };
}

describe('planLoopRoute', () => {
  it('hội tụ về quãng đường mục tiêu trong vài lượt, dù hệ số đường vòng khác giả định', async () => {
    for (const detour of [1.1, 1.25, 1.6]) {
      const provider = fakeProvider(detour);
      const result = await planLoopRoute(provider, new MemoryCache(), {
        bounds: VIEW, targetDistance: 5000, mode: 'run', seed: 11,
      });
      expect(Math.abs(result.distance - 5000) / 5000, `detour ${detour}`).toBeLessThanOrEqual(
        DISTANCE_TOLERANCE,
      );
      expect(result.attempts).toBeLessThanOrEqual(MAX_ATTEMPTS);
      expect(result.laps).toBe(1);
      expect(result.warnings).toEqual([]);
    }
  });

  it('dùng điểm người dùng chấm làm xuất phát và kết thúc', async () => {
    const start = { lat: 10.77, lon: 106.69 };
    const result = await planLoopRoute(fakeProvider(1.25), new MemoryCache(), {
      bounds: VIEW, start, targetDistance: 3000, mode: 'run', seed: 1,
    });
    expect(result.waypoints[0]).toEqual(start);
    expect(result.waypoints[result.waypoints.length - 1]).toEqual(start);
  });

  it('điểm không snap được: rút dạng khác và thử lại thay vì bỏ cuộc', async () => {
    const provider = fakeProvider(1.25, 2);
    const result = await planLoopRoute(provider, new MemoryCache(), {
      bounds: VIEW, targetDistance: 4000, mode: 'bike', seed: 3,
    });
    expect(result.attempts).toBeGreaterThan(2);
    expect(Math.abs(result.distance - 4000) / 4000).toBeLessThanOrEqual(DISTANCE_TOLERANCE);
  });

  it('không lượt nào thành công thì báo lỗi hành động được', async () => {
    const provider = fakeProvider(1.25, 100);
    await expect(
      planLoopRoute(provider, new MemoryCache(), {
        bounds: VIEW, targetDistance: 4000, mode: 'run', seed: 3,
      }),
    ).rejects.toThrow(RoutingError);
    expect(provider.calls.length).toBe(MAX_ATTEMPTS);
  });

  it('lỗi khác (khoá API, quota) lan ra ngoài ngay, không thử lại', async () => {
    const provider: RoutingProvider = {
      name: 'dead',
      async healthCheck() {
        return false;
      },
      async route() {
        throw new RoutingError('từ chối khoá', 'Unauthorized');
      },
    };
    await expect(
      planLoopRoute(provider, new MemoryCache(), {
        bounds: VIEW, targetDistance: 4000, mode: 'run', seed: 3,
      }),
    ).rejects.toThrow(/khoá/);
  });

  it('vùng nhỏ: lặp nhiều vòng và cảnh báo; kết quả vẫn nằm trong vùng', async () => {
    const result = await planLoopRoute(fakeProvider(1.25), new MemoryCache(), {
      bounds: VIEW, targetDistance: 12_000, mode: 'run', seed: 5,
    });
    expect(result.laps).toBeGreaterThan(1);
    expect(result.warnings.some((w) => w.includes('vòng'))).toBe(true);
    for (const p of result.waypoints) {
      expect(p.lat).toBeGreaterThanOrEqual(VIEW.south);
      expect(p.lat).toBeLessThanOrEqual(VIEW.north);
      expect(p.lon).toBeGreaterThanOrEqual(VIEW.west);
      expect(p.lon).toBeLessThanOrEqual(VIEW.east);
    }
  });

  it('lượt cuối nằm trong cache nên tìm đường lại cùng waypoint không gọi engine', async () => {
    const provider = fakeProvider(1.25);
    const cache = new MemoryCache();
    const result = await planLoopRoute(provider, cache, {
      bounds: VIEW, targetDistance: 5000, mode: 'run', seed: 11,
    });
    const before = provider.calls.length;
    const { routeWithCache } = await import('../src/services/routing');
    await routeWithCache(provider, { waypoints: result.waypoints, mode: 'run' }, cache);
    expect(provider.calls.length).toBe(before);
  });

  it('quãng đường không dương bị từ chối', async () => {
    await expect(
      planLoopRoute(fakeProvider(1.25), new MemoryCache(), {
        bounds: VIEW, targetDistance: 0, mode: 'run', seed: 1,
      }),
    ).rejects.toThrow(RoutingError);
  });
});

describe('planRouteExtension', () => {
  const from = { lat: 10.7769, lon: 106.7009 };
  /** Hướng đông. */
  const EAST = Math.PI / 2;

  it('đi tiếp về phía trước theo hướng đang chạy, dài gần đúng phần thiếu', async () => {
    const provider = fakeProvider(1.25);
    const ext = await planRouteExtension(provider, new MemoryCache(), {
      from, heading: EAST, distance: 1500, mode: 'run', seed: 3,
    });
    expect(ext.waypoints.length).toBeGreaterThan(0);
    expect(ext.waypoints[0]).not.toEqual(from);
    // Mọi điểm mới đều ở phía đông điểm cuối, xa dần — không quay về.
    let previousLon = from.lon;
    for (const p of ext.waypoints) {
      expect(p.lon).toBeGreaterThan(previousLon);
      previousLon = p.lon;
    }
    expect(Math.abs(ext.distance - 1500) / 1500).toBeLessThanOrEqual(DISTANCE_TOLERANCE);
    expect(ext.warnings).toEqual([]);
  });

  it('phía trước không có đường thì chếch sang bên, vẫn không quay ngược', async () => {
    const provider = fakeProvider(1.25, 1);
    const ext = await planRouteExtension(provider, new MemoryCache(), {
      from, heading: EAST, distance: 1000, mode: 'run', seed: 3,
    });
    const end = ext.waypoints[ext.waypoints.length - 1]!;
    expect(end.lon).toBeGreaterThan(from.lon);
    expect(provider.calls.length).toBeGreaterThan(1);
  });

  it('cùng hạt giống thì ra cùng đoạn nối', async () => {
    const run = () => planRouteExtension(fakeProvider(1.25), new MemoryCache(), {
      from, heading: EAST, distance: 2000, mode: 'run', seed: 9,
    });
    expect((await run()).waypoints).toEqual((await run()).waypoints);
  });
});

describe('planRouteExtension — bám ranh giới', () => {
  // Hồ vuông 1km, đang ở giữa bờ nam, chạy về phía đông.
  const sw = { lat: 21.05, lon: 105.82 };
  const east = (p: GeoPoint, m: number) => ({ lat: p.lat, lon: p.lon + m / (111_320 * Math.cos((p.lat * Math.PI) / 180)) });
  const north = (p: GeoPoint, m: number) => ({ lat: p.lat + m / 110_540, lon: p.lon });
  const se = east(sw, 1000);
  const lake = { ring: [sw, se, north(se, 1000), north(sw, 1000), sw], entrances: [] };
  const from = east(sw, 500);

  it('điểm cuối sát bờ hồ thì đi tiếp dọc bờ, không đi thẳng ra phố', async () => {
    const ext = await planRouteExtension(fakeProvider(1.0), new MemoryCache(), {
      from, heading: Math.PI / 2, distance: 1000, mode: 'run', seed: 3, outline: lake, side: 'outside',
    });
    // 500m hết bờ nam rồi rẽ lên bờ đông: điểm cuối ở phía bắc góc đông nam.
    const end = ext.waypoints[ext.waypoints.length - 1]!;
    expect(end.lat).toBeGreaterThan(se.lat + 200 / 110_540);
    expect(end.lon).toBeGreaterThan(se.lon);
    expect(ext.warnings).toEqual([]);
  });
});

describe('planLoopRoute — điểm nằm trên tuyến', () => {
  it('waypoint trả về nằm trên đường engine tìm được, không ở toạ độ hình học gốc', async () => {
    // Engine giả: đường thật lệch 80m về phía nam so với các điểm (như điểm
    // giữa hồ được kéo vào đường ven bờ).
    const paths: GeoPoint[][] = [];
    const shifted: RoutingProvider = {
      name: 'fake-shift',
      async healthCheck() {
        return true;
      },
      async route(req: RouteRequest): Promise<RouteResponse> {
        const geometry = req.waypoints.map((p) => ({ lat: p.lat - 80 / 110_540, lon: p.lon }));
        paths.push(geometry);
        return { geometry, distance: totalDistance(geometry) * 1.25, provider: 'fake' };
      },
    };
    const result = await planLoopRoute(shifted, new MemoryCache(), {
      bounds: VIEW, targetDistance: 3000, mode: 'run', seed: 5,
    });
    for (const wp of result.waypoints) {
      const nearest = Math.min(...paths.map((path) => distanceToPolyline(wp, path)));
      expect(nearest).toBeLessThan(1);
    }
    expect(result.waypoints[0]).toEqual(result.waypoints[result.waypoints.length - 1]);
  });
});
