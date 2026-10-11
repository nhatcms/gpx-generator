# GPX Activity Generator

Ứng dụng web chạy local sinh file `.GPX` cho hoạt động chạy bộ và đạp xe, với
đường đi bám theo đường thật, pace biến thiên theo sinh lý, và nhiễu GPS đúng
mô hình vật lý.

Thiết kế cho trường hợp **tái tạo một buổi tập đã thực sự diễn ra nhưng mất dữ
liệu** — đồng hồ hết pin, mất tín hiệu, quên bấm ghi. Giao diện lấy các thông
số bạn đã biết (quãng đường thực tế, thời gian thực tế, tuyến đã chạy) làm đầu
vào bắt buộc; phần sinh dữ liệu chỉ lấp đầy những gì đồng hồ đáng lẽ đã ghi.

## Chạy

```bash
npm install
cp .env.example .env.local
# Dán khoá OpenRouteService vào ORS_API_KEY trong .env.local
npm run dev
```

Mở http://localhost:5173. Cần đúng một API key: đăng ký miễn phí tại
https://openrouteservice.org/dev/#/signup (gói miễn phí 2000 lượt tìm
đường/ngày). Elevation dùng OpenTopoData công cộng, tile dùng OpenStreetMap —
cả hai không cần khoá. Khoá ORS chỉ nằm phía dev server (proxy gắn vào
request), không bao giờ vào bundle client.

## Dùng

1. Vẽ tuyến theo một trong hai cách:
   - **Tự chấm**: click trên bản đồ để thêm điểm. Sau điểm thứ hai, đường tự
     bám vào lối đi thật. Kéo điểm để di chuyển, click vào điểm để xoá, click
     trên đường để chèn điểm vào giữa.
   - **Tự vẽ**: kéo bản đồ tới khu bạn đã chạy, nhập quãng đường, rồi bấm
     **Tự vẽ tuyến … km trong vùng đang xem**. Phần mềm dựng một vòng khép kín
     theo đường thật, dài xấp xỉ quãng đường bạn nhập và nằm trong vùng đang
     xem. Chấm sẵn một điểm nếu muốn chọn chỗ xuất phát; không thì vòng lấy
     tâm màn hình làm tâm. Vùng nhỏ so với quãng đường thì tuyến lặp nhiều
     vòng giống nhau (tối đa 4) và báo cho bạn biết. Mỗi lần bấm tốn tối đa 5
     lượt tìm đường; đổi hạt giống để ra vòng khác. Kết quả là các điểm
     thường — bạn vẫn kéo, xoá, chèn như tự chấm.
2. Nhập loại hoạt động, ngày giờ, quãng đường và thời gian bạn còn nhớ.
3. Môi trường GPS trong *Tuỳ chọn nâng cao* mặc định là **tự động theo loại
   đường**: mỗi đoạn tuyến mang môi trường của loại đường nó đi qua (xem bên
   dưới). Chỉ chọn một preset cố định khi bạn biết chắc cả tuyến cùng một
   môi trường.
4. Nhấn **Tạo file GPX**, xem biểu đồ pace và elevation, đối chiếu bảng tóm
   tắt với con số bạn nhập, rồi tải xuống.
5. Tải lên Strava: dấu **+** ở góc trên bên phải → *Tải tệp lên* → chọn file.

Phiên làm việc dở được lưu vào `localStorage`, mở lại trang là khôi phục.

## Lệnh

| Lệnh | Việc |
|---|---|
| `npm run dev` | Dev server |
| `npm test` | Toàn bộ test |
| `npm run typecheck` | Kiểm tra kiểu |
| `npm run build` | Build production |
| `npm run demo:gpx` | Sinh file GPX mẫu từ dữ liệu cứng |
| `npm run smoke:services` | Gọi API thật, kiểm tra routing và elevation |
| `npm run analyze:gpx -- <file>` | Phân tích đặc trưng thống kê một file GPX |
| `npm run compare:stats -- <thật> <sinh>` | Đối chiếu hai file |
| `npm run check:deviation -- <file>` | Kiểm tra độ lệch khỏi đường bộ |
| `npm run cache:clear` | Xoá cache route và elevation |

## Kiến trúc

