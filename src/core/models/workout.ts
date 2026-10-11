import type { Rng } from './random';

/**
 * Cấu trúc buổi tập.
 *
 * Không phải buổi nào cũng là "chạy đều từ đầu tới cuối". Bài interval có
 * khởi động, các đoạn nhanh xen đoạn hồi, rồi thả lỏng; tempo có một khối
 * giữa buổi ở cường độ cao; chạy xen đi bộ (phương pháp Galloway) cắt buổi
 * thành các nhịp chạy–đi đều đặn. Thiếu cấu trúc này, biểu đồ pace của một
 * buổi interval trông như một buổi chạy nhẹ.
 */
export type WorkoutSpec =
  | { kind: 'steady' }
  | {
      kind: 'interval';
      /** Số đoạn nhanh. */
      reps: number;
      /** Độ dài mỗi đoạn nhanh, mét. */
      workDistance: number;
      /** Hồi giữa các đoạn: chạy chậm, đi bộ, hay đứng nghỉ. */
      recovery: 'jog' | 'walk' | 'stand';
      /** Thời lượng mỗi đoạn hồi, giây. */
      recoverySeconds: number;
    }
  | {
      kind: 'tempo';
      /** Phần thân buổi (sau khởi động, trước thả lỏng) chạy tempo, dạng thập phân. */
      tempoFraction: number;
    }
  | {
      kind: 'fartlek';
      /** Số lần tăng tốc trung bình mỗi km. */
      surgesPerKm: number;
    }
  | {
      kind: 'run_walk';
      /** Thời lượng mỗi nhịp chạy, giây. */
      runSeconds: number;
      /** Thời lượng mỗi nhịp đi bộ, giây. */
      walkSeconds: number;
    };

export type WorkoutKind = WorkoutSpec['kind'];

/** Một đoạn của buổi tập trên trục quãng đường. */
export interface EffortSegment {
  start: number;
  end: number;
  /** Hệ số nhân tốc độ so với tốc độ nền. */
  multiplier: number;
  /** Đoạn này đi bộ (hồi bằng đi bộ, nhịp đi trong run–walk). */
  walk: boolean;
  /** Nhãn để kiểm tra và hiển thị. */
  label: 'warmup' | 'work' | 'recovery' | 'easy' | 'tempo' | 'cooldown' | 'surge' | 'kick';
}

export interface EffortPlan {
  segments: EffortSegment[];
  /** Đứng nghỉ giữa các đoạn: vị trí và thời lượng. */
  standStops: { distance: number; duration: number }[];
  /** Cảnh báo khi buổi tập không vừa quãng đường. */
  warnings: string[];
}

/** Cường độ tương đối so với tốc độ nền (tốc độ trung bình của buổi). */
const EFFORT = {
  warmup: 0.85,
  cooldown: 0.82,
  easy: 0.95,
  work: 1.18,
  jog: 0.75,
  tempo: 1.08,
  surge: 1.15,
  surgeRecovery: 0.92,
  kick: 1.06,
} as const;

/** Phân bổ khởi động/thả lỏng: phần của tổng quãng đường, có trần và sàn. */
function bookend(length: number, fraction: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, length * fraction));
}

/**
 * Lập kế hoạch nỗ lực dọc quãng đường.
 *
 * `cruiseSpeed` là tốc độ nền ước lượng (m/s) để quy đổi các đoạn tính theo
 * thời gian (hồi 90 giây, nhịp chạy 4 phút) sang quãng đường; `walkSpeed` cho
 * các đoạn đi bộ. Hệ số cường độ là tương đối: vòng hiệu chỉnh vẫn co giãn
 * toàn bộ để tổng thời gian khớp số người dùng nhập.
 */
