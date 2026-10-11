# Mô phỏng đúng hành vi người tập — sửa nền, quỹ đạo người, nhiều môn

Trạng thái: **hoàn thành** (2026-10-11). Còn mở: đo `check:deviation` trên tuyến thật khi có khoá ORS.

## Bối cảnh

Rà soát toàn bộ dự án sau khi hoàn thành hai kế hoạch trước cho thấy ba nhóm vấn đề:

1. **Lỗi nền làm sai kết quả.** Độ dốc, mặt đường, dao động pace và sinh trắc
   tra theo *chỉ số điểm* thay vì *quãng đường* — trong khi điểm của ORS dày ở
   khúc cua, thưa ở đoạn thẳng. Đo trên cùng một tuyến, chỉ đổi mật độ điểm mà
   pace đoạn leo dốc lệch ~30%. Bước kẹp nhiễu GPS quét toàn tuyến cho mỗi
   trackpoint: marathon mất 39 giây, treo giao diện.
2. **Hành vi người chưa được mô phỏng.** Khung đường đi là đường gấp khúc trên
   tim đường; nét "tự nhiên" duy nhất đến từ nhiễu GPS. Người thật đi trên vỉa
   hè hoặc lề phải, vào cua theo cung tròn, lắc ngang, né vật cản, tăng giảm
   tốc dần, chuyển sang đi bộ ở dốc gắt. Chỉ có hai môn, mỗi môn một nhánh `if`.
3. **Lỗi dịch vụ và giao diện.** Request routing cũ ghi đè trạng thái mới,
   elevation không huỷ được và đốt quota, chèn waypoint sai chỗ, sinh trắc tự
   bật lại sau khi tải lại trang, phiên lưu hỏng gây màn hình trắng.

## Kết quả mong muốn

File GPX sinh ra phản ánh **hai lớp tách bạch**:

```
Lớp 1 — người đi thế nào       Lớp 2 — máy đo thế nào (đã có)
  vị trí ngang trên đường         trôi OU dị hướng
  bo cua, quay đầu                cú nảy đa đường
  lắc ngang, né vật cản           môi trường theo loại đường
  tăng/giảm tốc, tốc độ cua
  chuyển kiểu di chuyển
  cấu trúc buổi tập, mệt
  nhịp tim/cadence theo nỗ lực
```

cho tám môn: chạy bộ, chạy trail, đi bộ, leo núi, đạp xe, đạp xe đường
trường, xe đạp địa hình, xe đạp điện — mỗi môn là một hồ sơ hành vi, không phải
một nhánh `if`.

## Ràng buộc

- Lõi `src/core` vẫn thuần TypeScript, không React, không DOM, không gọi mạng.
- Không thêm dịch vụ ngoài hay API key mới. Mọi dữ liệu đường lấy từ response
  ORS đã có (`waytype`, `surface`); profile ORS mới (`foot-hiking`,
  `cycling-road`, `cycling-mountain`, `cycling-electric`) cùng một khoá.
- Giữ tương thích: khoá môn `run`, `bike` giữ nguyên ý nghĩa; phiên cũ trong
  localStorage và cache route cũ vẫn mở được hoặc bị bỏ qua có kiểm soát.
- Thứ tự chuỗi xử lý của README vẫn là ràng buộc; bước mới chèn vào đúng chỗ
  (xem phase 4).
- Mọi phase kết thúc với `npm run typecheck` sạch và `npm test` xanh.
- Sinh trắc vẫn **tắt mặc định**.

## Không làm

- Không tinh chỉnh tham số nhằm vượt qua cơ chế phát hiện file tổng hợp của
  Strava. Tham số hành vi lấy từ tài liệu sinh lý/vận động, không từ việc dò
  thuật toán của bên thứ ba.
- Không thêm bơi, chèo thuyền, trượt patin — mô hình vật lý khác hẳn.
- Không lấy bề rộng đường hay đèn tín hiệu từ Overpass — ước lượng theo
  `waytype`. Có thể bổ sung sau.
- Không xử lý tuyến cắt kinh tuyến 180°.
- Không nâng major version vite/vitest/typescript trong kế hoạch này.

