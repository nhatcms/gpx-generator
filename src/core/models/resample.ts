import type { RoutePoint, StopInterval, TrackPoint } from '../types';
import type { Stop } from './stops';

export interface ResampleResult {
  points: TrackPoint[];
  /** Quãng đường dọc tuyến của từng điểm, song song với `points`. */
  distances: number[];
  /** Biên của từng khoảng dừng, theo chỉ số trong `points`. */
  stopIntervals: StopInterval[];
  /** Thời gian di chuyển (không tính dừng), giây. */
  movingTime: number;
  /** Tổng thời gian từ điểm đầu tới điểm cuối, giây. */
  elapsedTime: number;
}

/** Nội suy tuyến tính một điểm route tại quãng đường `d`. */
function interpolateAt(
  route: readonly RoutePoint[],
  d: number,
  hintIndex: number,
): { lat: number; lon: number; elevation: number; index: number } {
  let i = hintIndex;
  while (i < route.length - 2 && route[i + 1]!.distance < d) i += 1;

  const a = route[i]!;
  const b = route[i + 1] ?? a;
  const span = b.distance - a.distance;
  const t = span > 0 ? Math.max(0, Math.min(1, (d - a.distance) / span)) : 0;

  return {
    // Ở khoảng cách dưới vài chục mét, sai số so với nội suy trên cung lớn
    // dưới 1mm — không đáng kể so với nhiễu GPS vài mét sẽ thêm sau.
    lat: a.lat + (b.lat - a.lat) * t,
    lon: a.lon + (b.lon - a.lon) * t,
    elevation: (a.elevation ?? 0) + ((b.elevation ?? 0) - (a.elevation ?? 0)) * t,
    index: i,
  };
}

/**
 * Lượng tử hoá chuyển động về lưới giây chẵn.
 *
 * Thiết bị GPS thật lấy mẫu theo xung 1Hz của bộ thu, nên mọi trackpoint rơi
 * đúng giây tròn. Một timestamp kiểu `06:30:01.374Z` lộ ngay là máy sinh.
 *
 * Cách sai là làm tròn từng mốc thời gian thực: hai điểm có thể dồn về cùng
 * một giây (vi phạm ràng buộc tăng đơn điệu nghiêm ngặt), và toạ độ giữ nguyên
 * trong khi thời gian bị dịch tới 0,5 giây — ở pace 5:00/km, dịch 0,5s trên
 * một bước 1s làm tốc độ đoạn đó sai tới 50%.
 *
 * Cách đúng là đảo ngược câu hỏi: thay vì hỏi "điểm hình học này rơi vào lúc
 * nào", hỏi "tại giây thứ k, người chạy đang ở đâu", rồi nội suy toạ độ tại
 * đúng mốc đó.
 *
 * Hàm này phải chạy **trước** khi thêm nhiễu GPS: nội suy tuyến tính giữa hai
 * điểm đã nhiễu sẽ làm phẳng chính phần nhiễu vừa thêm.
 */
