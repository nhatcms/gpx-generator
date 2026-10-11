import { useState } from 'react';
import type { ActivityParams, ActivityMode, DurationBasis } from '../core/types';
import { DEVICES } from '../core/gpx/devices';
import { NOISE_PRESETS } from '../core/models/gps-noise';
import { AUTO_NOISE_PRESET } from '../core/models/road-environment';
import {
  formatDuration,
  parseDuration,
  formatTempo,
  paceFromDistance,
  isPaceReasonable,
  combineDateTime,
  toDateInput,
  toTimeInput,
} from '../state/format';
import { suggestName } from '../state/store';

interface ActivityFormProps {
  params: ActivityParams;
  /** Quãng đường của tuyến đã vẽ, mét. Hiển thị làm gợi ý. */
  routeDistance: number;
  canGenerate: boolean;
  busy: boolean;
  /** Bản đồ đã sẵn sàng cho tự vẽ tuyến trong vùng đang xem. */
  canAutoRoute: boolean;
  /** Người dùng đã chấm ít nhất một điểm — điểm đầu sẽ làm xuất phát. */
  hasStartPoint: boolean;
  onChange: (patch: Partial<ActivityParams>) => void;
  onGenerate: () => void;
  onAutoRoute: () => void;
}

const NOISE_LABELS: Record<string, string> = {
  [AUTO_NOISE_PRESET]: 'Tự động theo loại đường (khuyên dùng)',
  openSky: 'Trống trải — đồng ruộng, ven biển',
  park: 'Công viên — cây thưa, nhà thấp',
  suburban: 'Ngoại ô — nhà 3–5 tầng hai bên',
  urbanCanyon: 'Phố cao tầng — đa đường mạnh',
  forest: 'Rừng cây — tán rậm',
};

const DEVICE_LABELS: Record<string, string> = {
  garminForerunner: 'Garmin Forerunner 965',
  wahooElemnt: 'Wahoo ELEMNT',
  garminSmartRecording: 'Garmin Connect (Smart Recording)',
};