## Các phase

| # | Phase | Phụ thuộc | File chính |
|---|---|---|---|
| 1 | [Sửa nền lõi](phase-01-core-fixes.md) | — | `generate.ts`, `gps-noise.ts`, `geo.ts`, `resample.ts` |
| 2 | [Sửa dịch vụ, giao diện, tooling](phase-02-services-ui.md) | 1 | `hooks/*`, `services/*`, `components/*`, `store.ts` |
| 3 | [Hồ sơ hành vi theo môn](phase-03-activity-profiles.md) | 1 | `core/activities/*`, `generate.ts` |
| 4 | [Quỹ đạo người và động học](phase-04-trajectory-kinematics.md) | 3 | `core/models/trajectory.ts`, `core/models/kinematics.ts` |
| 5 | [Thêm môn](phase-05-new-activities.md) | 3, 4 | `core/activities/*`, `openrouteservice.ts`, UI |
| 6 | [Cấu trúc buổi tập và phân bổ sức](phase-06-workouts.md) | 3 | `core/models/workout.ts`, UI |
| 7 | [Sinh trắc theo nỗ lực](phase-07-biometrics.md) | 3, 6 | `core/models/biometrics.ts`, UI |
| 8 | [Tài liệu](phase-08-docs.md) | tất cả | `README.md`, `docs/`, `plans/` |

## Tiêu chí chấp nhận tổng

| # | Tiêu chí | Kiểm bằng |
|---|---|---|
| 1 | Cùng một tuyến, đổi mật độ điểm (đều 2m ↔ thưa 25m ở đoạn dốc) thì thời gian đoạn dốc lệch < 3% | `tests/generate.test.ts` |
| 2 | Marathon (42km, 8.4k điểm route) sinh trong < 3 s trên Node | `tests/performance.test.ts` |
| 3 | 25 hạt giống, nhiễu `auto`, có dừng: ≥ 23/25 hội tụ trong ngưỡng 0,5%/1% | `tests/generate.test.ts` |
| 4 | Trước nhiễu, gia tốc hướng tâm v·ω không vượt 1,5 × giới hạn của môn (không có góc gập); bán kính quay ≥ sàn của môn | `tests/trajectory.test.ts` |
| 5 | Gia tốc dọc trục (trước nhiễu) nằm trong giới hạn của hồ sơ môn, ±10% | `tests/kinematics.test.ts` |
| 6 | Trên tuyến đi–về, hai chiều cách nhau ≥ 2 m (đi hai bên đường) và quay đầu là cung chứ không là mũi nhọn | `tests/trajectory.test.ts` |
| 7 | Tám môn đều sinh được, đạt tiêu chí quãng đường và thời gian | `tests/activities.test.ts` |
| 8 | Buổi interval 6×800m cho ra đúng 6 đoạn nhanh nhận ra được trên chuỗi tốc độ | `tests/workout.test.ts` |
| 9 | Nhịp tim trễ sau thay đổi nỗ lực (đỉnh tương quan chéo ở trễ 15–60 s), giảm khi dừng | `tests/biometrics.test.ts` |
| 10 | Request route/elevation cũ không bao giờ ghi đè trạng thái mới | `tests/ui-state.test.ts`, review |

## Rủi ro và lùi lại

| Rủi ro | Ảnh hưởng | Giảm thiểu |
|---|---|---|
| Lớp quỹ đạo làm vòng hiệu chỉnh quãng đường khó hội tụ | Lệch quãng đường | Phase 1 sửa hội tụ trước; quỹ đạo dựng một lần, không phụ thuộc `travelFraction` |
| Dịch lề + nhiễu vượt ngưỡng lệch đường | Điểm rơi vào nhà | Nhiễu kẹp quanh quỹ đạo người; thêm kẹp hành lang quanh tim đường theo bề rộng ước lượng |
| Đổi chuỗi sinh làm file khác với cùng hạt giống | Không tái lập file cũ | Ghi rõ trong README: hạt giống chỉ tái lập trong cùng phiên bản |
| Phạm vi lớn | Dở dang | Mỗi phase độc lập, xanh test trước khi sang phase sau |
