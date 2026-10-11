import { FireIcon } from '@heroicons/react/24/outline';
import type { ActivityParams } from '../core/types';
import { ACTIVITY_PROFILES } from '../core/activities';
import { DEFAULT_WORKOUTS, type WorkoutKind, type WorkoutSpec } from '../core/models/workout';
import { FormField } from './FormField';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

interface Props {
  params: ActivityParams;
  onChange: (patch: Partial<ActivityParams>) => void;
}

const KIND_LABELS: Record<WorkoutKind, string> = {
  steady: 'Chạy đều',
  interval: 'Interval (đoạn nhanh xen đoạn hồi)',
  tempo: 'Tempo (khối giữa buổi nhanh)',
  fartlek: 'Fartlek (tăng tốc ngẫu hứng)',
  run_walk: 'Chạy xen đi bộ',
};

/** Ô số nguyên/thực có nhãn, gọn cho các tham số bài tập. */
function NumberField(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}): React.JSX.Element {
  return (
    <FormField label={props.label}>
      {(id) => (
        <Input
          id={id}
          type="number"
          min={props.min}
          max={props.max}
          step={props.step}
          value={props.value}
          onChange={(e) => {
            const value = Number(e.target.value);
            if (Number.isFinite(value) && value >= props.min && value <= props.max) {
              props.onChange(value);
            }
          }}
        />
      )}
    </FormField>
  );
}

/**
 * Chọn cấu trúc buổi tập. Hệ số cường độ của từng đoạn là tương đối — tổng
 * thời gian vẫn khớp đúng con số người dùng nhập.
 */
export function WorkoutFields({ params, onChange }: Props): React.JSX.Element {
  const workout: WorkoutSpec = params.workout ?? DEFAULT_WORKOUTS.steady;
  const onFoot = ACTIVITY_PROFILES[params.mode].family === 'foot';
  // Chạy xen đi bộ chỉ có nghĩa với môn đi bằng chân.
  const kinds = (Object.keys(KIND_LABELS) as WorkoutKind[]).filter(
    (kind) => onFoot || kind !== 'run_walk',
  );
  const set = (next: WorkoutSpec): void =>
    onChange({ workout: next.kind === 'steady' ? undefined : next });

  return (
    <fieldset className="grid min-w-0 gap-3 rounded-lg border bg-muted/40 p-3">
      <legend className="flex items-center gap-1.5 px-1 text-sm font-medium">
        <FireIcon className="text-primary size-4" aria-hidden="true" />
        Kiểu buổi tập
      </legend>
      <FormField label="Cấu trúc">
        {(id) => (
          <Select value={workout.kind} onValueChange={(v) => set(DEFAULT_WORKOUTS[v as WorkoutKind])}>
            <SelectTrigger id={id}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {kinds.map((kind) => (
                <SelectItem key={kind} value={kind}>
                  {KIND_LABELS[kind]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </FormField>

      {workout.kind === 'interval' && (
        <div className="grid grid-cols-2 gap-3">
          <NumberField label="Số đoạn nhanh" value={workout.reps} min={1} max={40} step={1}
            onChange={(reps) => set({ ...workout, reps })} />
          <NumberField label="Mỗi đoạn (m)" value={workout.workDistance} min={100} max={10_000} step={100}
            onChange={(workDistance) => set({ ...workout, workDistance })} />
          <FormField label="Hồi giữa các đoạn">
            {(id) => (
              <Select
                value={workout.recovery}
                onValueChange={(v) => set({ ...workout, recovery: v as 'jog' | 'walk' | 'stand' })}
              >
                <SelectTrigger id={id}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="jog">{onFoot ? 'Chạy chậm' : 'Đạp nhẹ'}</SelectItem>
                  {onFoot && <SelectItem value="walk">Đi bộ</SelectItem>}
                  <SelectItem value="stand">Đứng nghỉ</SelectItem>
                </SelectContent>
              </Select>
            )}
          </FormField>
          <NumberField label="Thời gian hồi (giây)" value={workout.recoverySeconds} min={10} max={900} step={10}
            onChange={(recoverySeconds) => set({ ...workout, recoverySeconds })} />
        </div>
      )}

      {workout.kind === 'tempo' && (
        <NumberField label="Phần thân buổi chạy tempo (%)" value={Math.round(workout.tempoFraction * 100)}
          min={10} max={100} step={5}
          onChange={(percent) => set({ ...workout, tempoFraction: percent / 100 })} />
      )}

      {workout.kind === 'fartlek' && (
        <NumberField label="Số lần tăng tốc mỗi km" value={workout.surgesPerKm} min={0.2} max={5} step={0.1}
          onChange={(surgesPerKm) => set({ ...workout, surgesPerKm })} />
      )}

      {workout.kind === 'run_walk' && (
        <div className="grid grid-cols-2 gap-3">
          <NumberField label="Chạy mỗi nhịp (giây)" value={workout.runSeconds} min={15} max={1800} step={15}
            onChange={(runSeconds) => set({ ...workout, runSeconds })} />
          <NumberField label="Đi bộ mỗi nhịp (giây)" value={workout.walkSeconds} min={10} max={600} step={5}
            onChange={(walkSeconds) => set({ ...workout, walkSeconds })} />
        </div>
      )}

      <div className="flex items-center gap-2">
        <Checkbox
          id="finish-kick"
          checked={params.finishKick ?? false}
          onCheckedChange={(checked) => onChange({ finishKick: checked === true || undefined })}
        />
        <Label htmlFor="finish-kick" className="font-normal">
          Tăng tốc 300–500m cuối
        </Label>
      </div>
    </fieldset>
  );
}
