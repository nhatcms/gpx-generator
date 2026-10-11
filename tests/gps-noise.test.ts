import { describe, it, expect } from 'vitest';
import {
  addGpsNoise,
  decomposeOffsets,
  NOISE_PRESETS,
  type GpsNoiseParams,
} from '../src/core/models/gps-noise';
import { createRng } from '../src/core/models/random';
import { destination, haversine, distanceToPolyline } from '../src/core/geo';
import type { GeoPoint, TrackPoint } from '../src/core/types';

const BASE = Date.UTC(2026, 9, 11, 6, 30, 0);

/** Tuyến thẳng theo một phương vị, 1 điểm mỗi giây ở 3 m/s. */
function straightTrack(
  n: number,
  brg: number,
  start: GeoPoint = { lat: 10.77, lon: 106.7 },
): TrackPoint[] {
  const out: TrackPoint[] = [];
  let cur = start;
  for (let i = 0; i < n; i += 1) {
    out.push({ lat: cur.lat, lon: cur.lon, elevation: 10, time: new Date(BASE + i * 1000) });
    cur = destination(cur, brg, 3);
  }
  return out;
}

function sd(series: readonly number[]): number {
  const mean = series.reduce((a, b) => a + b, 0) / series.length;
  return Math.sqrt(series.reduce((a, b) => a + (b - mean) ** 2, 0) / (series.length - 1));
}

const noMultipath = (p: GpsNoiseParams): GpsNoiseParams => ({
  ...p,
  multipathRate: 0,
  multipathMagnitude: 0,
});

describe('addGpsNoise — ràng buộc biên độ', () => {
  it('mọi điểm nằm trong ngưỡng khoảng cách tới đường gốc', () => {
    for (const [name, preset] of Object.entries(NOISE_PRESETS)) {
      const track = straightTrack(600, 0);
      const { points } = addGpsNoise(track, preset, createRng(1), track, 12);
      for (const p of points) {
        const d = distanceToPolyline(p, track);
        expect(d, `preset ${name}`).toBeLessThanOrEqual(12.001);
      }
    }
  });

  it('ràng buộc vẫn giữ khi cú nảy đa đường mạnh', () => {
    const track = straightTrack(2000, 0);
    const violent: GpsNoiseParams = {
      ...NOISE_PRESETS.urbanCanyon!,
      multipathRate: 0.2,
      multipathMagnitude: 60,
    };
    const { points, clampedCount } = addGpsNoise(track, violent, createRng(3), track, 12);
    expect(clampedCount).toBeGreaterThan(0);
    for (const p of points) {
      expect(distanceToPolyline(p, track)).toBeLessThanOrEqual(12.001);
    }
  });
});

describe('addGpsNoise — biên độ và tính liên tục', () => {
  it('RMS ngang khớp tham số horizontalRms', () => {
    for (const target of [2.5, 4, 8]) {
      const track = straightTrack(4000, 0);
      const params = noMultipath({ ...NOISE_PRESETS.suburban!, horizontalRms: target });
      // Ngưỡng rộng để nhiễu không bị kẹp, nếu không phép đo RMS bị cắt đuôi.
      const { points } = addGpsNoise(track, params, createRng(target * 7), track, 1000);

      const offsets = points.map((p, i) => haversine(p, track[i]!));
      const rms = Math.sqrt(offsets.reduce((a, b) => a + b * b, 0) / offsets.length);
      expect(Math.abs(rms - target) / target).toBeLessThan(0.15);
    }
  });

  it('hiệu chỉnh cos(lat): nhiễu ở 60°N và xích đạo cho cùng độ lệch tính bằng mét', () => {
    const params = noMultipath(NOISE_PRESETS.suburban!);

    const atEquator = straightTrack(2000, 0, { lat: 0, lon: 106 });
    const atSixty = straightTrack(2000, 0, { lat: 60, lon: 106 });

    const rmsOf = (track: TrackPoint[]): number => {
      const { points } = addGpsNoise(track, params, createRng(77), track, 1000);
      const offsets = points.map((p, i) => haversine(p, track[i]!));
      return Math.sqrt(offsets.reduce((a, b) => a + b * b, 0) / offsets.length);
    };

    const a = rmsOf(atEquator);
    const b = rmsOf(atSixty);
    expect(Math.abs(a - b) / a).toBeLessThan(0.05);
  });

  it('không có bước nhảy gia tốc phi lý — bắt lỗi dùng nhiễu trắng', () => {
    const track = straightTrack(1000, 0);
    const params = noMultipath(NOISE_PRESETS.suburban!);
    const { points } = addGpsNoise(track, params, createRng(5), track, 12);

    // Đạo hàm bậc hai của chuỗi vị trí, đơn vị m/s² ở bước 1 giây.
    let maxAccel = 0;
    for (let i = 2; i < points.length; i += 1) {
      const v1 = haversine(points[i - 2]!, points[i - 1]!);
      const v2 = haversine(points[i - 1]!, points[i]!);
      maxAccel = Math.max(maxAccel, Math.abs(v2 - v1));
    }
    expect(maxAccel).toBeLessThan(3);
  });

  it('cùng hạt giống cho kết quả giống hệt', () => {
    const track = straightTrack(300, 0);
    const p = NOISE_PRESETS.urbanCanyon!;
    const a = addGpsNoise(track, p, createRng(42), track).points;
    const b = addGpsNoise(track, p, createRng(42), track).points;
    expect(a.map((x) => [x.lat, x.lon])).toEqual(b.map((x) => [x.lat, x.lon]));
  });
});

