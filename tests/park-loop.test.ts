import { describe, it, expect } from 'vitest';
import { followOutline, planParkLoop, insidePolygon, type ParkOutline } from '../src/core/park-loop';
import { isClosedLoop, repeatRoute } from '../src/core/route';
import { createRng } from '../src/core/models/random';
import { destination, haversine, metersPerDegLon, METERS_PER_DEG_LAT, totalDistance } from '../src/core/geo';
import { parseParkOutline, parkOutlineQuery, OverpassError } from '../src/services/places/overpass';
import { planParkRoute, MAX_PARK_LAPS } from '../src/services/routing/park-route';
import { RoutingError, type RouteRequest, type RouteResponse, type RoutingProvider } from '../src/services/routing/types';
import { MemoryCache } from '../src/services/cache';
import { reducer, createInitialState, persistSession, restoreSession } from '../src/state/store';
import type { GeoPoint, RoutePoint } from '../src/core/types';

const SW = { lat: 21.008, lon: 105.841 };
/** Công viên vuông 500m × 500m, ranh giới ngược chiều kim đồng hồ. */
function squarePark(entrances: ParkOutline['entrances'] = []): ParkOutline {
  const se = destination(SW, Math.PI / 2, 500);
  const ne = destination(se, 0, 500);
  const nw = destination(SW, 0, 500);
  return { ring: [SW, se, ne, nw, SW], entrances };
}

const toLocal = (origin: GeoPoint) => (p: GeoPoint) => ({
  x: (p.lon - origin.lon) * metersPerDegLon(origin.lat),
  y: (p.lat - origin.lat) * METERS_PER_DEG_LAT,
});

describe('planParkLoop', () => {
  const gate = { ...destination(SW, Math.PI / 2, 250), main: true };
  const sideGate = destination(destination(SW, Math.PI / 2, 500), 0, 250);

  it('xuất phát ở cổng chính, khép vòng về cổng, điểm trung gian nằm trong công viên', () => {
    const outline = squarePark([sideGate, gate]);
    const plan = planParkLoop(outline, { inset: 25 }, createRng(1));
    expect(plan.start).toEqual({ lat: gate.lat, lon: gate.lon });
    expect(plan.waypoints[0]).toEqual(plan.start);
    expect(plan.waypoints[plan.waypoints.length - 1]).toEqual(plan.start);
    expect(plan.perimeter).toBeCloseTo(2000, -1);

    const local = toLocal(SW);
    const polygon = outline.ring.map(local);
    const via = plan.waypoints.slice(1, -1);
    expect(via.length).toBeGreaterThanOrEqual(5);
    for (const p of via) {
      expect(insidePolygon(local(p), polygon)).toBe(true);
    }
  });

  it('kiểu bám mép: điểm trung gian rải đều quanh cả bốn cạnh', () => {
    const plan = planParkLoop(squarePark(), { inset: 25, style: 'perimeter' }, createRng(3));
    const local = toLocal(SW);
    const quadrants = new Set(
      plan.waypoints.slice(1, -1).map((p) => {
        const q = local(p);
        return `${q.x > 250 ? 'E' : 'W'}${q.y > 250 ? 'N' : 'S'}`;
      }),
    );
    expect(quadrants.size).toBe(4);
  });

  it('điểm người dùng chấm sát công viên thì dùng làm xuất phát; ở xa thì bỏ qua', () => {
    const near = destination(SW, Math.PI / 4, 100);
    expect(planParkLoop(squarePark([gate]), { inset: 25, preferredStart: near }, createRng(1)).start).toEqual(near);
    const far = destination(SW, Math.PI, 2000);
    expect(planParkLoop(squarePark([gate]), { inset: 25, preferredStart: far }, createRng(1)).start).toEqual({
      lat: gate.lat,
      lon: gate.lon,
    });
  });

  it('không có cổng thì xuất phát trên ranh giới; hạt giống khác cho vòng khác', () => {
    const starts = new Set(
      [1, 2, 3, 4, 5, 6].map((s) => {
        const plan = planParkLoop(squarePark(), { inset: 25 }, createRng(Math.imul(s, 0x9e3779b1) >>> 0));
        return `${plan.start.lat.toFixed(5)},${plan.start.lon.toFixed(5)}`;
      }),
    );
    expect(starts.size).toBeGreaterThan(3);
  });

  it('công viên hẹp: điểm lùi vào không bị đẩy ra bên kia', () => {
    // Dải 30m × 600m — lùi 25m từ một cạnh là gần chạm cạnh kia.
    const a = SW;
    const b = destination(a, Math.PI / 2, 600);
    const c = destination(b, 0, 30);
    const d = destination(a, 0, 30);
    const outline = { ring: [a, b, c, d], entrances: [] };
    const local = toLocal(a);
    const polygon = [a, b, c, d, a].map(local);
    for (const p of planParkLoop(outline, { inset: 25 }, createRng(2)).waypoints.slice(1, -1)) {
      expect(insidePolygon(local(p), polygon)).toBe(true);
    }
  });
});

