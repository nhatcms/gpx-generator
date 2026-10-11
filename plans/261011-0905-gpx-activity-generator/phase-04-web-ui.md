---
phase: 4
title: Giao diện web — vẽ route, nhập tham số, xem trước
status: pending
depends_on: [2, 3]
owns:
  - src/App.tsx
  - src/components/MapEditor.tsx
  - src/components/ActivityForm.tsx
  - src/components/PreviewCharts.tsx
  - src/components/ExportPanel.tsx
  - src/hooks/useRoute.ts
  - src/hooks/useGeneration.ts
  - src/state/store.ts
  - src/styles/
---

# Phase 4 — Giao diện web

## Mục tiêu

Một trang duy nhất nơi người dùng vẽ tuyến đường, nhập các thông số đã biết về buổi tập, xem
trước kết quả, và tải file GPX xuống. Toàn bộ quy trình dưới 2 phút (tiêu chí chấp nhận số 7).

## Nguyên tắc thiết kế

Ứng dụng này phục vụ **tái tạo một buổi tập đã thực sự diễn ra**. Điều đó định hình giao diện
theo một cách cụ thể: các trường nhập liệu hỏi về *những gì bạn còn nhớ*, chứ không mời bạn
chọn một con số tuỳ ý.

Cụ thể, nhãn các trường viết theo hướng "Bạn đã chạy bao xa?" thay vì "Chọn quãng đường", và
form yêu cầu quãng đường cùng thời gian làm đầu vào bắt buộc. Phần mềm chỉ lấp đầy những gì
đồng hồ đáng lẽ đã ghi: chuỗi toạ độ theo thời gian.

Bố cục ba vùng, không có bước chuyển trang:

```
┌───────────────────────────────┬──────────────────────┐
│                               │  Thông số buổi tập   │
│                               │                      │
│       Bản đồ (MapLibre)       │  Loại:  [Chạy ▾]     │
│                               │  Ngày:  [__________] │
│   Click để thêm điểm.         │  Giờ:   [__:__]      │
│   Kéo để di chuyển.           │  Quãng: [___] km     │
│   Đường tự bám vào lối đi.    │  T.gian:[__:__:__]   │
│                               │                      │
│                               │  ▸ Tuỳ chọn nâng cao │
├───────────────────────────────┤                      │
│  Biểu đồ pace                 │                      │
│  Biểu đồ elevation            │  [ Tạo file GPX ]    │
└───────────────────────────────┴──────────────────────┘
```

## Các bước

### 4.1 Trạng thái ứng dụng — `src/state/store.ts`

Dùng `useReducer` với một reducer duy nhất, không thêm thư viện quản lý trạng thái. Quy mô
ứng dụng không biện minh cho Redux hay Zustand.

```typescript
interface AppState {
  waypoints: GeoPoint[];
  route: RoutePoint[] | null;
  params: ActivityParams;
  generated: Activity | null;
  status: 'idle' | 'routing' | 'elevating' | 'generating' | 'error';
  error: string | null;
}
```

Lưu `waypoints` và `params` vào `localStorage` sau mỗi thay đổi, có debounce 500ms. Khi mở
lại trang, khôi phục phiên làm việc dở. Không lưu `route` và `generated` vì chúng tính lại
được và chiếm nhiều dung lượng.

### 4.2 Trình soạn bản đồ — `src/components/MapEditor.tsx`

MapLibre GL với nguồn tile cấu hình từ phase 2.

Các thao tác:

- **Click trên bản đồ** thêm waypoint. Sau điểm thứ hai, tự gọi routing và vẽ đường đã snap.
- **Kéo marker** di chuyển waypoint, gọi lại routing khi thả (không gọi trong lúc kéo).
- **Click vào marker** xoá nó.
- **Click vào đường** chèn một waypoint mới vào giữa, tại vị trí đó.
- **Nút đóng vòng** thêm điểm cuối trùng điểm đầu — tiện cho các tuyến chạy vòng.

Hiển thị hai lớp đường: đường đã snap (nét đậm, màu chính) và các đoạn thẳng nối waypoint
khi routing đang chạy hoặc thất bại (nét đứt, màu xám). Phân biệt rõ hai thứ này quan trọng
— người dùng phải thấy ngay khi nào đường chưa bám vào lối đi thật.

Chống gọi API dồn dập: debounce 300ms sau thao tác cuối, và huỷ request cũ bằng
`AbortController` khi có thao tác mới.

**Nhập file GPX có sẵn.** Nếu bạn có file GPX hỏng (mất đoạn giữa, thiếu timestamp), cho
phép tải lên và dùng làm điểm khởi đầu thay vì vẽ lại. Đọc các trackpoint, hiển thị lên bản
đồ, rồi áp dụng `trace_route` của Valhalla (phase 2) để snap lại vào mạng đường. Đây là
trường hợp dùng sát nhất với mục đích của bạn.

