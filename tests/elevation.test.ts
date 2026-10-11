import { describe, it, expect, vi } from 'vitest';
import {
  OpenTopoDataProvider,
  selectSamplePoints,
  interpolateElevations,
} from '../src/services/elevation/opentopodata';
import { ElevationError } from '../src/services/elevation/types';
import { MemoryCache, elevationGridKey } from '../src/services/cache';
import type { GeoPoint, RoutePoint } from '../src/core/types';

function elevationResponse(values: (number | null)[]): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      status: 'OK',
      results: values.map((elevation) => ({
        elevation,
        location: { lat: 0, lng: 0 },
      })),
    }),
  } as Response;
}

function points(n: number): GeoPoint[] {
  return Array.from({ length: n }, (_, i) => ({
    lat: 10.77 + i * 0.001,
    lon: 106.7 + i * 0.001,
  }));
}

const noDelay = { batchDelayMs: 0 };

describe('OpenTopoDataProvider — chia batch', () => {
  it('chia đúng batchSize khi đầu vào vượt giới hạn', async () => {
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(init!.body as string) as { locations: string };
      const count = body.locations.split('|').length;
      return elevationResponse(Array.from({ length: count }, () => 15));
    });

    const provider = new OpenTopoDataProvider({
      baseUrl: 'http://topo.test',
      dataset: 'srtm30m',
      batchSize: 100,
      ...noDelay,
      fetchFn: fetchFn as never,
    });

    const result = await provider.lookup(points(250));
    expect(result).toHaveLength(250);
    // 250 điểm với batchSize 100 cần đúng 3 lần gọi.
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('batchSize lớn hơn gộp toàn bộ điểm về một lần gọi', async () => {
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      const count = (JSON.parse(init!.body as string) as { locations: string }).locations.split('|').length;
      return elevationResponse(Array.from({ length: count }, () => 20));
    });
    const provider = new OpenTopoDataProvider({
      baseUrl: 'http://topo.test',
      dataset: 'copernicus30m',
      batchSize: 1000,
      ...noDelay,
      fetchFn: fetchFn as never,
    });

    await provider.lookup(points(800));
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe('OpenTopoDataProvider — cache', () => {
  it('cache hit không gọi fetch', async () => {
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      const count = (JSON.parse(init!.body as string) as { locations: string }).locations.split('|').length;
      return elevationResponse(Array.from({ length: count }, () => 12.5));
    });
    const cache = new MemoryCache();
    const provider = new OpenTopoDataProvider({
      baseUrl: 'http://topo.test',
      dataset: 'srtm30m',
      cache,
      ...noDelay,
      fetchFn: fetchFn as never,
    });

    const pts = points(10);
    const first = await provider.lookup(pts);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    const second = await provider.lookup(pts);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  it('khoá lưới làm tròn đúng: hai điểm cách nhau 10m cho cùng khoá', () => {
    // 0,0001 độ vĩ ≈ 11m; lưới 0,0005 độ ≈ 50m.
    const a = elevationGridKey(10.7769, 106.7009, 0.0005, 'srtm30m');
    const b = elevationGridKey(10.77691, 106.70091, 0.0005, 'srtm30m');
    expect(a).toBe(b);
  });

  it('hai điểm cách nhau 200m cho khoá khác nhau', () => {
    const a = elevationGridKey(10.7769, 106.7009, 0.0005, 'srtm30m');
    const b = elevationGridKey(10.7789, 106.7029, 0.0005, 'srtm30m');
    expect(a).not.toBe(b);
  });

  it('dataset khác cho khoá khác — không lẫn dữ liệu giữa hai nguồn DEM', () => {
    const a = elevationGridKey(10.7769, 106.7009, 0.0005, 'srtm30m');
    const b = elevationGridKey(10.7769, 106.7009, 0.0005, 'copernicus30m');
    expect(a).not.toBe(b);
  });
});

describe('OpenTopoDataProvider — lỗi', () => {
  it('HTTP 429 báo hết quota trong ngày', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => ({ ok: false, status: 429, json: async () => ({}) }) as Response);
    const provider = new OpenTopoDataProvider({
      baseUrl: 'http://topo.test',
      dataset: 'srtm30m',
      ...noDelay,
      fetchFn: fetchFn as never,
    });

    await expect(provider.lookup(points(5))).rejects.toThrow(/hạn mức/i);
  });

  it('lùi về dataset dự phòng khi dataset chính lỗi', async () => {
    let call = 0;
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      call += 1;
      const count = (JSON.parse(init!.body as string) as { locations: string }).locations.split('|').length;
      if (call === 1) {
        return { ok: false, status: 400, json: async () => ({}) } as Response;
      }
      expect(url).toContain('aster30m');
      return elevationResponse(Array.from({ length: count }, () => 30));
    });

    const provider = new OpenTopoDataProvider({
      baseUrl: 'http://topo.test',
      dataset: 'srtm30m',
      fallbackDataset: 'aster30m',
      ...noDelay,
      fetchFn: fetchFn as never,
    });

    const result = await provider.lookup(points(3));
    expect(result.every((v) => v === 30)).toBe(true);
  });

  it('elevation null (DEM thiếu ô) trả NaN chứ không phải 0', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => elevationResponse([10, null, 12]));
    const provider = new OpenTopoDataProvider({
      baseUrl: 'http://topo.test',
      dataset: 'srtm30m',
      ...noDelay,
      fetchFn: fetchFn as never,
    });

    const result = await provider.lookup(points(3));
    // 0 là một độ cao hợp lệ ở vùng ven biển, nên dùng NaN để phân biệt.
    expect(Number.isNaN(result[1]!)).toBe(true);
  });

  it('ném lỗi khi số điểm trả về không khớp', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => elevationResponse([10]));
    const provider = new OpenTopoDataProvider({
      baseUrl: 'http://topo.test',
      dataset: 'srtm30m',
      ...noDelay,
      fetchFn: fetchFn as never,
    });
    await expect(provider.lookup(points(3))).rejects.toThrow(ElevationError);
  });
});