```
Trình duyệt (React + Vite + MapLibre GL)
  │
  ├── src/core/        Lõi sinh dữ liệu, TypeScript thuần
  │                    Không import React, MapLibre hay DOM — test được bằng
  │                    Vitest không cần trình duyệt. Có test chặn ranh giới này.
  │
  ├── src/services/    Adapter dịch vụ ngoài, đổi backend bằng biến môi trường
  │
  └── src/components/  Giao diện
         │
         │ (Vite dev proxy — tránh CORS, giấu API key)
         ▼
  OpenRouteService (routing + surface) · OpenTopoData (elevation) · OpenStreetMap (tile)
```

Routing dùng profile `foot-walking` cho chạy bộ và `cycling-regular` cho đạp
xe. Response của ORS kèm loại mặt đường (`extra_info: surface`); mô hình pace
dùng nó làm hệ số ma sát — chạy trên cát/cỏ chậm hơn nhựa, đạp trên sỏi tăng
hệ số cản lăn Crr (xem `src/core/models/surface.ts`). Response cũng kèm loại
đường (`extra_info: waytype`, suy từ tag `highway` của OSM); mô hình nhiễu
GPS dùng nó để chọn môi trường cho từng đoạn (xem phần dưới).

Tự vẽ tuyến (`src/core/loop-planner.ts` cho hình học,
`src/services/routing/auto-route.ts` cho vòng lặp gọi engine) không cần API
riêng: nó đặt ba điểm trung gian trên một đường tròn, hỏi engine đường thật
nối chúng, so quãng đường đo được với mục tiêu rồi co/giãn bán kính, tối đa
5 lượt. Lượt cuối đã nằm trong cache nên khi các điểm được đưa vào trình vẽ,
bước tìm đường thường không tốn thêm lượt gọi nào.

Chuỗi xử lý trong lõi, **thứ tự là ràng buộc chứ không phải tuỳ chọn**:

```
tuyến đã snap
  → làm mượt elevation (Savitzky–Golay)
  → tính độ dốc
  → mô hình pace (Minetti cho chạy, phương trình công suất cho đạp)
  → chèn khoảng dừng
  → lượng tử hoá về lưới giây chẵn (nội suy toạ độ)
  → nhiễu GPS (Ornstein–Uhlenbeck dị hướng + cú nảy đa đường)
  → làm mượt lại elevation
  → RDP thinning (giữ nguyên các khoảng dừng)
  → đo quãng đường, hiệu chỉnh, lặp lại nếu cần
  → ghi GPX
```

Ba chỗ đảo thứ tự sẽ phá kết quả, và mỗi chỗ đều có test chặn:

- **Làm mượt elevation trước khi tính độ dốc.** Dữ liệu DEM thô cho độ dốc giả
  hàng chục phần trăm giữa hai điểm cách nhau vài mét.
- **Lượng tử hoá thời gian trước khi thêm nhiễu.** Nội suy tuyến tính giữa hai
  điểm đã nhiễu sẽ làm phẳng chính phần nhiễu vừa thêm.
- **Đo quãng đường sau RDP.** Nhiễu làm tăng quãng đường đo được, thinning làm
  giảm; chỉ đo trên chuỗi cuối cùng mới đúng.

## Vì sao không dùng nhiễu Gauss trắng

Đây là điểm kỹ thuật quan trọng nhất, và là chỗ hầu hết công cụ sinh GPX làm
sai. Nhiễu GPS thật **có tương quan theo thời gian**: nguyên nhân gây lệch —
hình học vệ tinh, trễ tầng điện ly, phản xạ đa đường — thay đổi theo thang
hàng chục giây, không phải từng giây.

Dùng nhiễu độc lập cho từng điểm thì tốc độ tức thời giữa hai điểm liên tiếp
nhảy loạn, và Strava hiển thị thành biểu đồ pace răng cưa dày đặc mà không máy
GPS nào tạo ra. Dự án dùng quá trình **Ornstein–Uhlenbeck**, có hai bổ sung
đặc trưng cho môi trường đô thị: nhiễu **dị hướng** (lệch ngang qua đường
nhiều hơn dọc theo đường, vì tường nhà nằm hai bên) và **cú nảy đa đường**
(vị trí nhảy vài mét rồi hồi lại trong một hai giây).

