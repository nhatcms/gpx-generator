---
phase: 2
title: Adapter dịch vụ bản đồ — routing, elevation, tile
status: pending
depends_on: [1]
owns:
  - src/services/routing/types.ts
  - src/services/routing/osrm.ts
  - src/services/routing/valhalla.ts
  - src/services/elevation/types.ts
  - src/services/elevation/opentopodata.ts
  - src/services/cache.ts
  - src/services/config.ts
  - tests/routing.test.ts
  - tests/elevation.test.ts
modifies:
  # Thuộc sở hữu phase 1. Phase này chỉ thêm khối server.proxy, không sửa phần khác.
  - vite.config.ts
---

# Phase 2 — Adapter dịch vụ bản đồ

## Mục tiêu

Lấy được đường đi bám theo mạng đường thật và độ cao thật cho mọi điểm trên đường, qua một
lớp adapter cho phép đổi nhà cung cấp bằng cấu hình mà không sửa code gọi.

Đây là phase quyết định tiêu chí chấp nhận số 4 — "không có điểm nào lệch khỏi đường bộ gần
nhất quá 15 mét". Một đường đi bám đúng vỉa hè quan trọng hơn mọi kỹ thuật làm nhiễu: nhiễu
trên nền đường sai thì vẫn là đường sai.

## Bối cảnh và quyết định

### Vì sao cần lớp adapter

OSRM public demo server không có SLA, có rate limit, và một số deployment chỉ bật profile
`car`. Nếu gọi thẳng từ code giao diện thì khi phải đổi sang self-host hoặc sang Valhalla sẽ
phải sửa khắp nơi. Adapter là một interface với vài implementation, chọn bằng biến môi trường.

### So sánh các engine

| Engine | Độ trễ P50 | RAM (vùng đô thị) | Profile foot/bike | Map matching |
|---|---|---|---|---|
| OSRM | 2–4ms | 1,5–3 GB | Có, qua Lua | Có (`/match`) |
| GraphHopper | 12–18ms | 5–9 GB | Có, tuỳ biến dễ | Có |
| Valhalla | 25–40ms | 3–6 GB | Có, đa phương thức | Tốt nhất (`trace_route`) |

Chọn **OSRM làm mặc định**: nhanh nhất, nhẹ RAM nhất, Docker hoá tốt. Viết thêm adapter
Valhalla vì endpoint `trace_route` của nó là công cụ tốt nhất để snap một chuỗi điểm thô vào
mạng đường — hữu ích nếu sau này bạn có file GPX hỏng muốn sửa thay vì vẽ lại từ đầu.

GraphHopper bỏ qua ở phase này: tuỳ biến profile dễ hơn OSRM nhưng tốn RAM gấp ba, mà lợi
ích không rõ rệt cho một người dùng.

## Các bước

### 2.1 Interface routing — `src/services/routing/types.ts`

```typescript
export interface RouteRequest {
  /** Các điểm người dùng chọn, theo thứ tự. Tối thiểu 2 điểm. */
  waypoints: GeoPoint[];
  mode: ActivityMode;
}

export interface RouteResponse {
  /** Đường đi chi tiết đã bám vào mạng đường. */
  geometry: GeoPoint[];
  /** Tổng quãng đường theo engine tính, mét. */
  distance: number;
  /** Tên engine đã phục vụ yêu cầu này, để hiển thị và gỡ lỗi. */
  provider: string;
}

export interface RoutingProvider {
  readonly name: string;
  route(req: RouteRequest): Promise<RouteResponse>;
  /** Kiểm tra dịch vụ có sống không, dùng để chọn provider dự phòng. */
  healthCheck(): Promise<boolean>;
}
```

### 2.2 Adapter OSRM — `src/services/routing/osrm.ts`

Endpoint: `GET /route/v1/{profile}/{coordinates}?overview=full&geometries=geojson`

Ánh xạ profile: `run` → `foot`, `bike` → `bicycle`.

Hai điểm kỹ thuật dễ sai:

**Thứ tự toạ độ.** OSRM nhận `lon,lat` (theo quy ước GeoJSON), ngược với thứ tự `lat,lon`
quen dùng. Nhầm cái này sẽ cho ra đường đi ở một lục địa khác. Viết hàm chuyển đổi riêng và
test nó.

**Tham số `overview`.** Mặc định OSRM trả polyline đã giản lược mạnh, mất chi tiết khúc cua.
Phải đặt `overview=full` để lấy đủ điểm. Với `geometries=geojson` thì không phải giải mã
polyline, đổi lại response lớn hơn — chấp nhận được vì đã cache.

Xử lý lỗi: OSRM trả `code` trong JSON. `"NoRoute"` nghĩa là không tìm được đường (thường do
waypoint rơi giữa hồ hoặc trong khu quân sự) — báo lỗi rõ ràng cho người dùng kèm chỉ dẫn
dời điểm, chứ không nuốt lỗi.

Nếu profile `foot` không khả dụng trên demo server, lùi về `bike`. Ghi nhận việc lùi này vào
trường `provider` để giao diện hiển thị cảnh báo — đường cho xe đạp có thể bỏ qua lối đi bộ.

### 2.3 Adapter Valhalla — `src/services/routing/valhalla.ts`

Endpoint `POST /route` với body JSON. `costing` nhận `pedestrian` hoặc `bicycle`.

Valhalla trả geometry dưới dạng **encoded polyline với hệ số 1e6** (khác chuẩn Google 1e5).
Viết hàm giải mã riêng, đừng dùng thư viện polyline mặc định.

Thêm hàm `traceRoute(points: GeoPoint[])` gọi endpoint `trace_route` — nhận chuỗi điểm thô
và trả về đường đã snap vào mạng đường. Đây là tính năng mà OSRM làm kém hơn.

### 2.4 Interface elevation — `src/services/elevation/`

```typescript
export interface ElevationProvider {
  readonly name: string;
  /** Trả độ cao theo mét cho từng điểm, cùng thứ tự với đầu vào. */
  lookup(points: GeoPoint[]): Promise<number[]>;
  /** Số điểm tối đa cho mỗi lần gọi. */
  readonly batchSize: number;
}
```

Adapter OpenTopoData: `POST /v1/{dataset}` với body `{"locations": "lat,lon|lat,lon|..."}`.

Chọn dataset theo thứ tự ưu tiên: `srtm30m` (phủ toàn cầu đến vĩ độ 60), lùi về `aster30m`
nếu ngoài vùng phủ. Public API giới hạn **100 điểm mỗi request và 1000 điểm mỗi ngày**.

Chiến lược tiết kiệm quota, quan trọng vì giới hạn rất chặt:

1. **Lấy mẫu thưa.** Không hỏi độ cao cho từng điểm 1Hz. Lấy mẫu mỗi 50 mét dọc đường, rồi
   nội suy tuyến tính cho các điểm giữa. Độ phân giải DEM là 30m nên hỏi dày hơn 50m không
   thêm thông tin thật.
2. **Cache theo lưới.** Làm tròn toạ độ về lưới 0,0005 độ (khoảng 50m) làm khoá cache. Hai
   lần chạy cùng một tuyến đường sẽ dùng lại hoàn toàn.
3. **Gộp batch** đúng `batchSize`, có độ trễ giữa các batch để tôn trọng rate limit.

Một tuyến 10km lấy mẫu mỗi 50m cần 200 điểm — tức khoảng 5 tuyến mỗi ngày với quota public.
Đủ cho dùng cá nhân; vượt thì chuyển sang self-host ở phase 5.

### 2.5 Cache — `src/services/cache.ts`

Theo ràng buộc không dùng cơ sở dữ liệu, cache là file JSON trên đĩa, đọc ghi qua một
endpoint nhỏ trong Vite dev server middleware.

```
.cache/
  routes/<hash>.json      # khoá: hash của waypoints + mode + provider
  elevation/<gridkey>.json # khoá: toạ độ đã làm tròn về lưới
```

Cache route không hết hạn (mạng đường đổi rất chậm). Cache elevation không bao giờ hết hạn
(địa hình không đổi). Thêm lệnh `npm run cache:clear` để xoá thủ công.

