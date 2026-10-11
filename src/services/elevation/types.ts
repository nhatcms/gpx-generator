import type { GeoPoint } from '../../core/types';

export interface ElevationProvider {
  readonly name: string;
  /** Trả độ cao theo mét cho từng điểm, cùng thứ tự với đầu vào. */
  lookup(points: GeoPoint[]): Promise<number[]>;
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
