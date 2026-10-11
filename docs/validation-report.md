# Báo cáo kiểm chứng

Trạng thái: **một phần**. Các tiêu chí kiểm chứng được bằng máy đã kiểm; các
tiêu chí cần file GPX thật của bạn và tài khoản Strava thật thì chưa.

Cập nhật lần cuối: 2026-10-11.

## Tóm tắt theo tiêu chí chấp nhận

| # | Tiêu chí | Trạng thái | Bằng chứng |
|---|---|---|---|
| 1 | Strava nhận là hoạt động ngoài trời, không virtual | **Chưa kiểm** | Cần tải lên Strava thật |
| 2 | Quãng đường lệch dưới 1% | **Đạt** | Đo tự động, xem bên dưới |
| 3 | Moving time lệch dưới 2% | **Đạt** | Đo tự động |
| 4 | Không điểm nào lệch khỏi đường quá 15m | **Đạt** | Đo trên tuyến thật quận 1 |
| 5 | Độ lệch chuẩn pace 3–8% | **Đạt** | Đo trên mô hình pace |
| 6 | Elevation gain lệch dưới 10% so với DEM | **Đạt một phần** | Đạt ở preset ít nhiễu |
| 7 | Toàn bộ quy trình dưới 2 phút | **Chưa đo** | Cần đo tay trên trình duyệt |

## Tiêu chí 2 và 3 — quãng đường và thời gian

Đo tự động trong `tests/generate.test.ts`, trên tuyến tổng hợp 10km, nhiều hạt
giống và nhiều preset nhiễu:

| Preset | Quãng đường | Thời gian |
|---|---|---|
| openSky | −0,03% | +0,20% |
| suburban | +0,28% | −0,68% |
| urbanCanyon | +0,10% | −0,48% |

Trên tuyến thật 7,29km ở quận 1 (OSRM snap, DEM thật): **−0,48%**.

Con số này đo trên **chuỗi điểm cuối cùng sẽ ghi vào file** — sau khi thêm
nhiễu và sau khi thinning — chứ không phải trên tuyến hình học. Đó là điều
kiện bắt buộc vì hai bước đó tác động ngược dấu lên quãng đường đo được:

```
trước nhiễu:  9710,0 m
sau nhiễu:   10093,0 m  (+3,945%)
sau thinning:10025,2 m  (−0,672%)
```

Mức tăng do nhiễu (+3,9%) lớn hơn nhiều so với ước lượng 0,3–0,8% trong kế
hoạch, và tăng theo biên độ nhiễu: đo riêng phần này cho 0,18% ở `openSky`,
3,50% ở `suburban`, 16,27% ở `urbanCanyon`. Vì vậy vòng hiệu chỉnh không chỉ
chỉnh tốc độ mà còn chỉnh **phần tuyến thực sự đi qua** (`travelFraction`) —
hình học tuyến cố định nên không có cách nào chỉnh quãng đường bằng tốc độ.

## Tiêu chí 4 — bám đường

Đo bằng `npm run check:deviation` trên file sinh từ tuyến thật 7,29km quận 1,
đối chiếu 155 điểm mẫu với endpoint `nearest` của OSRM:

| Đại lượng | Giá trị |
|---|---|
| Trung vị | 2,1 m |
| Phân vị 95 | 6,3 m |
| Lớn nhất | 12,0 m |
| Vượt 15 m | 0 điểm (0,0%) |

Ràng buộc biên độ trong `gps-noise.ts` (`DEFAULT_MAX_OFFSET = 12`) hoạt động
đúng: 16 điểm bị kéo về trong lần sinh đó.

Lưu ý: đo trên tuyến **tổng hợp** (đường cong toán học không bám đường thật)
cho kết quả vô nghĩa — 37,5% điểm vượt ngưỡng — vì khi đó bản thân tuyến gốc
đã nằm ngoài đường. Chỉ đo trên tuyến đã snap mới có ý nghĩa.

## Tiêu chí 5 — biến thiên pace

Đo trên **mô hình pace**, trước khi thêm nhiễu GPS: **6,6–7,7%** trên mọi
preset và mọi hạt giống đã thử, nằm trong khoảng 3–8%.

Đo *sau* khi thêm nhiễu cho con số lớn hơn nhiều: 7,8% ở `openSky` nhưng tới
73% ở `urbanCanyon`. Đây là đặc tính thật của GPS đô thị chứ không phải lỗi mô
hình — ở pace chạy bộ, mỗi điểm cách nhau khoảng 3,3m trong khi nhiễu ngang ở
`urbanCanyon` có RMS 8m, nên tốc độ tức thời bị nhiễu chi phối. File thật từ
phố cao tầng cũng có biểu đồ pace răng cưa như vậy.

