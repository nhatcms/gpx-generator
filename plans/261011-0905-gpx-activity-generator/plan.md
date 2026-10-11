---
title: GPX Activity Generator — trình tạo file GPX run/bike chân thực
slug: gpx-activity-generator
created: 2026-10-11
status: implemented
mode: hard
phases: 6
---

# GPX Activity Generator

> **Cập nhật 2026-10-11:** Phase 5 (self-host OSRM/OpenTopoData qua Docker) đã bị
> **huỷ** theo quyết định của người dùng. Routing chuyển sang OpenRouteService
> Cloud API với `ORS_API_KEY` trong `.env.local`; chi tiết trong
> `phase-05-selfhost.md`. Các dòng nhắc "self-host" bên dưới là bối cảnh lịch sử.

Ứng dụng web chạy local, một người dùng, sinh file `.GPX` cho hoạt động chạy bộ và đạp xe
với đường đi bám theo đường thật, pace biến thiên theo sinh lý, và nhiễu GPS đúng mô hình
vật lý — đủ chân thực để import vào Strava thay thế cho buổi tập bị mất dữ liệu.

## Outcome

Người dùng vẽ hoặc chọn một tuyến đường trên bản đồ, nhập các thông số đã biết về buổi tập
(thời gian bắt đầu, quãng đường, thời gian hoàn thành hoặc pace trung bình, loại hoạt động),
và nhận về một file GPX mà Strava đọc được như một hoạt động ngoài trời bình thường — không
bị gắn cờ virtual, có biểu đồ pace và elevation trông tự nhiên, đường đi bám đúng vỉa hè và
làn đường.

## Constraints

- **Một người dùng, không xác thực.** Không đăng nhập, không phân quyền, không multi-tenant.
- **Không cơ sở dữ liệu quan hệ.** Toàn bộ trạng thái nằm trong file JSON trên đĩa và
  `localStorage` của trình duyệt. Cache tile và elevation dùng filesystem.
- **Chạy local.** `npm run dev` rồi mở trình duyệt. Không deploy, không cloud, không
  tài khoản dịch vụ.
- **Dữ liệu bản đồ từ dịch vụ ngoài**, với đường nâng cấp lên self-host bằng Docker khi
  cần chất lượng cao hơn hoặc thoát rate limit.
- **Không bịa dữ liệu sinh trắc.** Nhịp tim và cadence chỉ ghi vào file khi người dùng chủ
  động bật và cung cấp thông số; mặc định để trống.

## Non-goals

- Không tích hợp Strava API để upload tự động. Người dùng tự tải file lên qua web Strava.
- Không chỉnh sửa hoạt động đã có trên Strava.
- Không sinh file `.FIT`. Chỉ GPX 1.1.
- Không hỗ trợ nhiều người dùng, không đồng bộ giữa các máy.
- Không mô phỏng hoạt động bơi, chèo thuyền, hay các môn không di chuyển trên đường bộ.

## Acceptance criteria

1. File GPX sinh ra import vào Strava thành công và hiển thị là hoạt động ngoài trời
   (Run hoặc Ride), **không** bị đánh dấu là virtual hay stationary.
2. Quãng đường Strava tính ra sai lệch **dưới 1%** so với quãng đường người dùng nhập.
3. Thời gian di chuyển (moving time) Strava tính ra sai lệch **dưới 2%** so với thời gian
   người dùng nhập.
4. Đường đi trên bản đồ Strava bám theo đường thật — không có đoạn thẳng cắt qua khối nhà,
   không có điểm nào lệch khỏi đường bộ gần nhất quá 15 mét.
5. Biểu đồ pace trên Strava biến thiên liên tục, không có bước nhảy đột ngột; độ lệch chuẩn
   của pace nằm trong khoảng 3–8% của pace trung bình.
6. Elevation gain Strava tính ra khớp với dữ liệu DEM thật của tuyến đường, sai lệch dưới 10%.
7. Toàn bộ quy trình từ vẽ route đến tải file xuống hoàn thành dưới 2 phút.

## Kiến trúc

