import { describe, it, expect } from 'vitest';
import {
  haversine,
  bearing,
  destination,
  cumulativeDistance,
  metersPerDegLon,
  pointToSegmentDistance,
  distanceToPolyline,
} from '../src/core/geo';

describe('haversine', () => {
  it('khớp khoảng cách tra cứu được giữa hai thành phố', () => {
    // TP.HCM → Hà Nội, khoảng 1138 km theo đường chim bay.
    const hcm = { lat: 10.8231, lon: 106.6297 };
    const hanoi = { lat: 21.0278, lon: 105.8342 };
    const d = haversine(hcm, hanoi);
    expect(Math.abs(d - 1_138_000) / 1_138_000).toBeLessThan(0.005);
  });

  it('bằng 0 với cùng một điểm', () => {
    const p = { lat: 10.7769, lon: 106.7009 };
    expect(haversine(p, p)).toBe(0);
  });

  it('đối xứng', () => {
    const a = { lat: 10.77, lon: 106.7 };
    const b = { lat: 10.78, lon: 106.71 };
    expect(haversine(a, b)).toBeCloseTo(haversine(b, a), 9);
  });
});

describe('destination', () => {
  it('đi rồi đo lại cho đúng quãng đường', () => {
    const from = { lat: 10.7769, lon: 106.7009 };
    for (const meters of [1, 10, 100, 1000]) {
      for (const brg of [0, Math.PI / 4, Math.PI / 2, Math.PI, 1.9 * Math.PI]) {
        const to = destination(from, brg, meters);
        expect(Math.abs(haversine(from, to) - meters)).toBeLessThan(0.1);
      }
    }
  });

  it('phương vị 0 (bắc) tăng vĩ độ, giữ kinh độ', () => {
    const from = { lat: 10.7769, lon: 106.7009 };
    const to = destination(from, 0, 100);
    expect(to.lat).toBeGreaterThan(from.lat);
    expect(to.lon).toBeCloseTo(from.lon, 9);
  });

  it('phương vị π/2 (đông) ở 10°N hiệu chỉnh cos(lat) đúng', () => {
    const from = { lat: 10, lon: 106 };
    const to = destination(from, Math.PI / 2, 1000);
    expect(to.lat).toBeCloseTo(from.lat, 4);
    expect(to.lon).toBeGreaterThan(from.lon);

    // Ở 10°N, 1000m theo trục đông tương ứng nhiều độ kinh hơn so với ở xích đạo.
    const dLon = to.lon - from.lon;
    expect(dLon).toBeCloseTo(1000 / metersPerDegLon(10), 5);
  });

  it('giữ kinh độ trong miền [-180, 180] khi qua kinh tuyến 180', () => {
    const from = { lat: 0, lon: 179.999 };
    const to = destination(from, Math.PI / 2, 1000);
    expect(to.lon).toBeGreaterThanOrEqual(-180);
    expect(to.lon).toBeLessThanOrEqual(180);
  });
});

describe('bearing', () => {
  it('đi về phía bắc cho phương vị gần 0', () => {
    const a = { lat: 10, lon: 106 };
    const b = { lat: 10.01, lon: 106 };
    expect(bearing(a, b)).toBeCloseTo(0, 5);
  });

  it('đi về phía đông cho phương vị gần π/2', () => {
    const a = { lat: 10, lon: 106 };
    const b = { lat: 10, lon: 106.01 };
    expect(bearing(a, b)).toBeCloseTo(Math.PI / 2, 4);
  });
});

describe('cumulativeDistance', () => {
  it('phần tử đầu bằng 0 và chuỗi tăng dần', () => {
    const pts = [
      { lat: 10.77, lon: 106.7 },
      { lat: 10.771, lon: 106.7 },
      { lat: 10.772, lon: 106.7 },
    ];
    const cum = cumulativeDistance(pts);
    expect(cum[0]).toBe(0);
    expect(cum[1]!).toBeGreaterThan(0);
    expect(cum[2]!).toBeGreaterThan(cum[1]!);
  });
});

describe('pointToSegmentDistance', () => {
  it('điểm nằm trên đoạn cho khoảng cách 0', () => {
    const a = { lat: 10, lon: 106 };
    const b = { lat: 10.01, lon: 106 };
    const mid = { lat: 10.005, lon: 106 };
    expect(pointToSegmentDistance(mid, a, b)).toBeLessThan(0.01);
  });

  it('chiếu ngoài đoạn thì kẹp về đầu mút', () => {
    const a = { lat: 10, lon: 106 };
    const b = { lat: 10.001, lon: 106 };
    const beyond = { lat: 10.002, lon: 106 };
    expect(pointToSegmentDistance(beyond, a, b)).toBeCloseTo(haversine(beyond, b), 1);
  });

  it('đoạn suy biến (hai điểm trùng) không chia cho 0', () => {
    const a = { lat: 10, lon: 106 };
    const p = { lat: 10.001, lon: 106 };
    expect(pointToSegmentDistance(p, a, a)).toBeCloseTo(haversine(p, a), 1);
  });
});

describe('distanceToPolyline', () => {
  it('lấy khoảng cách nhỏ nhất trong các đoạn', () => {
    const line = [
      { lat: 10, lon: 106 },
      { lat: 10, lon: 106.01 },
      { lat: 10.01, lon: 106.01 },
    ];
    const near = { lat: 10.0001, lon: 106.005 };
    expect(distanceToPolyline(near, line)).toBeLessThan(15);
  });
});
