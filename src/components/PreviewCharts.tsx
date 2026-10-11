import { useEffect, useMemo, useRef } from 'react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import type { Activity, ActivityMode, GeoPoint, StopInterval } from '../core/types';
import { haversine } from '../core/geo';
import { getProfile } from '../core/activities';
import { calculateGain } from '../core/models/elevation-smoothing';
import { formatPace } from '../state/format';
import { PresentationChartLineIcon } from '@heroicons/react/24/outline';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

interface PreviewChartsProps {
  activity: Activity;
  stopIntervals: StopInterval[];
  /**
   * Toạ độ trackpoint đang trỏ. Truyền toạ độ chứ không truyền chỉ số: chỉ số
   * thuộc chuỗi trackpoint đã sinh, còn bản đồ giữ tuyến đã snap — hai mảng
   * khác độ dài, tra chéo sẽ chỉ sai chỗ.
   */
  onHover: (point: GeoPoint | null) => void;
}

/** Hoạt động dài không cần vẽ đủ điểm — uPlot xử lý được nhưng tương tác chậm. */
const MAX_PLOT_POINTS = 2000;

interface Series {
  distanceKm: number[];
  /** Phút mỗi km khi chạy, km/h khi đạp. */
  tempo: number[];
  elevation: number[];
  /** Chỉ số điểm gốc tương ứng, để ánh xạ ngược khi hover. */
  sourceIndex: number[];
}

function buildSeries(activity: Activity, mode: ActivityMode): Series {
  const { points } = activity;
  const distanceKm: number[] = [];
  const tempo: number[] = [];
  const elevation: number[] = [];
  const sourceIndex: number[] = [];

  const step = Math.max(1, Math.ceil(points.length / MAX_PLOT_POINTS));
  let cumulative = 0;

  for (let i = 1; i < points.length; i += 1) {
    cumulative += haversine(points[i - 1]!, points[i]!);
    if (i % step !== 0 && i !== points.length - 1) continue;

    const windowStart = Math.max(0, i - step);
    const segment = haversine(points[windowStart]!, points[i]!);
    const seconds =
      (points[i]!.time.getTime() - points[windowStart]!.time.getTime()) / 1000;

    let value: number;
    if (seconds <= 0 || segment <= 0) {
      value = Number.NaN;
    } else if (getProfile(mode).family === 'cycle') {
      value = (segment / 1000) / (seconds / 3600);
    } else {
      // Phút mỗi km. Giới hạn trên để lúc dừng không kéo trục ra vô tận.
      value = Math.min(20, seconds / 60 / (segment / 1000));
    }

    distanceKm.push(cumulative / 1000);
    tempo.push(value);
    elevation.push(points[i]!.elevation);
    sourceIndex.push(i);
  }

  return { distanceKm, tempo, elevation, sourceIndex };
}

