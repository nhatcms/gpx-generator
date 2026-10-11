import { describe, it, expect } from 'vitest';
import locationsData from '../src/data/locations.json';
import {
  LOCATIONS,
  locationsInRegion,
  locationToPark,
  modesOf,
  provinceKey,
  type Location,
} from '../src/services/places/locations';
import { REGIONS, suggestedParks } from '../src/services/places';
import { PARK_AREA_ID } from '../src/services/places/overpass';

const region = (name: string) => REGIONS.find((r) => r.name === name)!;

describe('danh sách địa điểm soạn tay', () => {
  it('mọi tỉnh trong file khớp một trong 34 tỉnh/thành', () => {
    const keys = new Set(REGIONS.map((r) => provinceKey(r.name)));
    for (const l of locationsData.locations) expect(keys.has(provinceKey(l.province)), l.province).toBe(true);
  });

  it('tên tỉnh khớp dù viết tắt hay đủ tiền tố', () => {
    expect(provinceKey('Thành phố Hà Nội')).toBe(provinceKey('Hà Nội'));
    expect(provinceKey('Thành phố Hồ Chí Minh')).toBe(provinceKey('TP. Hồ Chí Minh'));
    expect(provinceKey('Tỉnh Đắk Lắk')).toBe(provinceKey('Đắk Lắk'));
  });

  it('bỏ địa điểm chỉ có môn ứng dụng không mô phỏng (golf, trượt băng…)', () => {
    expect(LOCATIONS.some((l) => l.name === 'Sân golf Long Biên')).toBe(false);
    expect(LOCATIONS.every((l) => modesOf(l).length > 0)).toBe(true);
  });

  it('Ride → đạp xe và đạp xe đường trường; môn lạ bị bỏ qua', () => {
    expect(modesOf({ activities: ['Ride', 'Swim', 'Run'] })).toEqual(['bike', 'bike_road', 'run']);
  });

  it('địa điểm hợp môn đang chọn xếp trước, giữ thứ tự trong file', () => {
    const hanoi = region('Thành phố Hà Nội');
    const all = locationsInRegion(hanoi);
    expect(all[0]!.name).toBe('Hồ Hoàn Kiếm');
    const hike = locationsInRegion(hanoi, 'hike');
    expect(hike.length).toBe(all.length);
    const firstMiss = hike.findIndex((l) => !modesOf(l).includes('hike'));
    expect(hike.slice(firstMiss).every((l) => !modesOf(l).includes('hike'))).toBe(true);
    expect(hike[0]!.name).toBe('Vườn quốc gia Ba Vì');
  });

  it('nối OSM thì dựng vòng theo ranh giới; không thì là điểm', () => {
    const hanoi = suggestedParks(region('Thành phố Hà Nội').id);
    const thongNhat = hanoi.find((p) => p.name === 'Công viên Thống Nhất')!;
    expect(thongNhat.id).toBe('w37933849');
    expect(thongNhat.kind).toBe('park');
    expect(thongNhat.bounds).toBeDefined();
    const hoGuom = hanoi.find((p) => p.name === 'Hồ Hoàn Kiếm')!;
    expect(hoGuom.kind).toBe('lake');
    expect(hoGuom.suggested?.distanceKm).toBe(1.7);
    const baVi = hanoi.find((p) => p.name === 'Vườn quốc gia Ba Vì')!;
    expect(baVi.bounds).toBeUndefined();
    expect(baVi.center).toEqual({ lat: 21.07, lon: 105.37 });
  });

  it('vùng OSM trong file đúng dạng và khung bao chứa tâm', () => {
    const linked = (locationsData.locations as Location[]).filter((l) => l.osm);
    expect(linked.length).toBeGreaterThan(0);
    for (const { osm } of linked) {
      expect(PARK_AREA_ID.test(osm!.id)).toBe(true);
      const { bounds: b, center: c } = osm!;
      expect(c.lat).toBeGreaterThan(b.south);
      expect(c.lat).toBeLessThan(b.north);
      expect(c.lon).toBeGreaterThan(b.west);
      expect(c.lon).toBeLessThan(b.east);
    }
  });

  it('khu vực không có trong file thì không có gợi ý', () => {
    expect(suggestedParks(region('Tỉnh Hà Tĩnh').id)).toEqual([]);
    expect(suggestedParks(7)).toEqual([]);
    expect(locationToPark(LOCATIONS[0]!).suggested?.modes.length).toBeGreaterThan(0);
  });
});