```
┌──────────────────────────────────────────────────────────┐
│  Trình duyệt — React + Vite + MapLibre GL                │
│                                                          │
│  ┌────────────┐  ┌─────────────┐  ┌──────────────────┐  │
│  │ Route      │  │ Tham số     │  │ Xem trước        │  │
│  │ Editor     │  │ buổi tập    │  │ pace + elevation │  │
│  └─────┬──────┘  └──────┬──────┘  └────────▲─────────┘  │
│        │                │                   │            │
│        └────────────────┴───────────────────┘            │
│                         │                                │
│              ┌──────────▼───────────┐                    │
│              │  Lõi sinh dữ liệu    │                    │
│              │  (TypeScript thuần)  │                    │
│              │                      │                    │
│              │  geometry            │                    │
│              │  → elevation:        │                    │
│              │    Savitzky–Golay    │                    │
│              │  → pace → dừng       │                    │
│              │  → lưới giây chẵn    │                    │
│              │    (nội suy toạ độ)  │                    │
│              │  → nhiễu GPS         │                    │
│              │  → RDP thinning      │                    │
│              │  → GPX               │                    │
│              └──────────┬───────────┘                    │
└─────────────────────────┼────────────────────────────────┘
                          │  (Vite dev proxy)
              ┌───────────▼────────────┐
              │  Adapter dịch vụ ngoài │
              │                        │
              │  Routing: OSRM         │
              │  Elevation: OpenTopo   │
              │  Tiles: raster/vector  │
              │                        │
              │  Cache: file JSON      │
              └────────────────────────┘
```

Lõi sinh dữ liệu là TypeScript thuần, không phụ thuộc React hay DOM, nên test được bằng
Vitest mà không cần trình duyệt. Mỗi bước trong chuỗi là một hàm nhận vào và trả ra dữ liệu
bất biến.

**Thứ tự các bước trong chuỗi là một ràng buộc, không phải tuỳ chọn.** Ba chỗ đảo thứ tự
sẽ phá kết quả: làm mượt elevation phải xong trước khi tính độ dốc cho mô hình pace (dùng
elevation thô sẽ cho độ dốc giả hàng chục phần trăm giữa hai điểm cách nhau vài mét); lượng
tử hoá về lưới giây chẵn phải xong trước
khi thêm nhiễu GPS (nội suy sau khi thêm nhiễu sẽ làm phẳng chính phần nhiễu vừa thêm); và
RDP thinning phải là bước cuối cùng trước khi ghi file, sau khi mọi phép đo quãng đường đã
chốt.

## Quyết định kỹ thuật

### Routing — tại sao OSRM, và khi nào đổi

Mặc định dùng **OSRM public demo server** cho giai đoạn đầu vì không cần API key và không
cần setup. Nhưng demo server có rate limit và chỉ phục vụ profile `car` ở một số
deployment, nên kiến trúc tách adapter để đổi backend bằng một biến môi trường.

Khi cần chất lượng cao hơn, chạy OSRM qua Docker với profile `foot.lua` và `bicycle.lua`.
OSRM có độ trễ thấp nhất (2–4ms mỗi route, bộ nhớ 1.5–3GB cho một vùng đô thị) và cấu hình
profile bằng Lua, đủ để tinh chỉnh ưu tiên đường cho người chạy bộ.

Valhalla là lựa chọn thay thế đáng cân nhắc nếu bạn cần routing đa phương thức hoặc
*map matching* chất lượng cao — Valhalla có endpoint `trace_route` để snap một chuỗi điểm
thô vào mạng đường, rất hợp với trường hợp bạn có sẵn file GPX hỏng muốn sửa. Đánh đổi là
độ trễ cao hơn (25–40ms) và tài liệu triển khai mỏng hơn.

Phase 5 sẽ viết `docker-compose.yml` cho cả OSRM lẫn OpenTopoData để bạn bật khi cần.

### Elevation — DEM thật, không bịa

Dùng **OpenTopoData** thay vì Open-Elevation vì nó hỗ trợ nhiều bộ dữ liệu DEM (SRTM 30m,
ASTER, EU-DEM, Copernicus) và tương thích API với Google Maps Elevation, nên đổi nguồn dễ.
Public API có rate limit 1000 điểm/ngày — đủ cho dùng cá nhân, và self-host được bằng Docker
khi vượt.

Dữ liệu DEM thô có nhiễu bậc thang do độ phân giải 30m. Phải làm mượt bằng Savitzky-Golay
filter trước khi ghi vào GPX, nếu không Strava sẽ cộng dồn nhiễu thành elevation gain phóng đại.

