import type { ActivityMode, RoutePoint } from '../types';
import { densifyRoute } from '../route';
import { smoothElevation, calculateGrades } from '../models/elevation-smoothing';
import { getProfile } from './index';
import { makeSpeedAtGrade } from './speed';

/** Dưới quãng đường này không áp Riegel — chạy nước rút không theo công thức. */
const RIEGEL_MIN_DISTANCE = 1000;

/**
 * Thời gian di chuyển của một người tập bình thường trên quãng đường
 * `distance` mét, giây.
 *
 * Có tuyến kèm độ cao thì tính theo địa hình thật của tuyến: cùng mô hình
 * tốc độ theo dốc và mặt đường mà chuỗi sinh dùng, ở mức nỗ lực của người
 * bình thường — 10km phẳng ven sông và 10km qua đồi cho hai con số khác nhau.
 * Tuyến dài ngắn khác `distance` thì co giãn theo tỉ lệ.
 *
 * Không tính thời gian dừng: đây là con số cho ô "thời gian di chuyển".
 */
export function estimateTypicalDuration(
  mode: ActivityMode,
  distance: number,
  route?: readonly RoutePoint[] | null,
): number {
  if (!(distance > 0)) return 0;
  const profile = getProfile(mode);
  const pace = profile.typicalPace;

  // Riegel: quãng đường dài hơn tham chiếu thì chậm hơn một chút mỗi km.
  let flatSpeed = pace.speed;
  if (pace.referenceDistance && pace.riegelExponent) {
    const d = Math.max(RIEGEL_MIN_DISTANCE, distance);
    flatSpeed = pace.speed * (pace.referenceDistance / d) ** (pace.riegelExponent - 1);
  }

  const hasElevation =
    route && route.length >= 2 && route.some((p) => p.elevation !== undefined);
  const routeLength = route?.[route.length - 1]?.distance ?? 0;
  if (!route || !hasElevation || routeLength <= 0) {
    return roundSeconds(distance / flatSpeed);
  }

  const dense = densifyRoute(route, 5);
  const distances = dense.map((p) => p.distance);
  const elevations = smoothElevation(dense.map((p) => p.elevation ?? 0), 21);
  const grades = calculateGrades(elevations, distances, 20);
  const speedAt = makeSpeedAtGrade(profile, flatSpeed, {});

  let seconds = 0;
  for (let i = 1; i < dense.length; i += 1) {
    const ds = distances[i]! - distances[i - 1]!;
    const v = Math.max(0.3, speedAt(grades[i - 1]!, dense[i - 1]!.surface));
    seconds += ds / v;
  }
  return roundSeconds(seconds * (distance / routeLength));
}

/** Làm tròn 10 giây — đây là ước lượng, con số tới từng giây là giả chính xác. */
function roundSeconds(seconds: number): number {
  return Math.max(10, Math.round(seconds / 10) * 10);
}
