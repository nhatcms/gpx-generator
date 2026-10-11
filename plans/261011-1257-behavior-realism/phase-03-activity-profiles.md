---
phase: 3
title: Hồ sơ hành vi theo môn
status: done
depends_on: [1]
owns:
  - src/core/activities/*
  - src/core/types.ts
  - src/core/generate.ts
  - src/core/gpx/writer.ts
  - src/state/format.ts
  - tests/activities.test.ts
---

# Phase 3 — Hồ sơ hành vi theo môn

## Mục tiêu

Thay nhánh `if (mode === 'run')` bằng một hồ sơ dữ liệu cho mỗi môn. Phase này
**không đổi hành vi**: chạy và đạp xe cho ra đúng kết quả cũ với cùng hạt giống.

## Thiết kế

```ts
interface ActivityProfile {
  key: ActivityMode;
  label: string;                // "Chạy bộ"
  family: 'foot' | 'cycle';
  gpxType: string;              // running | cycling | walking | hiking
  speed: SpeedModel;            // minetti | tobler | power (+ trần trợ lực)
  surfaceModel: 'run' | 'bike'; // bảng hệ số mặt đường
  progress: { warmupDistance; warmupPenalty; defaultFatigue };
  paceVariation: { sd; tau };
  stops: StopParams;
  locomotion?: LocomotionParams;   // phase 4
  kinematics: KinematicParams;     // phase 4
  trajectory: TrajectoryParams;    // phase 4
  cadence: CadenceModel;           // phase 7
  reasonableSpeed: [min, max];     // m/s, cho kiểm tra form
}
```

- `src/core/activities/index.ts` — `ACTIVITY_PROFILES`, `getProfile(mode)`.
- `src/core/activities/speed.ts` — `speedAtGrade(profile, effortSpeed, grade, surface)`
  hợp nhất Minetti và công suất.
- `generate.ts`, `writer.ts`, `format.ts`, `store.ts` tra hồ sơ thay vì so chuỗi.
- Ánh xạ profile ORS ở lại `services/routing` (lõi không biết ORS).

## Tiêu chí
- Test snapshot: với 3 tuyến × 2 môn × 2 hạt giống, đầu ra trước và sau
  refactor trùng từng trackpoint.