Một bộ lọc là đủ, vì phạm vi dự án là đường phố đô thị và công viên. DEM còn một loại sai
khác — ở cầu lớn qua sông nó trả về cao độ đáy sông, ở hầm chui nó trả về cao độ đỉnh đồi
phía trên — nhưng loại sai đó cần cơ chế riêng và nằm ngoài phạm vi. Cầu vượt trong đô thị
cho biên độ nhỏ hơn nhiều, nằm trong ngân sách 10% của tiêu chí chấp nhận số 6.

### Mô hình nhiễu GPS — tại sao không dùng nhiễu Gauss trắng

Đây là điểm kỹ thuật quan trọng nhất, và cũng là chỗ hầu hết công cụ sinh GPX làm sai.

Nhiễu GPS thật **có tương quan theo thời gian**: nếu điểm này lệch 3m về phía đông thì điểm
kế tiếp (1 giây sau) nhiều khả năng cũng lệch về phía đông, vì nguyên nhân gây lệch — hình
học vệ tinh, trễ tầng điện ly, đa đường — thay đổi chậm. Nghiên cứu đo đạc thực tế xác nhận
mô hình nhiễu có tương quan khớp dữ liệu GPS tốt hơn hẳn mô hình nhiễu trắng, và nhiễu trắng
có phương sai lớn giả tạo.

Nếu dùng nhiễu Gauss độc lập cho từng điểm, tốc độ tức thời giữa hai điểm liên tiếp sẽ nhảy
loạn — Strava hiển thị thành biểu đồ pace răng cưa dày đặc mà không máy GPS nào tạo ra. Đó
chính là dấu hiệu nhận biết file tổng hợp.

Giải pháp là **quá trình Ornstein–Uhlenbeck**, một quá trình ngẫu nhiên có xu hướng hồi quy
về trung bình:

```
dx = θ(μ − x)dt + σ·dW
```

với `θ` là tốc độ hồi quy (nghịch đảo của thời gian tương quan), `μ = 0` (nhiễu không thiên
lệch), `σ` là cường độ nhiễu. Áp dụng độc lập cho trục đông–tây và bắc–nam, cộng thêm làm
mượt bằng trung bình trượt. Tham số thực tế: thời gian tương quan 20–60 giây, sai số RMS
2.5–4m cho khu vực trống trải, 6–10m trong phố có nhà cao tầng.

Thứ tự thao tác rất quan trọng: **snap vào đường thật trước, thêm nhiễu sau**. Làm ngược lại
sẽ xóa mất nhiễu. Và nhiễu phải nhỏ hơn 15m để không đẩy điểm ra khỏi mặt đường.

Vì dự án nhắm vào chạy và đạp trong phố, **nhiễu ngang được đầu tư sâu hơn nhiễu đứng**.
Hai bổ sung so với mô hình OU hai trục cơ bản, cả hai đều đặc trưng cho môi trường đô thị:

**Nhiễu ngang không đẳng hướng.** Nguyên nhân chi phối trong phố là đa đường — tín hiệu dội
khỏi mặt tường trước khi tới máy thu. Tường nằm hai bên đường, nên sai số đẩy máy thu lệch
*ngang qua đường* nhiều hơn *dọc theo đường*. Vì vậy sinh chuỗi OU trong hệ toạ độ gắn với
hướng đi (dọc trục và ngang trục) rồi mới xoay về hệ địa lý, với độ lệch chuẩn ngang trục
lớn gấp 1,5–2,2 lần tuỳ mật độ nhà.

**Cú nảy đa đường.** Khi máy thu mất tầm nhìn trực tiếp tới một vệ tinh và chuyển sang bám
tín hiệu phản xạ, vị trí nhảy vài mét đến chục mét trong một hai giây rồi hồi lại. Chuỗi OU
thuần quá trơn để tạo ra điều này, và đó là thứ phân biệt file chạy phố thật với file sinh
bằng mô hình trơn. Mô hình hoá bằng sự kiện ngẫu nhiên thưa, biên độ lệch phải, tắt dần theo
hàm mũ, cộng lên trên trôi nền.

Nhiễu đứng giữ đơn giản — không dị hướng, không cú nảy — vì bộ lọc elevation sẽ làm mượt
phần lớn nó trước khi tới file, nên đầu tư thêm ở đó không đổi được kết quả.

### Mô hình pace — sinh lý, không phải số ngẫu nhiên

Pace tại mỗi thời điểm là tích của pace cơ sở với bốn hệ số điều chỉnh:

**Độ dốc.** Dùng đường cong chi phí năng lượng Minetti, đo trên máy chạy ở độ dốc từ −45%
đến +45%:

```
C(i) = 280.5i⁵ − 58.7i⁴ − 76.8i³ + 51.9i² + 19.6i + 2.5   (J/kg/m)
```

Ở độ dốc 0%, chạy tốn khoảng 3.8 J/kg mỗi mét. Lên dốc 10%, chi phí tăng gần gấp đôi. Thực
tế là mỗi 1% độ dốc làm tăng khoảng 2.5% nỗ lực. Với đạp xe, mô hình khác hẳn — dùng phương
trình công suất với lực cản lăn, lực cản không khí (tỉ lệ bình phương tốc độ) và trọng lực.

**Dao động tự nhiên.** Lại dùng Ornstein–Uhlenbeck, nhưng với tham số khác nhiễu GPS: thời
gian tương quan 30–90 giây, biên độ 3–6% pace cơ sở. Dùng random walk thuần sẽ khiến pace
trôi dần ra vô tận; OU giữ nó dao động quanh giá trị mục tiêu.

**Mệt mỏi.** Pace chậm dần tuyến tính về cuối, khoảng 2–5% tùy độ dài buổi tập. Người chạy
nghiêm túc đôi khi có negative split (nửa sau nhanh hơn) — để thành tùy chọn.

**Dừng.** Tại giao lộ, đèn đỏ, chỗ uống nước: tốc độ về 0 trong 10–90 giây. Strava tính
moving time bằng cách loại bỏ các đoạn này, nên phải tách biệt moving time và elapsed time
trong tính toán.

Sau khi có chuỗi pace, phải **hiệu chỉnh lại** để tổng thời gian khớp đúng con số người dùng
nhập — nhân toàn bộ chuỗi với một hệ số, rồi kiểm tra lại.

### Lưới thời gian giây chẵn và nội suy toạ độ

Chuẩn GPX 1.1 cho phép `<time>` có phần giây thập phân, nhưng **thiết bị thật gần như không
bao giờ ghi như vậy**. Đồng hồ GPS lấy mẫu theo xung 1Hz của bộ thu, nên mọi trackpoint rơi
đúng vào giây tròn. Một file có timestamp kiểu `06:30:01.374Z` là dấu hiệu rõ ràng của dữ
liệu máy sinh, ngang với toạ độ 15 chữ số thập phân.

Chỗ này đụng một vấn đề mà cách làm ngây thơ sẽ bỏ sót. Mô hình pace sinh ra tốc độ biến
thiên liên tục, nên nếu ta đi theo từng điểm hình học của tuyến đường thì thời gian tới mỗi
điểm là số thực tuỳ ý. Làm tròn từng timestamp về giây gần nhất là sai: hai điểm có thể dồn
về cùng một giây (vi phạm ràng buộc thời gian tăng đơn điệu nghiêm ngặt), và quan trọng hơn,
toạ độ vẫn giữ nguyên trong khi thời gian bị dịch tới 0,5 giây — tốc độ tức thời Strava tính
ra sẽ sai lệch cục bộ.

Cách đúng là đảo ngược quan hệ: thay vì hỏi "điểm này rơi vào lúc nào", hỏi **"tại giây thứ
`k`, người chạy đang ở đâu"**. Tích luỹ thời gian và quãng đường liên tục theo mô hình pace,
và mỗi khi thời gian tích luỹ vượt qua một mốc giây tròn, nội suy toạ độ và độ cao tại đúng
mốc đó rồi phát ra một trackpoint. Kết quả là timestamp luôn là giây chẵn *và* toạ độ khớp
đúng vị trí tại giây đó, nên tốc độ tức thời vẫn đúng.

Nội suy phải chạy **trước** khi thêm nhiễu GPS. Làm ngược lại thì phép nội suy tuyến tính
giữa hai điểm nhiễu sẽ làm phẳng chính phần nhiễu vừa thêm — đúng cái lỗi mà mục nhiễu GPS
ở trên cảnh báo.

### Smart Recording — thiết bị thật không ghi mù 1Hz

Ngay cả thiết bị cấu hình 1Hz cũng không cho ra chuỗi điểm cách đều tuyệt đối. Garmin có chế
độ *Smart Recording* ghi thưa ở đoạn đơn điệu và dày ở chỗ chuyển hướng hay đổi tốc độ; nhiều
thiết bị khác lọc tương tự. Một file có đúng `n` điểm cách nhau đúng 1 giây từ đầu đến cuối,
trên một tuyến có cả đoạn thẳng dài lẫn khúc cua gấp, là một dạng đều đặn mà dữ liệu thật
không có.

