---
phase: 3
title: Mô hình chuyển động — nhiễu GPS, pace, elevation
status: pending
depends_on: [1]
owns:
  - src/core/models/random.ts
  - src/core/models/ornstein-uhlenbeck.ts
  - src/core/models/gps-noise.ts
  - src/core/models/elevation-smoothing.ts
  - src/core/models/pace-run.ts
  - src/core/models/pace-bike.ts
  - src/core/models/stops.ts
  - src/core/models/resample.ts
  - src/core/generate.ts
  - tests/ornstein-uhlenbeck.test.ts
  - tests/gps-noise.test.ts
  - tests/elevation-smoothing.test.ts
  - tests/pace.test.ts
  - tests/resample.test.ts
  - tests/generate.test.ts
---

# Phase 3 — Mô hình chuyển động

## Mục tiêu

Biến một tuyến đường hình học thành một chuỗi trackpoint có thời gian, nơi tốc độ và vị trí
biến thiên theo đúng cách mà một buổi tập thật và một máy GPS thật tạo ra.

Phase này quyết định tiêu chí chấp nhận số 5 và 6, và là thứ phân biệt một file GPX thuyết
phục với một file lộ liễu là máy sinh.

## Bối cảnh — vì sao các cách làm đơn giản đều hỏng

Ba cách tiếp cận phổ biến và lý do chúng thất bại:

**Chia đều thời gian theo quãng đường.** Cho ra pace phẳng tuyệt đối. Biểu đồ pace trên
Strava là một đường kẻ ngang — không người nào chạy được như vậy, kể cả trên máy chạy bộ.

**Thêm nhiễu Gauss độc lập vào mỗi toạ độ.** Đây là cái bẫy tinh vi hơn. Nghiên cứu đo đạc
GPS thực tế cho thấy nhiễu GPS **có tự tương quan** — mô hình nhiễu trắng không giải thích
được tương quan quan sát được và có phương sai lớn giả tạo. Nguyên nhân gây lệch (hình học
vệ tinh, trễ tầng điện ly, phản xạ đa đường từ nhà cao tầng) thay đổi theo thang thời gian
hàng chục giây, không phải từng giây.

Hậu quả cụ thể: nếu mỗi điểm lệch độc lập ±3m, thì tốc độ tức thời giữa hai điểm cách nhau
1 giây sẽ dao động cỡ ±4m/s — lớn hơn cả tốc độ chạy thật. Strava hiển thị thành biểu đồ
pace răng cưa dày đặc, và quãng đường tính ra bị phóng đại đáng kể vì cộng dồn các đoạn
zigzag.

**Thêm nhiễu vào đường thẳng để "làm cong".** Tạo ra đường zigzag cắt qua nhà dân và sông.
Trên bản đồ Strava trông còn giả hơn đường thẳng.

Cách làm đúng là: **snap vào đường thật trước** (phase 2 đã lo), rồi thêm nhiễu có tương
quan thời gian với biên độ nhỏ hơn bề rộng mặt đường.

## Các bước

### 3.1 Sinh số ngẫu nhiên tái lập được — `src/core/models/random.ts`

Dùng PRNG có hạt giống (mulberry32 hoặc xoshiro128) thay vì `Math.random()`. Ba lý do: test
tái lập được, người dùng tạo lại đúng file cũ bằng cách nhập lại hạt giống, và gỡ lỗi dễ hơn.

```typescript
export interface Rng {
  /** Số thực đều trong [0, 1). */
  next(): number;
  /** Số thực theo phân phối chuẩn, trung bình 0, độ lệch chuẩn 1. */
  gaussian(): number;
}

export function createRng(seed: number): Rng;
```

`gaussian()` dùng biến đổi Box–Muller. Lưu ý Box–Muller sinh ra hai giá trị mỗi lần — nhớ
cache giá trị thứ hai, nếu không lãng phí một nửa và làm lệch thống kê khi test.

### 3.2 Quá trình Ornstein–Uhlenbeck — `src/core/models/ornstein-uhlenbeck.ts`

Đây là nền tảng dùng chung cho cả nhiễu GPS lẫn dao động pace.

Phương trình vi phân ngẫu nhiên:

```
dx = θ(μ − x)dt + σ·dW
```

Trong đó `θ` là tốc độ hồi quy về trung bình, `μ` là giá trị trung bình, `σ` là cường độ
nhiễu, `dW` là gia số Wiener. Quá trình này mean-reverting, liên tục, và chỉ có vài tham số
— đúng thứ ta cần.

Nghiệm chính xác cho bước rời rạc `dt` (dùng dạng này thay vì Euler–Maruyama để ổn định số
học khi `dt` lớn):

```typescript
export function stepOU(
  current: number,
  dt: number,
  theta: number,
  mu: number,
  sigma: number,
  rng: Rng,
): number {
  const decay = Math.exp(-theta * dt);
  const mean = mu + (current - mu) * decay;
  // Phương sai của phân phối dừng, co lại theo dt.
  const variance = (sigma ** 2 / (2 * theta)) * (1 - decay ** 2);
  return mean + Math.sqrt(variance) * rng.gaussian();
}
```