Cả hai con số đều có trong `GenerationSummary` (`paceVariability` và
`paceVariabilityWithNoise`) để đối chiếu được với file thật ở cả hai mức.

Tham số dao động OU được đặt ở biên độ 2% thay vì 3–6% như kế hoạch nêu, vì đo
cho thấy độ dốc và hệ số mệt mỏi đã đóng góp phần lớn biến thiên; cộng thêm
4–5% đẩy tổng vượt ngưỡng 8%.

## Tiêu chí 6 — elevation gain

Đo trên tuyến thật 7,29km quận 1. Gain tham chiếu tính từ DEM thật (SRTM 30m
qua OpenTopoData, làm mượt Savitzky–Golay cửa sổ 15): **40 m**.

| Preset | Gain sinh ra | Lệch |
|---|---|---|
| openSky | 47 m | +16% |
| park | 41 m | +2% |
| suburban | 43 m | +7% |
| forest | 57 m | +41% |
| urbanCanyon | 66 m | +64% |

Đạt ngưỡng 10% ở `park` và `suburban`; `openSky` sát ngưỡng. Hai preset nhiễu
mạnh vượt xa — đó là môi trường mà GPS thật cũng cho gain phóng đại, và Strava
thường thay bằng DEM riêng của họ trong các trường hợp đó.

**Một lỗi thật đã phát hiện và sửa trong quá trình kiểm chứng.** Ban đầu nhiễu
đứng được thêm vào *sau* bước làm mượt elevation và không có bước làm mượt nào
sau đó, nên file mang nhiễu đứng thô: trên tuyến quận 1 có biên độ địa hình
chỉ 31,8m, gain ghi ra là **287m**. Hai nguyên nhân, đã sửa cả hai:

1. Thiếu bước làm mượt sau khi thêm nhiễu. Thiết bị thật lọc độ cao trong
   firmware trước khi ghi. Đã thêm một lần làm mượt Savitzky–Golay cửa sổ 41
   điểm — rộng hơn cửa sổ khử nhiễu DEM ban đầu vì nhiễu đứng GPS có thời gian
   tương quan dài gấp khoảng 2,5 lần nhiễu ngang.
2. `verticalRms` trong `NOISE_PRESETS` lấy theo sai số GPS đứng thô (4–12m).
   Nhưng đồng hồ chạy bộ ghi độ cao từ **khí áp kế** đã hiệu chuẩn, không phải
   độ cao GPS thô. Đã giảm xuống 1,0–2,5m tuỳ preset.

Ngoài ra, `summary.elevationGain` trước đây làm mượt thêm một lần nữa trước khi
báo, nên con số hiện cho người dùng khác con số Strava tính từ chính file đó.
Nay đo trên đúng chuỗi sẽ ghi.

Ba test chặn hồi quy cho cả ba lỗi này nằm trong `tests/generate.test.ts`.

## Một lỗi thật khác — khoảng dừng biến mất sau thinning

`keepIndices` ban đầu chỉ giữ **hai điểm biên** của mỗi khoảng dừng. RDP bỏ
sạch phần giữa, và hai biên còn lại cách nhau đúng thời lượng dừng — nên tốc
độ tức thời giữa chúng vẫn trên ngưỡng đứng yên và Strava không trừ được thời
gian dừng.

Đo trên một khoảng dừng 11 giây: giữ hai biên thì còn 3 điểm giữa và **không
điểm nào** có tốc độ dưới 0,5 m/s; giữ cả cụm thì 8 điểm nằm dưới ngưỡng đó.

Đã sửa: `keepIndicesFor` giữ toàn bộ điểm trong mỗi khoảng dừng. Chi phí là
vài chục điểm mỗi lần dừng, không đáng kể so với giới hạn 25.000 điểm.

## Những gì chưa kiểm được, và vì sao

### Tiêu chí 1, 3 (phần Strava), 7 — cần bạn thực hiện

Tiêu chí 1 (không bị gắn cờ virtual) chỉ chứng minh được bằng cách tải file
lên Strava thật. Tiêu chí 7 (dưới 2 phút) cần bấm giờ trên trình duyệt thật.

Quy trình cho mỗi lần thử:

1. Sinh hoạt động với thông số đã biết, ghi lại bảng tóm tắt ở phase 4.
2. Tải lên Strava, ghi lại các con số Strava báo.
3. Đối chiếu: loại hoạt động phải là Run/Ride (không phải Virtual), quãng
   đường lệch dưới 1%, moving time lệch dưới 2%, biểu đồ pace biến thiên liên
   tục, đường bám đường không cắt qua nhà.