export function planEffort(
  length: number,
  spec: WorkoutSpec,
  cruiseSpeed: number,
  walkSpeed: number,
  rng: Rng,
  finishKick: boolean,
): EffortPlan {
  const segments: EffortSegment[] = [];
  const standStops: { distance: number; duration: number }[] = [];
  const warnings: string[] = [];
  const push = (start: number, end: number, multiplier: number, label: EffortSegment['label'], walk = false): void => {
    if (end > start) segments.push({ start, end, multiplier, label, walk });
  };

  switch (spec.kind) {
    case 'steady':
      push(0, length, 1, 'easy');
      break;

    case 'interval': {
      let warmup = bookend(length, 0.2, 400, 2000);
      let cooldown = bookend(length, 0.12, 300, 1500);
      const recoveryDistance =
        spec.recovery === 'stand'
          ? 0
          : spec.recoverySeconds * (spec.recovery === 'walk' ? walkSpeed : cruiseSpeed * EFFORT.jog);
      let reps = Math.max(1, Math.round(spec.reps));
      const blockLength = (r: number): number =>
        r * spec.workDistance + (r - 1) * recoveryDistance;

      // Không vừa thì bớt khởi động/thả lỏng trước, rồi mới bớt số đoạn.
      if (blockLength(reps) > length - warmup - cooldown) {
        const spare = Math.max(0, length - blockLength(reps));
        warmup = Math.min(warmup, spare * 0.6);
        cooldown = Math.min(cooldown, spare * 0.4);
      }
      while (reps > 1 && blockLength(reps) > length - warmup - cooldown) reps -= 1;
      if (reps < Math.round(spec.reps)) {
        warnings.push(
          `Quãng đường chỉ đủ cho ${reps}/${Math.round(spec.reps)} đoạn nhanh — đã bớt số đoạn.`,
        );
      }

      push(0, warmup, EFFORT.warmup, 'warmup');
      let cursor = warmup;
      for (let r = 0; r < reps; r += 1) {
        push(cursor, cursor + spec.workDistance, EFFORT.work, 'work');
        cursor += spec.workDistance;
        if (r === reps - 1) break;
        if (spec.recovery === 'stand') {
          standStops.push({ distance: cursor, duration: spec.recoverySeconds });
        } else {
          const walk = spec.recovery === 'walk';
          push(cursor, cursor + recoveryDistance, walk ? 1 : EFFORT.jog, 'recovery', walk);
          cursor += recoveryDistance;
        }
      }
      push(cursor, length - cooldown, EFFORT.easy, 'easy');
      push(Math.max(cursor, length - cooldown), length, EFFORT.cooldown, 'cooldown');
      break;
    }

    case 'tempo': {
      const warmup = bookend(length, 0.15, 400, 2000);
      const cooldown = bookend(length, 0.1, 300, 1500);
      const body = Math.max(0, length - warmup - cooldown);
      const tempo = body * Math.max(0, Math.min(1, spec.tempoFraction));
      const easy = (body - tempo) / 2;
      push(0, warmup, EFFORT.warmup, 'warmup');
      push(warmup, warmup + easy, EFFORT.easy, 'easy');
      push(warmup + easy, warmup + easy + tempo, EFFORT.tempo, 'tempo');
      push(warmup + easy + tempo, length - cooldown, EFFORT.easy, 'easy');
      push(length - cooldown, length, EFFORT.cooldown, 'cooldown');
      break;
    }

    case 'fartlek': {
      const warmup = bookend(length, 0.1, 300, 1500);
      push(0, warmup, EFFORT.warmup, 'warmup');
      let cursor = warmup;
      const meanGap = 1000 / Math.max(0.1, spec.surgesPerKm);
      while (cursor < length) {
        const gap = -Math.log(1 - rng.next()) * meanGap * 0.7;
        const surge = 100 + 300 * rng.next();
        const recover = 100 + 100 * rng.next();
        push(cursor, Math.min(length, cursor + gap), 1, 'easy');
        cursor += gap;
        if (cursor + surge + recover >= length) break;
        push(cursor, cursor + surge, EFFORT.surge, 'surge');
        cursor += surge;
        push(cursor, cursor + recover, EFFORT.surgeRecovery, 'recovery');
        cursor += recover;
      }
      if (cursor < length) push(cursor, length, 1, 'easy');
      break;
    }

    case 'run_walk': {
      const runLength = Math.max(1, spec.runSeconds) * cruiseSpeed;
      const walkLength = Math.max(0, spec.walkSeconds) * walkSpeed;
      let cursor = 0;
      while (cursor < length) {
        push(cursor, Math.min(length, cursor + runLength), 1, 'work');
        cursor += runLength;
        if (cursor >= length || walkLength <= 0) continue;
        push(cursor, Math.min(length, cursor + walkLength), 1, 'recovery', true);
        cursor += walkLength;
      }
      break;
    }
  }

  // Tăng tốc về đích: 300–500m cuối, chỉ khi đoạn cuối không phải đi bộ hay
  // thả lỏng — chẳng ai nước rút khi đang thả lỏng sau bài interval.
  const last = segments[segments.length - 1];
  if (finishKick && last && !last.walk && last.label !== 'cooldown') {
    const kick = Math.min(length * 0.1, 300 + 200 * rng.next());
    const start = length - kick;
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      const s = segments[i]!;
      if (s.end <= start) break;
      if (s.start >= start) segments.splice(i, 1);
      else s.end = start;
    }
    push(start, length, Math.max(last.multiplier, 1) * EFFORT.kick, 'kick');
  }

  return { segments, standStops, warnings };
}

