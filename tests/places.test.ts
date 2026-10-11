import { describe, it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseParks,
  parseParkOutline,
  parseRegions,
  parksQuery,
  queryOverpass,
  OverpassError,
} from '../src/services/places/overpass';
import { loadParks } from '../src/services/places/middleware';
import { REGIONS } from '../src/services/places';

const way = (id: number, name: string, south: number, west: number, north: number, east: number) => ({
  type: 'way',
  id,
  bounds: { minlat: south, minlon: west, maxlat: north, maxlon: east },
  tags: { leisure: 'park', name },
});
const node = (id: number, name: string, lat: number, lon: number) => ({
  type: 'node',
  id,
  lat,
  lon,
  tags: { leisure: 'park', name },
});

describe('parseParks', () => {
  it('xếp công viên lớn trước, điểm đơn lẻ sau', () => {
    const parks = parseParks({
      elements: [
        node(1, 'Công viên nhỏ', 10.77, 106.7),
        way(2, 'Công viên vừa', 10.78, 106.7, 10.781, 106.702),
        way(3, 'Thảo Cầm Viên', 10.785, 106.703, 10.79, 106.71),
      ],
    });
    expect(parks.map((p) => p.name)).toEqual(['Thảo Cầm Viên', 'Công viên vừa', 'Công viên nhỏ']);
    expect(parks[0]!.areaHa).toBeGreaterThan(20);
    expect(parks[0]!.bounds).toEqual({ south: 10.785, west: 106.703, north: 10.79, east: 106.71 });
    expect(parks[2]!.bounds).toBeUndefined();
    expect(parks[2]!.id).toBe('n1');
  });

  it('gộp cùng tên ở gần nhau (vừa có điểm vừa có vùng), giữ bản có vùng', () => {
    const parks = parseParks({
      elements: [
        node(1, 'Công viên Tao Đàn', 10.7745, 106.6925),
        way(2, 'Công viên Tao Đàn', 10.772, 106.69, 10.777, 106.695),
        // Cùng tên nhưng ở tỉnh khác — giữ.
        node(3, 'Công viên Tao Đàn', 16.05, 108.2),
      ],
    });
    expect(parks).toHaveLength(2);
    expect(parks[0]!.id).toBe('w2');
  });

  it('bỏ phần tử không tên, không toạ độ, dữ liệu hỏng', () => {
    expect(parseParks({ elements: [{ type: 'way', id: 1, tags: { leisure: 'park' } }, { type: 'node', id: 2, tags: { name: 'X' } }] })).toEqual([]);
    expect(parseParks(null)).toEqual([]);
    expect(parseParks({ elements: 'x' })).toEqual([]);
  });

  it('ưu tiên tên tiếng Việt', () => {
    const [park] = parseParks({ elements: [{ ...node(1, 'Sculpture Park', 16, 108), tags: { leisure: 'park', name: 'Sculpture Park', 'name:vi': 'Vườn Tượng' } }] });
    expect(park!.name).toBe('Vườn Tượng');
  });
});

describe('khu vực', () => {
  it('danh sách đóng gói sẵn có 34 tỉnh/thành, id là relation OSM, tên đầy đủ', () => {
    expect(REGIONS).toHaveLength(34);
    for (const r of REGIONS) {
      expect(Number.isSafeInteger(r.id)).toBe(true);
      expect(r.name).toMatch(/^(Tỉnh|Thành phố) /);
    }
    expect(REGIONS.some((r) => r.name === 'Thành phố Hồ Chí Minh')).toBe(true);
  });

  it('sắp xếp theo tên bỏ tiền tố, theo thứ tự chữ cái tiếng Việt', () => {
    const regions = parseRegions({
      elements: [
        { type: 'relation', id: 3, tags: { name: 'Tỉnh Đồng Tháp' } },
        { type: 'relation', id: 1, tags: { name: 'Thành phố Hà Nội' } },
        { type: 'relation', id: 2, tags: { name: 'Tỉnh Cà Mau' } },
      ],
    });
    expect(regions.map((r) => r.id)).toEqual([2, 3, 1]);
  });

  it('truy vấn công viên chỉ nhận id số nguyên dương', () => {
    expect(parksQuery(1973756)).toContain('rel(1973756)');
    expect(() => parksQuery(-1)).toThrow(OverpassError);
    expect(() => parksQuery(1.5)).toThrow(OverpassError);
  });
});

/** fetch giả trả lần lượt các phản hồi cho trước, ghi lại endpoint đã gọi. */
function fakeFetch(responses: Array<{ status: number; body: string }>) {
  const calls: string[] = [];
  const impl = async (url: string): Promise<Response> => {
    calls.push(url);
    const next = responses.shift() ?? { status: 504, body: 'busy' };
    return new Response(next.body, { status: next.status });
  };
  return { impl, calls };
}