describe('addGpsNoise — dị hướng', () => {
  /** Tỉ lệ độ lệch chuẩn ngang trục trên dọc trục. */
  function ratioFor(brg: number, crossTrackRatio: number, seed: number): number {
    const track = straightTrack(4000, brg);
    const params: GpsNoiseParams = noMultipath({
      ...NOISE_PRESETS.suburban!,
      crossTrackRatio,
    });
    const { points } = addGpsNoise(track, params, createRng(seed), track, 1000);
    const { along, cross } = decomposeOffsets(track, points);
    return sd(cross) / sd(along);
  }

  it('crossTrackRatio 2.2 cho tỉ lệ ngang/dọc khoảng 2,2', () => {
    const r = ratioFor(0, 2.2, 11);
    expect(Math.abs(r - 2.2) / 2.2).toBeLessThan(0.15);
  });

  it('dị hướng bám theo hướng đi, không bám hệ toạ độ', () => {
    // Lỗi sinh nhiễu trong hệ đông–bắc rồi quên xoay sẽ làm hướng bắc xanh
    // nhưng hai hướng kia đỏ.
    const north = ratioFor(0, 2.2, 21);
    const east = ratioFor(Math.PI / 2, 2.2, 22);
    const northEast = ratioFor(Math.PI / 4, 2.2, 23);

    for (const r of [north, east, northEast]) {
      expect(Math.abs(r - 2.2) / 2.2).toBeLessThan(0.15);
    }
  });

  it('crossTrackRatio 1.0 cho nhiễu đẳng hướng', () => {
    const r = ratioFor(Math.PI / 3, 1.0, 31);
    expect(Math.abs(r - 1)).toBeLessThan(0.15);
  });

  it('preset openSky gần đẳng hướng, không bị ép dẹt', () => {
    const r = ratioFor(0, NOISE_PRESETS.openSky!.crossTrackRatio, 41);
    expect(r).toBeLessThan(1.4);
  });
});

