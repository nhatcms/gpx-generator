import type { GeoPoint } from '../../core/types';

export interface ElevationProvider {
  readonly name: string;
  /**
   * Trả độ cao theo mét cho từng điểm, cùng thứ tự với đầu vào. `signal` huỷ
   * cả lúc đang chờ lượt gọi lẫn request đang bay — waypoint đổi thì kết quả
   * cũ vô nghĩa, không nên đốt thêm quota cho nó.
   */
  lookup(points: GeoPoint[], signal?: AbortSignal): Promise<number[]>;
  /** Số điểm tối đa cho mỗi lần gọi. */
  readonly batchSize: number;
}

export class ElevationError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'ElevationError';
  }
}
