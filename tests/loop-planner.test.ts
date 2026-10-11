import { describe, it, expect } from 'vitest';
import {
  boundsCenter,
  containsPoint,
  drawLoopShape,
  headingTowardCenter,
  planLoopWaypoints,
  radiusForDistance,
  radiusLimit,
  centeredRadiusLimit,
  refineRadius,
  MAX_LAPS,
  ROAD_DETOUR_FACTOR,
  VIA_POINT_COUNT,
  type Bounds,
} from '../src/core/loop-planner';
import { createRng } from '../src/core/models/random';
import { haversine, totalDistance } from '../src/core/geo';

/** Vùng ~3,3km × 2,2km quanh quận 1 — cỡ màn hình ở zoom 14. */
const VIEW: Bounds = { south: 10.767, west: 106.685, north: 10.787, east: 106.715 };

describe('hình học vòng chạy', () => {
  it('bán kính giới hạn: đường tròn qua xuất phát, tâm lệch theo hướng, nằm trọn trong vùng', () => {
    const start = boundsCenter(VIEW);
    for (const heading of [0, Math.PI / 2, Math.PI, 1.1, 4.2]) {
      const r = radiusLimit(start, VIEW, heading);
      expect(r).toBeGreaterThan(0);
      // Đi hết đường kính theo hướng tâm vẫn trong vùng; vượt 2% thì ra ngoài.
      const shape = { heading, direction: 1 as const, angleJitter: [0, 0, 0], radiusJitter: [1, 1, 1] };
      const inside = planLoopWaypoints({ start, bounds: VIEW, targetDistance: 1, shape, radius: r });
      for (const p of inside.waypoints) expect(containsPoint(VIEW, p)).toBe(true);
    }
  });

  it('xuất phát ở giữa màn hình: bán kính giới hạn bằng nửa chiều ngắn chia đôi', () => {
    const start = boundsCenter(VIEW);
    const halfHeight = haversine({ lat: VIEW.south, lon: start.lon }, start);
    // Hướng bắc: đường tròn chiếm 2r theo chiều cao, r theo chiều ngang.
    expect(radiusLimit(start, VIEW, 0)).toBeCloseTo(halfHeight / 2, -1);
  });

  it('không chấm xuất phát: vòng lấy tâm vùng, bán kính tới nửa chiều ngắn — gấp đôi vòng qua tâm', () => {
    const center = boundsCenter(VIEW);
    const halfHeight = haversine({ lat: VIEW.south, lon: center.lon }, center);
    expect(centeredRadiusLimit(center, VIEW)).toBeCloseTo(halfHeight, -1);

    const plan = planLoopWaypoints({
      bounds: VIEW, targetDistance: 7000, shape: drawLoopShape(createRng(4)),
    });
    expect(plan.laps).toBe(1);
    expect(plan.areaTooSmall).toBe(false);
    // Xuất phát nằm trên vòng, cách tâm đúng bán kính.
    expect(haversine(plan.start, center)).toBeCloseTo(plan.radius, -1);
    for (const p of plan.waypoints) expect(containsPoint(VIEW, p)).toBe(true);
  });

  it('bán kính từ quãng đường: chu vi nhân hệ số đường vòng bằng quãng đường', () => {
    const r = radiusForDistance(10_000);
    expect(2 * Math.PI * r * ROAD_DETOUR_FACTOR).toBeCloseTo(10_000, 6);
  });

  it('waypoint: xuất phát, các điểm trung gian, về xuất phát', () => {
    const start = boundsCenter(VIEW);
    const plan = planLoopWaypoints({
      start, bounds: VIEW, targetDistance: 3000, shape: drawLoopShape(createRng(1)),
    });
    expect(plan.laps).toBe(1);
    expect(plan.waypoints).toHaveLength(VIA_POINT_COUNT + 2);
    expect(plan.waypoints[0]).toEqual(start);
    expect(plan.waypoints[plan.waypoints.length - 1]).toEqual(start);
    expect(plan.areaTooSmall).toBe(false);
    for (const p of plan.waypoints) expect(containsPoint(VIEW, p)).toBe(true);
  });

  it('đa giác waypoint có chu vi xấp xỉ quãng đường chia hệ số đường vòng', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const plan = planLoopWaypoints({
        start: boundsCenter(VIEW), bounds: VIEW, targetDistance: 4000,
        shape: drawLoopShape(createRng(seed)),
      });
      const perimeter = totalDistance(plan.waypoints);
      const expected = 4000 / ROAD_DETOUR_FACTOR;
      // Lệch góc/bán kính ngẫu nhiên và đa giác 4 cạnh ngắn hơn đường tròn.
      expect(perimeter / expected).toBeGreaterThan(0.7);
      expect(perimeter / expected).toBeLessThan(1.1);
    }
  });

  it('vùng nhỏ so với quãng đường: chia thành nhiều vòng giống nhau', () => {
    const plan = planLoopWaypoints({
      start: boundsCenter(VIEW), bounds: VIEW, targetDistance: 12_000,
      shape: drawLoopShape(createRng(9)),
    });
    expect(plan.laps).toBeGreaterThan(1);
    expect(plan.laps).toBeLessThanOrEqual(MAX_LAPS);
    expect(plan.waypoints).toHaveLength(plan.laps * (VIA_POINT_COUNT + 1) + 1);
    // Mỗi vòng về lại xuất phát.
    for (let lap = 1; lap <= plan.laps; lap += 1) {
      expect(plan.waypoints[lap * (VIA_POINT_COUNT + 1)]).toEqual(plan.start);
    }
    for (const p of plan.waypoints) expect(containsPoint(VIEW, p)).toBe(true);
  });

  it('quá nhỏ kể cả khi lặp tối đa: báo areaTooSmall và dùng hết bán kính cho phép', () => {
    const tiny: Bounds = { south: 10.776, west: 106.699, north: 10.778, east: 106.702 };
    const plan = planLoopWaypoints({
      start: boundsCenter(tiny), bounds: tiny, targetDistance: 20_000,
      shape: drawLoopShape(createRng(2)),
    });
    expect(plan.laps).toBe(MAX_LAPS);
    expect(plan.areaTooSmall).toBe(true);
    for (const p of plan.waypoints) expect(containsPoint(tiny, p)).toBe(true);
  });

  it('xuất phát lệch tâm: hướng vòng kéo về phía có nhiều chỗ', () => {
    const start = { lat: VIEW.south + 0.001, lon: (VIEW.west + VIEW.east) / 2 };
    const heading = headingTowardCenter(start, VIEW);
    expect(heading).toBeDefined();
    // Tâm vùng ở phía bắc → phương vị gần 0.
    expect(Math.abs(heading!)).toBeLessThan(0.1);
    expect(headingTowardCenter(boundsCenter(VIEW), VIEW)).toBeUndefined();
  });

  it('refineRadius co giãn theo tỉ lệ sai lệch, bước giảm nhẹ để không dao động', () => {
    expect(refineRadius(500, 5000, 5000)).toBeCloseTo(500, 6);
    expect(refineRadius(500, 4000, 5000)).toBeGreaterThan(500);
    expect(refineRadius(500, 6000, 5000)).toBeLessThan(500);
    expect(refineRadius(500, 0, 5000)).toBe(500);
  });

  it('cùng hạt giống cho cùng dạng vòng', () => {
    const a = drawLoopShape(createRng(5));
    const b = drawLoopShape(createRng(5));
    expect(a).toEqual(b);
  });
});
