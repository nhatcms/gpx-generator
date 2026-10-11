---
phase: 1
title: Nền tảng dự án và lõi sinh GPX
status: pending
depends_on: []
owns:
  - package.json
  - tsconfig.json
  - vite.config.ts
  - src/core/types.ts
  - src/core/gpx/writer.ts
  - src/core/gpx/devices.ts
  - src/core/gpx/validate.ts
  - src/core/geo.ts
  - src/core/simplify.ts
  - tests/gpx-writer.test.ts
  - tests/geo.test.ts
  - tests/simplify.test.ts
---

# Phase 1 — Nền tảng dự án và lõi sinh GPX

## Mục tiêu

Dựng khung dự án và viết bộ sinh file GPX 1.1 hợp lệ. Kết thúc phase này, chạy một lệnh test
là sinh được file GPX từ dữ liệu giả lập cứng và kiểm chứng được nó đúng schema.

Phase này cố tình không đụng tới bản đồ hay mô hình chuyển động — chỉ lo định dạng file và
các phép toán địa lý nền tảng, để phase 2 và 3 xây lên trên mà không giẫm chân nhau.

## Bối cảnh

Strava đọc GPX 1.0 và 1.1 theo chuẩn Topografix. Mỗi trackpoint **bắt buộc** có `<time>`;
thiếu thì hoạt động bị xếp loại virtual. Giới hạn 25.000 điểm mỗi route.

Ba namespace extension được Strava hỗ trợ: Garmin `TrackPointExtension` (`hr`, `cad`,
`atemp`), Cluetrust (`cadence`, `distance`, `hr`, `temp`), và định dạng chung. Strava nói
rõ họ không hỗ trợ extension tự chế. Ta dùng Garmin namespace vì nó phổ biến nhất và khớp
với thiết bị thật.

Một ràng buộc đi kèm mà phase này phải ép ở mức kiểu dữ liệu: **`creator` và phương ngữ
extension phải khớp nhau**. Phần ghi file GPX nằm trong firmware của thiết bị, nên mỗi hãng
ghi đúng một phương ngữ — không có thiết bị nào khai `creator="Garmin Connect"` rồi ghi nhịp
tim trong namespace Cluetrust. Tổ hợp lệch như vậy là dấu hiệu file được ghép từ nhiều nguồn.
Cách chặn là không cho writer tự chọn namespace: nó phải suy ra từ hồ sơ thiết bị.

## Các bước

### 1.1 Khởi tạo dự án

```bash
npm create vite@latest . -- --template react-ts
npm install maplibre-gl uplot
npm install -D vitest @types/node
```

Cấu hình `tsconfig.json` ở chế độ `strict`. Thêm script `test` chạy Vitest.

Lõi sinh dữ liệu nằm dưới `src/core/` và **không được import bất cứ thứ gì từ React,
MapLibre, hay DOM**. Ràng buộc này cho phép test lõi bằng Vitest thuần, và sau này tách
thành CLI nếu cần. Thêm một test nhỏ dùng `madge` hoặc kiểm tra import thủ công để giữ ranh
giới này.

### 1.2 Định nghĩa kiểu dữ liệu — `src/core/types.ts`

Các kiểu nền tảng cho toàn bộ hệ thống:

```typescript
/** Một điểm toạ độ, chưa có thời gian. */
export interface GeoPoint {
  lat: number;
  lon: number;
}

/** Điểm trên tuyến đường, đã biết khoảng cách tích luỹ và độ cao. */
export interface RoutePoint extends GeoPoint {
  /** Khoảng cách tích luỹ từ điểm xuất phát, tính bằng mét. */
  distance: number;
  /** Độ cao so với mực nước biển, tính bằng mét. Chưa có thì undefined. */
  elevation?: number;
}

/** Điểm hoàn chỉnh, sẵn sàng ghi vào file GPX. */
export interface TrackPoint extends GeoPoint {
  /** Thời điểm tuyệt đối của điểm này. */
  time: Date;
  elevation: number;
  /** Nhịp tim, nhịp mỗi phút. Chỉ có khi người dùng bật. */
  heartRate?: number;
  /** Cadence: bước mỗi phút khi chạy, vòng mỗi phút khi đạp. */
  cadence?: number;
  /** Nhiệt độ môi trường, độ C. */
  temperature?: number;
}

export type ActivityMode = 'run' | 'bike';

export interface Activity {
  mode: ActivityMode;
  /** Tên hiển thị trên Strava. */
  name: string;
  points: TrackPoint[];
}
```

### 1.3 Phép toán địa lý — `src/core/geo.ts`

Bốn hàm, tất cả đều thuần:

