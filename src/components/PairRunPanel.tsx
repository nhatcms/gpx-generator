import { useRef, useState } from 'react';
import { ArrowDownTrayIcon, ArrowPathIcon, EyeIcon, ExclamationTriangleIcon, MapIcon, UsersIcon } from '@heroicons/react/24/outline';
import type { ActivityParams, RoutePoint } from '../core/types';
import {
  DEFAULT_PAIR_CONFIG,
  generatePairDay,
  validatePairConfig,
  type PairDayResult,
  type PairRunConfig,
} from '../core/pair-run';
import { buildPairZip, localDateStamp } from '../core/pair-zip';
import { getDevice } from '../core/gpx/devices';
import { formatTempo } from '../state/format';
import { enabledDays, MAX_PAIR_DAYS, resizeDays, type PairDayRow } from '../state/pair-days';
import { toTimeInput } from '../state/format';
import { FieldHint, FormField } from './FormField';
import { DatePicker, TimePicker } from './DateTimeFields';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

interface PairRunPanelProps {
  /** Tuyến đang vẽ trên bản đồ (đã lặp đủ vòng). */
  route: RoutePoint[] | null;
  params: ActivityParams;
}

type Unit = 'sec' | 'min';

const num = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text));

function RangeInputs({
  label,
  min,
  max,
  onChange,
  step = 1,
  hint,
}: {
  label: string;
  min: number;
  max: number;
  onChange: (min: number, max: number) => void;
  step?: number;
  hint?: string;
}): React.JSX.Element {
  return (
    <FormField label={label} hint={hint}>
      {(id) => (
        <div className="flex items-center gap-2">
          <Input id={id} type="number" inputMode="decimal" step={step} value={Number.isNaN(min) ? '' : min}
            aria-label={`${label} — tối thiểu`} onChange={(e) => onChange(num(e.target.value), max)} />
          <span className="text-muted-foreground">–</span>
          <Input type="number" inputMode="decimal" step={step} value={Number.isNaN(max) ? '' : max}
            aria-label={`${label} — tối đa`} onChange={(e) => onChange(min, num(e.target.value))} />
        </div>
      )}
    </FormField>
  );
}

/** Ô số cho phép xoá trắng để gõ số mới; chỉ báo lên ngoài khi là số hợp lệ. */
function DraftNumberInput({
  value,
  onValid,
  ...rest
}: {
  value: number;
  onValid: (value: number) => void;
} & Omit<React.ComponentProps<typeof Input>, 'value' | 'onChange'>): React.JSX.Element {
  const [text, setText] = useState<string | null>(null);
  return (
    <Input
      {...rest}
      type="number"
      value={text ?? value}
      onChange={(e) => {
        setText(e.target.value);
        const v = num(e.target.value);
        if (Number.isFinite(v)) onValid(v);
      }}
      onBlur={() => setText(null)}
    />
  );
}

/** Hình dạng tuyến vẽ nhanh bằng SVG (không cần tải bản đồ). */
function RouteShape({ route }: { route: RoutePoint[] }): React.JSX.Element {
  const W = 280;
  const H = 140;
  const pad = 8;
  const lat0 = route.reduce((m, p) => m + p.lat, 0) / route.length;
  const kx = Math.cos((lat0 * Math.PI) / 180);
  const xs = route.map((p) => p.lon * kx);
  const ys = route.map((p) => -p.lat);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const span = Math.max(Math.max(...xs) - minX, Math.max(...ys) - minY) || 1e-9;
  const scale = (Math.min(W, H) - pad * 2) / span;
  const offX = (W - (Math.max(...xs) - minX) * scale) / 2;
  const offY = (H - (Math.max(...ys) - minY) * scale) / 2;
  const pt = (i: number): string => `${(offX + (xs[i]! - minX) * scale).toFixed(1)},${(offY + (ys[i]! - minY) * scale).toFixed(1)}`;
  const step = Math.max(1, Math.floor(route.length / 400));
  const idx: number[] = [];
  for (let i = 0; i < route.length; i += step) idx.push(i);
  idx.push(route.length - 1);
  const [sx, sy] = pt(0).split(',');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="bg-muted/40 w-full rounded-md border" role="img" aria-label="Hình dạng tuyến">
      <polyline points={idx.map(pt).join(' ')} fill="none" stroke="var(--color-primary, #f60)" strokeWidth="2.5"
        strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={sx} cy={sy} r="4" fill="#16a34a" />
    </svg>
  );
}