Áp **thuật toán Ramer–Douglas–Peucker** với ngưỡng sai số nhỏ (1–2m) lên chuỗi điểm ngay
trước khi ghi file. RDP giữ lại các điểm mang thông tin hình học — đỉnh cua, chỗ đổi hướng —
và bỏ các điểm nằm gần như đúng trên đoạn thẳng nối hai điểm lân cận. Mật độ điểm kết quả
tự nhiên biến thiên theo hình dạng tuyến, đúng như thiết bị thật.

Ba ràng buộc khi áp RDP, mỗi cái ứng với một tiêu chí chấp nhận:

- **Điểm còn lại giữ nguyên timestamp gốc.** RDP chỉ bỏ điểm, không được dịch thời gian của
  điểm nào. Nhờ vậy pace giữa các điểm còn lại vẫn đúng, và timestamp vẫn là giây chẵn.
- **Đo quãng đường sau khi thinning, không phải trước.** Bỏ điểm làm chuỗi "thẳng" ra một
  chút nên quãng đường đo được **giảm nhẹ**. Ngưỡng 1–2m khiến mức giảm nhỏ (dưới 0,2% ở
  ngưỡng 1m), nhưng nó cùng dấu với sai số và cộng vào ngân sách 1% của tiêu chí số 2, nên
  bước hiệu chỉnh quãng đường phải chạy trên chuỗi đã thinning.
- **Giữ bắt buộc điểm đầu, điểm cuối, và hai điểm biên của mỗi khoảng dừng.** RDP không biết
  gì về thời gian, nên nếu để nó tự do nó sẽ bỏ mất điểm đánh dấu lúc bắt đầu và kết thúc
  một lần dừng — Strava sẽ không thấy khoảng dừng đó và moving time tính ra sẽ sai.

Ngưỡng RDP là tham số điều chỉnh được, mặc định 1m. Đặt 0 thì tắt hẳn bước này.

### Định dạng file

Strava đọc GPX 1.0 và 1.1, theo chuẩn Topografix 1.1. Bắt buộc mỗi trackpoint phải có
`<time>`; thiếu thì Strava xếp thành virtual. Giới hạn 25.000 điểm mỗi route — ở tần số 1Hz
thì tương đương gần 7 giờ, đủ cho mọi buổi tập thường.

Strava hỗ trợ ba namespace extension: Garmin `TrackPointExtension` (nhịp tim, cadence, nhiệt
độ), Cluetrust, và một định dạng chung. Tài liệu Strava nói rõ họ **không** có kế hoạch hỗ
trợ extension tự chế, nên phải bám đúng Garmin namespace.

Phần tử `<trk><type>` quyết định loại hoạt động. Thuộc tính `creator` phải khớp một thiết bị
thật — Garmin Forerunner, Wahoo ELEMNT — chứ không để chuỗi lạ.

Và `creator` phải **khớp với namespace extension mà file thực sự dùng**. Đây là chỗ dễ lộ
nhất khi ghép code từ nhiều nguồn: một file khai `creator="Garmin Connect"` nhưng lại ghi
nhịp tim trong namespace Cluetrust là tổ hợp không thiết bị nào trên đời tạo ra, vì phần ghi
file nằm trong chính firmware của thiết bị đó. Mỗi hãng ghi đúng một phương ngữ.

Vì vậy hồ sơ thiết bị phải khai cả phương ngữ extension, và bộ sinh XML lấy namespace **từ
hồ sơ** chứ không hardcode. Kèm một test chặn hồi quy cho ràng buộc này. Chi tiết ở phase 1.

## Các phase

| # | Phase | Mục tiêu | Phụ thuộc |
|---|-------|----------|-----------|
| 1 | [Nền tảng và lõi GPX](phase-01-foundation-gpx-core.md) | Dựng dự án, viết bộ sinh XML GPX 1.1 có kiểm chứng schema, RDP thinning, khoá creator với namespace | — |
| 2 | [Adapter dịch vụ bản đồ](phase-02-map-services.md) | Routing, elevation, tile — có cache và cơ chế dự phòng | 1 |
| 3 | [Mô hình chuyển động](phase-03-motion-models.md) | Nhiễu GPS OU dị hướng kèm đa đường, pace theo Minetti, làm mượt elevation, lưới giây chẵn | 1 |
| 4 | [Giao diện web](phase-04-web-ui.md) | Vẽ route trên bản đồ, nhập tham số, xem trước, tải xuống | 2, 3 |
| 5 | [Self-host tùy chọn](phase-05-selfhost.md) | Docker compose cho OSRM và OpenTopoData | 2 |
| 6 | [Kiểm chứng thực tế](phase-06-validation.md) | Đối chiếu với file GPX thật, import thử vào Strava | 4 |