Viết thêm `generateOUSeries(n, dt, params, rng): number[]` sinh cả chuỗi.

Về tham số hoá: người dùng và code gọi nên nghĩ theo **thời gian tương quan** `τ = 1/θ`
(đơn vị giây) và **độ lệch chuẩn dừng** `s = σ/√(2θ)` (đơn vị mét hoặc %), vì hai đại lượng
này có ý nghĩa vật lý trực tiếp. Viết hàm chuyển đổi `fromPhysical(tau, stationarySd)`.

### 3.3 Nhiễu GPS — `src/core/models/gps-noise.ts`

Đây là mục được đầu tư nhiều nhất trong phase, vì phạm vi sử dụng của dự án là chạy và đạp
trong phố. Trong môi trường đó, **nhiễu ngang là đặc trưng chi phối toàn bộ vẻ chân thực của
file**: tín hiệu nảy giữa các khối nhà cao tầng, và dấu vết nó để lại trên bản đồ Strava là
thứ người xem nhìn thấy ngay. Nhiễu đứng thì ngược lại — nó bị bộ lọc elevation ở mục 3.4
làm mượt đi phần lớn, nên không đáng đầu tư tương xứng.

```typescript
export interface GpsNoiseParams {
  /** Thời gian tương quan của trôi nền, giây. */
  correlationTime: number;
  /** Sai số RMS theo phương ngang, mét. */
  horizontalRms: number;
  /** Sai số RMS theo phương đứng, mét. */
  verticalRms: number;
  /**
   * Tỉ lệ dị hướng: RMS ngang trục (vuông góc hướng đi) chia cho RMS dọc trục.
   * 1.0 là đẳng hướng. Phố càng hẹp và nhà càng cao thì càng lớn.
   */
  crossTrackRatio: number;
  /** Xác suất mỗi giây xảy ra một cú nảy đa đường. 0 là tắt. */
  multipathRate: number;
  /** Biên độ cú nảy, mét. */
  multipathMagnitude: number;
}

export const NOISE_PRESETS: Record<string, GpsNoiseParams> = {
  /** Đường trống, trời quang, tầm nhìn vệ tinh tốt. */
  openSky: {
    correlationTime: 45, horizontalRms: 2.5, verticalRms: 4,
    crossTrackRatio: 1.1, multipathRate: 0, multipathMagnitude: 0,
  },
  /** Công viên, đường có cây thưa và nhà thấp. */
  park: {
    correlationTime: 40, horizontalRms: 3, verticalRms: 5,
    crossTrackRatio: 1.2, multipathRate: 0.002, multipathMagnitude: 5,
  },
  /** Đường phố có nhà 3–5 tầng hai bên. */
  suburban: {
    correlationTime: 35, horizontalRms: 4, verticalRms: 6,
    crossTrackRatio: 1.5, multipathRate: 0.008, multipathMagnitude: 8,
  },
  /** Phố hẹp, nhà cao tầng, đa đường mạnh. */
  urbanCanyon: {
    correlationTime: 25, horizontalRms: 8, verticalRms: 12,
    crossTrackRatio: 2.2, multipathRate: 0.025, multipathMagnitude: 15,
  },
  /** Dưới tán cây rậm. */
  forest: {
    correlationTime: 30, horizontalRms: 6, verticalRms: 9,
    crossTrackRatio: 1.3, multipathRate: 0.012, multipathMagnitude: 10,
  },
};
```

#### Vì sao nhiễu ngang trong phố không đẳng hướng

Mô hình OU hai trục độc lập đông–tây và bắc–nam cho ra nhiễu **đẳng hướng** — lệch đều mọi
phía. Ngoài đồng trống thì đúng, vì nguyên nhân gây lệch (hình học vệ tinh, tầng điện ly)
không ưu tiên phương nào.

Trong phố thì không. Nguyên nhân chi phối là **đa đường**: tín hiệu dội khỏi mặt tường trước
khi tới máy thu, khiến khoảng cách đo dài hơn thật. Mặt tường nằm hai bên đường, nên sai số
đẩy máy thu lệch **ngang qua đường** nhiều hơn là **dọc theo đường**. Kết quả trên bản đồ là
vệt GPS trông như bị ép dẹt dọc theo trục đường rồi thỉnh thoảng trượt sang vỉa hè bên kia —
ai từng chạy trong phố và xem lại file đều nhận ra hình dạng này.

Vì vậy sinh chuỗi OU trong **hệ toạ độ gắn với hướng đi** chứ không phải hệ đông–bắc cố
định: một chuỗi cho độ lệch *dọc trục* (along-track), một chuỗi cho *ngang trục*
(cross-track), rồi mới xoay về hệ địa lý theo hướng đi tại điểm đó. Độ lệch chuẩn của chuỗi
ngang trục nhân thêm `crossTrackRatio`.

