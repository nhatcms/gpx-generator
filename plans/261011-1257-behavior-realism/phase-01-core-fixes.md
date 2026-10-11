---
phase: 1
title: Sửa nền lõi — tra theo quãng đường, hiệu năng, hội tụ
status: done
depends_on: []
owns:
  - src/core/generate.ts
  - src/core/geo.ts
  - src/core/models/gps-noise.ts
  - src/core/models/resample.ts
  - src/core/models/random.ts
  - src/core/gpx/parse.ts
  - tests/generate.test.ts
  - tests/gps-noise.test.ts
  - tests/geo.test.ts
  - tests/performance.test.ts
---

# Phase 1 — Sửa nền lõi

## Mục tiêu

Mọi thứ phase sau xây lên trên chuỗi sinh hiện tại. Phase này sửa những chỗ
làm sai kết quả hoặc làm chuỗi sinh quá chậm để dùng được.

## Các bước

### 1.1 Chia đều tuyến theo mét trước bước 1

`generateActivity` nhận tuyến ORS với mật độ điểm bất kỳ. Thêm
`densifyRoute(route, step = 2)` trong `geo.ts`: nội suy thêm điểm sao cho
không đoạn nào dài hơn `step` mét, giữ nguyên các đỉnh gốc (không làm mất góc
cua thật), mang theo `surface`/`wayType` của đoạn chứa nó.

Sau bước này:
- `smoothElevation` dùng cửa sổ quy đổi từ mét (`windowMeters = 30`) thay vì
  15 điểm.
- `gradeAt`, `surfaceAt` tra theo quãng đường bằng tìm nhị phân trên
  `distances` (helper `indexAtDistance`), không dựa vào giả định cách đều —
  để đúng cả khi phase sau đổi bước chia.
- `applyBiometrics` tra độ dốc theo quãng đường tích luỹ, cùng helper.
- Dao động pace OU sinh theo **thời gian** như thiết kế (τ = 60 s) nhưng tra
  theo thời gian ước lượng `d / baseSpeed`, không theo tỉ lệ quãng đường.

### 1.2 Kẹp nhiễu theo cửa sổ — O(n)

`addGpsNoise` nhận thêm `alongDistances?: number[]` (quãng đường dọc tuyến của
từng trackpoint, `resample` trả về). Khi có, chỉ xét các đoạn tuyến nằm trong
`[d − W, d + W]` với `W = limit + 25 m`, tìm bằng con trỏ đơn điệu. Thêm
`distanceToPolylineRange(point, polyline, from, to)` trong `geo.ts`.

### 1.3 Luồng ngẫu nhiên độc lập

Hiện các chuỗi along/cross/vertical/multipath rút nối tiếp từ một RNG: số điểm
đổi một chút thì toàn bộ nhiễu đổi, vòng hiệu chỉnh dao động. Thêm
`deriveRng(seed, stream: string)` (băm FNV-1a của tên luồng trộn với hạt
giống), mỗi chuỗi một luồng. Quá trình OU sinh từ đầu chuỗi nên tiền tố ổn
định khi n đổi.

### 1.4 Vòng hiệu chỉnh

- Đưa ra khỏi vòng lặp những gì không đổi: `buildPaceVariation`, `bikeParams`,
  tham số `progressFactor`.
- ~~Đoán `travelFraction` vòng 2 từ tỉ lệ phồng~~ — không cần: cập nhật tỉ lệ
  sẵn có đã làm đúng việc này. Thay vào đó (phát hiện khi làm phase 4): tốc độ
  nền tính theo phần tuyến thật sự đi, để hai hệ số hiệu chỉnh không kéo nhau.
- Chế độ elapsed: thời gian dừng lấy từ kết quả resample thực tế (dừng nằm
  sau điểm cắt bị bỏ); sai số thời gian so trên đúng đại lượng người dùng
  nhập.

### 1.5 Nhỏ

- `parse.ts`: thời gian GPX không có múi giờ coi là UTC.
- `random.ts`: hạt giống không nguyên được băm thay vì cắt.
- Test `generate` đặt `testTimeout` hợp lý; thêm `tests/performance.test.ts`.

## Tiêu chí

- Tiêu chí tổng #1, #2, #3.
- Toàn bộ test cũ xanh (một số test kiểm con số tuyệt đối có thể cần cập nhật
  vì chuỗi ngẫu nhiên đổi — chỉ cập nhật ngưỡng, không nới tiêu chí).
