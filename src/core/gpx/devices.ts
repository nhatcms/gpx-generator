/**
 * Phương ngữ extension. Mỗi hãng ghi đúng một phương ngữ, nên trường này
 * đi liền với creator và không được chọn độc lập.
 */
export type ExtensionDialect = 'garmin' | 'cluetrust' | 'none';

export interface DeviceProfile {
  /** Chuỗi ghi vào thuộc tính creator của phần tử gpx. */
  creator: string;
  /** Phương ngữ extension mà thiết bị này thực sự ghi. */
  dialect: ExtensionDialect;
  /** Tần số lấy mẫu mặc định, Hz. */
  sampleRate: number;
  /** Thiết bị này có ghi nhiệt độ không. */
  recordsTemperature: boolean;
  /** Số chữ số thập phân cho toạ độ. */
  coordinatePrecision: number;
  /**
   * Ngưỡng RDP mặc định tính bằng mét.
   * 0 nghĩa là thiết bị ghi đều, không thinning.
   */
  simplifyTolerance: number;
  /**
   * Khoảng thời gian tối đa giữa hai điểm ghi, giây. Đồng hồ ghi mỗi giây
   * thì không bao giờ có khoảng trống; Smart Recording thưa nhất vài giây
   * một điểm. Khoảng trống dài (RDP bỏ cả đoạn thẳng) bị nền tảng tập luyện
   * coi là đứng yên: một file thật bị tính thiếu 4–5 phút di chuyển.
   */
  maxGapSeconds: number;
}

export interface DialectSpec {
  readonly prefix: string;
  readonly uri: string;
  /** Cluetrust đặt thẻ trực tiếp dưới extensions, không có wrapper. */
  readonly wrapper: string | null;
  readonly tags: {
    readonly heartRate: string;
    readonly cadence: string;
    readonly temperature: string;
  };
}

/**
 * Namespace và tên thẻ của từng phương ngữ. Writer tra bảng này, không hardcode.
 *
 * Đây là nơi duy nhất trong codebase được phép chứa chuỗi `gpxtpx`/`gpxdata`:
 * ràng buộc creator–namespace được ép ở mức cấu trúc code, nên muốn sinh file
 * khai creator Garmin mà ghi thẻ Cluetrust thì phải sửa bảng, không thể làm lẫn.
 */
export const DIALECTS: Record<Exclude<ExtensionDialect, 'none'>, DialectSpec> = {
  garmin: {
    prefix: 'gpxtpx',
    uri: 'http://www.garmin.com/xmlschemas/TrackPointExtension/v1',
    wrapper: 'TrackPointExtension',
    tags: { heartRate: 'hr', cadence: 'cad', temperature: 'atemp' },
  },
  cluetrust: {
    prefix: 'gpxdata',
    uri: 'http://www.cluetrust.com/XML/GPXDATA/1/0',
    wrapper: null,
    tags: { heartRate: 'hr', cadence: 'cadence', temperature: 'temp' },
  },
} as const;

export const DEVICES: Record<string, DeviceProfile> = {
  garminForerunner: {
    creator: 'Garmin Forerunner 965',
    dialect: 'garmin',
    sampleRate: 1,
    recordsTemperature: true,
    coordinatePrecision: 7,
    simplifyTolerance: 1,
    // Chế độ ghi mỗi giây — mặc định của dòng Forerunner đời mới.
    maxGapSeconds: 1,
  },
  wahooElemnt: {
    creator: 'WahooFitness',
    dialect: 'garmin', // Wahoo ghi theo namespace Garmin, đây là ngoại lệ có thật.
    sampleRate: 1,
    recordsTemperature: true,
    coordinatePrecision: 7,
    simplifyTolerance: 1,
    maxGapSeconds: 1,
  },
  /**
   * Thiết bị cũ hơn lấy mẫu thông minh. sampleRate vẫn là 1: Smart Recording
   * không ghi thưa đều mà ghi dày ở khúc cua và thưa ở đoạn thẳng, nên cách
   * diễn đạt đúng là để RDP quyết định bỏ điểm nào dựa trên hình học.
   */
  garminSmartRecording: {
    creator: 'Garmin Connect',
    dialect: 'garmin',
    sampleRate: 1,
    recordsTemperature: false,
    coordinatePrecision: 6,
    simplifyTolerance: 2.5,
    maxGapSeconds: 8,
  },
};

export const DEFAULT_DEVICE_KEY = 'garminForerunner';

export function getDevice(key: string): DeviceProfile {
  const device = DEVICES[key];
  if (!device) {
    throw new Error(
      `Không có hồ sơ thiết bị "${key}". Các lựa chọn: ${Object.keys(DEVICES).join(', ')}`,
    );
  }
  return device;
}