Hướng đi tại mỗi điểm lấy từ `bearing()` của phase 1, tính trên **đường gốc đã snap** chứ
không phải trên chuỗi đã nhiễu — dùng chuỗi đã nhiễu thì hướng đi tự nó bị nhiễu và phép
xoay mất ý nghĩa. Ở các khoảng dừng, người đứng yên nên `bearing` không xác định; giữ nguyên
hướng của điểm di chuyển cuối cùng trước đó.

#### Cú nảy đa đường

Trôi nền kiểu OU là liên tục, nhưng đa đường trong phố còn tạo ra loại sai thứ hai: **nảy
đột ngột**. Khi máy thu mất tầm nhìn trực tiếp tới một vệ tinh và chuyển sang bám tín hiệu
phản xạ, vị trí nhảy vài mét đến chục mét trong vòng một hai giây rồi hồi lại. Đây là điều
chuỗi OU thuần không tạo ra được, và cũng là thứ phân biệt file chạy phố thật với file chạy
phố sinh bằng mô hình trơn.

Mô hình hoá bằng một quá trình đơn giản: mỗi giây, với xác suất `multipathRate`, kích hoạt
một cú nảy. Cú nảy có biên độ lấy từ phân phối lệch phải quanh `multipathMagnitude`, hướng
thiên về trục ngang (dùng chính `crossTrackRatio`), kéo dài 1–3 giây rồi tắt dần theo hàm
mũ. Cộng vào độ lệch nền.

Ở preset `urbanCanyon`, `multipathRate: 0.025` cho ra trung bình khoảng 1,5 cú nảy mỗi phút
— khớp với cảm nhận khi chạy trong phố nhiều nhà cao tầng.

Cú nảy vẫn chịu ràng buộc biên độ ở bước 5 dưới đây, nên nó không đẩy điểm ra khỏi mặt
đường quá xa. Có chủ đích: ta muốn vệt GPS trông bị nảy, không muốn nó nhảy qua nóc nhà.

#### Thuật toán

1. Sinh hai chuỗi OU độc lập cho độ lệch **dọc trục** và **ngang trục**. Chuỗi ngang trục
   dùng độ lệch chuẩn nhân `crossTrackRatio`.
2. Sinh chuỗi cú nảy đa đường và cộng vào, chủ yếu lên thành phần ngang trục.
3. Làm mượt mỗi chuỗi bằng trung bình trượt cửa sổ 3–5 điểm. Bước này mô phỏng bộ lọc
   Kalman bên trong máy GPS thật — mọi thiết bị thương mại đều lọc trước khi ghi, nên dữ
   liệu thật mượt hơn nhiễu thô. Cửa sổ ngắn để cú nảy còn giữ được nét đột ngột; cửa sổ
   dài sẽ bôi nó thành một chỗ phình trơn.
4. Xoay độ lệch (dọc, ngang) về hệ (đông, bắc) theo hướng đi tại điểm đó, rồi dịch chuyển
   điểm bằng `destination()` từ phase 1. Nhớ chia thành phần đông–tây cho `cos(lat)`.
5. **Ràng buộc biên độ.** Sau khi dịch, kiểm tra khoảng cách từ điểm mới tới polyline gốc.
   Nếu vượt ngưỡng (mặc định 12m), kéo điểm về phía đường gốc cho đến khi nằm trong ngưỡng.
   Bước này đảm bảo tiêu chí chấp nhận số 4.

Nhiễu độ cao xử lý riêng với chuỗi OU thứ ba, thời gian tương quan dài hơn (60–120s) vì sai
số độ cao GPS trôi chậm hơn sai số ngang. Giữ đơn giản — không dị hướng, không cú nảy — vì
bộ lọc Savitzky–Golay ở mục 3.4 sẽ làm mượt phần lớn nhiễu này trước khi nó tới file.

### 3.4 Làm mượt elevation — `src/core/models/elevation-smoothing.ts`

Dữ liệu DEM 30m có nhiễu bậc thang do lượng tử hoá độ phân giải: biên độ nhỏ, vài mét, nhưng
tần số cao và rải đều toàn tuyến. Ghi thẳng vào GPX sẽ khiến Strava cộng dồn các bậc thành
elevation gain phóng đại — một tuyến bằng phẳng có thể ra 200m leo dốc.

Dùng **bộ lọc Savitzky–Golay** (đa thức bậc 2, cửa sổ 11–21 điểm) thay vì trung bình trượt,
vì Savitzky–Golay giữ được biên độ của đỉnh và đáy thật trong khi vẫn khử nhiễu tần số cao.
Trung bình trượt sẽ làm bẹt các đỉnh đồi thật.

Một bộ lọc là đủ cho phạm vi sử dụng của dự án này. Dự án nhắm vào đường phố đô thị, công
viên, và các vòng chạy quanh khu nhà — địa hình ở đó biến thiên đều và nằm gọn trong giả
định của Savitzky–Golay. Các kiểu sai cấu trúc của DEM cần cơ chế riêng (cầu lớn qua sông,
hầm chui xuyên núi, đường đèo) nằm ngoài phạm vi; xem mục rủi ro ở cuối phase.