export function resampleToIntegerSeconds(
  route: readonly RoutePoint[],
  speedAt: (distance: number) => number,
  startTime: Date,
  stops: readonly Stop[] = [],
): ResampleResult {
  const points: TrackPoint[] = [];
  const distances: number[] = [];
  const stopIntervals: StopInterval[] = [];

  if (route.length === 0) {
    return { points, distances, stopIntervals, movingTime: 0, elapsedTime: 0 };
  }

  // startTime phải là giây tròn, nếu không toàn bộ lưới lệch đi một phần giây.
  const startMs = Math.floor(startTime.getTime() / 1000) * 1000;

  const lastRoutePoint = route[route.length - 1]!;
  const totalDistance = lastRoutePoint.distance;

  const pendingStops = [...stops].sort((a, b) => a.distance - b.distance);
  let stopCursor = 0;

  let t = 0; // thời gian đã trôi, số thực
  let d = 0; // quãng đường đã đi
  let nextTick = 0; // mốc giây tròn kế tiếp
  let hint = 0;
  let movingTime = 0;

  const emit = (distance: number, seconds: number): void => {
    const p = interpolateAt(route, distance, hint);
    hint = p.index;
    points.push({
      lat: p.lat,
      lon: p.lon,
      elevation: p.elevation,
      time: new Date(startMs + seconds * 1000),
    });
    distances.push(distance);
  };

  // Điểm đầu tại giây 0.
  emit(0, 0);
  nextTick = 1;

  for (let i = 0; i < route.length - 1; i += 1) {
    const from = route[i]!;
    const to = route[i + 1]!;
    const segmentLength = to.distance - from.distance;
    if (segmentLength <= 0) continue;

    let covered = 0;

    while (covered < segmentLength) {
      // Khoảng dừng nằm trong đoạn này?
      const stop = pendingStops[stopCursor];
      if (stop && stop.distance <= from.distance + covered + 1e-9) {
        // Đứng yên: d không tăng nhưng t vẫn chạy, nên các giây liên tiếp cho
        // ra các trackpoint trùng toạ độ. Đúng như thiết bị thật đứng yên vẫn
        // ghi mỗi giây một điểm.
        //
        // Biên của khoảng dừng tính từ điểm cuối cùng *trước* khi đứng yên:
        // Strava nhận ra khoảng dừng qua hai điểm liên tiếp cách nhau đúng
        // thời lượng dừng mà quãng đường gần như không đổi, nên điểm mốc đó
        // phải nằm trong khoảng chứ không nằm ngoài.
        const stopStartIndex = Math.max(0, points.length - 1);
        const stopEnd = t + stop.duration;
        while (nextTick <= stopEnd + 1e-9) {
          emit(d, nextTick);
          nextTick += 1;
        }
        t = stopEnd;
        if (points.length - 1 > stopStartIndex) {
          stopIntervals.push({
            startIndex: stopStartIndex,
            endIndex: points.length - 1,
          });
        }
        stopCursor += 1;
        continue;
      }

      // Quãng đường còn lại tới mốc giây kế tiếp hoặc tới cuối đoạn.
      const timeToNextTick = nextTick - t;
      const remaining = segmentLength - covered;

      // Dừng kế tiếp nằm trong phần còn lại của đoạn?
      const nextStop = pendingStops[stopCursor];
      const distanceToStop = nextStop
        ? nextStop.distance - (from.distance + covered)
        : Number.POSITIVE_INFINITY;

      // Tốc độ lấy ở giữa bước (phương pháp trung điểm), không ở đầu bước:
      // khi đang phanh trước điểm dừng, tốc độ đầu bước lớn hơn tốc độ thật
      // trong cả bước — đi quá xa, tới điểm dừng sớm rồi đứng yên phần giây
      // còn lại, và tốc độ trung bình giây đó tụt mạnh hơn khả năng phanh.
      const probe = Math.max(0.1, speedAt(d));
      const probeStep = Math.min(probe * timeToNextTick, remaining, distanceToStop);
      const speed = Math.max(0.1, speedAt(d + probeStep / 2));
      const distanceToNextTick = speed * timeToNextTick;

      const step = Math.min(distanceToNextTick, remaining, distanceToStop);

      if (step <= 0) break;

      const dt = step / speed;
      t += dt;
      d += step;
      covered += step;
      movingTime += dt;

      // Dùng `while` chứ không `if`: một đoạn route dài có thể cho ra nhiều
      // trackpoint (chạy chậm, đoạn dài), một đoạn ngắn có thể không cho ra
      // điểm nào (đi qua trong vòng chưa đầy một giây).
      while (t >= nextTick - 1e-9) {
        emit(d, nextTick);
        nextTick += 1;
      }
    }
  }

  // Điểm cuối: phát tại giây tròn cuối cùng không vượt quá tổng thời gian.
  // Phần dư dưới 1 giây bị bỏ — hụt chưa tới một bước chân, nằm sâu dưới
  // ngưỡng 1%, nhưng vẫn phải đo *sau* bước này chứ không phải trước.
  const elapsedTime = points.length > 0 ? points.length - 1 : 0;
  void totalDistance;

  return { points, distances, stopIntervals, movingTime, elapsedTime };
}

/**
 * Chỉ số bắt buộc giữ khi RDP thinning: điểm đầu, điểm cuối, và **toàn bộ**
 * các điểm trong mỗi khoảng dừng.
 *
 * Giữ hai điểm biên thôi là không đủ, và đây là chỗ dễ sai nhất trong cả chuỗi.
 * Trên một khoảng dừng, các điểm đứng yên nằm gần như trùng nhau nên RDP thấy
 * chúng "nằm trên đường thẳng" và bỏ sạch phần giữa. Hai điểm biên sống sót,
 * nhưng chúng cách nhau đúng thời lượng dừng — nên tốc độ tức thời giữa chúng
 * tính ra vẫn trên ngưỡng đứng yên, và Strava không trừ được thời gian dừng.
 *
 * Đo trên một khoảng dừng 11 giây: để RDP tự do thì chỉ còn 3 điểm giữa và
 * **không điểm nào** có tốc độ dưới 0,5 m/s; giữ cả cụm thì 8 điểm nằm dưới
 * ngưỡng đó và khoảng dừng hiện ra đúng như trên file thật.
 *
 * Chi phí là vài chục điểm mỗi lần dừng — không đáng kể so với giới hạn
 * 25.000 điểm, và thiết bị thật cũng ghi đủ mỗi giây một điểm khi đứng yên.
 */
export function keepIndicesFor(
  pointCount: number,
  stopIntervals: readonly StopInterval[],
): Set<number> {
  const keep = new Set<number>();
  if (pointCount > 0) {
    keep.add(0);
    keep.add(pointCount - 1);
  }
  for (const interval of stopIntervals) {
    for (let i = interval.startIndex; i <= interval.endIndex; i += 1) {
      if (i >= 0 && i < pointCount) keep.add(i);
    }
  }
  return keep;
}