describe('queryOverpass', () => {
  it('máy chủ trả 504 hay trang lỗi HTML với mã 200 thì thử máy chủ kế tiếp', async () => {
    const { impl, calls } = fakeFetch([
      { status: 504, body: '<html>Gateway Timeout</html>' },
      { status: 200, body: '<?xml version="1.0"?><html>server too busy</html>' },
      { status: 200, body: JSON.stringify({ elements: [] }) },
    ]);
    const result = await queryOverpass('q', {
      fetchImpl: impl,
      endpoints: ['https://a', 'https://b'],
      backoffMs: 1,
    });
    expect(result).toEqual({ elements: [] });
    expect(calls).toEqual(['https://a', 'https://b', 'https://a']);
  });

  it('hết lượt thử thì báo lỗi rõ ràng', async () => {
    const { impl } = fakeFetch([]);
    await expect(
      queryOverpass('q', { fetchImpl: impl, endpoints: ['https://a'], rounds: 2, backoffMs: 1 }),
    ).rejects.toThrow(/Không lấy được dữ liệu bản đồ OSM/);
  });

  it('báo lỗi của từng máy chủ, không chỉ máy chủ cuối', async () => {
    const { impl } = fakeFetch([
      { status: 429, body: 'rate limited' },
      { status: 500, body: 'Internal Server Error' },
    ]);
    await expect(
      queryOverpass('q', { fetchImpl: impl, endpoints: ['https://a', 'https://b'], rounds: 1, backoffMs: 1 }),
    ).rejects.toThrow('a: trả mã 429; b: trả mã 500');
  });

  it('huỷ thì dừng ngay, không thử tiếp', async () => {
    const controller = new AbortController();
    controller.abort();
    const { impl, calls } = fakeFetch([]);
    await expect(queryOverpass('q', { fetchImpl: impl, signal: controller.signal })).rejects.toBeDefined();
    expect(calls).toHaveLength(0);
  });
});

