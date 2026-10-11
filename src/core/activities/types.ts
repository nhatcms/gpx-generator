import type { ActivityMode } from '../types';
import type { BikeParams } from '../models/pace-bike';
import type { StopParams } from '../models/stops';
import type { TrajectoryParams } from '../models/trajectory';
import type { KinematicParams } from '../models/kinematics';
import type { LocomotionParams } from '../models/locomotion';

/**
 * Cách một môn quy đổi nỗ lực thành tốc độ theo địa hình.
 *
 * - `minetti`: chạy — giữ nỗ lực không đổi thì tốc độ tỉ lệ nghịch với chi phí
 *   năng lượng mỗi mét theo độ dốc (Minetti 2002).
 * - `power`: đạp xe — giữ công suất không đổi, giải phương trình cân bằng lực
 *   (lăn, dốc, gió) ra tốc độ.
 */
export type SpeedModel =
  | {
      kind: 'minetti';
      /** Trần tăng tốc khi xuống dốc so với đường bằng. Trail thấp hơn phố. */
      downhillCap?: number;
      /** Mũ khuếch đại hệ số mặt đường — mức kỹ thuật của địa hình. */
      surfaceExponent?: number;
    }
  | { kind: 'tobler'; surfaceExponent?: number }
  | { kind: 'power'; bike: BikeParams; assist?: MotorAssist };

/**
 * Trợ lực xe đạp điện kiểu pedelec: motor bù phần công suất còn thiếu để giữ
 * tốc độ hành trình, tới công suất tối đa và tốc độ ngắt.
 */
export interface MotorAssist {
  /** Phần công suất người đạp tự gánh trên đường bằng, dạng thập phân. */
  riderShare: number;
  /** Công suất motor tối đa, watt. */
  maxMotorPower: number;
  /** Tốc độ motor ngắt, m/s. */
  cutoffSpeed: number;
}

/** Hệ số mặt đường theo cơ chế của môn: chạy mất tốc độ, đạp tăng Crr. */
export type SurfaceModel = 'foot' | 'cycle';

export interface ProgressParams {
  /** Quãng đường khởi động, mét. */
  warmupDistance: number;
  /** Mức chậm hơn lúc mới xuất phát, dạng thập phân. */
  warmupPenalty: number;
}

export interface PaceVariationParams {
  /** Độ lệch chuẩn dao động tốc độ, dạng thập phân. */
  sd: number;
  /** Thời gian tương quan, giây. */
  tau: number;
}

/**
 * Hồ sơ hành vi của một môn tập.
 *
 * Mọi khác biệt giữa các môn nằm ở dữ liệu trong hồ sơ, không nằm ở nhánh
 * `if (mode === …)` rải rác trong chuỗi sinh. Thêm một môn là thêm một hồ sơ.
 */
export interface ActivityProfile {
  key: ActivityMode;
  /** Tên hiển thị. */
  label: string;
  /** Đi bằng chân hay bằng xe — quyết định nhiều mặc định chung. */
  family: 'foot' | 'cycle';
  /** Giá trị `<type>` trong GPX; Strava ánh xạ sang loại hoạt động. */
  gpxType: string;
  speed: SpeedModel;
  surface: SurfaceModel;
  progress: ProgressParams;
  paceVariation: PaceVariationParams;
  stops: StopParams;
  /** Người đi qua đâu trên mặt đường. */
  trajectory: TrajectoryParams;
  /** Tăng tốc, phanh, vào cua. */
  kinematics: KinematicParams;
  /** Trễ theo dốc, đổi sang đi bộ/dắt xe. */
  locomotion: LocomotionParams;
  /**
   * Tốc độ trung bình hợp lý [thấp, cao], m/s — để giao diện cảnh báo khi
   * quãng đường và thời gian người dùng nhập cho ra con số khó tin.
   */
  reasonableSpeed: readonly [number, number];
  /** Tiền tố tên gợi ý: "Chạy", "Đạp xe"… */
  namePrefix: string;
  /** Nhịp độ của một người tập phong trào bình thường — cho gợi ý thời gian. */
  typicalPace: TypicalPace;
  /** Dưới tốc độ này thì coi là đứng yên khi đo thời gian di chuyển, m/s. */
  movingSpeedThreshold: number;
}

/**
 * Tốc độ trên đường bằng của một người tập bình thường (không phải vận động
 * viên), ở quãng đường tham chiếu.
 *
 * Với chạy, tốc độ giảm theo quãng đường theo công thức Riegel
 * (T₂ = T₁ · (D₂/D₁)^k, k ≈ 1,06): ai chạy 5km mất 32 phút thì 10km mất
 * khoảng 67 phút chứ không phải 64.
 */
export interface TypicalPace {
  /** m/s trên đường bằng. */
  speed: number;
  /** Quãng đường mà `speed` đúng, mét. Thiếu thì tốc độ không đổi theo quãng đường. */
  referenceDistance?: number;
  /** Mũ Riegel. */
  riegelExponent?: number;
}