Giới hạn dung lượng: cảnh báo khi thư mục `.cache` vượt 100MB. Thêm `.cache/` vào
`.gitignore`.

### 2.6 Cấu hình — `src/services/config.ts` và proxy

Biến môi trường trong `.env.local`:

```bash
VITE_ROUTING_PROVIDER=osrm           # osrm | valhalla
VITE_OSRM_URL=https://router.project-osrm.org
VITE_VALHALLA_URL=http://localhost:8002
VITE_ELEVATION_URL=https://api.opentopodata.org
VITE_ELEVATION_DATASET=srtm30m
VITE_TILE_URL=https://tile.openstreetmap.org/{z}/{x}/{y}.png
```

Commit một file `.env.example` với giá trị mặc định dùng API public, để chạy được ngay sau
khi clone.

Cấu hình proxy trong `vite.config.ts` cho `/api/routing` và `/api/elevation` để tránh CORS.
Đây là lý do chính phải qua dev server thay vì gọi thẳng từ trình duyệt.

**Về tile bản đồ:** `tile.openstreetmap.org` có chính sách sử dụng nghiêm ngặt, cấm dùng cho
ứng dụng có lưu lượng đáng kể. Với một người dùng duyệt bản đồ để vẽ route thì nằm trong
giới hạn chấp nhận được, nhưng phải đặt header `User-Agent` nhận dạng được ứng dụng. Ghi rõ
trong README. Nếu dùng nhiều, chuyển sang một nhà cung cấp tile có gói miễn phí rộng hơn
(MapTiler, Stadia) hoặc self-host.

## Kiểm thử

### `tests/routing.test.ts`

Mock `fetch`, không gọi mạng thật trong unit test.

- Chuyển đổi toạ độ sang định dạng OSRM cho đúng thứ tự `lon,lat`.
- Parse response GeoJSON thành mảng `GeoPoint` đúng thứ tự `lat,lon`.
- `profile` ánh xạ đúng: `run` → `foot`, `bike` → `bicycle`.
- Response có `code: "NoRoute"` ném lỗi với thông điệp rõ ràng.
- Giải mã polyline Valhalla hệ số 1e6 cho ra toạ độ đúng (dùng một chuỗi mẫu đã biết kết quả).
- `healthCheck` trả `false` khi fetch ném lỗi, không để lỗi lan ra ngoài.

### `tests/elevation.test.ts`

- Chia batch đúng `batchSize` khi đầu vào vượt giới hạn.
- Khoá cache lưới làm tròn đúng: hai điểm cách nhau 10m cho cùng một khoá.
- Nội suy tuyến tính giữa hai điểm mẫu cho giá trị đúng ở điểm giữa.
- Cache hit không gọi `fetch`.

### Kiểm thử tích hợp (chạy tay, không trong CI)

Một script `npm run smoke:services` gọi API thật với một tuyến ngắn ở TP.HCM, in ra kết quả.
Tách khỏi `npm test` để CI không phụ thuộc mạng.

## Điều kiện hoàn thành

1. Gọi được một tuyến đường thật từ OSRM và nhận về trên 100 điểm cho quãng 5km.
2. Lấy được độ cao thật cho các điểm đó, giá trị hợp lý với địa hình khu vực.
3. Gọi lần thứ hai cùng tuyến đường đọc hoàn toàn từ cache, không có request mạng nào.
4. Đổi `VITE_ROUTING_PROVIDER` sang `valhalla` chạy được mà không sửa code gọi.
5. `npm test` xanh.

## Rủi ro

| Rủi ro | Cách xử lý |
|---|---|
| OSRM demo server ngừng hoặc đổi API | `healthCheck` phát hiện; phase 5 cho self-host |
| Quota elevation 1000 điểm/ngày cạn | Lấy mẫu thưa + cache; thông báo rõ khi hết quota |
| Profile `foot` không có trên demo server | Lùi về `bicycle`, hiển thị cảnh báo cho người dùng |
| Tile OSM chặn vì vi phạm chính sách | Đặt User-Agent đúng; tài liệu hoá; sẵn cấu hình đổi nhà cung cấp |
