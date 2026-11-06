import { describe, expect, it } from 'vitest';
import { spurWaypointIndices } from '../src/core/route';
import type { GeoPoint } from '../src/core/types';

const at = (northM: number, eastM: number): GeoPoint => ({ lat: 10 + northM / 111_320, lon: 106 + eastM / 109_600 });
const line = (from: GeoPoint, to: GeoPoint, n = 40): GeoPoint[] =>
  Array.from({ length: n + 1 }, (_, i) => ({
    lat: from.lat + ((to.lat - from.lat) * i) / n,
    lon: from.lon + ((to.lon - from.lon) * i) / n,
  }));

describe('spurWaypointIndices', () => {
  it('nhận ra điểm ở mũi nhánh cụt đi ra rồi quay về', () => {
    const path = [...line(at(0, 0), at(300, 0)), ...line(at(300, 0), at(300, 50)), ...line(at(300, 50), at(300, 0)), ...line(at(300, 0), at(600, 0))];
    expect(spurWaypointIndices(path, [at(0, 0), at(300, 50), at(600, 0), at(0, 0)])).toEqual([1]);
  });

  it('không đánh dấu điểm nằm trên đường đi thẳng', () => {
    const path = line(at(0, 0), at(600, 0), 120);
    expect(spurWaypointIndices(path, [at(0, 0), at(300, 0), at(600, 0)])).toEqual([]);
  });
});
