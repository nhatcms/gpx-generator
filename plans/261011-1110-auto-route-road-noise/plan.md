# Tự vẽ tuyến trong vùng đang xem và nhiễu GPS theo loại đường

Trạng thái: **hoàn thành** (2026-10-11). Một phase, triển khai trực tiếp.

## Kết quả mong muốn

Người dùng kéo bản đồ tới khu đã chạy, nhập quãng đường và thời gian, bấm một
nút; phần mềm tự dựng một vòng chạy theo đường thật dài xấp xỉ quãng đường
đó và nằm trong vùng đang xem. Nhiễu GPS trên file sinh ra khác nhau theo
từng đoạn đường: đại lộ thoáng gần như không nhiễu, hẻm nhỏ nhiễu mạnh — không
còn tình trạng đường thẳng thoáng mà nhiễu, hẻm lại thẳng tắp.

## Ràng buộc

- Không thêm dịch vụ ngoài hay API key mới. Dữ liệu loại đường lấy từ
  `extra_info: waytype` của OpenRouteService, đã có trong cùng lời gọi routing.
  `green`/`noise` của ORS thăm dò thực tế ở Sài Gòn chỉ trả hằng số — không dùng.
- Lõi `src/core` vẫn thuần TypeScript, không gọi mạng; phần gọi engine nằm ở
  `src/services`.
- Giữ nguyên hợp đồng `ActivityParams.noisePreset` (chuỗi); thêm giá trị
  `auto`. Các preset cũ vẫn hoạt động y hệt.
- Không điểm nào lệch khỏi đường quá 15m (tiêu chí chấp nhận số 4 của kế hoạch gốc).
- Mỗi lần tự vẽ tốn tối đa 5 lượt tìm đường (quota 40 lượt/phút).

## Không làm

- Không chọn vùng bằng kéo khung chữ nhật — vùng là khung nhìn hiện tại.
- Không dùng dữ liệu nhà cửa (Overpass) để ước lượng chiều cao hai bên đường.
- Không tô màu tuyến theo loại đường trên bản đồ.

## Tiêu chí chấp nhận

| # | Tiêu chí | Kiểm bằng |
|---|---|---|
| 1 | Tuyến tự vẽ nằm trong vùng, lệch quãng đường ≤3% với engine giả có hệ số đường vòng 1,1–1,6 | `tests/auto-route.test.ts` |
| 2 | Vùng nhỏ thì lặp vòng (≤4) và cảnh báo; không snap được thì rút dạng khác | `tests/auto-route.test.ts`, `tests/loop-planner.test.ts` |
| 3 | Trên tuyến nửa đại lộ nửa hẻm, RMS ngang trục ở hẻm ≥1,8 lần đại lộ, chuỗi liên tục | `tests/road-environment.test.ts` |
| 4 | Ranh giới hai đoạn chuyển dần, không nhảy bậc | `tests/road-environment.test.ts` |
| 5 | Preset `auto` qua được toàn bộ chuỗi sinh, quãng đường lệch <1% | `tests/generate.test.ts` |
| 6 | ORS trả `waytype`, adapter trải thành tên theo điểm | `tests/routing.test.ts`, thăm dò thật qua proxy |

## File

- `src/core/models/road-environment.ts` — bảng môi trường theo loại đường, gán theo trackpoint, làm mượt ranh giới.
- `src/core/models/gps-noise.ts` — nhận tham số theo từng điểm; `maxOffset` theo môi trường.
- `src/core/loop-planner.ts` — hình học vòng chạy trong vùng.
- `src/services/routing/auto-route.ts` — vòng lặp gọi engine và hiệu chỉnh bán kính.
- `src/services/routing/openrouteservice.ts` — yêu cầu và parse `waytype`.
- `src/core/generate.ts` — chế độ `auto`; vòng hiệu chỉnh quãng đường dùng dây cung và giữ vòng tốt nhất.
- `src/components/MapEditor.tsx`, `ActivityForm.tsx`, `App.tsx`, `hooks/useAutoRoute.ts` — nút tự vẽ, theo dõi khung nhìn, vẽ vệt GPS đã sinh.

## Rủi ro và lùi lại

- Hệ số đường vòng khác xa 1,25 ở khu phố lạ: vòng hiệu chỉnh sửa; sai lệch
  còn lại được báo trong cảnh báo.
- Cache route đổi phiên bản khoá (v2) để bản cũ thiếu `wayTypes` không được
  dùng lại; cache cũ chỉ bị bỏ, không cần xoá tay.
- Lùi lại: chọn một preset cố định trong *Tuỳ chọn nâng cao* là trở về hành vi cũ.
