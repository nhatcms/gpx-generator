import { useMemo, useRef, useState } from 'react';
import {
  AdjustmentsHorizontalIcon,
  ArrowPathIcon,
  BoltIcon,
  ChevronDownIcon,
  Cog6ToothIcon,
  ExclamationTriangleIcon,
  HeartIcon,
  SparklesIcon,
} from '@heroicons/react/24/outline';
import { ClockIcon, MapIcon } from '@heroicons/react/20/solid';
import type {
  ActivityParams,
  ActivityMode,
  BiometricParams,
  DurationBasis,
  RoutePoint,
} from '../core/types';
import { DEVICES } from '../core/gpx/devices';
import { ACTIVITY_MODES, ACTIVITY_PROFILES, estimateTypicalDuration } from '../core/activities';
import { NOISE_PRESETS } from '../core/models/gps-noise';
import { AUTO_NOISE_PRESET } from '../core/models/road-environment';
import {
  formatDuration,
  parseDuration,
  formatTempo,
  formatPace,
  paceFromDistance,
  parsePace,
  parseSpeedKmh,
  isPaceReasonable,
  combineDateTime,
  toDateInput,
  toTimeInput,
} from '../state/format';
import { suggestName } from '../state/store';
import { WorkoutFields } from './WorkoutFields';
import { InfoTip } from './InfoTip';
import { FieldHint, FormField } from './FormField';
import { DatePicker, TimePicker } from './DateTimeFields';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

interface ActivityFormProps {
  params: ActivityParams;
  /** Quãng đường của tuyến đã vẽ, mét. Hiển thị làm gợi ý. */
  routeDistance: number;
  /** Tuyến đã vẽ (có độ cao) — để ước lượng thời gian theo địa hình thật. */
  route: readonly RoutePoint[] | null;
  canGenerate: boolean;
  busy: boolean;
  /** Bản đồ đã sẵn sàng cho tự vẽ tuyến trong vùng đang xem. */
  canAutoRoute: boolean;
  /** Công viên đang chọn còn trong vùng đang xem: nút tự vẽ sẽ vẽ vòng quanh nó. */
  parkName: string | null;
  onChange: (patch: Partial<ActivityParams>) => void;
  /**
   * Người dùng gõ quãng đường (mét). Tách khỏi `onChange` để tầng gọi vẽ lại
   * tuyến cho khớp — nút "Dùng quãng đường tuyến đã vẽ" thì không.
   */
  onDistanceInput: (meters: number) => void;
  onGenerate: () => void;
  onAutoRoute: () => void;
}

/** Khoảng sinh lý chấp nhận — trùng với bộ kiểm khi khôi phục phiên. */
type ScalarBioKey = Exclude<keyof BiometricParams, 'heartRateRange'>;
const BIO_RANGE: Record<ScalarBioKey, [number, number]> = {
  averageHeartRate: [30, 240],
  maxHeartRate: [30, 240],
  averageCadence: [10, 250],
};

/**
 * Ô số giữ chữ đang gõ riêng: tham số chỉ nhận số trong khoảng, nên ô điều
 * khiển thẳng bằng tham số sẽ nuốt chữ số đầu ("1" của "150") và không gõ nổi.
 */