### 4.3 Form thông số — `src/components/ActivityForm.tsx`

**Các trường chính:**

| Trường | Kiểu | Ghi chú |
|---|---|---|
| Loại hoạt động | Chọn | Chạy bộ / Đạp xe |
| Ngày | Date | Mặc định hôm nay |
| Giờ bắt đầu | Time | Giờ địa phương, chuyển sang UTC khi ghi file |
| Quãng đường | Số, km | Hiển thị quãng đường của tuyến đã vẽ làm gợi ý |
| Thời gian | hh:mm:ss | Kèm chọn "thời gian di chuyển" hay "tổng thời gian" |
| Tên hoạt động | Text | Gợi ý theo giờ: "Chạy buổi sáng", "Đạp xe buổi chiều" |

Hiển thị pace trung bình tính được ngay dưới hai trường quãng đường và thời gian, cập nhật
tức thì. Nếu pace rơi ngoài khoảng hợp lý (chạy nhanh hơn 2:30/km hoặc chậm hơn 12:00/km),
hiện cảnh báo nhẹ — không chặn, vì có thể là chạy trail hoặc đi bộ.

Phân biệt **thời gian di chuyển** và **tổng thời gian** là chi tiết quan trọng mà hầu hết
công cụ bỏ qua. Strava hiển thị cả hai, và nếu bạn nhập 50 phút rồi file sinh ra có tổng
thời gian 50 phút kèm 5 phút dừng, thì moving time chỉ còn 45 phút — lệch với con số bạn nhớ.

**Tuỳ chọn nâng cao** (mặc định thu gọn):

- Môi trường GPS: trống trải / công viên / ngoại ô / phố cao tầng / rừng cây — chọn preset
  nhiễu. Đây là tuỳ chọn ảnh hưởng nhiều nhất tới vẻ chân thực của file trong phạm vi sử
  dụng của dự án, nên để nó đứng đầu danh sách. Preset quyết định cả biên độ trôi nền, mức
  dị hướng ngang trục, lẫn tần suất cú nảy đa đường — ba thứ đi liền nhau theo môi trường,
  người dùng không chỉnh riêng từng cái.
- Thiết bị: Garmin / Wahoo — ảnh hưởng creator string, phương ngữ extension, và ngưỡng
  thinning mặc định. Ba thứ này đi liền nhau trong hồ sơ thiết bị, người dùng không chọn
  riêng từng cái.
- Hệ số mệt mỏi: thanh trượt từ −5% (negative split) tới +8%.
- Ngưỡng thinning RDP: mặc định lấy từ hồ sơ thiết bị, chỉnh được trong khoảng 0–3m. Đặt 0
  thì ghi đủ mọi điểm mỗi giây.
- Mô phỏng dừng đèn đỏ: bật/tắt.
- Nhịp tim: tắt mặc định. Khi bật, nhập nhịp trung bình và tối đa.
- Cadence: tắt mặc định. Khi bật, nhập giá trị trung bình.
- Hạt giống ngẫu nhiên: số, có nút tạo lại. Cho phép tái lập đúng file cũ.

Để nhịp tim và cadence **tắt mặc định** là lựa chọn có chủ đích: đây là dữ liệu sinh trắc mà
bạn không có cách nào biết được giá trị thật, và một file GPX không có nhịp tim hoàn toàn
bình thường (nhiều người chạy không đeo dây đo). Bịa ra một chuỗi nhịp tim có vẻ hợp lý
nhưng sai sẽ làm dữ liệu huấn luyện dài hạn của bạn nhiễu.

### 4.4 Biểu đồ xem trước — `src/components/PreviewCharts.tsx`

Hai biểu đồ uPlot xếp chồng, chung trục hoành (quãng đường):

**Biểu đồ pace.** Trục tung đảo ngược (pace nhanh ở trên, theo quy ước Strava). Đơn vị
phút/km cho chạy, km/h cho đạp. Đánh dấu các khoảng dừng bằng dải xám.

**Biểu đồ elevation.** Vùng tô dưới đường. Hiển thị tổng leo dốc và độ cao thấp nhất/cao nhất.

Di chuột trên biểu đồ làm nổi bật vị trí tương ứng trên bản đồ, và ngược lại.

Đây là nơi bạn kiểm tra kết quả trước khi tải xuống. Một biểu đồ pace trông đúng là tiêu chí
chấp nhận số 5, và mắt người nhận ra sự bất thường nhanh hơn bất kỳ test tự động nào.

Với hoạt động dài (trên 10.000 điểm), lấy mẫu thưa xuống khoảng 2.000 điểm để vẽ — uPlot xử
lý được nhiều hơn, nhưng không cần thiết và làm chậm tương tác.