Sau khi làm mượt, tính elevation gain theo cách Strava làm: chỉ cộng các chênh lệch dương
vượt ngưỡng tối thiểu (Strava dùng khoảng 3m) để loại nhiễu còn sót.

Viết hàm `calculateGain(elevations: number[], threshold: number): number` để phase 6 đối
chiếu với con số Strava báo.

### 3.5 Mô hình pace chạy bộ — `src/core/models/pace-run.ts`

Chi phí năng lượng theo độ dốc, từ đường cong Minetti đo trên máy chạy ở độ dốc −45% đến
+45%:

```typescript
/**
 * Chi phí năng lượng chạy bộ, J/kg/m, theo độ dốc i (dạng thập phân: 0.05 = 5%).
 * Đa thức khớp dữ liệu đo của Minetti và cộng sự.
 */
export function minettiCost(i: number): number {
  const clamped = Math.max(-0.45, Math.min(0.45, i));
  return (
    280.5 * clamped ** 5 -
    58.7 * clamped ** 4 -
    76.8 * clamped ** 3 +
    51.9 * clamped ** 2 +
    19.6 * clamped +
    2.5
  );
}
```

Ở độ dốc 0, chi phí khoảng 3,8 J/kg/m (hằng số 2,5 trong công thức là chi phí *net*, chưa
kể chuyển hoá cơ bản). Lên dốc 10%, chi phí tăng gần gấp đôi. Quy tắc thực nghiệm: mỗi 1%
độ dốc làm tăng khoảng 2,5% nỗ lực.

Giữ nỗ lực không đổi, tốc độ tỉ lệ nghịch với chi phí:

```
speed(i) = speed(0) × cost(0) / cost(i)
```

**Phải kẹp độ dốc** ngoài khoảng [−0,45, +0,45] vì đa thức bậc 5 phân kỳ rất nhanh ngoài
miền đo. Và độ dốc phải tính trên elevation **đã làm mượt** — dùng dữ liệu thô sẽ cho ra độ
dốc giả hàng chục phần trăm giữa hai điểm cách nhau vài mét.

Ba hệ số điều chỉnh còn lại:

**Dao động tự nhiên.** Chuỗi OU với thời gian tương quan 30–90 giây, độ lệch chuẩn 3–6% pace
cơ sở. Đây là lý do tiêu chí chấp nhận số 5 yêu cầu độ lệch chuẩn pace trong khoảng 3–8%.

**Mệt mỏi.** Hệ số tuyến tính theo tiến độ: `1 + fatigueFactor × progress`, với
`fatigueFactor` khoảng 0,02–0,05. Cho phép giá trị âm để mô phỏng negative split.

**Khởi động.** 200–500m đầu chậm hơn 5–10%, tăng dần về pace mục tiêu. Gần như mọi buổi
chạy thật đều có.

### 3.6 Mô hình pace đạp xe — `src/core/models/pace-bike.ts`

Đạp xe khác hẳn chạy bộ: lực cản không khí tỉ lệ bình phương tốc độ và chiếm ưu thế ở tốc
độ cao, còn xuống dốc thì không tốn sức mà vẫn nhanh.

Phương trình công suất:

```
P = (F_lăn + F_dốc + F_khí) × v / hiệu_suất

F_lăn  = Crr × m × g × cos(θ)
F_dốc  = m × g × sin(θ)
F_khí  = ½ × ρ × CdA × v²
```

Tham số mặc định hợp lý: `Crr = 0,005` (lốp đường nhựa), `CdA = 0,32 m²` (tư thế ngồi
thẳng), `ρ = 1,225 kg/m³`, khối lượng người + xe nhập được, hiệu suất truyền động 0,97.

Giữ công suất không đổi, giải phương trình bậc ba tìm `v`. Dùng Newton–Raphson, hội tụ sau
4–5 vòng lặp với giá trị khởi tạo là tốc độ trước đó.

Hai ràng buộc thực tế:

- **Xuống dốc:** khi công suất cần thiết âm, người đạp thả trôi. Tốc độ bị giới hạn bởi cân
  bằng lực cản không khí, và bởi tốc độ an toàn tối đa (mặc định 65 km/h).
- **Lên dốc gắt:** tốc độ không xuống dưới khoảng 6 km/h — chậm hơn thì người ta xuống dắt bộ.

### 3.7 Mô phỏng dừng — `src/core/models/stops.ts`

Chèn các khoảng dừng tại vị trí hợp lý:

- **Giao lộ.** Phát hiện bằng cách tìm điểm có đổi hướng trên 60 độ trong đoạn ngắn. Xác
  suất dừng 30%, thời lượng 20–90 giây (phân phối lệch phải — hầu hết ngắn, vài lần dài).
- **Dừng tự chọn.** Uống nước, buộc dây giày, chụp ảnh. Khoảng mỗi 20–30 phút, thời lượng
  10–40 giây.

