---
phase: 5
title: Self-host tùy chọn — OSRM và OpenTopoData qua Docker
status: cancelled
depends_on: [2]
owns:
  - docker/docker-compose.yml
  - docker/osrm/Dockerfile
  - docker/osrm/profiles/
  - docker/opentopodata/config.yaml
  - scripts/prepare-osm-data.sh
  - scripts/download-dem.sh
  - docs/self-hosting.md
---

> **Đã huỷ (2026-10-11).** Người dùng quyết định bỏ hoàn toàn hướng self-host/Docker:
> tải file .osm.pbf và build đồ thị 1–3 tiếng là không cần thiết và nặng máy.
> Tầng routing chuyển sang OpenRouteService Cloud API (khoá `ORS_API_KEY` trong
> `.env.local`, profile `foot-walking`/`cycling-regular`, kèm surface cho hệ số
> ma sát). Elevation giữ OpenTopoData public. Toàn bộ `docker/`, script build
> dữ liệu và `docs/self-hosting.md` đã xoá khỏi repo.

# Phase 5 — Self-host tùy chọn

## Mục tiêu

Chạy toàn bộ routing và elevation trên máy của bạn, không phụ thuộc API công cộng, không rate
limit, và có thể tinh chỉnh profile routing cho đúng cách bạn chạy hoặc đạp.

Phase này **tuỳ chọn**. API công cộng đủ dùng cho vài hoạt động mỗi tuần. Làm phase này khi
quota elevation 1000 điểm/ngày trở nên chật, hoặc khi bạn muốn kiểm soát hoàn toàn chất lượng
đường đi.

Vì bạn làm devops, phần này viết ở mức chi tiết vận hành thay vì giải thích Docker cơ bản.

## So sánh tài nguyên

Cho một vùng đô thị cỡ TP.HCM hoặc Hà Nội:

| Dịch vụ | RAM khi chạy | Đĩa | Thời gian chuẩn bị dữ liệu |
|---|---|---|---|
| OSRM (MLD) | 1,5–3 GB | ~2 GB | 10–30 phút |
| OpenTopoData | ~500 MB | 3–8 GB (DEM) | 20–60 phút tải |

Tổng cộng khoảng 4 GB RAM và 10 GB đĩa. Chạy thoải mái trên một máy phát triển bình thường.

Nếu muốn phủ cả Việt Nam, trích xuất OSM khoảng 800 MB nén, cần thêm RAM lúc xử lý (8 GB) và
khoảng 6 GB đĩa cho đồ thị.

## Các bước

### 5.1 Chuẩn bị dữ liệu OSM — `scripts/prepare-osm-data.sh`

Tải trích xuất vùng từ Geofabrik, ví dụ cho Việt Nam:

```
https://download.geofabrik.de/asia/vietnam-latest.osm.pbf
```

Nếu chỉ cần một thành phố, dùng `osmium extract` với bounding box để cắt nhỏ — giảm đáng kể
thời gian xử lý và RAM.

Ba bước xử lý OSRM, dùng thuật toán MLD (Multi-Level Dijkstra) vì nó nhanh hơn CH khi chuẩn
bị và hỗ trợ cập nhật trọng số động:

```bash
osrm-extract   -p /opt/foot.lua  /data/region.osm.pbf
osrm-partition /data/region.osrm
osrm-customize /data/region.osrm
```

Quan trọng: **mỗi profile cần một bộ dữ liệu riêng**. Không thể dùng chung một đồ thị cho cả
`foot` và `bicycle`, vì trọng số cạnh được nướng vào lúc `osrm-extract`. Nghĩa là chạy quy
trình hai lần, ra hai thư mục dữ liệu, và chạy hai container OSRM trên hai cổng.

Đây là hạn chế đã biết của OSRM so với Valhalla (vốn dùng chung một đồ thị cho mọi costing).
Nếu dung lượng là vấn đề, cân nhắc chuyển hẳn sang Valhalla.

Script cần idempotent: kiểm tra file đã xử lý tồn tại thì bỏ qua, có cờ `--force` để làm lại.

### 5.2 Tinh chỉnh profile Lua — `docker/osrm/profiles/`

Đây là lý do chính đáng nhất để self-host. Profile mặc định của OSRM tối ưu cho đi bộ thông
thường, không phải chạy thể thao.

