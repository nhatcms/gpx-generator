---
phase: 7
title: Sinh trắc theo nỗ lực
status: done
depends_on: [3, 6]
owns:
  - src/core/models/biometrics.ts
  - src/core/generate.ts
  - tests/biometrics.test.ts
---

# Phase 7 — Sinh trắc theo nỗ lực

Vẫn **tắt mặc định**, chỉ chạy khi người dùng nhập số.

## Nhịp tim
1. Cường độ tức thời từ mô hình: chạy/đi bộ = tốc độ × chi phí Minetti theo
   dốc (công suất chuyển hoá); đạp xe = công suất cơ học. Chuẩn hoá về cường
   độ trung bình.
2. Nhịp tim mục tiêu tuyến tính theo cường độ, cộng trôi tim mạch (+3–8% qua
   buổi dài).
3. Đáp ứng bậc nhất có trễ: τ lên 30 s, τ xuống 60 s. Khi dừng, mục tiêu về
   gần mức nghỉ của buổi.
4. Hiệu chỉnh tịnh tiến để trung bình khớp số người dùng nhập; chặn tối đa.

## Cadence
- Chạy: tỉ lệ với tốc độ mũ ~0,3 quanh trung bình người dùng nhập; đi bộ
  ~105–120 bước/phút; dừng thì không ghi.
- Đạp xe: quanh trung bình, giảm khi leo dốc gắt; **0 khi thả trôi** (dốc
  xuống, tốc độ cao); dắt xe thì không ghi.

## Tiêu chí
- Tiêu chí tổng #9.
- Trung bình nhịp tim, cadence lệch < 2 nhịp so với số nhập.
