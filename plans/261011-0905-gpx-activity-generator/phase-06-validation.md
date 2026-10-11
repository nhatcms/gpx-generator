---
phase: 6
title: Kiểm chứng thực tế — đối chiếu với dữ liệu thật
status: in_progress
depends_on: [4]
owns:
  - scripts/analyze-reference-gpx.ts
  - scripts/compare-statistics.ts
  - tests/fixtures/reference/
  - docs/validation-report.md
---

# Phase 6 — Kiểm chứng thực tế

## Mục tiêu

Chứng minh bằng số liệu rằng file sinh ra có các đặc trưng thống kê trùng với file GPX từ
thiết bị thật, và xác nhận bằng thực nghiệm rằng Strava xử lý nó như hoạt động ngoài trời
bình thường.

Năm phase trước xây dựng theo lý thuyết. Phase này kiểm tra lý thuyết đúng tới đâu, và hiệu
chỉnh tham số theo dữ liệu đo được thay vì theo giả định.

## Nguyên tắc

Mọi tham số trong phase 3 — thời gian tương quan nhiễu, biên độ dao động pace, hệ số mệt
mỏi — đều là ước lượng từ tài liệu nghiên cứu. Chúng có cơ sở, nhưng chưa được kiểm chứng
trên thiết bị cụ thể mà bạn dùng.

Cách làm đúng là lấy vài file GPX thật từ đồng hồ của bạn, đo các đặc trưng thống kê, rồi
chỉnh tham số cho khớp. Đây là bước biến một mô hình hợp lý thành một mô hình đúng.

## Các bước

### 6.1 Thu thập dữ liệu tham chiếu

Cần tối thiểu **ba file GPX thật** từ thiết bị bạn dùng, xuất từ Strava hoặc Garmin Connect:

- Một buổi chạy đường bằng trong thành phố.
- Một buổi chạy có độ dốc đáng kể.
- Một buổi đạp xe.

Nếu có file từ nhiều thiết bị khác nhau thì càng tốt — mỗi hãng lọc dữ liệu khác nhau.

Lưu dưới `tests/fixtures/reference/`. **Thêm thư mục này vào `.gitignore`**: file GPX thật
chứa vị trí nhà bạn, lịch trình di chuyển, và thói quen hàng ngày. Đây là dữ liệu cá nhân
nhạy cảm, không commit kể cả vào repo riêng tư.

Trong tài liệu, mô tả cách tự tạo fixture thay vì phân phối file mẫu.

### 6.2 Công cụ phân tích — `scripts/analyze-reference-gpx.ts`

Đọc một file GPX và in ra bộ đặc trưng thống kê:

**Về lấy mẫu:**
- Khoảng thời gian giữa các điểm: trung bình, trung vị, phân phối. Thiết bị hiện đại ghi
  1Hz đều; thiết bị cũ dùng "smart recording" với khoảng không đều.
- **Tỉ lệ timestamp rơi đúng giây tròn.** Ở file thật tỉ lệ này gần như luôn là 100%. Đây là
  phép kiểm rẻ nhất và dứt khoát nhất trong cả bộ.
- **Tương quan giữa mật độ điểm và độ cong tuyến.** File thật cho tương quan dương rõ rệt:
  thiết bị giữ nhiều điểm ở khúc cua, bỏ bớt ở đoạn thẳng. Chuỗi 1Hz thuần không thinning
  cho tương quan gần 0. Đây là đại lượng dùng để hiệu chỉnh ngưỡng RDP ở phase 1 — ngưỡng
  đúng là ngưỡng cho tương quan khớp dữ liệu thật.
- Số chữ số thập phân thực dùng cho toạ độ.
- Có mặt các extension nào, **và chúng thuộc namespace nào** — đối chiếu với chuỗi `creator`
  của chính file đó. Chạy công cụ này trên các file tham chiếu sẽ xác nhận bảng `DIALECTS`
  ở phase 1 khai đúng phương ngữ cho từng hãng.

**Về dị hướng nhiễu ngang — trọng tâm của phạm vi đô thị:**
- Phân rã phần dư vị trí thành thành phần **dọc trục** và **ngang trục** theo hướng đi, rồi
  lấy tỉ lệ hai độ lệch chuẩn. Con số này chính là `crossTrackRatio` cần đưa vào
  `NOISE_PRESETS` ở phase 3, đo trên dữ liệu thật thay vì ước lượng.
- Đo riêng cho từng loại môi trường trong bộ tham chiếu: file chạy công viên và file chạy
  phố cao tầng phải cho hai con số khác nhau rõ rệt. Nếu không, hoặc bộ tham chiếu thiếu đa
  dạng, hoặc phép phân rã sai.