Strava tính **moving time** bằng cách loại các đoạn tốc độ dưới ngưỡng, còn **elapsed time**
tính cả. Vì vậy mô hình phải tách bạch hai đại lượng: nếu người dùng nhập "chạy 50 phút" thì
đó thường là moving time, và elapsed time sẽ dài hơn.

Giao diện ở phase 4 phải hỏi rõ người dùng nhập con số nào.

### 3.8 Lưới thời gian giây chẵn — `src/core/models/resample.ts`

Mô hình pace ở các bước trên cho ra tốc độ biến thiên liên tục dọc tuyến. Nếu ta đi theo
từng điểm hình học của route và tính thời gian tới mỗi điểm, kết quả là các mốc thời gian
thực tuỳ ý: 0s, 1,37s, 2,81s, 4,02s…

Nhưng **thiết bị thật không ghi như vậy**. Đồng hồ GPS lấy mẫu theo xung 1Hz của bộ thu, nên
mọi trackpoint rơi đúng giây tròn. Timestamp kiểu `06:30:01.374Z` lộ ngay là máy sinh.

**Cách làm sai là làm tròn.** Lấy chuỗi mốc thực rồi làm tròn từng cái về giây gần nhất gây
hai lỗi. Thứ nhất, hai điểm gần nhau có thể dồn về cùng một giây, vi phạm ràng buộc thời
gian tăng đơn điệu nghiêm ngặt mà `validateActivity` ở phase 1 bắt. Thứ hai, tinh vi hơn:
toạ độ giữ nguyên trong khi thời gian bị dịch tới 0,5 giây, nên tốc độ tức thời Strava tính
giữa hai điểm liên tiếp sai lệch cục bộ — ở pace chạy bộ 5:00/km, dịch 0,5s trên một bước
1s làm tốc độ đoạn đó sai tới 50%. Rải đều toàn tuyến, đó chính là biểu đồ pace răng cưa mà
cả phase này đang cố tránh.

**Cách đúng là đảo ngược câu hỏi.** Thay vì hỏi "điểm hình học này rơi vào lúc nào", hỏi
**"tại giây thứ `k`, người chạy đang ở đâu"**:

```typescript
export function resampleToIntegerSeconds(
  route: RoutePoint[],      // đã có elevation mượt
  speedAt: (distance: number) => number,
  startTime: Date,
): TrackPoint[];
```

Thuật toán tích luỹ:

1. Giữ hai biến chạy: `t` (thời gian đã trôi, số thực) và `d` (quãng đường đã đi).
2. Duyệt từng đoạn của route. Với mỗi đoạn, tính thời gian cần để đi hết đoạn đó theo tốc
   độ hiện hành, cộng dồn vào `t`.
3. **Mỗi khi `t` vượt qua một mốc giây tròn tiếp theo**, tính ngược lại xem tại đúng mốc đó
   quãng đường tích luỹ là bao nhiêu, rồi **nội suy toạ độ và độ cao** tại vị trí ấy giữa
   hai điểm route lân cận. Phát ra một trackpoint với timestamp là giây tròn đó.
4. Một đoạn route dài có thể cho ra nhiều trackpoint (chạy chậm, đoạn dài); một đoạn ngắn có
   thể không cho ra điểm nào (đi qua trong vòng chưa đầy một giây). Vòng lặp phải xử lý được
   cả hai, nên dùng `while` ở bước 3 chứ không phải `if`.

Nội suy toạ độ dùng nội suy tuyến tính giữa hai điểm route theo tỉ lệ quãng đường. Ở khoảng
cách dưới vài chục mét, sai số so với nội suy trên cung lớn (great circle) dưới 1mm — không
đáng kể so với nhiễu GPS vài mét sẽ thêm sau. Độ cao nội suy tuyến tính theo cùng tỉ lệ.

Ba điều kiện biên:

- **Khoảng dừng.** Khi tốc độ bằng 0, `d` không tăng nhưng `t` vẫn chạy, nên các giây liên
  tiếp cho ra các trackpoint **trùng toạ độ**. Đúng như vậy: thiết bị thật đứng yên vẫn ghi
  mỗi giây một điểm. Đây cũng là lý do bước RDP ở phase 1 cần `keepIndices` — nếu không, cả
  cụm điểm trùng này bị xoá sạch. Hàm trả thêm chỉ số biên của từng khoảng dừng để
  `generate.ts` chuyển tiếp xuống RDP.
- **Điểm cuối.** Điểm route cuối gần như chắc chắn không rơi đúng giây tròn. Phát một
  trackpoint cuối tại giây tròn **cuối cùng không vượt quá** tổng thời gian; phần dư dưới 1
  giây bị bỏ. Điều này làm hụt quãng đường chưa tới một bước chân, nằm sâu dưới ngưỡng 1% —
  nhưng vẫn phải đo *sau* bước này, không phải trước.
- **`startTime` phải là giây tròn.** Cắt mili giây ngay khi nhận, trước khi cộng dồn, nếu
  không toàn bộ lưới lệch đi một phần giây.

