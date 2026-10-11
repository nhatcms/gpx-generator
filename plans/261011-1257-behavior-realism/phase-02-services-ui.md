---
phase: 2
title: Sửa dịch vụ, giao diện, tooling
status: done
depends_on: [1]
owns:
  - src/hooks/useRoute.ts
  - src/hooks/useGeneration.ts
  - src/hooks/useAutoRoute.ts
  - src/workers/generate.worker.ts
  - src/services/elevation/*
  - src/services/cache-middleware.ts
  - src/components/*
  - src/state/store.ts
  - src/App.tsx
  - src/main.tsx
  - package.json
  - .gitignore
---

# Phase 2 — Dịch vụ, giao diện, tooling

## Các bước

### 2.1 Vòng đời request
- `useRoute`: huỷ request đang bay ngay khi waypoint đổi hoặc còn dưới 2
  điểm; gắn mã thế hệ cho mỗi lần chạy và bỏ kết quả của thế hệ cũ.
- `AbortSignal` đi xuống `ElevationProvider.lookup` và `fetchBatch`.
- OpenTopoData: một bộ giới hạn tốc độ dùng chung cấp module (1,1 s/lần), lọc
  trùng ô lưới trước khi gọi, 429 theo giây thì thử lại có backoff (tối đa 3
  lần); chỉ báo "hết quota ngày" khi thử lại vẫn hỏng.

### 2.2 Bản đồ và biểu đồ
- Chèn waypoint: tìm hai waypoint kẹp điểm click theo vị trí dọc tuyến đã snap.
- Rê biểu đồ: truyền lat/lon của trackpoint, không truyền chỉ số.
- `fitBounds` chỉ khi tuyến xuất hiện lần đầu hoặc nhập file.
- Đồng bộ nguồn dữ liệu bản đồ trong handler `load`.

### 2.3 Trạng thái
- Phiên lưu có `version`; kiểm từng trường (`mode`, `deviceKey`,
  `noisePreset`) với bảng hợp lệ, sai thì về mặc định.
- Error boundary với nút "Xoá phiên".
- Sinh trắc: hai ô riêng (nhịp tim, cadence), trạng thái suy từ params, không
  điền sẵn số.
- "Tính lại" đổi hạt giống.
- Tự vẽ tuyến: đọc waypoint hiện tại qua ref sau `await`.
- Ctrl+Z trong ô nhập liệu để trình duyệt xử lý.

### 2.4 Sinh dữ liệu ngoài luồng chính
`src/workers/generate.worker.ts` gọi `generateActivity`; `useGeneration` gửi
yêu cầu kèm mã thế hệ, bỏ kết quả cũ, có chỉ báo đang chạy. Môi trường không
có Worker (test) chạy đồng bộ.

### 2.5 Cache và tooling
- Cache middleware: ghi nguyên tử (file tạm rồi đổi tên), kiểm dung lượng tối
  đa mỗi 5 phút, phục vụ cả `vite preview`.
- `cache:clear` bằng Node, chạy được trên Windows.
- Script cần khoá đọc `.env.local` qua `tsx --env-file`.
- `*.tsbuildinfo` vào `.gitignore`.

## Tiêu chí
- Tiêu chí tổng #10.
- Typecheck, test xanh; build thành công.