describe('repeatRoute', () => {
  const loop: RoutePoint[] = [0, 1, 2, 3, 4].map((i) => ({
    ...(i === 4 ? SW : destination(SW, (i * Math.PI) / 2, 100)),
    distance: i * 100,
  }));
  loop[0] = { ...SW, distance: 0 };

  it('lặp vòng khép kín, quãng đường cộng dồn liên tục, không lặp điểm nối', () => {
    expect(isClosedLoop(loop)).toBe(true);
    const three = repeatRoute(loop, 3);
    expect(three).toHaveLength(1 + 3 * 4);
    expect(three[three.length - 1]!.distance).toBe(1200);
    for (let i = 1; i < three.length; i += 1) {
      expect(three[i]!.distance).toBeGreaterThan(three[i - 1]!.distance);
    }
  });

  it('tuyến không khép vòng thì giữ nguyên', () => {
    const open = loop.slice(0, 3);
    expect(isClosedLoop(open)).toBe(false);
    expect(repeatRoute(open, 5)).toEqual(open);
    expect(repeatRoute(loop, 1)).toEqual(loop);
  });
});

describe('parseParkOutline', () => {
  it('way: ranh giới từ geometry, cổng từ các nút, đánh dấu cổng chính', () => {
    const outline = parseParkOutline({
      elements: [
        { type: 'way', id: 1, geometry: [{ lat: 1, lon: 1 }, { lat: 1, lon: 2 }, { lat: 2, lon: 2 }, { lat: 1, lon: 1 }] },
        { type: 'node', id: 2, lat: 1, lon: 1.5, tags: { barrier: 'gate' } },
        { type: 'node', id: 3, lat: 1.5, lon: 2, tags: { entrance: 'main' } },
      ],
    });
    expect(outline!.ring).toHaveLength(4);
    expect(outline!.entrances).toEqual([{ lat: 1, lon: 1.5 }, { lat: 1.5, lon: 2, main: true }]);
  });

  it('relation: ghép các đoạn viền ngoài thành vòng, kể cả đoạn ngược chiều', () => {
    const outline = parseParkOutline({
      elements: [
        {
          type: 'relation',
          id: 9,
          members: [
            { type: 'way', role: 'outer', geometry: [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }] },
            { type: 'way', role: 'outer', geometry: [{ lat: 1, lon: 1 }, { lat: 0, lon: 1 }] },
            { type: 'way', role: 'outer', geometry: [{ lat: 1, lon: 1 }, { lat: 0, lon: 0 }] },
            { type: 'way', role: 'inner', geometry: [{ lat: 0.4, lon: 0.4 }, { lat: 0.5, lon: 0.5 }] },
          ],
        },
      ],
    });
    expect(outline!.ring).toEqual([
      { lat: 0, lon: 0 },
      { lat: 0, lon: 1 },
      { lat: 1, lon: 1 },
      { lat: 0, lon: 0 },
    ]);
  });

  it('không có vùng thì null; id sai định dạng bị chặn', () => {
    expect(parseParkOutline({ elements: [] })).toBeNull();
    expect(() => parkOutlineQuery('n123')).toThrow(OverpassError);
    expect(() => parkOutlineQuery('w1;out')).toThrow(OverpassError);
    expect(parkOutlineQuery('r42')).toContain('rel(42)');
  });
});

/** Engine giả: quãng đường bằng chu vi đa giác waypoint nhân `detour`. */
function fakeProvider(detour: number, snapFailures = 0): RoutingProvider & { calls: GeoPoint[][] } {
  let failures = snapFailures;
  const calls: GeoPoint[][] = [];
  return {
    name: 'fake',
    calls,
    async healthCheck() {
      return true;
    },
    async route(req: RouteRequest): Promise<RouteResponse> {
      calls.push(req.waypoints);
      if (failures > 0) {
        failures -= 1;
        throw new RoutingError('không snap được', '2010');
      }
      return { geometry: req.waypoints, distance: totalDistance(req.waypoints) * detour, provider: 'fake' };
    },
  };
}