Vị trí trong chuỗi quan trọng: bước này chạy **sau** khi có mô hình tốc độ và **trước** khi
thêm nhiễu GPS. Đảo lại thì phép nội suy tuyến tính sẽ làm phẳng chính phần nhiễu vừa thêm,
đúng lỗi mà mục 3.3 cảnh báo.

### 3.9 Ghép nối — `src/core/generate.ts`

Hàm chính, thứ tự thao tác rất quan trọng:

```typescript
export function generateActivity(
  route: RoutePoint[],      // đã snap vào đường thật, đã có elevation thô
  params: ActivityParams,
  device: DeviceProfile,
  rng: Rng,
): Activity {
  // 1. Làm mượt elevation bằng Savitzky–Golay.
  // 2. Tính độ dốc tại mỗi điểm từ elevation đã mượt.
  // 3. Tính hàm tốc độ theo quãng đường, dùng mô hình pace tương ứng.
  // 4. Chèn các khoảng dừng vào hàm tốc độ.
  // 5. Hiệu chỉnh để tổng thời gian khớp mục tiêu người dùng (lặp).
  // 6. Lấy mẫu về lưới giây chẵn, nội suy toạ độ tại mỗi giây.
  // 7. Thêm nhiễu GPS vào toạ độ và độ cao.
  // 8. Thêm nhịp tim và cadence nếu người dùng bật.
  // 9. RDP thinning, giữ các chỉ số biên khoảng dừng.
  // 10. Đo quãng đường trên kết quả cuối; lệch quá ngưỡng thì quay lại bước 5.
}
```

Ba chỗ dễ sai, mỗi chỗ đều là một ràng buộc thứ tự:

**Lượng tử hoá thời gian trước, nhiễu sau.** Bước 6 phải chạy trước bước 7. Nội suy tuyến
tính giữa hai điểm đã nhiễu sẽ làm phẳng chính phần nhiễu đó.

**Nhiễu GPS sau khi tính độ dốc.** Thêm nhiễu trước bước 2 thì độ dốc hỏng hoàn toàn — nhiễu
độ cao ±4m trên quãng 5m giữa hai điểm cho ra độ dốc 80%.

**RDP là bước cuối cùng, và phép đo quãng đường phải nằm sau nó.** Đây là chỗ hai hiệu ứng
ngược dấu gặp nhau, và đo sai thời điểm sẽ ra kết quả lệch mà không có test nào bắt được:

- Nhiễu GPS **làm tăng** quãng đường đo được (đường zigzag nhẹ dài hơn đường thẳng). Với
  nhiễu có tương quan thì mức tăng khoảng 0,3–0,8%.
- RDP thinning **làm giảm** quãng đường (bỏ điểm làm chuỗi thẳng ra), khoảng 0,1–0,2% ở
  ngưỡng 1m.

Hai hiệu ứng triệt tiêu nhau một phần, nhưng không đủ để bỏ qua: tổng còn lại vẫn cùng bậc
với ngân sách 1% của tiêu chí chấp nhận số 2. Chỉ có một cách chắc chắn, là **đo trên đúng
chuỗi điểm sẽ được ghi vào file** — sau nhiễu, sau thinning — rồi hiệu chỉnh nếu lệch.

**Hiệu chỉnh thời gian cần lặp.** Nhân chuỗi tốc độ với một hệ số sẽ thay đổi thời gian,
nhưng các khoảng dừng không co giãn theo. Lặp 2–3 vòng: tính thời gian, so với mục tiêu,
điều chỉnh hệ số cho phần di chuyển, tính lại. Hội tụ nhanh vì quan hệ gần tuyến tính.

Lưu ý vòng lặp ở bước 10 chỉ chỉnh hệ số quãng đường rồi chạy lại từ bước 5 — nó **không**
đổi hạt giống RNG, nếu không mỗi vòng lặp sẽ cho một hình dạng nhiễu khác và vòng lặp không
hội tụ. Giới hạn 5 vòng, sau đó báo sai lệch còn lại cho tầng gọi.

## Kiểm thử

### `tests/ornstein-uhlenbeck.test.ts`

Test thống kê, chạy với hạt giống cố định và cỡ mẫu lớn (10.000 điểm):

- Trung bình chuỗi hội tụ về `μ`, sai số dưới 5% độ lệch chuẩn.
- Độ lệch chuẩn mẫu khớp giá trị dừng lý thuyết `σ/√(2θ)`, sai số dưới 10%.
- **Tự tương quan ở độ trễ `τ` xấp xỉ `1/e ≈ 0,368`** — đây là test quan trọng nhất, nó xác
  nhận quá trình thực sự có tương quan chứ không phải nhiễu trắng.
- Cùng hạt giống cho cùng kết quả; khác hạt giống cho kết quả khác.

### `tests/gps-noise.test.ts`

- Mọi điểm sau khi thêm nhiễu nằm trong ngưỡng khoảng cách tới polyline gốc, kể cả các
  điểm trúng cú nảy đa đường.