- **Đếm cú nảy đa đường:** số sự kiện mà phần dư vượt ba lần độ lệch chuẩn trong dưới 3
  giây rồi hồi lại. Chia cho tổng thời gian ra `multipathRate`; biên độ trung vị của các sự
  kiện đó ra `multipathMagnitude`.

**Về nhiễu vị trí:**
- Độ cong tại mỗi điểm (đạo hàm bậc hai của chuỗi vị trí).
- **Hàm tự tương quan của phần dư vị trí.** Đây là đại lượng then chốt. Cách tính: làm mượt
  mạnh chuỗi vị trí để ước lượng đường đi "thật", lấy hiệu giữa vị trí ghi và đường mượt
  làm phần dư, rồi tính tự tương quan của chuỗi phần dư theo các độ trễ.

  Thời gian tương quan là độ trễ tại đó tự tương quan giảm còn `1/e ≈ 0,368`. Con số này
  chính là tham số `correlationTime` cần đưa vào `NOISE_PRESETS` ở phase 3.

  Nếu dữ liệu thật cho thời gian tương quan khác xa ước lượng 20–60 giây, phải chỉnh lại.

- Độ lệch chuẩn của phần dư — chính là `horizontalRms`.

**Về tốc độ:**
- Phân phối tốc độ tức thời: trung bình, độ lệch chuẩn, các phân vị.
- **Tỉ lệ độ lệch chuẩn trên trung bình** — tiêu chí chấp nhận số 5 đặt khoảng 3–8%, cần
  kiểm chứng.
- Phổ tần số của chuỗi tốc độ. Dữ liệu thật có năng lượng tập trung ở tần số thấp; nhiễu
  trắng phân bố đều. Đây là cách phát hiện mô hình nhiễu sai rõ nhất.
- Số và thời lượng các đoạn dừng.

**Về độ cao:**
- Độ nhám: độ lệch chuẩn của hiệu bậc hai.
- Elevation gain theo các ngưỡng khác nhau.
- Tương quan giữa độ dốc và tốc độ — so với dự đoán của Minetti.

### 6.3 Công cụ so sánh — `scripts/compare-statistics.ts`

Nhận hai file (một thật, một sinh) và in bảng đối chiếu:

```
Đặc trưng                      Thật      Sinh      Lệch
─────────────────────────────────────────────────────────
Khoảng lấy mẫu (s)             1,00      1,00      0%
Timestamp giây chẵn (%)        100       100       0%
Tương quan mật độ–độ cong      0,47      0,44      −6,4%
Tỉ lệ nhiễu ngang/dọc trục     2,05      1,93      −5,9%
Cú nảy đa đường (lần/phút)     1,4       1,6       +14,3%
Thời gian tương quan nhiễu (s) 38,2      41,5      +8,6%
RMS phần dư vị trí (m)         3,4       3,1       −8,8%
Độ lệch chuẩn tốc độ (%)       5,8       5,2       −10,3%
Năng lượng phổ > 0,1 Hz (%)    4,1       3,8       −7,3%
Độ nhám elevation              0,42      0,38      −9,5%
Tương quan dốc–tốc độ          −0,61     −0,58     −4,9%
```

Đặt ngưỡng chấp nhận **20%** cho mỗi đặc trưng. Ngưỡng này rộng có chủ đích: dữ liệu thật
biến thiên nhiều giữa các buổi tập, và khớp quá sát một file cụ thể là overfitting.

Hai đặc trưng quan trọng hơn cả: **thời gian tương quan nhiễu** và **năng lượng phổ tần số
cao**. Đây là hai thứ phân biệt nhiễu có tương quan với nhiễu trắng, và cũng là hai thứ mà
một mô hình sai sẽ lệch xa nhất.

Với các file chạy trong phố, thêm **tỉ lệ nhiễu ngang/dọc trục** vào nhóm ưu tiên. Mô hình
đẳng hướng sẽ cho tỉ lệ xấp xỉ 1 trong khi file thật cho 1,5–2,2, một khoảng cách quá lớn
để lọt qua ngưỡng 20%.

### 6.4 Hiệu chỉnh tham số

Chạy công cụ phân tích trên toàn bộ file tham chiếu, lấy trung bình, rồi cập nhật
`NOISE_PRESETS` và các tham số pace trong phase 3.

Ghi lại trong `docs/validation-report.md`: giá trị đo được, giá trị đã chọn, và lý do nếu
hai thứ khác nhau.

Nếu một đặc trưng lệch quá xa và không chỉnh tham số nào khắc phục được, thì mô hình sai về
cấu trúc chứ không phải sai tham số — ghi lại và cân nhắc sửa mô hình.

### 6.5 Kiểm chứng trên Strava

