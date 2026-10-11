---
phase: 6
title: Cấu trúc buổi tập và phân bổ sức
status: done
depends_on: [3]
owns:
  - src/core/models/workout.ts
  - src/core/types.ts
  - src/core/generate.ts
  - src/components/ActivityForm.tsx
  - tests/workout.test.ts
---

# Phase 6 — Cấu trúc buổi tập và phân bổ sức

## Thiết kế

`ActivityParams.workout?: WorkoutSpec` — thiếu thì là buổi đều như cũ.

```ts
type WorkoutSpec =
  | { kind: 'steady' }
  | { kind: 'interval'; reps; workDistance; recovery: 'jog' | 'walk' | 'stand'; recoverySeconds }
  | { kind: 'tempo'; tempoFraction }        // phần giữa buổi ở cường độ cao
  | { kind: 'fartlek'; surgesPerKm }
  | { kind: 'run_walk'; runSeconds; walkSeconds };

type Pacing = 'even' | 'positive' | 'negative';
```

`workout.ts` trả `effortAt(d) → { multiplier, gait }` trên lưới quãng đường:
- khởi động/thả lỏng (đi chậm 200–500 m cuối) cho interval/tempo;
- `finishKick`: 300–500 m cuối tăng tốc 3–8% (xác suất theo môn);
- `pacing` thay hệ số mệt tuyến tính bằng đường cong: mệt tăng phi tuyến theo
  thời gian, dốc cộng dồn mệt;
- "phong độ trong ngày": một hệ số ngẫu nhiên cho cả buổi (±2%).

Hệ số nỗ lực nhân vào tốc độ mục tiêu (chạy) hoặc công suất (đạp xe) **trước**
bước động học, nên chuyển đoạn vẫn tôn trọng giới hạn gia tốc. Vòng hiệu chỉnh
vẫn khớp tổng thời gian bằng `speedScale`.

## UI
Ô "Kiểu buổi tập" trong tuỳ chọn nâng cao, tham số hiện theo kiểu.

## Tiêu chí
- Tiêu chí tổng #8.
- Run–walk 4:1 cho tỉ lệ thời gian đi bộ 18–22%.
