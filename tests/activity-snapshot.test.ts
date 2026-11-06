import { describe, it, expect } from 'vitest';
import { generateActivity } from '../src/core/generate';
import { DEVICES } from '../src/core/gpx/devices';
import { destination } from '../src/core/geo';
import type { ActivityMode, ActivityParams, RoutePoint } from '../src/core/types';

/**
 * Dấu vân tay đầu ra cho chạy bộ và đạp xe, chụp trước khi tách hồ sơ hành vi
 * (kế hoạch behavior-realism, phase 3). Refactor đúng thì cùng tuyến, cùng hạt
 * giống cho ra đúng từng trackpoint như cũ.
 *
 * Cập nhật lần cuối khi đổi phép đo quãng đường sang tổng thô từng cặp
 * điểm cho khớp Strava (`measure.ts`).
 *
 * Phase sau cố ý đổi hành vi (quỹ đạo người, động học) thì cập nhật bảng này
 * — đây là phép thử "không đổi khi không định đổi", không phải đặc tả.
 */
function route(kind: 'hill' | 'flat' | 'mixed'): RoutePoint[] {
  const out: RoutePoint[] = [];
  let cur = { lat: 10.77, lon: 106.7 };
  const n = 1500;
  for (let i = 0; i < n; i += 1) {
    const progress = i / n;
    const elevation = kind === 'flat' ? 5 : 10 + 40 * Math.exp(-(((progress - 0.5) * 4) ** 2));
    out.push({
      lat: cur.lat,
      lon: cur.lon,
      distance: i * 4,
      elevation,
      ...(kind === 'mixed'
        ? { wayType: i < n / 2 ? 'state_road' : 'street', surface: i % 300 < 150 ? 'asphalt' : 'gravel' }
        : {}),
    });
    cur = destination(cur, Math.sin(progress * 6 * Math.PI) * 0.8, 4);
  }
  return out;
}

function fingerprint(mode: ActivityMode, kind: 'hill' | 'flat' | 'mixed', seed: number): string {
  const params: ActivityParams = {
    mode,
    name: 'x',
    startTime: new Date(Date.UTC(2026, 9, 11, 6, 30)),
    targetDistance: 5_900,
    targetDuration: mode === 'run' ? 1800 : 900,
    durationBasis: 'moving',
    noisePreset: kind === 'mixed' ? 'auto' : 'suburban',
    deviceKey: 'garminForerunner',
    fatigueFactor: 0.03,
    simulateStops: true,
    seed,
  };
  const { activity, summary } = generateActivity(route(kind), params, DEVICES.garminForerunner!);
  // Băm FNV-1a trên toạ độ làm tròn 1e-7 độ (~1cm) và thời gian.
  let hash = 0x811c9dc5;
  const feed = (text: string): void => {
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  };
  for (const p of activity.points) {
    feed(`${p.lat.toFixed(7)},${p.lon.toFixed(7)},${p.elevation.toFixed(2)},${p.time.getTime()};`);
  }
  return `${activity.points.length}:${summary.iterations}:${hash.toString(16)}`;
}

const EXPECTED: Record<string, string> = {
  'run/hill/1': '1822:3:30eb971a',
  'run/hill/777': '1821:3:ce88ecae',
  'run/flat/1': '1816:4:80d18012',
  'run/flat/777': '1814:3:ec5b733e',
  'run/mixed/1': '1814:5:b2730d33',
  'run/mixed/777': '1817:4:b623d48a',
  'bike/hill/1': '901:3:ce5e4a6',
  'bike/hill/777': '903:3:9ac85776',
  'bike/flat/1': '904:2:8a3fe4f7',
  'bike/flat/777': '905:3:3243ee7b',
  'bike/mixed/1': '903:3:c6a167e2',
  'bike/mixed/777': '900:3:829504dd',
};

describe('dấu vân tay đầu ra chạy bộ / đạp xe', () => {
  for (const mode of ['run', 'bike'] as const) {
    for (const kind of ['hill', 'flat', 'mixed'] as const) {
      for (const seed of [1, 777]) {
        const key = `${mode}/${kind}/${seed}`;
        it(key, () => {
          const actual = fingerprint(mode, kind, seed);
          if (!(key in EXPECTED)) console.log(`  '${key}': '${actual}',`);
          else expect(actual).toBe(EXPECTED[key]);
        });
      }
    }
  }
});