## Nhiễu theo loại đường, không theo một preset cho cả tuyến

Một buổi chạy trong phố đi qua nhiều môi trường: đại lộ thoáng, đường cấp
quận, rồi rẽ vào hẻm 4m giữa nhà 4–5 tầng. Máy GPS ghi khác hẳn ở từng đoạn:
trên đại lộ vệt gần như thẳng với trôi chậm vài mét; trong hẻm vệt lắc ngang
và thỉnh thoảng nảy vào tận trong nhà. Một preset cho cả tuyến cho ra đúng
điều phi lý — đường thẳng thoáng mà nhiễu, hẻm nhỏ lại thẳng tắp.

Chế độ tự động (`src/core/models/road-environment.ts`) gán cho mỗi trackpoint
môi trường của đoạn đường nó đang đi qua, theo `waytype` của ORS: trục chính
(`state_road`) gần như trời quang, đường cấp quận (`road`) vừa, vỉa hè và lối
đi bộ (`footway`) sát tường hơn, hẻm và đường nội bộ (`street`) nhiễu mạnh và
đa đường dày. Biên độ, mức dị hướng ngang trục, tần suất cú nảy và cả ngưỡng
kéo về (hẻm được nới tới 15m) đều tăng đơn điệu theo thứ tự đó. Ở ranh giới
hai đoạn, biên độ chuyển dần trong khoảng ±20 giây — bộ lọc trong máy thu cần
chừng đó thời gian để tin tín hiệu mới — nhưng quá trình OU bên dưới vẫn là
một chuỗi liên tục duy nhất nên không có bước nhảy vị trí. Đoạn thiếu dữ liệu
loại đường dùng preset ngoại ô, và nếu quá nửa tuyến thiếu thì bảng tóm tắt
sẽ cảnh báo.

ORS còn có chỉ số `green` và `noise` (độ phủ xanh, tiếng ồn), nhưng thăm dò
thực tế trên tuyến ở Sài Gòn chỉ trả về một hằng số cho cả tuyến — không có
dữ liệu cho Việt Nam — nên không dùng.

Vệt GPS đã sinh được vẽ mảnh màu xanh đè lên tuyến trên bản đồ, để bạn phóng
to và thấy ngay đoạn nào nhiễu mạnh, đoạn nào nhẹ trước khi tải lên.

Chi tiết trong `plans/261011-0905-gpx-activity-generator/` và
`plans/261011-1110-auto-route-road-noise/`.

## Tài liệu

- [`docs/validation-report.md`](docs/validation-report.md) — kết quả kiểm
  chứng, các lỗi đã phát hiện, và những gì còn cần bạn tự kiểm.

## Giới hạn

- Dữ liệu sinh trắc (nhịp tim, cadence) **tắt mặc định**. Đây là dữ liệu bạn
  không có cách nào biết giá trị thật, và một file GPX không có nhịp tim hoàn
  toàn bình thường.
- API elevation công cộng giới hạn **1000 điểm/ngày**, tức khoảng 5 tuyến 10km.
  Cache theo lưới giúp các tuyến đã hỏi không tốn thêm quota.
- OpenRouteService gói miễn phí giới hạn **2000 lượt tìm đường/ngày, 40
  lượt/phút** — debounce và cache route giữ mức dùng thấp hơn nhiều.
- Tuyến qua cầu lớn hoặc hầm chui cho elevation sai (DEM trả cao độ đáy sông
  hoặc đỉnh đồi phía trên). Nằm ngoài phạm vi; sửa tay hoặc đổi tuyến.

## Lưu ý về mục đích sử dụng

Dự án này dành cho việc tái tạo buổi tập đã thực sự diễn ra nhưng mất dữ liệu.

Dùng file sinh ra cho bảng xếp hạng, challenge có giải thưởng, hay bất kỳ hình
thức ganh đua nào vi phạm điều khoản dịch vụ của Strava và có thể dẫn tới khoá
tài khoản. Kế hoạch này không tối ưu cho việc đó, và tôi khuyến nghị không
dùng theo hướng ấy.
