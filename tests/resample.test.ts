import { describe, it, expect } from 'vitest';
import { resampleToIntegerSeconds, keepIndicesFor } from '../src/core/models/resample';
import { destination, haversine, totalDistance } from '../src/core/geo';
import type { RoutePoint } from '../src/core/types';

const START = new Date(Date.UTC(2026, 9, 11, 6, 30, 0));

/** Tuyến thẳng theo hướng bắc, các điểm cách nhau `spacing` mét. */
function straightRoute(n: number, spacing: number, elevation = 10): RoutePoint[] {
  const out: RoutePoint[] = [];
  let cur = { lat: 10.77, lon: 106.7 };
  for (let i = 0; i < n; i += 1) {
    out.push({ lat: cur.lat, lon: cur.lon, distance: i * spacing, elevation });
    cur = destination(cur, 0, spacing);
  }
  return out;
}

const constantSpeed = (v: number) => (): number => v;

describe('resampleToIntegerSeconds — lưới giây chẵn', () => {
  it('mọi timestamp có getUTCMilliseconds() === 0', () => {
    const route = straightRoute(100, 7.3);
    const { points } = resampleToIntegerSeconds(route, constantSpeed(3.137), START);
    expect(points.length).toBeGreaterThan(10);
    for (const p of points) {
      expect(p.time.getUTCMilliseconds()).toBe(0);
    }
  });

  it('chuỗi thời gian cách nhau đúng 1 giây, không sót không lặp', () => {
    const route = straightRoute(100, 5);
    const { points } = resampleToIntegerSeconds(route, constantSpeed(2.7), START);
    for (let i = 1; i < points.length; i += 1) {
      const dt = (points[i]!.time.getTime() - points[i - 1]!.time.getTime()) / 1000;
      expect(dt).toBe(1);
    }
  });

  it('startTime có mili giây bị cắt về giây tròn, lưới vẫn đều', () => {
    const route = straightRoute(50, 5);
    const messy = new Date(START.getTime() + 374);
    const { points } = resampleToIntegerSeconds(route, constantSpeed(3), messy);
    expect(points[0]!.time.getTime()).toBe(START.getTime());
    for (const p of points) expect(p.time.getUTCMilliseconds()).toBe(0);
  });
});

describe('resampleToIntegerSeconds — hình học', () => {
  it('tốc độ không đổi trên tuyến thẳng cho các điểm cách đều', () => {
    const route = straightRoute(200, 10);
    const { points } = resampleToIntegerSeconds(route, constantSpeed(3), START);

    for (let i = 2; i < points.length - 1; i += 1) {
      const step = haversine(points[i - 1]!, points[i]!);
      expect(Math.abs(step - 3)).toBeLessThan(0.01);
    }
  });

  it('tốc độ gấp đôi cho số điểm bằng nửa trên cùng quãng đường', () => {
    const route = straightRoute(200, 10);
    const slow = resampleToIntegerSeconds(route, constantSpeed(3), START).points;
    const fast = resampleToIntegerSeconds(route, constantSpeed(6), START).points;
    expect(Math.abs(fast.length - slow.length / 2)).toBeLessThanOrEqual(2);
  });

  it('đoạn route ngắn hơn quãng đường mỗi giây không sinh điểm — dùng while không if', () => {
    // Các đoạn 0,5m ở tốc độ 3 m/s: 6 đoạn mới đủ một giây.
    const route = straightRoute(200, 0.5);
    const { points } = resampleToIntegerSeconds(route, constantSpeed(3), START);

    const expected = Math.floor((199 * 0.5) / 3) + 1;
    expect(Math.abs(points.length - expected)).toBeLessThanOrEqual(1);
    for (let i = 1; i < points.length; i += 1) {
      const dt = (points[i]!.time.getTime() - points[i - 1]!.time.getTime()) / 1000;
      expect(dt).toBe(1);
    }
  });

  it('một đoạn route dài sinh nhiều điểm, nội suy đúng tỉ lệ', () => {
    // Hai điểm cách nhau 300m, chạy 3 m/s: phải sinh ~100 điểm giữa chừng.
    const route = straightRoute(2, 300);
    const { points } = resampleToIntegerSeconds(route, constantSpeed(3), START);
    expect(points.length).toBeGreaterThan(95);

    for (let i = 1; i < points.length; i += 1) {
      const step = haversine(points[i - 1]!, points[i]!);
      expect(Math.abs(step - 3)).toBeLessThan(0.01);
    }
  });

  it('nội suy độ cao theo cùng tỉ lệ quãng đường', () => {
    const route: RoutePoint[] = [
      { lat: 10.77, lon: 106.7, distance: 0, elevation: 0 },
      { lat: destination({ lat: 10.77, lon: 106.7 }, 0, 100).lat, lon: 106.7, distance: 100, elevation: 100 },
    ];
    const { points } = resampleToIntegerSeconds(route, constantSpeed(10), START);
    // Ở giây thứ 5 đã đi 50m, độ cao phải khoảng 50m.
    const atFive = points[5];
    expect(atFive).toBeDefined();
    expect(Math.abs(atFive!.elevation - 50)).toBeLessThan(2);
  });

  it('tổng quãng đường khớp route gốc, hụt dưới một bước chân', () => {
    const route = straightRoute(100, 10);
    const { points } = resampleToIntegerSeconds(route, constantSpeed(3), START);
    const routeLength = route[route.length - 1]!.distance;
    const resampled = totalDistance(points);
    // Hụt chưa tới một bước chân; dung sai âm nhỏ là nhiễu dấu phẩy động.
    expect(routeLength - resampled).toBeLessThan(3);
    expect(routeLength - resampled).toBeGreaterThan(-0.001);
  });
});

