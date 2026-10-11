---
phase: 5
title: Thêm môn
status: done
depends_on: [3, 4]
owns:
  - src/core/activities/*
  - src/core/types.ts
  - src/services/routing/openrouteservice.ts
  - src/components/ActivityForm.tsx
  - src/state/*
  - tests/activities.test.ts
---

# Phase 5 — Thêm môn

| Khoá | Tên | ORS profile | GPX type | Tốc độ theo dốc | Đặc thù |
|---|---|---|---|---|---|
| `run` | Chạy bộ | foot-walking | running | Minetti | (đã có) |
| `trail_run` | Chạy trail | foot-hiking | running | Minetti × hệ số kỹ thuật theo mặt đường | đi bộ leo dốc từ 12%; xuống dốc kỹ thuật chậm |
| `walk` | Đi bộ | foot-walking | walking | Tobler, đỉnh ~1,4 m/s | lắc ngang nhiều, dừng ngắn dày |
| `hike` | Leo núi | foot-hiking | hiking | Tobler × tải | nghỉ theo nhịp (50 phút đi/5–10 phút nghỉ), leo tay chân ở dốc > 40% |
| `bike` | Đạp xe | cycling-regular | cycling | Công suất | (đã có) |
| `bike_road` | Đạp xe đường trường | cycling-road | cycling | Công suất, CdA thấp, Crr nhỏ | thả trôi xuống dốc, cua bán kính lớn |
| `bike_mtb` | Xe đạp địa hình | cycling-mountain | cycling | Công suất, Crr cao | dắt xe ở dốc > 22%, dao động mạnh |
| `ebike` | Xe đạp điện | cycling-electric | cycling | Công suất + trợ lực tới 25 km/h | tốc độ có trần |

Mỗi môn: hồ sơ trong `core/activities`, profile ORS trong services, nhãn UI,
khoảng tốc độ hợp lý, tên gợi ý. Khoá cache route gồm profile nên không lẫn.

## Tiêu chí
- Tiêu chí tổng #7.
- Mỗi môn có test tốc độ trung bình trên đường bằng và dốc 8% nằm trong khoảng
  tài liệu.