/** Thông số mặc định khi người dùng mới chọn một kiểu buổi tập. */
export const DEFAULT_WORKOUTS: { [K in WorkoutKind]: Extract<WorkoutSpec, { kind: K }> } = {
  steady: { kind: 'steady' },
  interval: { kind: 'interval', reps: 6, workDistance: 800, recovery: 'jog', recoverySeconds: 90 },
  tempo: { kind: 'tempo', tempoFraction: 0.5 },
  fartlek: { kind: 'fartlek', surgesPerKm: 1.5 },
  run_walk: { kind: 'run_walk', runSeconds: 240, walkSeconds: 60 },
};

/**
 * Đọc một `WorkoutSpec` từ dữ liệu không tin cậy (phiên lưu cũ, file nhập).
 * Trường sai miền thì lấy mặc định của kiểu đó; kiểu lạ thì trả `undefined`.
 */
export function parseWorkoutSpec(value: unknown): WorkoutSpec | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const num = (key: string, min: number, max: number, fallback: number): number => {
    const v = raw[key];
    return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fallback;
  };
  switch (raw.kind) {
    case 'steady':
      return { kind: 'steady' };
    case 'interval': {
      const d = DEFAULT_WORKOUTS.interval;
      const recovery =
        raw.recovery === 'jog' || raw.recovery === 'walk' || raw.recovery === 'stand'
          ? raw.recovery
          : d.recovery;
      return {
        kind: 'interval',
        reps: Math.round(num('reps', 1, 40, d.reps)),
        workDistance: num('workDistance', 100, 10_000, d.workDistance),
        recovery,
        recoverySeconds: num('recoverySeconds', 10, 900, d.recoverySeconds),
      };
    }
    case 'tempo':
      return { kind: 'tempo', tempoFraction: num('tempoFraction', 0.1, 1, DEFAULT_WORKOUTS.tempo.tempoFraction) };
    case 'fartlek':
      return { kind: 'fartlek', surgesPerKm: num('surgesPerKm', 0.2, 5, DEFAULT_WORKOUTS.fartlek.surgesPerKm) };
    case 'run_walk': {
      const d = DEFAULT_WORKOUTS.run_walk;
      return {
        kind: 'run_walk',
        runSeconds: num('runSeconds', 15, 1800, d.runSeconds),
        walkSeconds: num('walkSeconds', 10, 600, d.walkSeconds),
      };
    }
    default:
      return undefined;
  }
}

/** Đoạn kế hoạch chứa quãng đường `d` — con trỏ đơn điệu cho lượt quét xuôi. */
export function segmentAt(plan: EffortPlan, d: number, hint: { index: number }): EffortSegment | undefined {
  const s = plan.segments;
  let i = Math.min(Math.max(0, hint.index), s.length - 1);
  while (i > 0 && s[i]!.start > d) i -= 1;
  while (i < s.length - 1 && s[i]!.end <= d) i += 1;
  hint.index = i;
  return s[i];
}
