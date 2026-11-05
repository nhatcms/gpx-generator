import type { WorkoutSpec } from './models/workout';

/** Một điểm toạ độ, chưa có thời gian. */
export interface GeoPoint {
  lat: number;
  lon: number;
}

/** Điểm trên tuyến đường, đã biết khoảng cách tích luỹ và độ cao. */
export interface RoutePoint extends GeoPoint {
  /** Khoảng cách tích luỹ từ điểm xuất phát, tính bằng mét. */
  distance: number;
  /** Độ cao so với mực nước biển, tính bằng mét. Chưa có thì undefined. */
  elevation?: number;
  /**
   * Loại mặt đường tại điểm này (asphalt, gravel, sand…), theo bảng tên của
   * `core/models/surface.ts`. Thiếu dữ liệu OSM thì undefined — coi như nhựa.
   */
  surface?: string;
  /**
   * Loại đường tại điểm này theo bảng `waytype` của ORS (state_road, road,
   * street, footway, path…). Quyết định môi trường nhiễu GPS ở chế độ tự
   * động — đường lớn thoáng ít nhiễu, hẻm nhỏ giữa nhà cao nhiễu mạnh.
   * Thiếu dữ liệu thì undefined — dùng preset nền.
   */
  wayType?: string;
}

/** Điểm hoàn chỉnh, sẵn sàng ghi vào file GPX. */
export interface TrackPoint extends GeoPoint {
  /** Thời điểm tuyệt đối của điểm này. Luôn rơi đúng giây tròn. */
  time: Date;
  elevation: number;
  /** Nhịp tim, nhịp mỗi phút. Chỉ có khi người dùng bật. */
  heartRate?: number;
  /** Cadence: bước mỗi phút khi chạy, vòng mỗi phút khi đạp. */
  cadence?: number;
  /** Nhiệt độ môi trường, độ C. */
  temperature?: number;
}

/**
 * Môn tập. Hành vi của từng môn nằm trong hồ sơ ở `core/activities`; `run`
 * và `bike` giữ nguyên khoá cũ để phiên lưu và cache route cũ vẫn dùng được.
 */
export type ActivityMode =
  | 'run'
  | 'trail_run'
  | 'walk'
  | 'hike'
  | 'bike'
  | 'bike_road'
  | 'bike_mtb'
  | 'ebike';

export interface Activity {
  mode: ActivityMode;
  /** Tên hiển thị trên Strava. */
  name: string;
  points: TrackPoint[];
}

/** Khoảng dừng, theo chỉ số điểm trong chuỗi trackpoint. */
export interface StopInterval {
  /** Chỉ số điểm đầu tiên của khoảng dừng. */
  startIndex: number;
  /** Chỉ số điểm cuối cùng của khoảng dừng. */
  endIndex: number;
}

/** Người dùng nhập thời gian theo một trong hai nghĩa Strava phân biệt. */
export type DurationBasis = 'moving' | 'elapsed';

export interface BiometricParams {
  /** Nhịp tim trung bình, nhịp/phút. */
  averageHeartRate?: number;
  /** Nhịp tim tối đa, nhịp/phút. */
  maxHeartRate?: number;
  /**
   * Khoảng nhịp tim cho phép (chế độ chạy đôi). Có thì mức nghỉ của mô hình
   * là `min` và mọi giá trị bị chặn trong [min, max]; trung bình vẫn lấy từ
   * `averageHeartRate`.
   */
  heartRateRange?: { min: number; max: number };
  /** Cadence trung bình: bước/phút khi chạy, vòng/phút khi đạp. */
  averageCadence?: number;
}

export interface ActivityParams {
  mode: ActivityMode;
  name: string;
  /** Thời điểm bắt đầu, tuyệt đối. */
  startTime: Date;
  /** Quãng đường người dùng nhớ, mét. */
  targetDistance: number;
  /** Thời gian người dùng nhớ, giây. */
  targetDuration: number;
  /** Con số thời gian trên là moving time hay elapsed time. */
  durationBasis: DurationBasis;
  /** Tên preset nhiễu GPS, khoá của NOISE_PRESETS. */
  noisePreset: string;
  /** Khoá hồ sơ thiết bị trong DEVICES. */
  deviceKey: string;
  /** Hệ số mệt mỏi: dương là chậm dần, âm là negative split. */
  fatigueFactor: number;
  /** Có chèn các khoảng dừng đèn đỏ hay không. */
  simulateStops: boolean;
  /** Ngưỡng RDP, mét. undefined thì lấy từ hồ sơ thiết bị. */
  simplifyTolerance?: number;
  /** Hạt giống PRNG, để tái lập đúng file cũ. */
  seed: number;
  /**
   * Dữ liệu sinh trắc. Mặc định tắt — không bịa khi người dùng không cung cấp.
   * `undefined` là trạng thái hợp lệ và có nghĩa ("tắt"), nên kiểu khai báo
   * tường minh thay vì chỉ đánh dấu tuỳ chọn.
   */
  biometrics?: BiometricParams | undefined;
  /** Khối lượng người + xe, kg. Chỉ dùng cho mô hình đạp xe. */
  totalMassKg?: number;
  /**
   * Chiều lưu thông: xe đạp đi sát lề bên này. Mặc định bên phải (Việt Nam
   * và phần lớn thế giới).
   */
  trafficSide?: 'right' | 'left';
  /**
   * Tắt lớp quỹ đạo người (đi trên tim đường, đổi tốc độ tức thì) — để đối
   * chiếu với hành vi cũ. Mặc định bật.
   */
  disableHumanPath?: boolean;
  /** Cấu trúc buổi tập. Thiếu thì là buổi đều như trước. */
  workout?: WorkoutSpec | undefined;
  /** Tăng tốc 300–500m cuối. Mặc định tắt. */
  finishKick?: boolean | undefined;
}