- Sai số RMS của chuỗi khớp tham số `horizontalRms`, sai số dưới 15%.
- Hiệu chỉnh `cos(lat)`: nhiễu ở vĩ độ 60°N và ở xích đạo cho cùng độ lệch tính bằng mét.
- **Tốc độ tức thời giữa các điểm liên tiếp không có bước nhảy phi lý** — tính đạo hàm bậc
  hai của chuỗi vị trí, kiểm tra không vượt gia tốc 3 m/s². Test này trực tiếp bắt lỗi dùng
  nhiễu trắng. Chạy với `multipathRate: 0` để tách bạch hai hiện tượng.

Về dị hướng và cú nảy — phần đầu tư chính cho môi trường đô thị:

- **Dị hướng đúng chiều.** Trên một tuyến thẳng theo hướng bắc với `crossTrackRatio: 2.2`,
  phân rã độ lệch của từng điểm thành thành phần dọc và ngang trục: độ lệch chuẩn ngang trục
  lớn gấp khoảng 2,2 lần dọc trục, sai số dưới 15%.
- **Dị hướng bám theo hướng đi, không bám hệ toạ độ.** Lặp lại test trên với tuyến thẳng
  theo hướng đông, rồi hướng đông bắc. Tỉ lệ ngang/dọc giữ nguyên ở cả ba. Test này bắt lỗi
  sinh nhiễu trong hệ đông–bắc rồi quên xoay — lỗi đó sẽ làm test hướng bắc xanh nhưng hai
  test kia đỏ.
- **`crossTrackRatio: 1.0` cho nhiễu đẳng hướng**, tỉ lệ ngang/dọc xấp xỉ 1. Xác nhận preset
  `openSky` không bị ép dẹt.
- **Cú nảy xuất hiện đúng tần suất.** Với `multipathRate: 0.025` trên chuỗi 10.000 giây,
  đếm số sự kiện vượt ngưỡng biên độ: khớp kỳ vọng, sai số dưới 20%.
- **Cú nảy đột ngột hơn trôi nền.** So phân phối hiệu vị trí giữa hai điểm liên tiếp khi bật
  và tắt đa đường: bật thì đuôi phải của phân phối dày hơn rõ rệt. Test này xác nhận bước
  làm mượt cửa sổ 3–5 điểm không bôi mất nét đột ngột của cú nảy.
- **`multipathRate: 0` cho kết quả trùng khít mô hình OU thuần**, từng điểm một. Xác nhận
  nhánh đa đường thực sự tắt chứ không chỉ nhỏ đi.
- Ở khoảng dừng, hướng đi không xác định nhưng hàm vẫn chạy và giữ hướng của điểm di chuyển
  cuối cùng — không sinh `NaN`.

### `tests/elevation-smoothing.test.ts`

- Chuỗi bậc thang mô phỏng lượng tử hoá SRTM 30m (bậc 1m, chu kỳ đều): sau khi làm mượt,
  elevation gain giảm về gần 0, khớp với địa hình phẳng thật bên dưới.
- Savitzky–Golay giữ biên độ đỉnh đồi thật tốt hơn trung bình trượt cùng cửa sổ. Dựng một
  đỉnh cao 20m rộng 40 điểm và so biên độ còn lại sau mỗi bộ lọc.
- Một con dốc thật 8% dài 500m giữ nguyên độ dốc sau khi làm mượt, sai lệch dưới 5%.
- Cửa sổ lọc dài hơn chuỗi đầu vào không gây lỗi — tuyến rất ngắn phải xử lý được.
- `calculateGain` với ngưỡng 3m bỏ qua các dao động nhỏ hơn ngưỡng.

### `tests/resample.test.ts`

- **Mọi timestamp có `getUTCMilliseconds() === 0`.** Đây là test cốt lõi của mục 3.8.
- Chuỗi thời gian cách nhau đúng 1 giây, không sót không lặp.
- Tốc độ không đổi trên tuyến thẳng: toạ độ các điểm cách đều nhau, sai số dưới 1cm.
- Tốc độ gấp đôi cho ra số điểm bằng nửa trên cùng quãng đường.
- Đoạn route ngắn hơn quãng đường đi trong 1 giây **không** sinh điểm nào, và vòng lặp vẫn
  chạy đúng tiếp (test này bắt lỗi dùng `if` thay vì `while`).
- Một đoạn route dài sinh nhiều điểm, nội suy đúng tỉ lệ dọc đoạn.
- Khoảng dừng: tốc độ 0 trong 30 giây cho ra đúng 30 điểm trùng toạ độ, và chỉ số biên trả
  về trỏ đúng vào điểm đầu và cuối của cụm.
- `startTime` có mili giây khác 0 bị cắt về giây tròn, toàn bộ lưới vẫn đều.
- Tổng quãng đường của chuỗi kết quả khớp quãng đường route gốc, hụt dưới một bước chân.

### `tests/pace.test.ts`