describe('selectSamplePoints — tiết kiệm quota', () => {
  function route(n: number, spacing: number): RoutePoint[] {
    return Array.from({ length: n }, (_, i) => ({
      lat: 10.77 + i * 0.0001,
      lon: 106.7,
      distance: i * spacing,
    }));
  }

  it('tuyến 10km lấy mẫu mỗi 50m cần khoảng 200 điểm', () => {
    // 2000 điểm cách nhau 5m = 10km.
    const indices = selectSamplePoints(route(2000, 5), 50);
    expect(indices.length).toBeGreaterThan(195);
    expect(indices.length).toBeLessThan(210);
  });

  it('luôn gồm điểm đầu và điểm cuối', () => {
    const r = route(100, 5);
    const indices = selectSamplePoints(r, 50);
    expect(indices[0]).toBe(0);
    expect(indices[indices.length - 1]).toBe(99);
  });

  it('tuyến rỗng cho mảng rỗng', () => {
    expect(selectSamplePoints([], 50)).toEqual([]);
  });

  it('chỉ số tăng dần, không lặp', () => {
    const indices = selectSamplePoints(route(500, 5), 50);
    for (let i = 1; i < indices.length; i += 1) {
      expect(indices[i]!).toBeGreaterThan(indices[i - 1]!);
    }
  });
});

describe('interpolateElevations', () => {
  function route(n: number, spacing: number): RoutePoint[] {
    return Array.from({ length: n }, (_, i) => ({
      lat: 10.77,
      lon: 106.7,
      distance: i * spacing,
    }));
  }

  it('nội suy tuyến tính cho giá trị đúng ở điểm giữa', () => {
    const r = route(11, 10); // 0..100m
    const out = interpolateElevations(r, [0, 10], [0, 100]);
    expect(out[5]).toBeCloseTo(50, 6);
    expect(out[0]).toBe(0);
    expect(out[10]).toBe(100);
  });

  it('bỏ qua mẫu NaN, nội suy từ các mẫu còn lại', () => {
    const r = route(11, 10);
    const out = interpolateElevations(r, [0, 5, 10], [0, Number.NaN, 100]);
    for (const v of out) expect(Number.isFinite(v)).toBe(true);
    expect(out[5]).toBeCloseTo(50, 6);
  });

  it('mọi mẫu NaN cho chuỗi 0, không sinh NaN', () => {
    const r = route(5, 10);
    const out = interpolateElevations(r, [0, 4], [Number.NaN, Number.NaN]);
    for (const v of out) expect(Number.isFinite(v)).toBe(true);
  });

  it('giữ nguyên độ cao ở hai đầu ngoài khoảng mẫu', () => {
    const r = route(11, 10);
    const out = interpolateElevations(r, [2, 8], [20, 80]);
    expect(out[0]).toBe(20);
    expect(out[10]).toBe(80);
  });
});
