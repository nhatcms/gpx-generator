import { describe, it, expect } from 'vitest';
import { simplifyTrack } from '../src/core/simplify';
import { totalDistance, destination } from '../src/core/geo';
import type { TrackPoint } from '../src/core/types';

const BASE = Date.UTC(2026, 9, 11, 6, 30, 0);

function pt(lat: number, lon: number, i: number): TrackPoint {
  return { lat, lon, elevation: 10, time: new Date(BASE + i * 1000) };
}

/** Chuỗi thẳng theo hướng bắc, cách đều `spacing` mét. */
function straightLine(n: number, startLat: number, spacing = 10): TrackPoint[] {
  const out: TrackPoint[] = [];
  let cur = { lat: startLat, lon: 106 };
  for (let i = 0; i < n; i += 1) {
    out.push(pt(cur.lat, cur.lon, i));
    cur = destination(cur, 0, spacing);
  }
  return out;
}

describe('simplifyTrack', () => {
  it('đường thẳng rút về còn hai điểm đầu–cuối', () => {
    const line = straightLine(50, 10);
    const result = simplifyTrack(line, 1, new Set());
    expect(result).toHaveLength(2);
    expect(result[0]).toBe(line[0]);
    expect(result[1]).toBe(line[49]);
  });

  it('hình chữ L giữ lại điểm góc', () => {
    const points: TrackPoint[] = [];
    let cur = { lat: 10, lon: 106 };
    for (let i = 0; i < 20; i += 1) {
      points.push(pt(cur.lat, cur.lon, i));
      cur = destination(cur, 0, 10);
    }
    const cornerIndex = points.length - 1;
    for (let i = 0; i < 20; i += 1) {
      cur = destination(cur, Math.PI / 2, 10);
      points.push(pt(cur.lat, cur.lon, 20 + i));
    }

    const result = simplifyTrack(points, 1, new Set());
    const corner = points[cornerIndex]!;
    expect(result).toContain(corner);
    expect(result.length).toBeLessThan(points.length);
  });

  it('không thêm điểm lạ và giữ nguyên thứ tự', () => {
    const line = straightLine(30, 10);
    const bent = line.map((p, i) =>
      i === 15 ? pt(p.lat, p.lon + 0.001, i) : p,
    );
    const result = simplifyTrack(bent, 1, new Set());

    const inputSet = new Set(bent);
    for (const p of result) expect(inputSet.has(p)).toBe(true);

    const indices = result.map((p) => bent.indexOf(p));
    for (let i = 1; i < indices.length; i += 1) {
      expect(indices[i]!).toBeGreaterThan(indices[i - 1]!);
    }
  });

  it('điểm sống sót giữ hệt toạ độ và timestamp gốc', () => {
    const line = straightLine(40, 10);
    const bent = line.map((p, i) => (i === 20 ? pt(p.lat, p.lon + 0.0005, i) : p));
    const result = simplifyTrack(bent, 1, new Set());

    for (const p of result) {
      const original = bent[bent.indexOf(p)]!;
      expect(p.lat).toBe(original.lat);
      expect(p.lon).toBe(original.lon);
      expect(p.time.getTime()).toBe(original.time.getTime());
      expect(p.time.getUTCMilliseconds()).toBe(0);
    }
  });

  it('ngưỡng 0 trả về chuỗi nguyên vẹn', () => {
    const line = straightLine(30, 10);
    expect(simplifyTrack(line, 0, new Set())).toHaveLength(30);
  });

  it('giữ mọi chỉ số trong keepIndices, kể cả giữa đoạn thẳng', () => {
    const line = straightLine(50, 10);
    const keep = new Set([10, 25, 40]);
    const result = simplifyTrack(line, 1, keep);
    for (const i of keep) {
      expect(result).toContain(line[i]!);
    }
  });

  it('giữ hai điểm biên của khoảng dừng 30 giây', () => {
    // 20 điểm di chuyển, 30 điểm đứng yên, 20 điểm di chuyển.
    const points: TrackPoint[] = [];
    let cur = { lat: 10, lon: 106 };
    let t = 0;
    for (let i = 0; i < 20; i += 1) {
      points.push(pt(cur.lat, cur.lon, t++));
      cur = destination(cur, 0, 10);
    }
    const stopStart = points.length;
    for (let i = 0; i < 30; i += 1) {
      points.push(pt(cur.lat, cur.lon, t++));
    }
    const stopEnd = points.length - 1;
    for (let i = 0; i < 20; i += 1) {
      cur = destination(cur, 0, 10);
      points.push(pt(cur.lat, cur.lon, t++));
    }

    // Không có keepIndices, RDP xoá sạch cụm đứng yên.
    const naive = simplifyTrack(points, 1, new Set());
    const naiveHasStop = naive.includes(points[stopStart]!) && naive.includes(points[stopEnd]!);
    expect(naiveHasStop).toBe(false);

    // Có keepIndices, hai điểm biên sống sót và khoảng dừng vẫn nhận ra được.
    const result = simplifyTrack(points, 1, new Set([stopStart, stopEnd]));
    expect(result).toContain(points[stopStart]!);
    expect(result).toContain(points[stopEnd]!);

    const a = result.indexOf(points[stopStart]!);
    const b = result.indexOf(points[stopEnd]!);
    const gap = (result[b]!.time.getTime() - result[a]!.time.getTime()) / 1000;
    expect(gap).toBe(29);
  });

  it('ngưỡng tính bằng mét đúng ở mọi vĩ độ', () => {
    // Cùng một hình dạng (dựng bằng destination nên hình học giống nhau tính
    // theo mét) đặt ở xích đạo và ở 60°N phải cho cùng số điểm sống sót.
    const build = (startLat: number): TrackPoint[] => {
      const out: TrackPoint[] = [];
      let cur = { lat: startLat, lon: 106 };
      for (let i = 0; i < 40; i += 1) {
        out.push(pt(cur.lat, cur.lon, i));
        // Zigzag nhẹ: tiến 10m về bắc, lệch luân phiên 1,5m đông/tây.
        cur = destination(cur, 0, 10);
        cur = destination(cur, i % 2 === 0 ? Math.PI / 2 : -Math.PI / 2, 1.5);
      }
      return out;
    };

    const atEquator = simplifyTrack(build(0), 1, new Set());
    const atSixty = simplifyTrack(build(60), 1, new Set());
    expect(atSixty.length).toBe(atEquator.length);
  });

  it('quãng đường giảm dưới 0,2% ở ngưỡng 1m', () => {
    // Tuyến mẫu có cả đoạn cong lẫn đoạn thẳng.
    const points: TrackPoint[] = [];
    let cur = { lat: 10.77, lon: 106.7 };
    let t = 0;
    for (let i = 0; i < 300; i += 1) {
      points.push(pt(cur.lat, cur.lon, t++));
      const curving = i > 100 && i < 200;
      const brg = curving ? ((i - 100) / 100) * Math.PI : 0;
      cur = destination(cur, brg, 3);
    }

    const before = totalDistance(points);
    const after = totalDistance(simplifyTrack(points, 1, new Set()));
    const shrink = (before - after) / before;

    expect(shrink).toBeGreaterThanOrEqual(0);
    expect(shrink).toBeLessThan(0.002);
  });

  it('chuỗi hai điểm trả về nguyên vẹn', () => {
    const line = straightLine(2, 10);
    expect(simplifyTrack(line, 1, new Set())).toHaveLength(2);
  });
});