**`haversine(a: GeoPoint, b: GeoPoint): number`** — khoảng cách theo mét giữa hai điểm trên
mặt cầu. Dùng bán kính Trái Đất trung bình 6.371.008,8m. Haversine đủ chính xác cho khoảng
cách ngắn và rẻ hơn Vincenty nhiều; sai số dưới 0,5% là chấp nhận được ở quy mô một buổi tập.

**`bearing(a: GeoPoint, b: GeoPoint): number`** — góc phương vị từ `a` tới `b`, đơn vị radian.

**`destination(from: GeoPoint, bearingRad: number, meters: number): GeoPoint`** — tìm điểm
đích khi đi từ `from` theo phương vị `bearingRad` một quãng `meters`. Phase 3 cần hàm này để
dịch chuyển điểm khi thêm nhiễu.

**`cumulativeDistance(points: GeoPoint[]): number[]`** — mảng khoảng cách tích luỹ, phần tử
đầu bằng 0.

Lưu ý về độ chính xác: ở vĩ độ Việt Nam (khoảng 10–23°N), 1 độ kinh tuyến tương đương
khoảng 103–110km. Khi dịch chuyển vài mét, phải chia cho `cos(lat)` cho thành phần kinh độ,
nếu không nhiễu theo trục đông–tây sẽ bị méo.

### 1.4 Hồ sơ thiết bị — `src/core/gpx/devices.ts`

Strava không kiểm tra chuỗi `creator`, nhưng một chuỗi lạ làm file trông bất thường khi
người khác tải về. Định nghĩa vài hồ sơ thiết bị thật:

```typescript
/**
 * Phương ngữ extension. Mỗi hãng ghi đúng một phương ngữ, nên trường này
 * đi liền với creator và không được chọn độc lập.
 */
export type ExtensionDialect = 'garmin' | 'cluetrust' | 'none';

export interface DeviceProfile {
  /** Chuỗi ghi vào thuộc tính creator của phần tử gpx. */
  creator: string;
  /** Phương ngữ extension mà thiết bị này thực sự ghi. */
  dialect: ExtensionDialect;
  /** Tần số lấy mẫu mặc định, Hz. */
  sampleRate: number;
  /** Thiết bị này có ghi nhiệt độ không. */
  recordsTemperature: boolean;
  /** Số chữ số thập phân cho toạ độ. */
  coordinatePrecision: number;
  /**
   * Ngưỡng RDP mặc định tính bằng mét, dùng ở bước 1.6.
   * 0 nghĩa là thiết bị ghi đều, không thinning.
   */
  simplifyTolerance: number;
}

/** Namespace và tên thẻ của từng phương ngữ. Writer tra bảng này, không hardcode. */
export const DIALECTS = {
  garmin: {
    prefix: 'gpxtpx',
    uri: 'http://www.garmin.com/xmlschemas/TrackPointExtension/v1',
    wrapper: 'TrackPointExtension',
    tags: { heartRate: 'hr', cadence: 'cad', temperature: 'atemp' },
  },
  cluetrust: {
    prefix: 'gpxdata',
    uri: 'http://www.cluetrust.com/XML/GPXDATA/1/0',
    wrapper: null, // Cluetrust đặt thẻ trực tiếp dưới extensions, không có wrapper.
    tags: { heartRate: 'hr', cadence: 'cadence', temperature: 'temp' },
  },
} as const;

export const DEVICES: Record<string, DeviceProfile> = {
  garminForerunner: {
    creator: 'Garmin Forerunner 965',
    dialect: 'garmin',
    sampleRate: 1,
    recordsTemperature: true,
    coordinatePrecision: 7,
    simplifyTolerance: 1,
  },
  wahooElemnt: {
    creator: 'WahooFitness',
    dialect: 'garmin', // Wahoo ghi theo namespace Garmin, đây là ngoại lệ có thật.
    sampleRate: 1,
    recordsTemperature: true,
    coordinatePrecision: 7,
    simplifyTolerance: 1,
  },
  // Thiết bị cũ hơn lấy mẫu thông minh, không đều 1Hz.
  garminSmartRecording: {
    creator: 'Garmin Connect',
    dialect: 'garmin',
    sampleRate: 1,
    recordsTemperature: false,
    coordinatePrecision: 6,
    simplifyTolerance: 2.5,
  },
};
```

Độ chính xác toạ độ quan trọng hơn vẻ ngoài: thiết bị thật ghi 7 chữ số thập phân (độ phân
giải khoảng 1cm). Ghi 15 chữ số như `toString()` mặc định của JavaScript là dấu hiệu rõ ràng
của file sinh bằng máy.