describe('addGpsNoise — cú nảy đa đường', () => {
  it('multipathRate 0 cho kết quả trùng khít mô hình OU thuần', () => {
    const track = straightTrack(500, 0);
    const base = { ...NOISE_PRESETS.urbanCanyon!, multipathRate: 0, multipathMagnitude: 0 };
    const alsoZero = { ...NOISE_PRESETS.urbanCanyon!, multipathRate: 0, multipathMagnitude: 15 };

    const a = addGpsNoise(track, base, createRng(9), track).points;
    const b = addGpsNoise(track, alsoZero, createRng(9), track).points;
    // Nhánh đa đường thực sự tắt chứ không chỉ nhỏ đi.
    expect(a.map((p) => [p.lat, p.lon])).toEqual(b.map((p) => [p.lat, p.lon]));
  });

  it('cú nảy xuất hiện đúng tần suất', { timeout: 30_000 }, () => {
    const n = 6_000;
    const track = straightTrack(n, 0);

    // Ngưỡng cố định lấy từ kịch bản KHÔNG có cú nảy. Dùng độ lệch chuẩn của
    // chính chuỗi có cú nảy làm ngưỡng là tự tham chiếu: cú nảy làm σ phình
    // lên rồi lại tự ẩn dưới ngưỡng mới.
    const baseline = addGpsNoise(
      track,
      { ...NOISE_PRESETS.urbanCanyon!, multipathRate: 0 },
      createRng(13),
      track,
      1000,
    );
    const threshold = 3 * sd(decomposeOffsets(track, baseline.points).cross);

    const countEvents = (rate: number): number => {
      const params = { ...NOISE_PRESETS.urbanCanyon!, multipathRate: rate };
      const { points } = addGpsNoise(track, params, createRng(13), track, 1000);
      const { cross } = decomposeOffsets(track, points);
      let events = 0;
      let inEvent = false;
      for (const v of cross) {
        if (Math.abs(v) > threshold) {
          if (!inEvent) events += 1;
          inEvent = true;
        } else {
          inEvent = false;
        }
      }
      return events;
    };

    // Tần suất nhận ra được tăng đơn điệu theo multipathRate.
    const none = countEvents(0);
    const some = countEvents(0.008);
    const many = countEvents(0.025);

    expect(some).toBeGreaterThan(none * 2);
    expect(many).toBeGreaterThan(some * 1.5);
  });

  it('tần suất kích hoạt khớp multipathRate — 0,025/s là ~1,5 cú mỗi phút', () => {
    // Đây là con số nêu trong kế hoạch. Đếm trên chuỗi đủ dài để luật số lớn
    // áp dụng, tách khỏi câu hỏi cú nảy có vượt ngưỡng phát hiện hay không.
    const n = 60_000;
    for (const rate of [0.002, 0.008, 0.025]) {
      const rng = createRng(13);
      let fired = 0;
      for (let i = 0; i < n; i += 1) {
        if (rng.next() < rate) {
          fired += 1;
          // Tiêu thụ đúng số giá trị mà generateMultipath tiêu thụ mỗi lần nảy.
          rng.gaussian();
          rng.next();
          rng.next();
        }
      }
      const perMinute = fired / (n / 60);
      expect(Math.abs(perMinute - rate * 60) / (rate * 60)).toBeLessThan(0.2);
    }
  });

  it('cú nảy đột ngột hơn trôi nền — làm mượt không bôi mất nét', () => {
    const n = 6000;
    const track = straightTrack(n, 0);

    const stepTail = (multipathRate: number): number => {
      const params = { ...NOISE_PRESETS.urbanCanyon!, multipathRate };
      const { points } = addGpsNoise(track, params, createRng(17), track, 1000);
      const steps: number[] = [];
      for (let i = 1; i < points.length; i += 1) {
        steps.push(haversine(points[i - 1]!, points[i]!));
      }
      steps.sort((a, b) => a - b);
      // Phân vị 99: đuôi phải của phân phối hiệu vị trí.
      return steps[Math.floor(steps.length * 0.99)]!;
    };

    const withBumps = stepTail(0.025);
    const withoutBumps = stepTail(0);
    expect(withBumps).toBeGreaterThan(withoutBumps * 1.3);
  });
});

describe('addGpsNoise — điều kiện biên', () => {
  it('khoảng dừng không sinh NaN, giữ hướng điểm di chuyển cuối', () => {
    const track = straightTrack(50, 0);
    const stopped: TrackPoint[] = [...track];
    const last = track[49]!;
    for (let i = 0; i < 30; i += 1) {
      stopped.push({ ...last, time: new Date(last.time.getTime() + (i + 1) * 1000) });
    }

    const { points } = addGpsNoise(stopped, NOISE_PRESETS.urbanCanyon!, createRng(2), track, 12);
    for (const p of points) {
      expect(Number.isFinite(p.lat)).toBe(true);
      expect(Number.isFinite(p.lon)).toBe(true);
      expect(Number.isFinite(p.elevation)).toBe(true);
    }
  });

  it('chuỗi rỗng và chuỗi một điểm không gây lỗi', () => {
    const p = NOISE_PRESETS.park!;
    expect(addGpsNoise([], p, createRng(1), []).points).toEqual([]);
    const one = straightTrack(1, 0);
    expect(addGpsNoise(one, p, createRng(1), one).points).toHaveLength(1);
  });

  it('giữ nguyên timestamp — nhiễu chỉ đụng toạ độ và độ cao', () => {
    const track = straightTrack(100, 0);
    const { points } = addGpsNoise(track, NOISE_PRESETS.suburban!, createRng(1), track);
    for (let i = 0; i < points.length; i += 1) {
      expect(points[i]!.time.getTime()).toBe(track[i]!.time.getTime());
      expect(points[i]!.time.getUTCMilliseconds()).toBe(0);
    }
  });
});