Copy `foot.lua` và `bicycle.lua` từ bản phát hành OSRM rồi sửa.

**Cho chạy bộ** (`foot-running.lua`):

- Tăng tốc độ cơ sở từ 5 km/h (đi bộ) lên khoảng 12 km/h. Ảnh hưởng tới thời gian OSRM ước
  tính, không ảnh hưởng hình học đường — nhưng giúp OSRM chọn tuyến hợp lý hơn khi có nhiều
  lựa chọn.
- Ưu tiên `highway=footway`, `path`, `pedestrian`, và đường trong công viên
  (`leisure=park`).
- Phạt nặng `highway=steps` — người chạy tránh cầu thang, và cầu thang làm hỏng mô hình độ dốc.
- Phạt `highway=primary` và `trunk` nếu không có vỉa hè (`sidewalk=no`).
- Giữ cho phép `highway=residential` — đường khu dân cư là nơi chạy phổ biến nhất.

**Cho đạp xe** (`bicycle-road.lua`):

- Ưu tiên `highway=cycleway` và đường có `cycleway:*`.
- Phạt `surface=gravel`, `dirt`, `sand` nếu là xe đua đường nhựa.
- Cấm hẳn đường cao tốc.
- Cân nhắc tránh đường một chiều ngược hướng — OSRM mặc định cho xe đạp đi ngược một số
  đường một chiều, đúng luật ở một số nước nhưng không phải Việt Nam.

Mỗi lần sửa profile phải chạy lại toàn bộ quy trình ba bước ở 5.1. Ghi rõ điều này trong
script để tránh nhầm lẫn khi profile đã sửa mà đồ thị chưa dựng lại.

### 5.3 Dữ liệu DEM — `scripts/download-dem.sh`

OpenTopoData đọc trực tiếp file GeoTIFF, không cần bước import. Hai nguồn đáng dùng:

**SRTM 30m** (NASA) — phủ từ 60°N đến 56°S, đủ cho Việt Nam. Tải theo ô 1°×1° từ
`srtm.csi.cgiar.org` hoặc qua OpenTopography (cần đăng ký khoá API miễn phí).

**Copernicus DEM GLO-30** — chất lượng cao hơn SRTM, phủ toàn cầu, tải qua AWS Open Data
không cần xác thực:

```
s3://copernicus-dem-30m/
```

Khuyến nghị Copernicus nếu đĩa cho phép: nó xử lý tốt hơn các khoảng trống dữ liệu mà SRTM
để lại ở vùng núi, và độ chính xác dọc tốt hơn khoảng 2–3m.

Script cần nhận bounding box và chỉ tải các ô giao với vùng đó. Tải cả Việt Nam ở độ phân
giải 30m tốn khoảng 8 GB.

### 5.4 Cấu hình OpenTopoData — `docker/opentopodata/config.yaml`

```yaml
datasets:
  - name: copernicus30m
    path: /app/data/copernicus/
    filename_epsg: 4326
    filename_tile_size: 1

max_locations_per_request: 1000
access_control_allow_origin: "*"
```

Tăng `max_locations_per_request` lên 1000 (public API giới hạn 100) — với dữ liệu local thì
không có lý do giới hạn chặt, và request lớn hơn giảm đáng kể độ trễ tổng.

Đặt `access_control_allow_origin` cho phép gọi từ dev server. Vì chỉ chạy local nên `*` chấp
nhận được; nếu bind ra mạng LAN thì siết lại thành origin cụ thể.

### 5.5 Docker Compose — `docker/docker-compose.yml`

```yaml
services:
  osrm-foot:
    image: osrm/osrm-backend:latest
    command: osrm-routed --algorithm mld /data/foot/region.osrm
    volumes:
      - ./data/foot:/data/foot:ro
    ports:
      - "5000:5000"
    restart: unless-stopped
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://localhost:5000/health"]
      interval: 30s
      timeout: 5s
      retries: 3

  osrm-bike:
    image: osrm/osrm-backend:latest
    command: osrm-routed --algorithm mld /data/bike/region.osrm
    volumes:
      - ./data/bike:/data/bike:ro
    ports:
      - "5001:5000"
    restart: unless-stopped

  elevation:
    image: opentopodata/opentopodata:latest
    volumes:
      - ./data/dem:/app/data:ro
      - ./opentopodata/config.yaml:/app/config.yaml:ro
    ports:
      - "5002:5000"
    restart: unless-stopped
```