function BioInput({
  id,
  value,
  onCommit,
  ...rest
}: {
  id: string;
  value: number | undefined;
  onCommit: (text: string) => void;
} & Omit<React.ComponentProps<typeof Input>, 'value' | 'onChange'>): React.JSX.Element {
  const [text, setText] = useState<string | null>(null);
  return (
    <Input
      id={id}
      type="number"
      value={text ?? value ?? ''}
      onChange={(e) => {
        setText(e.target.value);
        onCommit(e.target.value);
      }}
      onBlur={() => setText(null)}
      {...rest}
    />
  );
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
  route,
  canGenerate,
  busy,
  canAutoRoute,
  parkName,
  onChange,
  onDistanceInput,
  onGenerate,
  onAutoRoute,
}: ActivityFormProps): React.JSX.Element {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // Chữ đang gõ dở; null khi không sửa thì hiển thị giá trị từ params, nên
  // đổi từ ngoài (nút "Dùng quãng đường tuyến đã vẽ") vẫn hiện đúng.
  const [durationText, setDurationText] = useState<string | null>(null);
  const [distanceText, setDistanceText] = useState<string | null>(null);
  const [paceText, setPaceText] = useState<string | null>(null);
  // Nhịp độ (giây/km) người dùng vừa chủ động nhập; còn giá trị thì đổi quãng
  // đường giữ nguyên nhịp độ này và tính lại thời gian. Gõ thời gian trực
  // tiếp thì bỏ neo — khi đó đổi quãng đường giữ nguyên thời gian.
  const paceAnchorRef = useRef<number | null>(null);

  // Sinh trắc suy từ params (phiên khôi phục có số thì ô tự bật). Hai cờ cục
  // bộ chỉ giữ ô mở khi người dùng vừa bật mà chưa gõ số nào — chưa có số
  // thì không ghi gì vào params, không bịa giá trị mặc định.
  const [heartRateToggle, setHeartRateToggle] = useState(false);
  const [cadenceToggle, setCadenceToggle] = useState(false);
  const bio = params.biometrics;
  const heartRateOn =
    heartRateToggle || bio?.averageHeartRate !== undefined || bio?.maxHeartRate !== undefined;
  const cadenceOn = cadenceToggle || bio?.averageCadence !== undefined;

  const pace = paceFromDistance(params.targetDistance, params.targetDuration);
  const paceOk = isPaceReasonable(params.mode, pace);
  // Thời gian của một người tập bình thường trên quãng đường đang nhập, theo
  // môn và (nếu đã vẽ tuyến) theo độ dốc thật của tuyến.
  const typicalDuration = useMemo(
    () => estimateTypicalDuration(params.mode, params.targetDistance, route),
    [params.mode, params.targetDistance, route],
  );
  const isCycle = ACTIVITY_PROFILES[params.mode].family === 'cycle';

  const handleMode = (mode: ActivityMode): void => {
    // Chạy xen đi bộ không có nghĩa với xe đạp — bỏ khi chuyển sang môn xe.
    const dropWorkout =
      params.workout?.kind === 'run_walk' && ACTIVITY_PROFILES[mode].family !== 'foot';
    onChange({
      mode,
      name: suggestName(params.startTime, mode),
      ...(dropWorkout ? { workout: undefined } : {}),
    });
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
    if (seconds !== null && seconds > 0) {
      paceAnchorRef.current = null;
      onChange({ targetDuration: seconds });
    }
  };

  /**
   * Nhập nhịp độ (phút/km; xe đạp nhập km/h): thời gian tính lại từ nhịp độ
   * và quãng đường. Đổi quãng đường sau đó thì thời gian giữ nguyên như cũ.
   */
  const handlePace = (value: string): void => {
    setPaceText(value);
    const km = params.targetDistance / 1000;
    if (km <= 0) return;
    if (isCycle) {
      const kmh = parseSpeedKmh(value);
      if (kmh !== null) {
        setDurationText(null);
        paceAnchorRef.current = 3600 / kmh;
        onChange({ targetDuration: Math.round((km / kmh) * 3600) });
      }
    } else {
      const secondsPerKm = parsePace(value);
      if (secondsPerKm !== null) {
        setDurationText(null);
        paceAnchorRef.current = secondsPerKm;
        onChange({ targetDuration: Math.round(secondsPerKm * km) });
      }
    }
  };
  const paceValue = isCycle
    ? ((params.targetDistance / 1000) / (params.targetDuration / 3600)).toFixed(1).replace('.', ',')
    : formatPace(paceFromDistance(params.targetDistance, params.targetDuration));

  const handleDistance = (value: string): void => {
    setDistanceText(value);
    const km = Number(value);
    if (value.trim() !== '' && Number.isFinite(km) && km > 0) {
      onDistanceInput(km * 1000);
      // Đã nhập nhịp độ thì giữ nhịp độ, thời gian đi theo quãng đường mới.
      const anchor = paceAnchorRef.current;
      if (anchor !== null) onChange({ targetDuration: Math.round(anchor * km) });
    }
  };

  /** Đặt (số) hoặc gỡ (null) từng trường sinh trắc; hết trường thì tắt hẳn. */
  const patchBiometrics = (patch: Partial<Record<ScalarBioKey, number | null>>): void => {
    const next: BiometricParams = { ...params.biometrics };
    for (const key of Object.keys(patch) as ScalarBioKey[]) {
      const value = patch[key];
      if (value === null || value === undefined) delete next[key];
      else next[key] = value;
    }
    onChange({ biometrics: Object.keys(next).length > 0 ? next : undefined });
  };

  /**
   * Ô trống gỡ trường; số ngoài khoảng sinh lý thì không ghi vào tham số (giữ
   * giá trị hợp lệ gần nhất) — ô vẫn hiện chữ đang gõ nhờ `BioInput`.
   */
  const handleBiometric = (key: ScalarBioKey, text: string): void => {
    // Giữ ô mở khi xoá trắng để gõ số mới — không thì ô biến mất giữa chừng.
    if (key === 'averageCadence') setCadenceToggle(true);
    else setHeartRateToggle(true);
    if (text.trim() === '') {
      patchBiometrics({ [key]: null });
      return;
    }
    const value = Number(text);
    const [min, max] = BIO_RANGE[key];
    if (Number.isFinite(value) && value >= min && value <= max) patchBiometrics({ [key]: value });
  };

  const simplifyTolerance =
    params.simplifyTolerance ?? DEVICES[params.deviceKey]!.simplifyTolerance;

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <AdjustmentsHorizontalIcon className="text-primary size-5" aria-hidden="true" />
          Thông số buổi tập
        </CardTitle>
      </CardHeader>

      <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-4">
        <FormField label="Loại hoạt động">
          {(id) => (
            <Select value={params.mode} onValueChange={(v) => handleMode(v as ActivityMode)}>
              <SelectTrigger id={id}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ACTIVITY_MODES.map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {ACTIVITY_PROFILES[mode].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </FormField>

        <FormField label="Tên hoạt động">
          {(id) => (
            <Input id={id} type="text" value={params.name} onChange={(e) => onChange({ name: e.target.value })} />
          )}
        </FormField>

        <div className="grid grid-cols-2 gap-3">
          <FormField label="Ngày">
            {(id) => (
              <DatePicker id={id} value={params.startTime} onChange={(d) => handleDate(toDateInput(d))} />
            )}
          </FormField>
          <FormField label="Giờ bắt đầu">
            {(id) => (
              <TimePicker id={id} value={toTimeInput(params.startTime)} onChange={handleTime} />
            )}
          </FormField>
        </div>

        <FormField label="Bạn đã chạy bao xa? (km)">
          {(id) => (
            <>
              <Input
                id={id}
                type="number"
                min="0.1"
                step="0.01"
                value={distanceText ?? (params.targetDistance / 1000).toFixed(2)}
                onChange={(e) => handleDistance(e.target.value)}
                onBlur={() => setDistanceText(null)}
              />
              {routeDistance > 0 && (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto justify-start p-0 text-left text-xs whitespace-normal"
                  onClick={() => onChange({ targetDistance: routeDistance })}
                >
                  <MapIcon className="size-3.5" aria-hidden="true" />
                  Dùng quãng đường tuyến đã vẽ: {(routeDistance / 1000).toFixed(2)} km
                </Button>
              )}
            </>
          )}
        </FormField>

        <FormField
          label={
            <>
              Hết bao lâu?
              <InfoTip>
                Thời gian trung bình: ước lượng thời gian di chuyển của một người tập phong trào
                bình thường (không phải vận động viên) cho môn và quãng đường này
                {route && route.length >= 2 ? ', tính theo độ dốc của tuyến đã vẽ' : ''}. Không
                tính thời gian dừng.
              </InfoTip>
            </>
          }
          aside={
            typicalDuration > 0 && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="hover:bg-primary hover:text-primary-foreground h-6 gap-1 rounded-full px-2.5 text-xs shadow-none has-[>svg]:px-2"
                    onClick={() => {
                      setDurationText(null);
                      paceAnchorRef.current = null;
                      onChange({ targetDuration: typicalDuration });
                    }}
                  >
                    <ClockIcon className="size-3.5" aria-hidden="true" />
                    Dùng TB {formatDuration(typicalDuration)}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Bấm để điền thời gian trung bình vào ô bên dưới</TooltipContent>
              </Tooltip>
            )
          }
        >
          {(id) => (
            <Input
              id={id}
              type="text"
              value={durationText ?? formatDuration(params.targetDuration)}
              onChange={(e) => handleDuration(e.target.value)}
              onBlur={() => setDurationText(null)}
              placeholder="00:50:00"
            />
          )}
        </FormField>

        <FormField
          label={
            <>
              {isCycle ? 'Hoặc nhập tốc độ TB (km/h)' : 'Hoặc nhập nhịp độ (phút:giây /km)'}
              <InfoTip>
                Nhập {isCycle ? 'tốc độ' : 'nhịp độ'} và quãng đường, thời gian ở trên tự tính:{' '}
                {(params.targetDistance / 1000).toFixed(2)} km ×{' '}
                {isCycle ? `${paceValue} km/h` : `${paceValue} /km`} ={' '}
                {formatDuration(params.targetDuration)}.
              </InfoTip>
            </>
          }
        >
          {(id) => (
            <Input
              id={id}
              type="text"
              inputMode="decimal"
              value={paceText ?? paceValue}
              onChange={(e) => handlePace(e.target.value)}
              onBlur={() => setPaceText(null)}
              placeholder={isCycle ? '18,5' : '8:30'}
            />
          )}
        </FormField>

        <FormField
          label="Con số trên là"
          hint="Strava hiển thị cả hai. Nếu bạn nhớ con số trên đồng hồ khi đang chạy, đó thường là thời gian di chuyển."
        >
          {(id) => (
            <Select
              value={params.durationBasis}
              onValueChange={(v) => onChange({ durationBasis: v as DurationBasis })}
            >
              <SelectTrigger id={id}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="moving">Thời gian di chuyển (không tính lúc dừng)</SelectItem>
                <SelectItem value="elapsed">Tổng thời gian (tính cả lúc dừng)</SelectItem>
              </SelectContent>
            </Select>
          )}
        </FormField>

        <div
          className={cn(
            'flex items-start gap-3 rounded-lg p-3',
            paceOk ? 'bg-secondary' : 'bg-warning-bg text-warning',
          )}
        >
          {paceOk ? (
            <BoltIcon className="text-primary mt-0.5 size-5 shrink-0" aria-hidden="true" />
          ) : (
            <ExclamationTriangleIcon className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
          )}
          <div className="grid gap-1">
            <div>
              <span className={paceOk ? 'text-muted-foreground' : undefined}>Nhịp độ trung bình: </span>
              <strong className="tabular-nums">
                {formatTempo(params.mode, params.targetDistance, params.targetDuration)}
              </strong>
            </div>
            {!paceOk && (
              <p className="text-xs leading-relaxed">
                Nhịp độ này nằm ngoài khoảng thường gặp. Kiểm tra lại quãng đường và thời gian —
                hoặc bỏ qua nếu đây là buổi chạy trail hay đi bộ.
              </p>
            )}
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          className="border-primary/30 text-primary hover:bg-accent hover:text-primary w-full"
          disabled={!canAutoRoute || busy}
          onClick={onAutoRoute}
          title={
            parkName
              ? `Tự tìm vòng chạy quanh ${parkName}, xuất phát ở cổng, lặp đủ số vòng cho quãng đường trên`
              : 'Tự tìm một vòng chạy dài bằng quãng đường trên, nằm trong vùng bản đồ đang xem'
          }
        >
          <SparklesIcon aria-hidden="true" />
          <span className="truncate">
            {parkName
              ? `Tự vẽ vòng quanh ${parkName} — ${(params.targetDistance / 1000).toFixed(1)} km`
              : `Tự vẽ tuyến ${(params.targetDistance / 1000).toFixed(1)} km trong vùng đang xem`}
          </span>
        </Button>

        <Separator />

        <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
          <CollapsibleTrigger asChild>
            <Button type="button" variant="ghost" className="group -mx-2 w-[calc(100%+1rem)] justify-between px-2">
              <span className="flex items-center gap-2">
                <Cog6ToothIcon className="text-muted-foreground size-4" aria-hidden="true" />
                Tuỳ chọn nâng cao
              </span>
              <ChevronDownIcon
                className="text-muted-foreground size-4 transition-transform group-data-[state=open]:rotate-180"
                aria-hidden="true"
              />
            </Button>
          </CollapsibleTrigger>

          <CollapsibleContent className="grid gap-4 pt-3">
            <FormField
              label="Môi trường GPS"
              hint="Ảnh hưởng nhiều nhất tới vẻ chân thực của file. Chế độ tự động đọc loại đường của từng đoạn: đại lộ thoáng gần như không nhiễu, hẻm hẹp giữa nhà cao nhiễu mạnh và có cú nảy. Các preset còn lại áp một môi trường cho cả tuyến."
            >
              {(id) => (
                <Select value={params.noisePreset} onValueChange={(v) => onChange({ noisePreset: v })}>
                  <SelectTrigger id={id}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[AUTO_NOISE_PRESET, ...Object.keys(NOISE_PRESETS)].map((key) => (
                      <SelectItem key={key} value={key}>
                        {NOISE_LABELS[key] ?? key}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>

            <FormField
              label="Thiết bị"
              hint="Quyết định chuỗi creator, phương ngữ extension, và ngưỡng thinning mặc định — ba thứ đi liền nhau trong hồ sơ thiết bị."
            >
              {(id) => (
                <Select value={params.deviceKey} onValueChange={(v) => onChange({ deviceKey: v })}>
                  <SelectTrigger id={id}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.keys(DEVICES).map((key) => (
                      <SelectItem key={key} value={key}>
                        {DEVICE_LABELS[key] ?? key}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>

            <FormField
              label="Hệ số mệt mỏi"
              aside={
                <span className="text-muted-foreground text-xs tabular-nums">
                  {(params.fatigueFactor * 100).toFixed(0)}%
                  {params.fatigueFactor < 0 ? ' (negative split)' : ''}
                </span>
              }
            >
              {(id) => (
                <Slider
                  id={id}
                  min={-5}
                  max={8}
                  step={0.5}
                  value={[params.fatigueFactor * 100]}
                  onValueChange={([v]) => {
                    if (v !== undefined) onChange({ fatigueFactor: v / 100 });
                  }}
                  aria-label="Hệ số mệt mỏi"
                />
              )}
            </FormField>

            <FormField
              label="Ngưỡng thinning RDP"
              aside={
                <span className="text-muted-foreground text-xs tabular-nums">
                  {simplifyTolerance.toFixed(1)} m
                </span>
              }
              hint="Đặt 0 thì ghi đủ mọi điểm mỗi giây."
            >
              {(id) => (
                <Slider
                  id={id}
                  min={0}
                  max={3}
                  step={0.1}
                  value={[simplifyTolerance]}
                  onValueChange={([v]) => {
                    if (v !== undefined) onChange({ simplifyTolerance: v });
                  }}
                  aria-label="Ngưỡng thinning RDP"
                />
              )}
            </FormField>

            <WorkoutFields params={params} onChange={onChange} />

            <div className="flex items-center gap-2">
              <Checkbox
                id="simulate-stops"
                checked={params.simulateStops}
                onCheckedChange={(checked) => onChange({ simulateStops: checked === true })}
              />
              <Label htmlFor="simulate-stops" className="font-normal">
                Mô phỏng dừng đèn đỏ và nghỉ giữa chừng
              </Label>
            </div>

            <fieldset className="grid min-w-0 gap-3 rounded-lg border bg-muted/40 p-3">
              <legend className="flex items-center gap-1.5 px-1 text-sm font-medium">
                <HeartIcon className="text-primary size-4" aria-hidden="true" />
                Sinh trắc (mặc định tắt)
              </legend>
              <FieldHint>
                Đây là dữ liệu bạn không có cách nào biết giá trị thật. Một file GPX không có nhịp
                tim hoàn toàn bình thường — nhiều người chạy không đeo dây đo.
              </FieldHint>

              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="bio-heart-rate" className="font-normal">
                  Ghi nhịp tim
                </Label>
                <Switch
                  id="bio-heart-rate"
                  checked={heartRateOn}
                  onCheckedChange={(checked) => {
                    setHeartRateToggle(checked);
                    if (!checked) patchBiometrics({ averageHeartRate: null, maxHeartRate: null });
                  }}
                />
              </div>

              {heartRateOn && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <FormField label="Nhịp tim TB">
                      {(id) => (
                        <BioInput
                          id={id}
                          min="40"
                          max="220"
                          placeholder="vd. 150"
                          value={bio?.averageHeartRate}
                          onCommit={(text) => handleBiometric('averageHeartRate', text)}
                        />
                      )}
                    </FormField>
                    <FormField label="Nhịp tim tối đa">
                      {(id) => (
                        <BioInput
                          id={id}
                          min="40"
                          max="230"
                          placeholder="tuỳ chọn"
                          value={bio?.maxHeartRate}
                          onCommit={(text) => handleBiometric('maxHeartRate', text)}
                        />
                      )}
                    </FormField>
                  </div>
                  {bio?.averageHeartRate === undefined && (
                    <FieldHint>Nhập nhịp tim trung bình thì file mới có nhịp tim.</FieldHint>
                  )}
                </>
              )}

              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="bio-cadence" className="font-normal">
                  Ghi cadence
                </Label>
                <Switch
                  id="bio-cadence"
                  checked={cadenceOn}
                  onCheckedChange={(checked) => {
                    setCadenceToggle(checked);
                    if (!checked) patchBiometrics({ averageCadence: null });
                  }}
                />
              </div>

              {cadenceOn && (
                <>
                  <FormField label={`Cadence TB (${isCycle ? 'vòng/phút' : 'bước/phút, một chân'})`}>
                    {(id) => (
                      <BioInput
                        id={id}
                        min="30"
                        max="130"
                        placeholder="vd. 86"
                        value={bio?.averageCadence}
                        onCommit={(text) => handleBiometric('averageCadence', text)}
                      />
                    )}
                  </FormField>
                  {bio?.averageCadence === undefined && (
                    <FieldHint>Nhập cadence trung bình thì file mới có cadence.</FieldHint>
                  )}
                </>
              )}
            </fieldset>

            <FormField label="Hạt giống ngẫu nhiên" hint="Cùng hạt giống cho ra đúng file cũ.">
              {(id) => (
                <div className="flex gap-2">
                  <Input
                    id={id}
                    type="number"
                    value={params.seed}
                    onChange={(e) => onChange({ seed: Number(e.target.value) })}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => onChange({ seed: Math.floor(Math.random() * 1_000_000) })}
                  >
                    <ArrowPathIcon aria-hidden="true" />
                    Tạo lại
                  </Button>
                </div>
              )}
            </FormField>
          </CollapsibleContent>
        </Collapsible>

        <Button
          type="button"
          size="lg"
          className="w-full font-semibold"
          disabled={!canGenerate || busy}
          onClick={onGenerate}
        >
          {busy ? (
            <ArrowPathIcon className="animate-spin" aria-hidden="true" />
          ) : (
            <BoltIcon aria-hidden="true" />
          )}
          {busy ? 'Đang xử lý…' : 'Tạo file GPX'}
        </Button>
        {!canGenerate && (
          <FieldHint className="-mt-2 text-center">
            Vẽ tuyến đường trên bản đồ trước — cần ít nhất 2 điểm.
          </FieldHint>
        )}
      </CardContent>
    </Card>
  );
}