Hai ghi chú về cách hồ sơ này thay đổi so với cách nghĩ ban đầu:

**`sampleRate` không còn là cách diễn đạt Smart Recording.** Trước đây hồ sơ
`garminSmartRecording` để `sampleRate: 0.25`, hàm ý "ghi 4 giây một điểm". Nhưng Smart
Recording không ghi thưa đều — nó ghi *dày ở chỗ cua và thưa ở đoạn thẳng*. Lấy mẫu đều
0,25Hz cho ra một dạng đều đặn khác, không giống thật hơn là bao, và còn làm hỏng độ chính
xác hình học ở khúc cua. Cách diễn đạt đúng là giữ `sampleRate: 1` rồi đặt
`simplifyTolerance` cao hơn, để RDP ở bước 1.6 quyết định bỏ điểm nào dựa trên hình học.

**Phương ngữ Cluetrust khai ở đây nhưng chưa hồ sơ nào dùng.** Giữ nó trong bảng để kiểm tra
khớp creator–namespace là một ràng buộc thật có thể vi phạm chứ không phải hằng số trá hình,
và để test ở cuối phase có hai phương ngữ để so.

### 1.5 Bộ sinh GPX — `src/core/gpx/writer.ts`

Hàm chính:

```typescript
export function writeGpx(activity: Activity, device: DeviceProfile): string
```

Cấu trúc file cần sinh:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1"
     creator="Garmin Connect"
     xmlns="http://www.topografix.com/GPX/1/1"
     xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
     xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"
     xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">
  <metadata>
    <time>2026-10-11T06:30:00.000Z</time>
  </metadata>
  <trk>
    <name>Morning Run</name>
    <type>running</type>
    <trkseg>
      <trkpt lat="10.7769000" lon="106.7009000">
        <ele>12.4</ele>
        <time>2026-10-11T06:30:00.000Z</time>
        <extensions>
          <gpxtpx:TrackPointExtension>
            <gpxtpx:hr>142</gpxtpx:hr>
            <gpxtpx:cad>87</gpxtpx:cad>
          </gpxtpx:TrackPointExtension>
        </extensions>
      </trkpt>
    </trkseg>
  </trk>