Phase 2 và 3 độc lập nhau, chạy song song được sau khi xong phase 1. Phase 5 độc lập với 3,
4 và có thể hoãn nếu API public đủ dùng.

## Stack

| Thành phần | Lựa chọn | Lý do |
|---|---|---|
| Build | Vite 6 | Dev server nhanh, proxy API sẵn có, không cần cấu hình |
| UI | React 19 + TypeScript | Phổ biến, type an toàn cho mô hình dữ liệu |
| Bản đồ | MapLibre GL JS | Mã nguồn mở, không khóa nhà cung cấp, đổi tile dễ |
| Biểu đồ | uPlot | Nhẹ, vẽ hàng chục nghìn điểm pace/elevation mượt |
| Test | Vitest | Cùng hệ với Vite, chạy lõi TypeScript không cần DOM |
| Lưu trữ | JSON + localStorage | Theo ràng buộc không dùng DB |

## Rủi ro

| Rủi ro | Ảnh hưởng | Cách xử lý |
|---|---|---|
| OSRM public rate limit hoặc ngừng hoạt động | Không vẽ được route | Adapter đa backend; phase 5 cho self-host; cache mọi kết quả |
| OpenTopoData giới hạn 1000 điểm/ngày | Thiếu elevation | Lấy mẫu thưa rồi nội suy; cache theo lưới; self-host khi cần |
| Strava đổi thuật toán phát hiện | File bị từ chối | Phase 6 đối chiếu thống kê với file thật; tham số chỉnh được |
| Nhiễu đẩy điểm ra khỏi mặt đường | Đường đi trông sai | Giới hạn biên độ nhiễu dưới 15m; kiểm tra khoảng cách tới polyline gốc |
| Tần số 1Hz vượt 25.000 điểm | Strava cắt bớt | Cảnh báo khi vượt; tự động giảm tần số cho hoạt động dài |
| Tuyến qua cầu lớn hoặc hầm chui cho elevation gain giả | Lệch tiêu chí số 6 | Ngoài phạm vi (dự án nhắm đường phố, công viên); cầu vượt đô thị nằm trong ngân sách 10%; sửa thủ công hoặc đổi tuyến nếu gặp |
| RDP thinning làm hụt quãng đường | Lệch tiêu chí số 2 | Hiệu chỉnh quãng đường sau thinning; ngưỡng mặc định 1m; tắt được |
| RDP bỏ mất điểm biên của khoảng dừng | Moving time sai | Danh sách chỉ số bắt buộc giữ, truyền vào thuật toán |
| `creator` lệch phương ngữ extension | File lộ là ghép máy | Phương ngữ khai trong hồ sơ thiết bị; writer suy ra namespace; có test chặn |

## Ghi chú về mục đích sử dụng

Kế hoạch này thiết kế cho trường hợp **tái tạo buổi tập đã thực sự diễn ra nhưng mất dữ liệu**
— đồng hồ hết pin, mất tín hiệu, quên bấm ghi. Vì vậy giao diện ở phase 4 lấy các thông số
bạn đã biết (quãng đường thực tế, thời gian thực tế, tuyến đường đã chạy) làm đầu vào bắt
buộc, thay vì để bạn chọn một con số tùy ý. Phần sinh dữ liệu chỉ lấp đầy những gì đồng hồ
đáng lẽ đã ghi.

Nếu sau này bạn dùng file cho bảng xếp hạng hoặc challenge có giải thưởng, lưu ý rằng điều
đó vi phạm điều khoản dịch vụ của Strava và có thể dẫn tới khóa tài khoản. Kế hoạch này
không tối ưu cho việc đó, và tôi khuyến nghị không dùng theo hướng ấy.

## Tiếp theo

```
/ak:cook plans/261011-0905-gpx-activity-generator/
```

Hoặc chạy từng phase:

```
/ak:cook plans/261011-0905-gpx-activity-generator/phase-01-foundation-gpx-core.md
```