Đây là bước duy nhất chứng minh được tiêu chí chấp nhận số 1, 2, 3, 6.

Quy trình cho mỗi lần thử:

1. Sinh hoạt động với thông số đã biết.
2. Ghi lại các con số ứng dụng dự đoán (bảng tóm tắt ở phase 4).
3. Tải lên Strava.
4. Ghi lại các con số Strava báo.
5. Đối chiếu.

Các điểm cần kiểm tra:

| Hạng mục | Kỳ vọng |
|---|---|
| Loại hoạt động | Run hoặc Ride, **không** phải Virtual Run / Virtual Ride |
| Quãng đường | Lệch dưới 1% |
| Thời gian di chuyển | Lệch dưới 2% |
| Elevation gain | Lệch dưới 10% (Strava có thể dùng DEM riêng) |
| Biểu đồ pace | Biến thiên liên tục, không răng cưa |
| Đường trên bản đồ | Bám đường, không cắt qua nhà |
| Cảnh báo | Không có cờ bất thường nào |

Làm ít nhất ba lần với các tuyến và loại hoạt động khác nhau.

**Lưu ý về elevation gain:** Strava có thể thay elevation trong file bằng dữ liệu DEM của
họ, tuỳ thiết bị và cài đặt tài khoản. Nếu con số lệch xa, kiểm tra xem Strava có đang dùng
"elevation correction" không — đó không phải lỗi của ứng dụng.

Xoá các hoạt động thử nghiệm sau khi kiểm tra xong, để không làm nhiễu lịch sử tập luyện thật
của bạn.

### 6.6 Đối chiếu đường đi

Kiểm tra tiêu chí chấp nhận số 4 bằng số liệu thay vì bằng mắt:

Với mỗi điểm trong file sinh ra, tính khoảng cách tới đoạn đường gần nhất trong mạng đường
OSM. Dùng Overpass API lấy các way trong vùng, hoặc dùng endpoint `nearest` của OSRM.

Báo cáo: khoảng cách lớn nhất, phân vị 95, số điểm vượt 15m.

Nếu có điểm vượt ngưỡng, nguyên nhân thường là biên độ nhiễu quá lớn ở đoạn đường hẹp — chỉnh
ràng buộc biên độ trong `gps-noise.ts`.

### 6.7 Báo cáo — `docs/validation-report.md`

Ghi lại toàn bộ kết quả:

- Mô tả các file tham chiếu (loại hoạt động, thiết bị, độ dài — **không kèm toạ độ**).
- Bảng đặc trưng thống kê đo được.
- Tham số đã chọn và lý do.
- Kết quả từng lần thử trên Strava.
- Các khác biệt còn tồn tại và đánh giá mức độ quan trọng.

Báo cáo này là bằng chứng cho các tiêu chí chấp nhận, và là điểm khởi đầu khi cần chỉnh lại
sau này.

## Điều kiện hoàn thành

1. Tối thiểu ba file GPX thật đã phân tích, đặc trưng thống kê đã ghi lại.
2. Mọi đặc trưng của file sinh nằm trong ngưỡng 20% so với trung bình của file thật.
3. Ba hoạt động thử tải lên Strava thành công, không bị gắn cờ virtual.
4. Quãng đường và thời gian đạt tiêu chí chấp nhận số 2 và 3 trên cả ba lần thử.
5. Không điểm nào lệch khỏi đường bộ quá 15m.
6. `docs/validation-report.md` hoàn chỉnh.

## Rủi ro

| Rủi ro | Cách xử lý |
|---|---|
| Không có file GPX thật để đối chiếu | Mượn file ẩn danh từ nguồn công khai, hoặc đi ghi một buổi thật |
| Tham số thật lệch xa ước lượng ban đầu | Đây chính là mục đích của phase; cập nhật preset |
| Strava đổi cách xử lý trong tương lai | Công cụ phân tích giữ lại để chạy lại khi cần |
| Hoạt động thử làm nhiễu lịch sử tập luyện | Xoá ngay sau khi kiểm tra |
| Mô hình sai cấu trúc, không chỉnh tham số được | Ghi lại trong báo cáo, mở phase sửa mô hình riêng |

## Câu hỏi mở

Hai điều chỉ trả lời được sau khi chạy phase này:

- Strava có dùng đặc trưng nào ngoài các đặc trưng đã liệt kê để phát hiện file tổng hợp
  không? Không có tài liệu công khai, chỉ biết được qua thực nghiệm.
- Thời gian tương quan nhiễu của thiết bị cụ thể bạn dùng là bao nhiêu? Con số 20–60 giây
  lấy từ nghiên cứu chung, có thể khác với đồng hồ của bạn.