describe('planParkRoute', () => {
  const base = { outline: squarePark(), parkName: 'Công viên Thử', mode: 'run' as const, seed: 5 };

  it('đủ vòng để phủ quãng đường (làm tròn lên), dừng giữa vòng cuối', async () => {
    const provider = fakeProvider(1.1);
    const result = await planParkRoute(provider, new MemoryCache(), { ...base, targetDistance: 10_000 });
    expect(provider.calls).toHaveLength(1);
    expect(result.laps).toBe(Math.ceil(10_000 / result.lapDistance));
    expect(result.laps * result.lapDistance).toBeGreaterThanOrEqual(10_000);
    expect(result.warnings).toEqual([]);
    expect(result.waypoints[0]).toEqual(result.waypoints[result.waypoints.length - 1]);
  });

  it('điểm không snap được thì lùi điểm sát mép hơn rồi thử lại', async () => {
    const provider = fakeProvider(1.1, 2);
    const result = await planParkRoute(provider, new MemoryCache(), { ...base, targetDistance: 5_000 });
    expect(provider.calls).toHaveLength(3);
    expect(result.laps).toBeGreaterThan(0);
  });

  it('mọi mức lùi đều không snap được thì báo lỗi rõ ràng', async () => {
    await expect(
      planParkRoute(fakeProvider(1.1, 10), new MemoryCache(), { ...base, targetDistance: 5_000 }),
    ).rejects.toThrow(/Không tìm được lối đi quanh Công viên Thử/);
  });

  it('cảnh báo khi vòng vọt ra phố, và chặn số vòng tối đa', async () => {
    const detour = await planParkRoute(fakeProvider(3.5), new MemoryCache(), { ...base, targetDistance: 20_000 });
    expect(detour.warnings.join()).toMatch(/không liền mạch/);
    const many = await planParkRoute(fakeProvider(1.1), new MemoryCache(), { ...base, targetDistance: 500_000 });
    expect(many.laps).toBe(MAX_PARK_LAPS);
    expect(many.warnings.join()).toMatch(/giới hạn/);
  });
});

describe('store — số vòng', () => {
  it('đặt waypoint kèm số vòng, chỉnh số vòng trong giới hạn, xoá tuyến về 1 vòng', () => {
    let state = createInitialState();
    state = reducer(state, { type: 'setWaypoints', points: [SW, SW], laps: 4 });
    expect(state.laps).toBe(4);
    state = reducer(state, { type: 'setLaps', laps: 0 });
    expect(state.laps).toBe(1);
    state = reducer(state, { type: 'setLaps', laps: 999 });
    expect(state.laps).toBe(40);
    state = reducer(state, { type: 'clearWaypoints' });
    expect(state.laps).toBe(1);
    state = reducer(state, { type: 'setWaypoints', points: [SW] });
    expect(state.laps).toBe(1);
  });

  it('lưu và khôi phục số vòng cùng phiên; giá trị hỏng về 1', () => {
    const storage = new Map<string, string>();
    const fake = {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    } as unknown as Storage;
    const state = reducer(createInitialState(), { type: 'setWaypoints', points: [SW, SW], laps: 6 });
    persistSession(state, fake);
    expect(restoreSession(fake).laps).toBe(6);

    const [key, raw] = [...storage.entries()][0]!;
    storage.set(key, raw.replace('"laps":6', '"laps":"x"'));
    expect(restoreSession(fake).laps).toBe(1);
  });
});

describe('khoảng cách cổng–điểm xuất phát trên dữ liệu cổng thật', () => {
  it('xuất phát trùng toạ độ cổng (không bị lùi vào trong)', () => {
    const gate = destination(SW, Math.PI / 2, 300);
    const plan = planParkLoop(squarePark([gate]), { inset: 25 }, createRng(9));
    expect(haversine(plan.start, gate)).toBeLessThan(0.01);
  });
});