describe('loadParks — cache trên đĩa', () => {
  it('lần sau lấy từ cache, hết hạn thì tải lại; request đồng thời dùng chung một lời gọi', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gpx-places-'));
    try {
      const body = JSON.stringify({ elements: [way(9, 'Công viên Gia Định', 10.81, 106.67, 10.815, 106.675)] });
      const { impl, calls } = fakeFetch([
        { status: 200, body },
        { status: 200, body },
      ]);
      const options = { fetchImpl: impl, endpoints: ['https://a'], backoffMs: 1, cacheDir: dir };

      const [a, b] = await Promise.all([loadParks(42, options), loadParks(42, options)]);
      expect(a).toEqual(b);
      expect(a[0]!.name).toBe('Công viên Gia Định');
      expect(calls).toHaveLength(1);

      await loadParks(42, options);
      expect(calls).toHaveLength(1);

      await loadParks(42, { ...options, now: Date.now() + 31 * 24 * 3600 * 1000 });
      expect(calls).toHaveLength(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('tìm kiếm trong dropdown', () => {
  it('không phân biệt dấu, hoa thường; khớp mọi từ theo thứ tự tuỳ ý', async () => {
    const { filterOptions, foldVietnamese } = await import('../src/components/SearchSelect');
    expect(foldVietnamese('Thành phố Hà Nội')).toBe('thanh pho ha noi');
    expect(foldVietnamese('Đà Nẵng')).toBe('da nang');
    const options = REGIONS.map((r) => ({ value: String(r.id), label: r.name }));
    expect(filterOptions(options, 'ha noi').map((o) => o.label)).toEqual(['Thành phố Hà Nội']);
    expect(filterOptions(options, 'HỒ CHÍ').map((o) => o.label)).toEqual(['Thành phố Hồ Chí Minh']);
    expect(filterOptions(options, 'nang da').map((o) => o.label)).toEqual(['Thành phố Đà Nẵng']);
    expect(filterOptions(options, '   ')).toHaveLength(REGIONS.length);
    expect(filterOptions(options, 'zzz')).toEqual([]);
  });
});

describe('parseParks — mảnh và tên trùng', () => {
  it('cùng tên, khung bao sát nhau: gộp thành một mục với khung bao hợp', () => {
    // Hai mảnh của Công viên Yên Sở trên OSM.
    const parks = parseParks({
      elements: [
        way(1, 'Công viên Yên Sở', 20.9648, 105.8498, 20.9755, 105.8659),
        way(2, 'Công viên Yên Sở', 20.955, 105.8497, 20.9654, 105.8616),
      ],
    });
    expect(parks).toHaveLength(1);
    expect(parks[0]!.bounds).toEqual({ south: 20.955, west: 105.8497, north: 20.9755, east: 105.8659 });
  });

  it('tên chung chung ở xa nhau: giữ riêng, kèm phường để phân biệt', () => {
    const parks = parseParks({
      elements: [
        { ...way(1, 'Vườn hoa', 20.9709, 105.7807, 20.9725, 105.7822), tags: { leisure: 'park', name: 'Vườn hoa', 'addr:subdistrict': 'Phường Mộ Lao' } },
        way(2, 'Vườn hoa', 20.9846, 105.7383, 20.986, 105.7392),
      ],
    });
    expect(parks).toHaveLength(2);
    expect(parks[0]!.locality).toBe('Phường Mộ Lao');
    expect(parks[1]!.locality).toBeUndefined();
  });
});

describe('địa điểm chạy bộ, đạp xe — không chỉ công viên', () => {
  const tagged = (id: number, tags: Record<string, string>, size = 0.004) => ({
    type: 'way',
    id,
    bounds: { minlat: 21 + id / 100, minlon: 105.8, maxlat: 21 + id / 100 + size, maxlon: 105.8 + size },
    tags,
  });

  it('phân loại theo thẻ OSM: công viên, vườn hoa, hồ, sân vận động, khu bảo tồn', () => {
    const places = parseParks({
      elements: [
        tagged(1, { leisure: 'park', name: 'Công viên A' }),
        tagged(2, { leisure: 'garden', name: 'Vườn hoa B' }),
        tagged(3, { natural: 'water', name: 'Hồ C' }),
        tagged(4, { leisure: 'stadium', name: 'Sân vận động D' }),
        tagged(5, { leisure: 'nature_reserve', name: 'Khu bảo tồn E' }),
        tagged(6, { amenity: 'school', name: 'Trường F' }),
      ],
    });
    expect(Object.fromEntries(places.map((p) => [p.name, p.kind]))).toEqual({
      'Công viên A': 'park',
      'Vườn hoa B': 'garden',
      'Hồ C': 'lake',
      'Sân vận động D': 'stadium',
      'Khu bảo tồn E': 'nature',
    });
  });

  it('bỏ mặt nước thật ra là sông, kênh (kể cả tên dạng tổ hợp) và hồ chứa quá lớn', () => {
    const places = parseParks({
      elements: [
        tagged(1, { natural: 'water', name: 'Sông Cầu Bây' }),
        tagged(2, { natural: 'water', name: 'sông' }),
        tagged(3, { natural: 'water', name: 'Kênh La Khê'.normalize('NFD') }),
        tagged(4, { natural: 'water', name: 'Hồ Đồng Mô' }, 0.5),
        tagged(5, { natural: 'water', name: 'Hồ Tây' }, 0.03),
      ],
    });
    expect(places.map((p) => p.name)).toEqual(['Hồ Tây']);
  });

  it('cùng tên nhưng khác loại (hồ trong công viên cùng tên) không bị gộp', () => {
    const places = parseParks({
      elements: [
        tagged(1, { leisure: 'park', name: 'Thống Nhất' }),
        { ...tagged(1, { natural: 'water', name: 'Thống Nhất' }), id: 99 },
      ],
    });
    expect(places.map((p) => p.kind).sort()).toEqual(['lake', 'park']);
  });

  it('tìm được bằng tên thường gọi: "ho guom" ra Hồ Hoàn Kiếm', async () => {
    const { filterOptions } = await import('../src/components/SearchSelect');
    const [lake] = parseParks({ elements: [tagged(1, { natural: 'water', name: 'Hồ Hoàn Kiếm', alt_name: 'Hồ Gươm;Hồ Lục Thủy' })] });
    expect(lake!.aliases).toEqual(['Hồ Gươm', 'Hồ Lục Thủy']);
    const options = [{ value: lake!.id, label: lake!.name, keywords: lake!.aliases!.join(' ') }];
    expect(filterOptions(options, 'ho guom')).toHaveLength(1);
    expect(filterOptions(options, 'luc thuy')).toHaveLength(1);
  });

  it('ranh giới của chính một hồ được nhận theo id, không bị coi là mặt nước bên trong', () => {
    const ring = [{ lat: 21, lon: 105.8 }, { lat: 21, lon: 105.81 }, { lat: 21.01, lon: 105.81 }, { lat: 21, lon: 105.8 }];
    const json = {
      elements: [
        { type: 'way', id: 9635863, tags: { natural: 'water', name: 'Hồ Tây' }, geometry: ring },
        { type: 'way', id: 5, tags: { natural: 'water' }, geometry: ring },
      ],
    };
    const outline = parseParkOutline(json, 'w9635863');
    expect(outline!.ring).toHaveLength(4);
    expect(outline!.water).toHaveLength(1);
    // Không biết id thì hồ bị coi là mặt nước — đúng lỗi "OSM không có ranh giới".
    expect(parseParkOutline(json)).toBeNull();
  });
});

describe('queryOverpass: lỗi cú pháp', () => {
  it('truy vấn sai cú pháp (400) báo ngay, không thử lại', async () => {
    const { impl, calls } = fakeFetch([{ status: 400, body: '<p><strong>Error</strong>: line 1: parse error</p>' }]);
    await expect(queryOverpass('q', { fetchImpl: impl, endpoints: ['https://a', 'https://b'], backoffMs: 1 }))
      .rejects.toThrow(/từ chối truy vấn: Error: line 1: parse error/);
    expect(calls).toHaveLength(1);
  });
});
