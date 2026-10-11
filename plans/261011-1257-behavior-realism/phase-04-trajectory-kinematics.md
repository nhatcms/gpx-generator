---
phase: 4
title: Quỹ đạo người và động học
status: done
depends_on: [3]
owns:
  - src/core/models/trajectory.ts
  - src/core/models/kinematics.ts
  - src/core/models/locomotion.ts
  - src/core/generate.ts
  - src/core/models/gps-noise.ts
  - tests/trajectory.test.ts
  - tests/kinematics.test.ts
---

# Phase 4 — Quỹ đạo người và động học

## Vì sao

Khung đường đi hiện là đường gấp khúc trên tim đường. Phóng to là thấy: vệt
nằm giữa lòng đường, góc cua nhọn, đoạn thẳng không có độ lắc của chính người
đi, quay đầu là mũi nhọn, tốc độ đổi tức thì ở đèn đỏ. Nhiễu GPS chỉ che bớt.

## Chuỗi xử lý mới

```
tuyến đã snap (tim đường)
  → chia đều 2m (phase 1)
  → [4.1] quỹ đạo người
  → làm mượt elevation → độ dốc
  → [4.3] kiểu di chuyển (chạy ↔ đi bộ…) + tốc độ mục tiêu + trễ theo dốc
  → [4.2] giới hạn tốc độ cua + gia tốc/phanh (kể cả quanh điểm dừng)
  → lượng tử hoá thời gian
  → nhiễu GPS quanh quỹ đạo người, kẹp hành lang quanh tim đường
  → làm mượt lại elevation → RDP → đo, hiệu chỉnh → GPX
```

Quỹ đạo dựng **một lần** trước vòng hiệu chỉnh và không phụ thuộc
`travelFraction` — vòng lặp chỉ cắt bớt phần cuối như trước.

## 4.1 Quỹ đạo người — `trajectory.ts`

Làm việc trong hệ mét cục bộ (đông, bắc).

1. **Bo cua.** Làm mượt toạ độ bằng Gauss theo quãng đường, σ theo môn (chạy
   3 m, đạp xe 6 m, đường trường 8 m). Đoạn thẳng giữ nguyên, góc thành cung,
   người cắt góc vào phía trong — đúng hành vi thật.
2. **Vị trí ngang.** Độ lệch khỏi tim đường theo `wayType` và môn
   (`sideOffset`): đi bộ/chạy trên vỉa hè (trục chính ~7 m, cấp quận ~4,5 m,
   hẻm ~1 m, lối đi bộ 0); xe đạp làn phải (trục chính ~4 m, cấp quận ~3 m).
   Phía: xe đạp luôn theo chiều lưu thông (mặc định bên phải); người đi bộ
   chọn một bên và thỉnh thoảng sang đường (xác suất theo km), chuyển **chéo**
   trong 15–30 m. Độ lệch đổi dần qua ranh giới loại đường (mượt ~20 m).
3. **Lắc ngang.** OU theo quãng đường: chạy σ 0,35 m, τ 25 m; đi bộ 0,5 m;
   đường trường 0,2 m, τ 60 m.
4. **Né vật cản.** Sự kiện Poisson theo km (dày ở vỉa hè và hẻm), biên độ
   1–2,5 m, dài 8–25 m, dạng cosin nâng — lệch ra rồi về.
5. **Chặn tự cắt.** Ở khúc cua hẹp, độ lệch phía trong bị chặn ≤ 0,7 × bán
   kính cong cục bộ để không tạo nút thắt. Trên tuyến đi–về, hai chiều nằm hai
   bên tim đường nên quay đầu tự thành cung bán kính bằng độ lệch.
6. Tính lại `distance`, mang theo `elevation` (từ tim đường — DEM không phân
   giải vài mét), `surface`, `wayType`, và `centerDistance` (vị trí tương ứng
   trên tim đường, để kẹp hành lang).

## 4.2 Động học — `kinematics.ts`

Trên lưới quãng đường đều:
1. Độ cong κ từ hướng đi của quỹ đạo; trần tốc độ cua
   `v ≤ √(a_ngang / κ)` (chạy 2,5 m/s², đạp xe 3 m/s²).
2. Lấy min với tốc độ mục tiêu.
3. Ràng buộc tại điểm dừng: v = 0 tại vị trí dừng, tại xuất phát; về đích giảm
   tốc nhẹ.
4. Quét xuôi `v[k] ≤ √(v[k−1]² + 2·a_tăng·Δs)`, quét ngược với `a_phanh`.
   Chạy: tăng 0,8 m/s², phanh 1,2 m/s²; đạp xe: 1,0 / 2,5 m/s².

Kết quả là hàm `speedAt(d)` cho `resample` — `resample` không đổi.

## 4.3 Kiểu di chuyển và trễ theo dốc — `locomotion.ts`

- Hệ số tốc độ theo dốc qua bộ lọc nhân quả theo quãng đường với hằng số
  `τ·v` (τ = 15 s): pace đổi dần ở chân dốc, còn chậm một đoạn sau đỉnh.
- Chạy → đi bộ khi dốc (đã lọc) ≥ 15% (trail 12%), về chạy khi ≤ 10%, tối
  thiểu 30 m mỗi lần. Đi bộ dốc theo Tobler. Đạp xe → dắt bộ khi dốc ≥ 18%
  (địa hình 22%). Mỗi điểm mang `gait` (`run`/`walk`/`ride`/`push`) cho cadence.

## 4.4 Nhiễu quanh quỹ đạo người

`addGpsNoise` nhận quỹ đạo người làm đường tham chiếu; thêm kẹp hành lang:
khoảng cách tới tim đường ≤ `sideOffset(wayType) + maxOffset(env)`, tối đa
18 m ở trục chính, 15 m nơi khác.

## Tiêu chí
- Tiêu chí tổng #4, #5, #6.
- `check:deviation` trên tuyến đô thị có hẻm: không điểm nào vượt hành lang.
- Quãng đường vẫn hội tụ (tiêu chí #3 không xấu đi).