Mount dữ liệu **chỉ đọc** (`:ro`) — không có lý do để container ghi vào đồ thị hay DEM, và
điều này tránh hỏng dữ liệu do lỗi.

Bind cổng ra `127.0.0.1` nếu không muốn phơi ra mạng LAN: đổi `"5000:5000"` thành
`"127.0.0.1:5000:5000"`.

Theo quy tắc quản lý tiến trình của dự án: các container này là tiến trình chạy dài, dùng
cổng cố định. Trước khi khởi động, kiểm tra cổng trống bằng `lsof -i :5000`. Khi xong việc,
`docker compose down` thay vì để chạy nền vô thời hạn.

### 5.6 Chuyển đổi cấu hình

Vì phase 2 đã tách adapter, chuyển sang self-host chỉ là đổi biến môi trường:

```bash
# .env.local
VITE_OSRM_URL=http://localhost:5000
VITE_OSRM_BIKE_URL=http://localhost:5001
VITE_ELEVATION_URL=http://localhost:5002
VITE_ELEVATION_DATASET=copernicus30m
```

Adapter routing cần biết chọn cổng nào theo `mode` — thêm xử lý này vào `osrm.ts` ở phase 2
nếu chưa có. `healthCheck()` của phase 2 sẽ phát hiện khi container chưa sẵn sàng và báo rõ.

### 5.7 Tài liệu — `docs/self-hosting.md`

Viết cho chính bạn sáu tháng sau, khi đã quên chi tiết. Nội dung cần có:

- Yêu cầu tài nguyên thực tế (đo được, không ước lượng).
- Các bước từ đầu đến khi gọi được API đầu tiên.
- Cách kiểm tra từng dịch vụ hoạt động (lệnh `curl` cụ thể, kèm output mong đợi).
- Cách cập nhật dữ liệu OSM khi mạng đường thay đổi.
- Cách sửa profile Lua và nhớ dựng lại đồ thị.
- Xử lý sự cố: cổng bận, hết RAM lúc `osrm-extract`, DEM thiếu ô (trả về `null`).

## Kiểm thử

Không có unit test cho phase hạ tầng. Dùng một script kiểm tra sức khoẻ:

`scripts/check-services.sh` gọi từng dịch vụ và xác nhận:

- OSRM foot trả về route hợp lệ cho một cặp toạ độ mẫu trong vùng dữ liệu.
- OSRM bike tương tự, trên cổng khác.
- OpenTopoData trả độ cao hợp lý (không phải `null`, không phải 0 ở nơi có địa hình).
- Độ trễ mỗi request dưới 100ms.

So sánh chéo với API công cộng: cùng một tuyến đường, kết quả self-host và public phải cho
quãng đường lệch dưới 2%. Lệch nhiều hơn nghĩa là profile hoặc dữ liệu có vấn đề.

## Điều kiện hoàn thành

1. `docker compose up -d` khởi động cả ba dịch vụ, healthcheck xanh.
2. `scripts/check-services.sh` qua hết.
3. Ứng dụng web chạy hoàn toàn với dịch vụ local, không request ra ngoài (kiểm tra bằng tab
   Network của trình duyệt).
4. Sinh được một hoạt động hoàn chỉnh khi đã ngắt mạng internet.
5. `docs/self-hosting.md` đủ chi tiết để dựng lại từ đầu trên máy mới.

## Rủi ro

| Rủi ro | Cách xử lý |
|---|---|
| `osrm-extract` hết RAM với vùng lớn | Cắt nhỏ bằng `osmium extract` theo bounding box |
| Dữ liệu OSM cũ dần | Ghi lịch cập nhật trong tài liệu; script tải lại |
| DEM thiếu ô, trả `null` | Kiểm tra phủ sóng trước; lùi về API public cho vùng thiếu |
| Hai đồ thị OSRM tốn đĩa gấp đôi | Chấp nhận, hoặc chuyển sang Valhalla dùng chung đồ thị |
| Quên dựng lại đồ thị sau khi sửa Lua | Script in cảnh báo khi phát hiện profile mới hơn đồ thị |
| Container chạy nền bị bỏ quên | Tài liệu hoá `docker compose down`; kiểm tra cổng trước khi lên |