### 4.5 Xuất file — `src/components/ExportPanel.tsx`

Trước khi cho tải, hiển thị bảng tóm tắt những gì Strava sẽ tính ra:

```
Quãng đường      10,02 km    (bạn nhập 10,00 km)
Thời gian di chuyển  52:03    (bạn nhập 52:00)
Tổng thời gian       54:18
Pace trung bình     5:12 /km
Leo dốc              86 m
Số điểm           3.258
```

Hiển thị cả con số bạn nhập lẫn con số tính được, để bạn thấy ngay sai lệch. Nếu vượt ngưỡng
tiêu chí chấp nhận (1% quãng đường, 2% thời gian), tô màu cảnh báo và cho nút "Tính lại" để
chạy thêm vòng hiệu chỉnh.

Chạy `validateActivity` từ phase 1 và hiện mọi lỗi. Chặn tải xuống nếu có lỗi nghiêm trọng.

Tên file theo mẫu `{ngày}-{loại}-{quãng}km.gpx`, ví dụ `2026-10-11-run-10km.gpx`.

Tải xuống bằng `Blob` và thẻ `<a download>`, không cần server.

Kèm một dòng hướng dẫn ngắn: Strava → Tải lên → Tệp → chọn file. Và lưu ý rằng Strava không
cho sửa ngày giờ sau khi tải lên, nên kiểm tra kỹ trước.

### 4.6 Giao diện và trải nghiệm

Giữ đơn giản: CSS thuần hoặc CSS Modules, không thêm Tailwind hay thư viện component cho
một ứng dụng một trang.

Những điều cần làm đúng:

- **Trạng thái tải rõ ràng.** Routing và elevation mất vài giây; hiện rõ đang làm gì
  ("Đang tìm đường...", "Đang lấy dữ liệu độ cao...").
- **Thông báo lỗi hành động được.** "Không tìm được đường giữa điểm 2 và 3 — thử dời điểm
  gần đường hơn" thay vì "Request failed".
- **Bàn phím.** `Ctrl+Z` hoàn tác thao tác bản đồ cuối. `Delete` xoá waypoint đang chọn.
- **Màn hình hẹp.** Dưới 900px, xếp dọc: bản đồ trên, form dưới. Không cần tối ưu cho điện
  thoại vì vẽ route cần chuột.

## Kiểm thử

Logic nặng nằm ở lõi (phase 1 và 3) và đã có test. Ở phase này tập trung vào các hàm thuần
trong tầng giao diện, không viết test render đầy đủ cho một ứng dụng dùng một người.

- Reducer: mỗi action cho ra trạng thái đúng; thêm, xoá, chèn waypoint giữa.
- Chuyển đổi múi giờ: ngày + giờ địa phương cho ra đúng `Date` UTC.
- Parse và format thời gian `hh:mm:ss` qua lại không mất mát.
- Tính pace từ quãng đường và thời gian, cả hai chiều.
- Lưu và khôi phục `localStorage`: dữ liệu hỏng không làm sập ứng dụng.

**Kiểm thử tay** theo danh sách:

1. Vẽ tuyến 5km trong thành phố, xác nhận đường bám vỉa hè, không cắt qua nhà.
2. Kéo một waypoint, xác nhận đường tính lại đúng.
3. Nhập quãng đường và thời gian, xác nhận pace hiển thị đúng.
4. Tạo file, mở bằng gpx.studio, xác nhận đường và biểu đồ đúng.
5. Tải lên Strava thật, đối chiếu mọi con số với bảng tóm tắt.
6. Tải lại trang giữa chừng, xác nhận phiên làm việc được khôi phục.

## Điều kiện hoàn thành

1. Hoàn thành trọn vẹn quy trình từ mở trang tới có file GPX trong dưới 2 phút.
2. File tải lên Strava thành công, hiển thị là hoạt động ngoài trời.
3. Mọi con số trong bảng tóm tắt khớp với con số Strava báo, trong ngưỡng tiêu chí chấp nhận.
4. Nhập được một file GPX có sẵn và snap lại vào mạng đường.
5. `npx tsc --noEmit` không lỗi.

## Rủi ro

| Rủi ro | Cách xử lý |
|---|---|
| Gọi routing dồn dập khi kéo marker | Debounce 300ms, huỷ request cũ bằng AbortController |
| Quota elevation cạn giữa chừng | Hiện số điểm còn lại; cache mạnh; gợi ý self-host |
| Biểu đồ chậm với hoạt động dài | Lấy mẫu thưa xuống 2.000 điểm khi vẽ |
| Người dùng nhầm thời gian di chuyển với tổng thời gian | Trường chọn tường minh, có giải thích ngắn |
| Tile OSM bị chặn | Thông báo rõ và chỉ dẫn đổi nhà cung cấp trong `.env.local` |