describe('resampleToIntegerSeconds — khoảng dừng', () => {
  it('dừng 30 giây cho 30 điểm trùng toạ độ, chỉ số biên trỏ đúng', () => {
    const route = straightRoute(100, 10);
    const stops = [{ distance: 300, duration: 30, reason: 'intersection' as const }];
    const { points, stopIntervals } = resampleToIntegerSeconds(
      route,
      constantSpeed(3),
      START,
      stops,
    );

    expect(stopIntervals).toHaveLength(1);
    const { startIndex, endIndex } = stopIntervals[0]!;

    // Khoảng dừng 30 giây cho đúng 30 bước thời gian giữa hai điểm biên.
    const span = endIndex - startIndex;
    expect(span).toBe(30);

    // Mọi điểm trong khoảng dừng trùng toạ độ.
    const first = points[startIndex]!;
    for (let i = startIndex; i <= endIndex; i += 1) {
      expect(haversine(first, points[i]!)).toBeLessThan(0.01);
    }

    // Thời gian vẫn chạy đều trong lúc dừng.
    const dt = (points[endIndex]!.time.getTime() - points[startIndex]!.time.getTime()) / 1000;
    expect(dt).toBe(span);
  });

  it('nhiều khoảng dừng đều được ghi nhận', () => {
    const route = straightRoute(200, 10);
    const stops = [
      { distance: 300, duration: 20, reason: 'intersection' as const },
      { distance: 900, duration: 45, reason: 'discretionary' as const },
    ];
    const { stopIntervals } = resampleToIntegerSeconds(route, constantSpeed(3), START, stops);
    expect(stopIntervals).toHaveLength(2);
    expect(stopIntervals[1]!.startIndex).toBeGreaterThan(stopIntervals[0]!.endIndex);
  });

  it('movingTime không tính thời gian dừng, elapsedTime có tính', () => {
    const route = straightRoute(100, 10);
    const stops = [{ distance: 300, duration: 60, reason: 'intersection' as const }];
    const result = resampleToIntegerSeconds(route, constantSpeed(3), START, stops);

    const withoutStops = resampleToIntegerSeconds(route, constantSpeed(3), START);
    expect(Math.abs(result.movingTime - withoutStops.movingTime)).toBeLessThan(1);
    expect(result.elapsedTime).toBeGreaterThan(withoutStops.elapsedTime + 55);
  });
});

describe('resampleToIntegerSeconds — điều kiện biên', () => {
  it('route rỗng không gây lỗi', () => {
    const { points } = resampleToIntegerSeconds([], constantSpeed(3), START);
    expect(points).toEqual([]);
  });

  it('route một điểm cho đúng một trackpoint', () => {
    const route = straightRoute(1, 10);
    const { points } = resampleToIntegerSeconds(route, constantSpeed(3), START);
    expect(points).toHaveLength(1);
  });

  it('tốc độ biến thiên vẫn cho lưới giây chẵn', () => {
    const route = straightRoute(300, 5);
    const varying = (d: number): number => 2.5 + 1.5 * Math.sin(d / 100);
    const { points } = resampleToIntegerSeconds(route, varying, START);
    for (const p of points) expect(p.time.getUTCMilliseconds()).toBe(0);
    for (let i = 1; i < points.length; i += 1) {
      const dt = (points[i]!.time.getTime() - points[i - 1]!.time.getTime()) / 1000;
      expect(dt).toBe(1);
    }
  });
});

describe('keepIndicesFor', () => {
  it('gồm điểm đầu, điểm cuối và toàn bộ điểm trong mỗi khoảng dừng', () => {
    // Giữ hai điểm biên thôi là không đủ: RDP bỏ sạch phần giữa, và hai biên
    // cách nhau đúng thời lượng dừng nên tốc độ tức thời giữa chúng vẫn trên
    // ngưỡng đứng yên — Strava sẽ không trừ được thời gian dừng.
    const keep = keepIndicesFor(100, [
      { startIndex: 30, endIndex: 34 },
      { startIndex: 80, endIndex: 82 },
    ]);
    expect([...keep].sort((a, b) => a - b)).toEqual([
      0, 30, 31, 32, 33, 34, 80, 81, 82, 99,
    ]);
  });

  it('bỏ qua chỉ số ngoài miền', () => {
    const keep = keepIndicesFor(10, [{ startIndex: 8, endIndex: 20 }]);
    for (const index of keep) {
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(10);
    }
  });

  it('chuỗi rỗng cho tập rỗng', () => {
    expect(keepIndicesFor(0, []).size).toBe(0);
  });
});