describe('tuyến công viên ngẫu nhiên', () => {
  const gate = { ...destination(SW, Math.PI / 2, 250), main: true };
  /** Hồ chiếm góc tây nam của công viên vuông 500m. */
  const lake: GeoPoint[] = [
    destination(SW, Math.PI / 4, 60),
    destination(destination(SW, Math.PI / 2, 260), 0, 40),
    destination(destination(SW, Math.PI / 2, 260), 0, 260),
    destination(destination(SW, 0, 260), Math.PI / 2, 40),
  ];
  const outline = (): ParkOutline => ({ ...squarePark([gate]), water: [lake] });
  const seeds = Array.from({ length: 24 }, (_, i) => Math.imul(i + 1, 0x9e3779b1) >>> 0);

  it('hạt giống khác cho kiểu tuyến khác nhau, đủ cả ba kiểu', () => {
    const styles = new Set(seeds.map((s) => planParkLoop(outline(), { inset: 25 }, createRng(s)).style));
    expect(styles).toEqual(new Set(['perimeter', 'mixed', 'inner']));
  });

  it('mọi kiểu: xuất phát ở cổng, khép vòng, điểm trung gian trong công viên và không dưới nước', () => {
    const local = toLocal(SW);
    const park = outline().ring.map(local);
    const water = [...lake, lake[0]!].map(local);
    for (const s of seeds) {
      const plan = planParkLoop(outline(), { inset: 25 }, createRng(s));
      expect(haversine(plan.start, gate)).toBeLessThan(0.01);
      expect(plan.waypoints[plan.waypoints.length - 1]).toEqual(plan.start);
      for (const p of plan.waypoints.slice(1, -1)) {
        expect(insidePolygon(local(p), park), `${plan.style}`).toBe(true);
        expect(insidePolygon(local(p), water), `${plan.style}`).toBe(false);
      }
    }
  });

  it('kiểu đi trong vào sâu hơn hẳn kiểu bám mép', () => {
    const depth = (style: 'perimeter' | 'inner'): number => {
      let total = 0;
      let n = 0;
      for (const s of seeds) {
        for (const p of planParkLoop(squarePark([gate]), { inset: 25, style }, createRng(s)).waypoints.slice(1, -1)) {
          const q = toLocal(SW)(p);
          total += Math.min(q.x, q.y, 500 - q.x, 500 - q.y);
          n += 1;
        }
      }
      return total / n;
    };
    expect(depth('inner')).toBeGreaterThan(depth('perimeter') * 2);
  });

  it('engine không bám được điểm sâu thì lượt sau lùi về bám mép', async () => {
    const provider = fakeProvider(1.1, 1);
    const result = await planParkRoute(provider, new MemoryCache(), {
      outline: outline(), parkName: 'Công viên Thử', targetDistance: 5_000, mode: 'run', seed: 3,
    });
    expect(provider.calls).toHaveLength(2);
    expect(result.waypoints[0]).toEqual({ lat: gate.lat, lon: gate.lon });
  });
});

describe('chạy vòng phía ngoài (quanh bờ hồ, quanh sân)', () => {
  it('điểm nằm ngoài ranh giới, chỉ bám mép, xuất phát ngoài bờ khi không có cổng', () => {
    const local = toLocal(SW);
    const lake = squarePark().ring.map(local);
    for (const s of [1, 2, 3, 4, 5].map((i) => Math.imul(i, 0x9e3779b1) >>> 0)) {
      const plan = planParkLoop(squarePark(), { inset: 25, side: 'outside' }, createRng(s));
      expect(plan.style).toBe('perimeter');
      for (const p of plan.waypoints) expect(insidePolygon(local(p), lake)).toBe(false);
    }
  });
});

describe('followOutline', () => {
  // Hồ vuông 500m: chạy vòng phía ngoài, đang ở giữa bờ nam.
  const lake = squarePark();
  const se = lake.ring[1]!;
  const southMid = destination(SW, Math.PI / 2, 250);
  const local = toLocal(SW);
  const polygon = lake.ring.map(local);

  it('đi tiếp dọc bờ theo chiều đang chạy, điểm mới nằm ngoài bờ cách mép đúng khoảng lùi', () => {
    const via = followOutline(lake, { from: southMid, heading: Math.PI / 2, length: 400, side: 'outside', inset: 20 })!;
    expect(via.length).toBeGreaterThan(1);
    for (const p of via) {
      expect(insidePolygon(local(p), polygon)).toBe(false);
    }
    // 250m còn lại của bờ nam rồi rẽ lên bờ đông 150m — không cắt ra xa bờ.
    const end = via[via.length - 1]!;
    expect(haversine(end, destination(destination(se, 0, 150), Math.PI / 2, 20))).toBeLessThan(2);
  });

  it('đang chạy về phía tây thì đi tiếp về phía tây', () => {
    const via = followOutline(lake, { from: southMid, heading: (3 * Math.PI) / 2, length: 200, side: 'outside', inset: 20 })!;
    const end = via[via.length - 1]!;
    expect(end.lon).toBeLessThan(southMid.lon);
    // 200m về phía tây từ giữa bờ nam: cách góc tây nam 50m, ngoài bờ 20m.
    expect(haversine(end, destination(destination(SW, Math.PI / 2, 50), Math.PI, 20))).toBeLessThan(2);
  });

  it('điểm cuối tuyến ở xa ranh giới thì không bám', () => {
    const far = destination(SW, Math.PI, 2000);
    expect(followOutline(lake, { from: far, heading: 0, length: 500, side: 'outside', inset: 20 })).toBeNull();
  });
});