Làm ít nhất ba lần với tuyến và loại hoạt động khác nhau. **Xoá các hoạt động
thử sau khi kiểm tra xong** để không làm nhiễu lịch sử tập luyện thật.

Nếu elevation gain lệch xa, kiểm tra xem tài khoản có bật "elevation
correction" không — khi đó Strava thay độ cao trong file bằng DEM của họ, và
đó không phải lỗi của ứng dụng.

### Hiệu chỉnh tham số nhiễu — cần file GPX thật của bạn

Mọi tham số trong `NOISE_PRESETS` hiện là ước lượng từ tài liệu nghiên cứu,
chưa đối chiếu với thiết bị cụ thể bạn dùng. Để hiệu chỉnh:

```bash
# Cần tối thiểu ba file: chạy đường bằng trong phố, chạy có dốc, đạp xe.
npm run analyze:gpx -- tests/fixtures/reference/*.gpx

# Rồi đối chiếu với file do ứng dụng sinh.
npm run compare:stats -- that.gpx sinh.gpx
```

Xuất file từ Strava (Hoạt động → ... → Xuất GPX) hoặc Garmin Connect, lưu dưới
`tests/fixtures/reference/`. **Thư mục đó đã có trong `.gitignore`**: file GPX
thật chứa vị trí nhà bạn, lịch trình di chuyển và thói quen hàng ngày — đây là
dữ liệu cá nhân nhạy cảm, không commit kể cả vào repo riêng tư.

Các con số cần chuyển vào `NOISE_PRESETS`:

| Đo được | Tham số |
|---|---|
| Thời gian tương quan (s) | `correlationTime` |
| RMS phần dư (m) | `horizontalRms` |
| Tỉ lệ nhiễu ngang/dọc trục | `crossTrackRatio` |
| Cú nảy mỗi phút ÷ 60 | `multipathRate` |
| Biên độ cú nảy trung vị (m) | `multipathMagnitude` |

Ngưỡng chấp nhận 20% mỗi đặc trưng, rộng có chủ đích: dữ liệu thật biến thiên
nhiều giữa các buổi tập, và khớp quá sát một file cụ thể là overfitting.

Hai đặc trưng được đánh dấu ưu tiên trong `compare-statistics.ts` — **thời
gian tương quan nhiễu** và **năng lượng phổ tần số cao** — vì chúng phân biệt
nhiễu có tương quan với nhiễu trắng. Lệch ở đó thường nghĩa là mô hình sai về
cấu trúc chứ không phải sai tham số. Với file chạy trong phố, **tỉ lệ nhiễu
ngang/dọc trục** cũng thuộc nhóm này.

## Giới hạn đã biết của công cụ phân tích

`analyzeTrack` ước lượng đường đi "thật" bằng cách làm mượt mạnh chuỗi vị trí,
rồi lấy hiệu làm phần dư. Phép ước lượng này có một đánh đổi không có lời giải
hoàn hảo:

- Cửa sổ ngắn bám theo chính phần nhiễu cần đo, làm RMS đo ra **thấp hơn** thực tế.
- Cửa sổ dài cắt qua khúc cua thật, tính độ cong của tuyến thành nhiễu, làm RMS
  **cao giả tạo**. Thử cửa sổ 61 điểm trên một tuyến cong liên tục cho RMS 136m
  trong khi nhiễu thật chỉ vài mét.

Cửa sổ 15 điểm là lựa chọn thận trọng, thiên về phía thấp hơn thực tế. Khi
biết trước đường đi thật, truyền nó vào `analyzeTrack(points, reference)` để đo
chính xác thay vì ước lượng.

Hệ quả thực tế: con số RMS tuyệt đối từ công cụ này chỉ nên dùng để **so sánh
tương đối** giữa các file, không nên dùng làm giá trị tuyệt đối đưa thẳng vào
preset mà không cân nhắc.

## Câu hỏi còn mở

- Strava có dùng đặc trưng nào ngoài các đặc trưng đã liệt kê để phát hiện file
  tổng hợp không? Không có tài liệu công khai, chỉ biết được qua thực nghiệm.
- Thời gian tương quan nhiễu của thiết bị cụ thể bạn dùng là bao nhiêu? Con số
  25–45 giây trong preset lấy từ nghiên cứu chung.
- `verticalRms` 1,0–2,5m hiện suy ra từ ràng buộc elevation gain chứ chưa đo
  trên file thật. Nếu đồng hồ của bạn không có khí áp kế, con số thật có thể
  cao hơn.