function averageHeartRate(points: readonly { heartRate?: number }[]): number | null {
  const values = points.flatMap((p) => (p.heartRate === undefined ? [] : [p.heartRate]));
  return values.length > 0 ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
}

/** Chế độ "Chạy đôi": tạo cặp file GPX (A, B) cho một hoặc nhiều ngày, gói thành ZIP. */
export function PairRunPanel({ route, params }: PairRunPanelProps): React.JSX.Element {
  const [enabled, setEnabled] = useState(false);
  const [config, setConfig] = useState<PairRunConfig>({ ...DEFAULT_PAIR_CONFIG, seed: params.seed });
  const [offsetUnit, setOffsetUnit] = useState<Unit>('sec');
  const [days, setDays] = useState<PairDayRow[]>(() => [
    { id: 1, enabled: true, startTime: params.startTime, distanceKm: params.targetDistance / 1000, route: null },
  ]);
  const [viewing, setViewing] = useState<number | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<{ day: PairDayRow; result: PairDayResult }[]>([]);
  const [zipUrl, setZipUrl] = useState<{ url: string; name: string } | null>(null);
  const runId = useRef(0);

  const unitFactor = offsetUnit === 'min' ? 60 : 1;
  const configErrors = validatePairConfig(config);
  const active = enabledDays(days);
  const hasRoute = (d: PairDayRow): boolean => (d.route ?? route) !== null;
  const canRun = enabled && configErrors.length === 0 && active.length > 0 && active.every(({ day }) => hasRoute(day) && day.distanceKm > 0);

  const patchConfig = (patch: Partial<PairRunConfig>): void => setConfig((c) => ({ ...c, ...patch }));
  const patchDay = (id: number, patch: Partial<PairDayRow>): void =>
    setDays((all) => all.map((d) => (d.id === id ? { ...d, ...patch } : d)));

  const handleRun = async (): Promise<void> => {
    const id = (runId.current += 1);
    setError(null);
    setResults([]);
    if (zipUrl) URL.revokeObjectURL(zipUrl.url);
    setZipUrl(null);
    const device = getDevice(params.deviceKey);
    // Hạt giống mới mỗi lần bấm tạo: cùng tuyến, cùng ngày vẫn ra cặp file khác.
    // Ô hạt giống hiện đúng giá trị đã dùng để tái lập khi cần.
    const runConfig = { ...config, seed: Math.floor(Math.random() * 2_000_000_000) };
    setConfig(runConfig);
    const pacePerMeter = params.targetDuration / params.targetDistance;
    const done: { day: PairDayRow; result: PairDayResult }[] = [];
    try {
      for (const [n, { day, index }] of active.entries()) {
        setRunning(`Đang tạo ngày ${n + 1}/${active.length}…`);
        // Nhường một frame để giao diện kịp vẽ tiến độ trước khi tính nặng.
        await new Promise((r) => setTimeout(r, 0));
        if (id !== runId.current) return;
        const dayRoute = day.route ?? route;
        if (!dayRoute) throw new Error('Chưa có tuyến cho một ngày đã bật.');
        const distance = day.distanceKm * 1000;
        const result = generatePairDay(
          dayRoute,
          runConfig,
          { startTime: day.startTime, targetDistance: distance, targetDuration: Math.round(distance * pacePerMeter) },
          index,
          params,
          device,
        );
        done.push({ day, result });
      }
      const { zip } = buildPairZip(done.map((d) => ({ a: d.result.a.activity, b: d.result.b.activity })), device);
      const name = `chay-doi_${localDateStamp(done[0]!.day.startTime)}.zip`;
      const url = URL.createObjectURL(new Blob([zip as BlobPart], { type: 'application/zip' }));
      setResults(done);
      setZipUrl({ url, name });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không tạo được cặp file.');
    } finally {
      if (id === runId.current) setRunning(null);
    }
  };

  const handleDownload = (): void => {
    if (!zipUrl) return;
    const a = document.createElement('a');
    a.href = zipUrl.url;
    a.download = zipUrl.name;
    a.click();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <UsersIcon className="text-primary size-5" aria-hidden="true" />
            Chạy đôi
          </span>
          <Switch checked={enabled} onCheckedChange={setEnabled} aria-label="Bật chế độ chạy đôi" />
        </CardTitle>
      </CardHeader>

      {enabled && (
        <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-4">
          <FieldHint>
            Tạo 2 file GPX (A và B) từ cùng tuyến cho mỗi ngày, rồi gói thành một file ZIP. Quãng
            đường, nhịp độ và loại hoạt động lấy từ form phía trên.
          </FieldHint>

          <div className="grid gap-2">
            <RangeInputs
              label={`B xuất phát sau A (${offsetUnit === 'min' ? 'phút' : 'giây'})`}
              min={config.startOffset.min / unitFactor}
              max={config.startOffset.max / unitFactor}
              step={offsetUnit === 'min' ? 0.5 : 1}
              onChange={(min, max) => patchConfig({ startOffset: { min: min * unitFactor, max: max * unitFactor } })}
              hint="Chọn ngẫu nhiên trong khoảng này (ví dụ 5 giây – 3 phút)."
            />
            <Select value={offsetUnit} onValueChange={(v) => setOffsetUnit(v as Unit)}>
              <SelectTrigger aria-label="Đơn vị lệch giờ"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="sec">Giây</SelectItem>
                <SelectItem value="min">Phút</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <RangeInputs
            label="Lệch ngang của B (m)"
            min={config.lateral.min}
            max={config.lateral.max}
            step={0.5}
            onChange={(min, max) => patchConfig({ lateral: { min, max } })}
            hint="Biên độ lệch so với A, đổi mượt theo quãng đường, vẫn bám đường."
          />

          <FormField label="Chênh pace tối đa (%)" hint="Mỗi người có pace riêng nhưng không chênh nhau quá mức này.">
            {(id) => (
              <Input id={id} type="number" inputMode="decimal" step={0.5}
                value={Number.isNaN(config.maxPaceGap) ? '' : +(config.maxPaceGap * 100).toFixed(2)}
                onChange={(e) => patchConfig({ maxPaceGap: num(e.target.value) / 100 })} />
            )}
          </FormField>

          <RangeInputs label="Nhịp tim A (bpm)" min={config.heartRateA.min} max={config.heartRateA.max}
            onChange={(min, max) => patchConfig({ heartRateA: { min, max } })} />
          <RangeInputs label="Nhịp tim B (bpm)" min={config.heartRateB.min} max={config.heartRateB.max}
            onChange={(min, max) => patchConfig({ heartRateB: { min, max } })} />

          <FormField label="Hạt giống chạy đôi" hint="Cùng hạt giống và cấu hình cho ra đúng cặp file cũ.">
            {(id) => (
              <Input id={id} type="number" value={config.seed}
                onChange={(e) => { const v = Math.trunc(num(e.target.value)); if (Number.isFinite(v)) patchConfig({ seed: v }); }} />
            )}
          </FormField>

          <FormField label="Số ngày">
            {(id) => (
              <DraftNumberInput id={id} min={1} max={MAX_PAIR_DAYS} value={days.length}
                onValid={(v) => setDays((d) => resizeDays(d, v))} />
            )}
          </FormField>

          <ul className="grid gap-3">
            {days.map((day, i) => (
              <li key={day.id} className="grid gap-2 rounded-md border p-3">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <Checkbox checked={day.enabled} onCheckedChange={(c) => patchDay(day.id, { enabled: c === true })} />
                  Ngày {i + 1}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <DatePicker value={day.startTime} onChange={(d) => {
                    const next = new Date(day.startTime);
                    next.setFullYear(d.getFullYear(), d.getMonth(), d.getDate());
                    patchDay(day.id, { startTime: next });
                  }} />
                  <TimePicker value={toTimeInput(day.startTime)} onChange={(t) => {
                    const [h = 0, m = 0] = t.split(':').map(Number);
                    const next = new Date(day.startTime);
                    next.setHours(h, m, 0, 0);
                    patchDay(day.id, { startTime: next });
                  }} />
                </div>
                <div className="grid grid-cols-2 items-center gap-2">
                  <DraftNumberInput inputMode="decimal" step={0.1} min={0.1} value={day.distanceKm}
                    aria-label={`Quãng đường ngày ${i + 1} (km)`}
                    onValid={(v) => patchDay(day.id, { distanceKm: v })} />
                  <Button type="button" variant={day.route ? 'secondary' : 'outline'} size="sm" disabled={!route}
                    onClick={() => patchDay(day.id, { route: day.route ? null : route })}
                    title="Gán tuyến đang vẽ cho ngày này; bấm lại để dùng tuyến hiện tại">
                    <MapIcon aria-hidden="true" />
                    {day.route ? `Tuyến đã gán ${((day.route.at(-1)?.distance ?? 0) / 1000).toFixed(1)} km` : 'Gán tuyến hiện tại'}
                  </Button>
                </div>
                {(day.route ?? route) && (
                  <div className="grid gap-2">
                    <Button type="button" variant="ghost" size="sm" className="justify-start"
                      onClick={() => setViewing((v) => (v === day.id ? null : day.id))}>
                      <EyeIcon aria-hidden="true" />
                      {viewing === day.id ? 'Ẩn tuyến' : 'Xem tuyến'}
                      {' '}({(((day.route ?? route)!.at(-1)?.distance ?? 0) / 1000).toFixed(2)} km
                      {day.route ? ', đã gán' : ', tuyến hiện tại'})
                    </Button>
                    {viewing === day.id && <RouteShape route={(day.route ?? route)!} />}
                  </div>
                )}
                {!hasRoute(day) && day.enabled && <FieldHint>Vẽ tuyến trên bản đồ trước.</FieldHint>}
              </li>
            ))}
          </ul>

          {configErrors.map((e) => (
            <Alert key={e} variant="warning" role="status">
              <ExclamationTriangleIcon aria-hidden="true" />
              <AlertDescription>{e}</AlertDescription>
            </Alert>
          ))}
          {error && (
            <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>
          )}

          <Button type="button" size="lg" className="w-full font-semibold" disabled={!canRun || running !== null}
            onClick={() => void handleRun()}>
            {running ? <ArrowPathIcon className="animate-spin" aria-hidden="true" /> : <UsersIcon aria-hidden="true" />}
            {running ?? `Tạo ${active.length * 2} file GPX`}
          </Button>

          {results.length > 0 && zipUrl && (
            <div className="grid gap-3">
              <ul className="grid gap-2 text-sm">
                {results.map(({ day, result }) => (
                  <li key={day.id} className="rounded-md bg-muted/50 p-2">
                    <div className="font-medium">{localDateStamp(day.startTime)} · {day.distanceKm} km</div>
                    {(['a', 'b'] as const).map((who) => (
                      <div key={who} className="text-muted-foreground tabular-nums">
                        {who.toUpperCase()}: {formatTempo(params.mode, result[who].summary.distance, result[who].summary.movingTime)}
                        {averageHeartRate(result[who].activity.points) !== null && ` · ${averageHeartRate(result[who].activity.points)} bpm`}
                        {who === 'b' && ` · xuất phát sau ${result.plan.startOffsetSec}s · lệch ngang ≤ ${result.plan.lateralAmplitude.toFixed(1)} m`}
                      </div>
                    ))}
                  </li>
                ))}
              </ul>
              <Button type="button" size="lg" className="w-full font-semibold" onClick={handleDownload}>
                <ArrowDownTrayIcon aria-hidden="true" />
                Tải ZIP ({results.length * 2} file)
              </Button>
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}