</gpx>
```

Các điểm phải làm đúng:

- **Namespace và tên thẻ lấy từ `DIALECTS[device.dialect]`, không hardcode.** Writer không
  được chứa chuỗi `gpxtpx` ở dạng literal ngoài bảng `DIALECTS`. Đây là cách ép ràng buộc
  creator–namespace ở mức cấu trúc code: muốn sinh file khai creator Garmin mà ghi thẻ
  Cluetrust thì phải sửa bảng, không thể làm lẫn.
- **Namespace chỉ khai báo khi thực sự dùng.** Khai báo thừa namespace không dùng là dấu
  hiệu file sinh bằng template. Cụ thể: chỉ thêm `xmlns:gpxtpx` khi có ít nhất một điểm
  thực sự mang nhịp tim, cadence, hoặc nhiệt độ.
- **Phần tử `<extensions>` bỏ hẳn khi không có dữ liệu sinh trắc**, không để thẻ rỗng.
- **Thời gian theo ISO 8601 UTC** với hậu tố `Z`, và **luôn là giây chẵn** — không có phần
  thập phân. Dùng `date.toISOString().replace(/\.\d{3}Z$/, 'Z')`. Phase 3 đảm bảo mọi
  timestamp đã rơi đúng giây tròn, nên ở đây chỉ còn việc định dạng; writer **assert** điều
  đó (`time.getUTCMilliseconds() === 0`) thay vì âm thầm cắt bớt, để lỗi lộ ra ở phase 3 chứ
  không bị che ở phase 1.
- **Giá trị `<type>`**: `running` cho chạy, `cycling` cho đạp. Strava ánh xạ sang Run và Ride.
- **Escape XML** cho tên hoạt động — người dùng có thể nhập ký tự `&`, `<`, `>`.
- **Làm tròn toạ độ** theo `coordinatePrecision` của thiết bị. Độ cao làm tròn 1 chữ số thập phân.

Dùng nối chuỗi thủ công thay vì thư viện XML: cấu trúc cố định, số điểm lên tới hàng chục
nghìn nên tốc độ quan trọng, và thư viện XML hay chèn thêm thuộc tính ngoài ý muốn.

### 1.6 Thinning bằng RDP — `src/core/simplify.ts`

Thiết bị thật không cho ra chuỗi điểm cách đều tuyệt đối. Ngay cả ở chế độ 1Hz, bộ lọc trong
firmware bỏ bớt điểm ở đoạn đơn điệu. Một file có đúng một điểm mỗi giây từ đầu đến cuối,
trên tuyến có cả đoạn thẳng dài lẫn khúc cua gấp, đều đặn theo cách dữ liệu thật không có.

Áp **Ramer–Douglas–Peucker** lên chuỗi trackpoint ngay trước khi ghi file:

```typescript
export function simplifyTrack(
  points: TrackPoint[],
  toleranceMeters: number,
  /** Chỉ số bắt buộc giữ, dù RDP muốn bỏ. */
  keepIndices: ReadonlySet<number>,
): TrackPoint[];
```

RDP hoạt động đệ quy: tìm điểm xa nhất so với đoạn thẳng nối hai đầu; nếu khoảng cách đó
dưới ngưỡng thì bỏ toàn bộ các điểm giữa, ngược lại thì chia đôi tại điểm đó và đệ quy hai
nửa. Kết quả là mật độ điểm tự biến thiên theo hình dạng tuyến — dày ở cua, thưa ở đoạn
thẳng — đúng như thiết bị thật.

Bốn chi tiết phải làm đúng:

**Khoảng cách tính bằng mét, không phải bằng độ.** Ngưỡng 1m phải là 1m thật. Tính khoảng
cách từ điểm tới đoạn thẳng trong hệ toạ độ phẳng cục bộ: chiếu `lon` qua `cos(lat)` của
điểm giữa tuyến rồi nhân cả hai trục với số mét trên mỗi độ. Dùng trực tiếp hiệu `lat`/`lon`
sẽ cho ngưỡng méo theo vĩ độ, và méo khác nhau giữa hai trục.

**Chỉ bỏ điểm, không bao giờ dịch điểm.** Điểm sống sót giữ nguyên toạ độ và timestamp gốc.
Nhờ vậy timestamp vẫn là giây chẵn và pace giữa các điểm còn lại vẫn đúng. RDP không được
phép nội suy hay làm tròn gì thêm.

**`keepIndices` là bắt buộc, không phải tuỳ chọn.** RDP thuần tuý hình học, nó không biết gì
về thời gian. Trên một khoảng dừng, người chạy đứng yên nên các điểm dồn lại gần như trùng
nhau — RDP sẽ thấy chúng "nằm trên đường thẳng" và bỏ sạch, xoá luôn bằng chứng của khoảng
dừng. Strava khi đó không trừ được thời gian dừng và moving time tính ra sẽ sai. Phase 3
truyền vào chỉ số điểm đầu, điểm cuối, và hai điểm biên của mỗi khoảng dừng. Cài bằng cách
chia chuỗi thành các đoạn tại các chỉ số bắt buộc rồi chạy RDP độc lập trên từng đoạn.

**Quãng đường giảm nhẹ sau thinning.** Bỏ điểm làm chuỗi thẳng ra, nên tổng quãng đường
haversine **giảm**, cỡ dưới 0,2% ở ngưỡng 1m. Đây là lý do phase 3 phải đo và hiệu chỉnh
quãng đường *sau* bước này, không phải trước.

Ngưỡng mặc định lấy từ `device.simplifyTolerance`. Đặt 0 thì hàm trả về chuỗi nguyên vẹn.

### 1.7 Kiểm chứng — `src/core/gpx/validate.ts`

Hàm `validateActivity(activity: Activity): string[]` trả về danh sách lỗi, mảng rỗng nghĩa
là hợp lệ. Các kiểm tra:

- Số điểm nằm trong khoảng 2 đến 25.000.
- Thời gian tăng đơn điệu nghiêm ngặt — không có hai điểm trùng giờ, không có điểm lùi.
- Mọi toạ độ nằm trong miền hợp lệ: vĩ độ [−90, 90], kinh độ [−180, 180].
- Không có điểm nào cách điểm trước quá 100m trong 1 giây (tốc độ phi lý).
- Độ cao nằm trong khoảng [−500, 9000] mét.
- **Mọi timestamp rơi đúng giây tròn** — `getUTCMilliseconds()` bằng 0 ở mọi điểm.
- **Phương ngữ extension khớp hồ sơ thiết bị** — không có thẻ nào thuộc namespace khác với
  `DIALECTS[device.dialect]`.

## Kiểm thử

### `tests/geo.test.ts`

- `haversine` giữa hai điểm đã biết khoảng cách thật — dùng cặp toạ độ có khoảng cách tra
  cứu được, sai số dưới 0,5%.
- `haversine(a, a)` bằng 0.
- `destination` rồi `haversine` quay lại cho đúng quãng đường đã đi, sai số dưới 0,1m.
- `destination` theo phương vị 0 (bắc) làm tăng vĩ độ, giữ nguyên kinh độ.
- `destination` theo phương vị π/2 (đông) ở vĩ độ 10°N: kiểm tra hiệu chỉnh `cos(lat)` đúng.

### `tests/gpx-writer.test.ts`

- File sinh ra parse được bằng `DOMParser` không lỗi.
- Có đúng số lượng phần tử `trkpt` như số điểm đầu vào.
- Mọi `trkpt` đều có con `<time>`.
- Khi không có dữ liệu sinh trắc, chuỗi kết quả **không chứa** `<extensions>` và **không
  chứa** khai báo namespace `gpxtpx`.
- Khi có nhịp tim, phần tử `gpxtpx:hr` xuất hiện với giá trị đúng.
- Tên hoạt động chứa `&` và `<` được escape thành `&amp;` và `&lt;`.
- Toạ độ được làm tròn đúng số chữ số thập phân của hồ sơ thiết bị.
- `validateActivity` bắt được: thời gian lùi, thời gian trùng, quá 25.000 điểm, toạ độ ngoài miền.

Về khớp creator và namespace:

- Mọi `<time>` khớp biểu thức `/T\d{2}:\d{2}:\d{2}Z$/` — không có phần mili giây.
- Writer **ném lỗi** khi nhận timestamp có mili giây khác 0, thay vì âm thầm cắt.
- Với hồ sơ phương ngữ `garmin`, file chứa `gpxtpx:TrackPointExtension` và **không chứa**
  chuỗi `gpxdata` hay URI Cluetrust.
- Với một hồ sơ dựng tạm mang phương ngữ `cluetrust`, kết quả đảo lại: có thẻ `gpxdata`,
  không có `gpxtpx`. Test này xác nhận writer thực sự đọc bảng chứ không hardcode Garmin —
  nếu writer hardcode, test Garmin ở trên vẫn xanh còn test này đỏ.
- Mỗi URI namespace xuất hiện trong file đều được khai báo ở phần tử `<gpx>`, và ngược lại
  mọi namespace đã khai đều có ít nhất một thẻ dùng tới.

### `tests/simplify.test.ts`

- Chuỗi điểm nằm đúng trên một đường thẳng rút về còn hai điểm đầu–cuối.
- Chuỗi hình chữ L giữ lại điểm góc.
- Không điểm nào trong kết quả vắng mặt ở đầu vào, và thứ tự được giữ nguyên.
- Timestamp và toạ độ của điểm sống sót **giống hệt** bản gốc, không bị dịch hay làm tròn.
- Ngưỡng 0 trả về chuỗi nguyên vẹn.
- Mọi chỉ số trong `keepIndices` đều có mặt trong kết quả, kể cả khi điểm đó nằm giữa một
  đoạn thẳng. Dựng một chuỗi có 30 điểm đứng yên ở giữa (mô phỏng khoảng dừng) và xác nhận
  hai điểm biên còn sống sót.
- Ngưỡng tính bằng mét đúng ở mọi vĩ độ: cùng một hình dạng đặt ở xích đạo và ở 60°N cho
  cùng số điểm sống sót. Test này bắt lỗi dùng hiệu độ thay vì mét.
- Quãng đường sau thinning ở ngưỡng 1m giảm dưới 0,2% so với trước, trên một tuyến mẫu có
  cả đoạn cong lẫn đoạn thẳng.

## Điều kiện hoàn thành

1. `npm test` chạy xanh toàn bộ.
2. `npx tsc --noEmit` không báo lỗi.
3. Chạy được một script demo sinh ra file GPX từ dữ liệu cứng, mở được bằng trình xem GPX
   bất kỳ (ví dụ gpx.studio) và hiển thị đúng đường đi.
4. Không có file nào dưới `src/core/` import từ React, MapLibre, hay dùng API của DOM.
5. Không có chuỗi literal `gpxtpx` hay `gpxdata` nào trong `writer.ts` — toàn bộ nằm trong
   bảng `DIALECTS` của `devices.ts`. Kiểm bằng `grep`.
6. File demo không chứa timestamp nào có phần mili giây.

## Rủi ro

Phase này ít rủi ro vì không phụ thuộc dịch vụ ngoài. Điểm cần cẩn thận duy nhất là việc
xử lý múi giờ: nếu người dùng ở Asia/Saigon nhập "6 giờ sáng" thì phải chuyển đúng sang UTC
trước khi ghi. Lưu toàn bộ thời gian nội bộ dưới dạng `Date` (vốn là UTC) và chỉ chuyển sang
giờ địa phương ở tầng giao diện.
