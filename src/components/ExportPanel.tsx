import { useMemo } from 'react';
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ChartBarIcon,
  ChevronDownIcon,
  ExclamationTriangleIcon,
  QuestionMarkCircleIcon,
  XCircleIcon,
} from '@heroicons/react/24/outline';
import type { Activity, ActivityParams } from '../core/types';
import type { GenerationSummary } from '../core/generate';
import { writeGpx, suggestFilename } from '../core/gpx/writer';
import { validateActivity, validateDialect } from '../core/gpx/validate';
import { getDevice } from '../core/gpx/devices';
import { formatDuration, formatTempo } from '../state/format';
import { FieldHint } from './FormField';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Table, TableBody, TableCell, TableHead, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';

interface ExportPanelProps {
  activity: Activity;
  summary: GenerationSummary;
  params: ActivityParams;
  /** Sinh lại với hạt giống mới. */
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
    // Thu hồi ngay sau click làm hỏng lượt tải ở vài trình duyệt (tải bắt đầu
    // bất đồng bộ) — đợi một lúc rồi mới giải phóng.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const rows: { label: string; value: string; entered: string; warn?: boolean }[] = [
    {
      label: 'Quãng đường',
      value: `${(summary.distance / 1000).toFixed(2)} km`,
      entered: `bạn nhập ${(params.targetDistance / 1000).toFixed(2)} km`,
      warn: distanceOff,
    },
    {
      label: 'Thời gian di chuyển',
      value: formatDuration(summary.movingTime),
      entered:
        params.durationBasis === 'moving' ? `bạn nhập ${formatDuration(params.targetDuration)}` : '',
      warn: durationOff,
    },
    {
      label: 'Tổng thời gian',
      value: formatDuration(summary.elapsedTime),
      entered:
        params.durationBasis === 'elapsed' ? `bạn nhập ${formatDuration(params.targetDuration)}` : '',
    },
    {
      label: 'Nhịp độ trung bình',
      value: formatTempo(activity.mode, summary.distance, summary.movingTime),
      entered: '',
    },
    { label: 'Leo dốc', value: `${summary.elevationGain.toFixed(0)} m`, entered: '' },
    {
      label: 'Số điểm',
      value: summary.pointCount.toLocaleString('vi-VN'),
      entered: summary.stopCount > 0 ? `${summary.stopCount} lần dừng` : '',
    },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <ChartBarIcon className="text-primary size-5" aria-hidden="true" />
          Strava sẽ tính ra
        </CardTitle>
        <CardDescription>Đo lại từ đúng file GPX sẽ tải xuống.</CardDescription>
      </CardHeader>

      <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-4">
        <Table>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.label} className={cn(row.warn && 'bg-warning-bg hover:bg-warning-bg')}>
                <TableHead scope="row" className="text-muted-foreground h-auto py-2 pl-0 text-sm font-normal">
                  {row.label}
                </TableHead>
                <TableCell className={cn('font-semibold', row.warn && 'text-warning')}>
                  <span className="inline-flex items-center gap-1">
                    {row.warn && <ExclamationTriangleIcon className="size-4" aria-hidden="true" />}
                    {row.value}
                  </span>
                </TableCell>
                <TableCell className="text-muted-foreground pr-0 text-right text-xs">
                  {row.entered && `(${row.entered})`}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>

        {(distanceOff || durationOff) && (
          <Alert variant="warning" role="status">
            <ExclamationTriangleIcon aria-hidden="true" />
            <AlertDescription>
              <p>
                Kết quả lệch quá ngưỡng chấp nhận
                {distanceOff && ` (quãng đường ${(summary.distanceError * 100).toFixed(2)}%)`}
                {durationOff && ` (thời gian ${(summary.durationError * 100).toFixed(2)}%)`}.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onRegenerate}
                title="Sinh lại với hạt giống ngẫu nhiên mới — cùng hạt giống sẽ ra đúng kết quả cũ"
              >
                <ArrowPathIcon aria-hidden="true" />
                Tính lại
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {summary.warnings.length > 0 && (
          <Alert variant="warning" role="status">
            <ExclamationTriangleIcon aria-hidden="true" />
            <AlertDescription>
              <ul className="list-disc space-y-0.5 pl-4">
                {summary.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}

        {errors.length > 0 && (
          <Alert variant="destructive">
            <XCircleIcon aria-hidden="true" />
            <AlertDescription>
              <ul className="list-disc space-y-0.5 pl-4">
                {errors.slice(0, 5).map((error) => (
                  <li key={error}>{error}</li>
                ))}
                {errors.length > 5 && <li>…và {errors.length - 5} lỗi khác.</li>}
              </ul>
            </AlertDescription>
          </Alert>
        )}

        <Button
          type="button"
          size="lg"
          className="w-full font-semibold"
          onClick={handleDownload}
          disabled={xml === null || errors.length > 0}
        >
          <ArrowDownTrayIcon aria-hidden="true" />
          Tải file GPX
        </Button>

        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="group text-muted-foreground -mx-2 w-[calc(100%+1rem)] justify-between px-2"
            >
              <span className="flex items-center gap-1.5">
                <QuestionMarkCircleIcon aria-hidden="true" />
                Cách tải lên Strava
              </span>
              <ChevronDownIcon
                className="transition-transform group-data-[state=open]:rotate-180"
                aria-hidden="true"
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="grid gap-2 pt-2 text-sm">
            <ol className="list-decimal space-y-1 pl-5">
              <li>
                Mở strava.com, chọn dấu <strong>+</strong> ở góc trên bên phải.
              </li>
              <li>
                Chọn <strong>Tải tệp lên</strong>, rồi chọn file vừa tải về.
              </li>
            </ol>
            <FieldHint>Strava không cho sửa ngày giờ sau khi tải lên, nên kiểm tra kỹ trước.</FieldHint>
          </CollapsibleContent>
        </Collapsible>
      </CardContent>
    </Card>
  );
}