- `minettiCost(0)` cho giá trị khoảng 2,5 (chi phí net ở độ dốc bằng không).
- `minettiCost(0.1)` lớn hơn `minettiCost(0)` khoảng gấp đôi.
- Hàm kẹp đúng: `minettiCost(0.9)` bằng `minettiCost(0.45)`.
- Chạy lên dốc 5% chậm hơn chạy bằng; xuống dốc nhẹ 2–3% nhanh hơn chạy bằng.
- Xuống dốc rất gắt (−20%) **chậm hơn** chạy bằng — đường cong Minetti có cực tiểu quanh
  −10%, dốc hơn nữa thì phải phanh. Test này bắt lỗi dùng mô hình tuyến tính thay vì Minetti.
- Mô hình đạp: ở công suất không đổi, tốc độ giảm khi độ dốc tăng; xuống dốc bị kẹp ở tốc
  độ an toàn tối đa.

### `tests/generate.test.ts`

Test đầu-cuối trên một tuyến tổng hợp:

- Tổng thời gian khớp mục tiêu, sai lệch dưới 2%.
- Tổng quãng đường khớp mục tiêu, sai lệch dưới 1%.
- Độ lệch chuẩn pace nằm trong khoảng 3–8% pace trung bình.
- Chuỗi thời gian tăng đơn điệu nghiêm ngặt.
- Không có tốc độ tức thời nào vượt 2 lần tốc độ trung bình (trừ các đoạn xuống dốc đã đánh dấu).
- Elevation gain tính ra khớp với gain của dữ liệu DEM đầu vào, sai lệch dưới 10%.
- **Mọi timestamp là giây chẵn** sau toàn bộ chuỗi xử lý, kể cả sau RDP.
- **Quãng đường đo trên chuỗi điểm cuối cùng** (sau nhiễu và sau thinning) nằm trong 1% mục
  tiêu. Đo lại ở cả ba thời điểm — trước nhiễu, sau nhiễu, sau thinning — và ghi cả ba vào
  log test để thấy rõ hai hiệu ứng ngược dấu.
- Khoảng dừng vẫn nhận ra được trên chuỗi cuối: với mỗi lần dừng đã chèn, tồn tại hai điểm
  liên tiếp cách nhau đúng thời lượng dừng mà quãng đường gần như không đổi. Xác nhận RDP
  không xoá mất bằng chứng khoảng dừng.
- Chạy hai lần cùng hạt giống cho ra file giống hệt từng byte.

## Điều kiện hoàn thành

1. `npm test` xanh, bao gồm toàn bộ test thống kê.
2. Sinh được hoạt động hoàn chỉnh từ một tuyến đường mẫu, đạt cả ba tiêu chí thời gian,
   quãng đường, và độ biến thiên pace.
3. Vẽ biểu đồ pace của kết quả và xác nhận bằng mắt rằng nó trông như một buổi chạy thật —
   có dao động liên tục, có đoạn chậm lúc lên dốc, không có răng cưa tần số cao.
4. Lõi vẫn không import gì từ React hay DOM.
5. Sinh thử trên một tuyến phố đô thị thật, xác nhận biểu đồ elevation trơn và gain nằm
   trong 10% so với con số tra từ nguồn độc lập.
6. Mật độ điểm trong file kết quả biến thiên theo hình dạng tuyến — dày ở khúc cua, thưa ở
   đoạn thẳng — chứ không đều tăm tắp.

## Rủi ro

| Rủi ro | Cách xử lý |
|---|---|
| Tham số nhiễu không khớp thiết bị thật | Phase 6 đo thống kê từ file GPX thật và hiệu chỉnh preset |
| Test thống kê chập chờn (flaky) | Hạt giống cố định, cỡ mẫu lớn, ngưỡng rộng rãi |
| Đa thức Minetti phân kỳ ngoài miền đo | Kẹp độ dốc; có test cho giá trị cực đoan |
| Newton–Raphson không hội tụ ở mô hình đạp | Giới hạn 20 vòng lặp, lùi về tìm kiếm nhị phân |
| Hiệu chỉnh thời gian xung đột với hiệu chỉnh quãng đường | Lặp xen kẽ; ưu tiên quãng đường vì Strava hiển thị nổi bật hơn |
| Tuyến đi qua cầu lớn hoặc hầm chui: DEM trả cao độ đáy sông hoặc đỉnh đồi, gain sai | Ngoài phạm vi dự án (đường phố, công viên). Cầu vượt đô thị biên độ nhỏ, nằm trong ngân sách 10% của tiêu chí số 6. Nếu phase 6 đo thấy lệch thật, sửa thủ công độ cao hoặc chọn lại tuyến |
| Nhiễu và thinning cùng tác động quãng đường, ngược dấu | Đo trên chuỗi cuối cùng sau cả hai; vòng hiệu chỉnh giữ nguyên hạt giống |
| Vòng hiệu chỉnh quãng đường không hội tụ | Giới hạn 5 vòng, giữ nguyên hạt giống, báo sai lệch còn lại lên tầng gọi |
| RDP xoá cụm điểm đứng yên của khoảng dừng | `keepIndices` từ bước lấy mẫu; test đầu–cuối xác nhận khoảng dừng còn nhận ra được |
