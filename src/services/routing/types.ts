import type { ActivityMode, GeoPoint } from '../../core/types';

export interface RouteRequest {
  /** Các điểm người dùng chọn, theo thứ tự. Tối thiểu 2 điểm. */
  waypoints: GeoPoint[];
  mode: ActivityMode;
  signal?: AbortSignal;
}

export interface RouteResponse {
  /** Đường đi chi tiết đã bám vào mạng đường. */
  geometry: GeoPoint[];
  /** Tổng quãng đường theo engine tính, mét. */
  distance: number;
  /** Tên engine đã phục vụ yêu cầu này, để hiển thị và gỡ lỗi. */
  provider: string;
  /** Cảnh báo cho người dùng, ví dụ khi phải lùi profile. */
  warning?: string;
  /**
   * Loại mặt đường cho từng điểm geometry, song song với `geometry`.
   * `undefined` ở một vị trí nghĩa là OSM không có dữ liệu surface đoạn đó.
   */
  surfaces?: (string | undefined)[];
  /**
   * Loại đường cho từng điểm geometry (state_road, road, street, footway…),
   * song song với `geometry`. Nguồn cho chế độ nhiễu GPS tự động.
   */
  wayTypes?: (string | undefined)[];
}

export interface RoutingProvider {
  readonly name: string;
  route(req: RouteRequest): Promise<RouteResponse>;
  /** Kiểm tra dịch vụ có sống không, dùng để chọn provider dự phòng. */
  healthCheck(): Promise<boolean>;
}

/** Lỗi routing có thông điệp hành động được cho người dùng. */
export class RoutingError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'RoutingError';
  }
}
