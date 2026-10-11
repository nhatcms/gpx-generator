import { useMemo } from 'react';
import type { Activity, ActivityParams } from '../core/types';
import type { GenerationSummary } from '../core/generate';
import { writeGpx, suggestFilename } from '../core/gpx/writer';
import { validateActivity, validateDialect } from '../core/gpx/validate';
import { getDevice } from '../core/gpx/devices';
import { formatDuration, formatTempo } from '../state/format';

interface ExportPanelProps {
  activity: Activity;
  summary: GenerationSummary;
  params: ActivityParams;
  onRegenerate: () => void;
}

/** Ngưỡng tiêu chí chấp nhận số 2 và 3. */
const DISTANCE_BUDGET = 0.01;
const DURATION_BUDGET = 0.02;

export function ExportPanel({
  activity,
  summary,
  params,
  onRegenerate,
}: ExportPanelProps): React.JSX.Element {
  const device = getDevice(params.deviceKey);

  const { xml, errors } = useMemo(() => {
    const validationErrors = validateActivity(activity);
    if (validationErrors.length > 0) {
      return { xml: null, errors: validationErrors };
    }
    try {
      const generated = writeGpx(activity, device);
      return { xml: generated, errors: validateDialect(generated, device) };
    } catch (err) {
      return { xml: null, errors: [err instanceof Error ? err.message : String(err)] };
    }
  }, [activity, device]);

  const distanceOff = Math.abs(summary.distanceError) > DISTANCE_BUDGET;
  const durationOff = Math.abs(summary.durationError) > DURATION_BUDGET;

  const handleDownload = (): void => {
    if (!xml) return;
    const blob = new Blob([xml], { type: 'application/gpx+xml' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = suggestFilename(activity, summary.distance);
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="panel export-panel">
      <h2>Strava sẽ tính ra</h2>

      <table className="summary">
        <tbody>
          <tr className={distanceOff ? 'warn' : ''}>
            <th>Quãng đường</th>
            <td>{(summary.distance / 1000).toFixed(2)} km</td>
            <td className="entered">(bạn nhập {(params.targetDistance / 1000).toFixed(2)} km)</td>
          </tr>
          <tr className={durationOff ? 'warn' : ''}>
            <th>Thời gian di chuyển</th>
            <td>{formatDuration(summary.movingTime)}</td>
            <td className="entered">
              {params.durationBasis === 'moving'
                ? `(bạn nhập ${formatDuration(params.targetDuration)})`
                : ''}
            </td>
          </tr>
          <tr>
            <th>Tổng thời gian</th>
            <td>{formatDuration(summary.elapsedTime)}</td>
            <td className="entered">
              {params.durationBasis === 'elapsed'
                ? `(bạn nhập ${formatDuration(params.targetDuration)})`
                : ''}
            </td>
          </tr>
          <tr>
            <th>Nhịp độ trung bình</th>
            <td>{formatTempo(activity.mode, summary.distance, summary.movingTime)}</td>
            <td />
          </tr>
          <tr>
            <th>Leo dốc</th>
            <td>{summary.elevationGain.toFixed(0)} m</td>
            <td />
          </tr>
          <tr>
            <th>Số điểm</th>
            <td>{summary.pointCount.toLocaleString('vi-VN')}</td>
            <td className="entered">
              {summary.stopCount > 0 ? `(${summary.stopCount} lần dừng)` : ''}
            </td>
          </tr>
        </tbody>
      </table>

      {(distanceOff || durationOff) && (
        <div className="notice warn">
          <p>
            Kết quả lệch quá ngưỡng chấp nhận
            {distanceOff && ` (quãng đường ${(summary.distanceError * 100).toFixed(2)}%)`}
            {durationOff && ` (thời gian ${(summary.durationError * 100).toFixed(2)}%)`}.
          </p>
          <button type="button" onClick={onRegenerate}>
            Tính lại
          </button>
        </div>
      )}

      {summary.warnings.length > 0 && (
        <ul className="notice warn">
          {summary.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}

      {errors.length > 0 && (
        <ul className="notice error">
          {errors.slice(0, 5).map((error) => (
            <li key={error}>{error}</li>
          ))}
          {errors.length > 5 && <li>…và {errors.length - 5} lỗi khác.</li>}
        </ul>
      )}

      <button
        type="button"
        className="primary"
        onClick={handleDownload}
        disabled={xml === null || errors.length > 0}
      >
        Tải file GPX
      </button>

      <details className="upload-help">
        <summary>Cách tải lên Strava</summary>
        <ol>
          <li>Mở strava.com, chọn dấu <strong>+</strong> ở góc trên bên phải.</li>
          <li>Chọn <strong>Tải tệp lên</strong>, rồi chọn file vừa tải về.</li>
        </ol>
        <p className="hint">
          Strava không cho sửa ngày giờ sau khi tải lên, nên kiểm tra kỹ trước.
        </p>
      </details>
    </div>
  );
}