export function ActivityForm({
  params,
  routeDistance,
  canGenerate,
  busy,
  canAutoRoute,
  hasStartPoint,
  onChange,
  onGenerate,
  onAutoRoute,
}: ActivityFormProps): React.JSX.Element {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [durationText, setDurationText] = useState(formatDuration(params.targetDuration));
  const [biometricsOn, setBiometricsOn] = useState(false);

  const pace = paceFromDistance(params.targetDistance, params.targetDuration);
  const paceOk = isPaceReasonable(params.mode, pace);

  const handleMode = (mode: ActivityMode): void => {
    onChange({ mode, name: suggestName(params.startTime, mode) });
  };

  const handleDate = (value: string): void => {
    const next = combineDateTime(value, toTimeInput(params.startTime));
    if (next) onChange({ startTime: next });
  };

  const handleTime = (value: string): void => {
    const next = combineDateTime(toDateInput(params.startTime), value);
    if (next) onChange({ startTime: next });
  };

  const handleDuration = (value: string): void => {
    setDurationText(value);
    const seconds = parseDuration(value);
    if (seconds !== null && seconds > 0) onChange({ targetDuration: seconds });
  };

  return (
    <div className="panel activity-form">
      <h2>Thông số buổi tập</h2>
      <p className="hint">
        Nhập những gì bạn còn nhớ về buổi tập. Phần mềm chỉ lấp đầy những gì
        đồng hồ đáng lẽ đã ghi.
      </p>

      <label className="field">
        <span>Loại hoạt động</span>
        <select
          value={params.mode}
          onChange={(e) => handleMode(e.target.value as ActivityMode)}
        >
          <option value="run">Chạy bộ</option>
          <option value="bike">Đạp xe</option>
        </select>
      </label>

      <div className="field-row">
        <label className="field">
          <span>Ngày</span>
          <input
            type="date"
            value={toDateInput(params.startTime)}
            onChange={(e) => handleDate(e.target.value)}
          />
        </label>

        <label className="field">
          <span>Giờ bắt đầu</span>
          <input
            type="time"
            value={toTimeInput(params.startTime)}
            onChange={(e) => handleTime(e.target.value)}
          />
        </label>
      </div>

      <label className="field">
        <span>Bạn đã chạy bao xa? (km)</span>
        <input
          type="number"
          min="0.1"
          step="0.01"
          value={(params.targetDistance / 1000).toFixed(2)}
          onChange={(e) => {
            const km = Number(e.target.value);
            if (Number.isFinite(km) && km > 0) onChange({ targetDistance: km * 1000 });
          }}
        />
        {routeDistance > 0 && (
          <button
            type="button"
            className="link"
            onClick={() => onChange({ targetDistance: routeDistance })}
          >
            Dùng quãng đường tuyến đã vẽ: {(routeDistance / 1000).toFixed(2)} km
          </button>
        )}
      </label>

      <label className="field">
        <span>Hết bao lâu? (hh:mm:ss)</span>
        <input
          type="text"
          value={durationText}
          onChange={(e) => handleDuration(e.target.value)}
          onBlur={() => setDurationText(formatDuration(params.targetDuration))}
          placeholder="00:50:00"
        />
      </label>

      <div className="field auto-route">
        <button
          type="button"
          disabled={!canAutoRoute || busy}
          onClick={onAutoRoute}
          title="Tự tìm một vòng chạy dài bằng quãng đường trên, nằm trong vùng bản đồ đang xem"
        >
          Tự vẽ tuyến {(params.targetDistance / 1000).toFixed(1)} km trong vùng đang xem
        </button>
        <small className="hint">
          Kéo bản đồ tới khu bạn đã chạy rồi bấm. Vòng chạy xuất phát từ{' '}
          {hasStartPoint ? 'điểm 1 bạn đã chấm' : 'giữa màn hình (chấm một điểm nếu muốn chọn chỗ xuất phát)'}
          , đi theo đường thật và về lại chỗ cũ. Đổi hạt giống trong tuỳ chọn nâng cao
          để ra vòng khác.
        </small>
      </div>

      <label className="field">
        <span>Con số trên là</span>
        <select
          value={params.durationBasis}
          onChange={(e) => onChange({ durationBasis: e.target.value as DurationBasis })}
        >
          <option value="moving">Thời gian di chuyển (không tính lúc dừng)</option>
          <option value="elapsed">Tổng thời gian (tính cả lúc dừng)</option>
        </select>
        <small className="hint">
          Strava hiển thị cả hai. Nếu bạn nhớ con số trên đồng hồ khi đang chạy,
          đó thường là thời gian di chuyển.
        </small>
      </label>

      <div className={`computed-pace ${paceOk ? '' : 'warn'}`}>
        Nhịp độ trung bình:{' '}
        <strong>{formatTempo(params.mode, params.targetDistance, params.targetDuration)}</strong>
        {!paceOk && (
          <div className="warn-text">
            Nhịp độ này nằm ngoài khoảng thường gặp. Kiểm tra lại quãng đường và
            thời gian — hoặc bỏ qua nếu đây là buổi chạy trail hay đi bộ.
          </div>
        )}
      </div>

      <label className="field">
        <span>Tên hoạt động</span>
        <input
          type="text"
          value={params.name}
          onChange={(e) => onChange({ name: e.target.value })}
        />
      </label>

      <button
        type="button"
        className="disclosure"
        onClick={() => setAdvancedOpen(!advancedOpen)}
        aria-expanded={advancedOpen}
      >
        {advancedOpen ? '▾' : '▸'} Tuỳ chọn nâng cao
      </button>

      {advancedOpen && (
        <div className="advanced">
          <label className="field">
            <span>Môi trường GPS</span>
            <select
              value={params.noisePreset}
              onChange={(e) => onChange({ noisePreset: e.target.value })}
            >
              {[AUTO_NOISE_PRESET, ...Object.keys(NOISE_PRESETS)].map((key) => (
                <option key={key} value={key}>
                  {NOISE_LABELS[key] ?? key}
                </option>
              ))}
            </select>
            <small className="hint">
              Ảnh hưởng nhiều nhất tới vẻ chân thực của file. Chế độ tự động
              đọc loại đường của từng đoạn: đại lộ thoáng gần như không nhiễu,
              hẻm hẹp giữa nhà cao nhiễu mạnh và có cú nảy. Các preset còn lại
              áp một môi trường cho cả tuyến.
            </small>
          </label>

          <label className="field">
            <span>Thiết bị</span>
            <select
              value={params.deviceKey}
              onChange={(e) => onChange({ deviceKey: e.target.value })}
            >
              {Object.keys(DEVICES).map((key) => (
                <option key={key} value={key}>
                  {DEVICE_LABELS[key] ?? key}
                </option>
              ))}
            </select>
            <small className="hint">
              Quyết định chuỗi creator, phương ngữ extension, và ngưỡng thinning
              mặc định — ba thứ đi liền nhau trong hồ sơ thiết bị.
            </small>
          </label>

          <label className="field">
            <span>
              Hệ số mệt mỏi: {(params.fatigueFactor * 100).toFixed(0)}%
              {params.fatigueFactor < 0 ? ' (negative split)' : ''}
            </span>
            <input
              type="range"
              min="-5"
              max="8"
              step="0.5"
              value={params.fatigueFactor * 100}
              onChange={(e) => onChange({ fatigueFactor: Number(e.target.value) / 100 })}
            />
          </label>

          <label className="field">
            <span>
              Ngưỡng thinning RDP: {(params.simplifyTolerance ?? DEVICES[params.deviceKey]!.simplifyTolerance).toFixed(1)} m
            </span>
            <input
              type="range"
              min="0"
              max="3"
              step="0.1"
              value={params.simplifyTolerance ?? DEVICES[params.deviceKey]!.simplifyTolerance}
              onChange={(e) => onChange({ simplifyTolerance: Number(e.target.value) })}
            />
            <small className="hint">Đặt 0 thì ghi đủ mọi điểm mỗi giây.</small>
          </label>

          <label className="checkbox">
            <input
              type="checkbox"
              checked={params.simulateStops}
              onChange={(e) => onChange({ simulateStops: e.target.checked })}
            />
            <span>Mô phỏng dừng đèn đỏ và nghỉ giữa chừng</span>
          </label>

          <label className="checkbox">
            <input
              type="checkbox"
              checked={biometricsOn}
              onChange={(e) => {
                setBiometricsOn(e.target.checked);
                onChange(
                  e.target.checked
                    ? { biometrics: { averageHeartRate: 150, maxHeartRate: 180, averageCadence: 86 } }
                    : { biometrics: undefined },
                );
              }}
            />
            <span>Ghi nhịp tim và cadence</span>
          </label>

          {biometricsOn && (
            <div className="biometrics">
              <p className="hint">
                Đây là dữ liệu bạn không có cách nào biết giá trị thật. Một file
                GPX không có nhịp tim hoàn toàn bình thường — nhiều người chạy
                không đeo dây đo.
              </p>
              <div className="field-row">
                <label className="field">
                  <span>Nhịp tim TB</span>
                  <input
                    type="number"
                    min="40"
                    max="220"
                    value={params.biometrics?.averageHeartRate ?? 150}
                    onChange={(e) =>
                      onChange({
                        biometrics: {
                          ...params.biometrics,
                          averageHeartRate: Number(e.target.value),
                        },
                      })
                    }
                  />
                </label>
                <label className="field">
                  <span>Nhịp tim tối đa</span>
                  <input
                    type="number"
                    min="40"
                    max="230"
                    value={params.biometrics?.maxHeartRate ?? 180}
                    onChange={(e) =>
                      onChange({
                        biometrics: {
                          ...params.biometrics,
                          maxHeartRate: Number(e.target.value),
                        },
                      })
                    }
                  />
                </label>
                <label className="field">
                  <span>Cadence TB</span>
                  <input
                    type="number"
                    min="30"
                    max="130"
                    value={params.biometrics?.averageCadence ?? 86}
                    onChange={(e) =>
                      onChange({
                        biometrics: {
                          ...params.biometrics,
                          averageCadence: Number(e.target.value),
                        },
                      })
                    }
                  />
                </label>
              </div>
            </div>
          )}

          <label className="field">
            <span>Hạt giống ngẫu nhiên</span>
            <div className="field-row">
              <input
                type="number"
                value={params.seed}
                onChange={(e) => onChange({ seed: Number(e.target.value) })}
              />
              <button
                type="button"
                onClick={() => onChange({ seed: Math.floor(Math.random() * 1_000_000) })}
              >
                Tạo lại
              </button>
            </div>
            <small className="hint">Cùng hạt giống cho ra đúng file cũ.</small>
          </label>
        </div>
      )}

      <button
        type="button"
        className="primary"
        disabled={!canGenerate || busy}
        onClick={onGenerate}
      >
        {busy ? 'Đang xử lý…' : 'Tạo file GPX'}
      </button>
      {!canGenerate && (
        <p className="hint">Vẽ tuyến đường trên bản đồ trước — cần ít nhất 2 điểm.</p>
      )}
    </div>
  );
}