export function PreviewCharts({
  activity,
  stopIntervals,
  onHover,
}: PreviewChartsProps): React.JSX.Element {
  const paceRef = useRef<HTMLDivElement>(null);
  const eleRef = useRef<HTMLDivElement>(null);

  const series = useMemo(() => buildSeries(activity, activity.mode), [activity]);

  const gain = useMemo(
    () => calculateGain(activity.points.map((p) => p.elevation), 3),
    [activity],
  );

  const elevationRange = useMemo(() => {
    const values = activity.points.map((p) => p.elevation);
    return { min: Math.min(...values), max: Math.max(...values) };
  }, [activity]);

  useEffect(() => {
    if (!paceRef.current || !eleRef.current) return;

    const width = paceRef.current.clientWidth || 600;
    const isBike = getProfile(activity.mode).family === 'cycle';

    // Dải xám đánh dấu các khoảng dừng.
    const stopBands = stopIntervals
      .map((interval) => {
        const from = series.sourceIndex.findIndex((i) => i >= interval.startIndex);
        const to = series.sourceIndex.findIndex((i) => i >= interval.endIndex);
        if (from < 0 || to < 0) return null;
        return [series.distanceKm[from]!, series.distanceKm[to]!] as const;
      })
      .filter((band): band is readonly [number, number] => band !== null);

    const drawStops = (u: uPlot): void => {
      const { ctx } = u;
      ctx.save();
      ctx.fillStyle = 'rgba(120, 120, 120, 0.18)';
      for (const [from, to] of stopBands) {
        const x0 = u.valToPos(from, 'x', true);
        const x1 = u.valToPos(to, 'x', true);
        ctx.fillRect(x0, u.bbox.top, Math.max(2, x1 - x0), u.bbox.height);
      }
      ctx.restore();
    };

    const paceChart = new uPlot(
      {
        width,
        height: 150,
        title: isBike ? 'Tốc độ (km/h)' : 'Pace (phút/km)',
        cursor: { sync: { key: 'gpx-preview' } },
        scales: {
          // Trục tung đảo ngược cho pace — nhanh ở trên, theo quy ước Strava.
          y: { dir: isBike ? 1 : -1 },
        },
        axes: [{ label: 'Quãng đường (km)' }, {}],
        series: [
          { label: 'km' },
          {
            label: isBike ? 'km/h' : 'phút/km',
            stroke: '#fc5200',
            width: 1.5,
            value: (_u: uPlot, v: number | null) =>
              v === null || Number.isNaN(v)
                ? '--'
                : isBike
                  ? `${v.toFixed(1)} km/h`
                  : `${formatPace(v * 60)} /km`,
          },
        ],
        hooks: {
          draw: [drawStops],
          // Di chuột trên biểu đồ làm nổi bật vị trí tương ứng trên bản đồ.
          setCursor: [
            (u: uPlot) => {
              const idx = u.cursor.idx;
              const source = idx === null || idx === undefined ? undefined : series.sourceIndex[idx];
              const point = source === undefined ? undefined : activity.points[source];
              onHover(point ? { lat: point.lat, lon: point.lon } : null);
            },
          ],
        },
      },
      [series.distanceKm, series.tempo],
      paceRef.current,
    );

    const eleChart = new uPlot(
      {
        width,
        height: 130,
        title: 'Độ cao (m)',
        cursor: { sync: { key: 'gpx-preview' } },
        axes: [{ label: 'Quãng đường (km)' }, {}],
        series: [
          { label: 'km' },
          {
            label: 'm',
            // Xám trung tính như biểu đồ độ cao của Strava, để cam chỉ dành cho pace.
            stroke: '#8a939d',
            fill: 'rgba(138, 147, 157, 0.22)',
            width: 1.5,
          },
        ],
        hooks: { draw: [drawStops] },
      },
      [series.distanceKm, series.elevation],
      eleRef.current,
    );

    const handleResize = (): void => {
      const next = paceRef.current?.clientWidth;
      if (next) {
        paceChart.setSize({ width: next, height: 150 });
        eleChart.setSize({ width: next, height: 130 });
      }
    };
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
      paceChart.destroy();
      eleChart.destroy();
    };
  }, [series, stopIntervals, activity, onHover]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <PresentationChartLineIcon className="text-primary size-5" aria-hidden="true" />
          Biểu đồ
        </CardTitle>
      </CardHeader>
      <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">
            Leo dốc: <strong className="tabular-nums">{gain.toFixed(0)} m</strong>
          </Badge>
          <Badge variant="muted">
            Thấp nhất: <strong className="tabular-nums">{elevationRange.min.toFixed(0)} m</strong>
          </Badge>
          <Badge variant="muted">
            Cao nhất: <strong className="tabular-nums">{elevationRange.max.toFixed(0)} m</strong>
          </Badge>
          {series.sourceIndex.length < activity.points.length && (
            <span className="text-muted-foreground text-xs">
              (biểu đồ lấy mẫu thưa {series.sourceIndex.length}/{activity.points.length} điểm)
            </span>
          )}
        </div>
        <div ref={paceRef} className="min-w-0" />
        <div ref={eleRef} className="min-w-0" />
      </CardContent>
    </Card>
  );
}
