import { useEffect, useRef, useState } from 'react';
import { vi } from 'react-day-picker/locale';
import { CalendarDaysIcon, ClockIcon } from '@heroicons/react/24/outline';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';

/** Nút mở picker trông như một ô nhập: viền cam khi focus, không có vầng sáng. */
const TRIGGER_CLASS =
  'w-full justify-between px-3 font-normal tabular-nums hover:bg-white hover:text-foreground focus-visible:ring-0 data-[state=open]:border-ring';

const pad = (n: number): string => String(n).padStart(2, '0');

interface DatePickerProps {
  id?: string;
  value: Date;
  onChange: (date: Date) => void;
}

/** Chọn ngày bằng lịch (Popover + Calendar của shadcn). */
export function DatePicker({ id, value, onChange }: DatePickerProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" className={TRIGGER_CLASS}>
          {value.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' })}
          <CalendarDaysIcon className="text-muted-foreground" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto overflow-hidden p-0" align="start">
        <Calendar
          mode="single"
          locale={vi}
          selected={value}
          defaultMonth={value}
          captionLayout="dropdown"
          onSelect={(date) => {
            if (!date) return;
            onChange(date);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

interface TimePickerProps {
  id?: string;
  /** `HH:MM`. */
  value: string;
  onChange: (value: string) => void;
}

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = Array.from({ length: 60 }, (_, i) => i);

/** Một cột số cuộn được; mở ra thì cuộn tới số đang chọn. */
function TimeColumn({
  label,
  values,
  selected,
  onPick,
}: {
  label: string;
  values: number[];
  selected: number;
  onPick: (value: number) => void;
}): React.JSX.Element {
  const viewportRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Cuộn riêng khung của cột, không dùng scrollIntoView để trang không nhảy theo.
    const viewport = viewportRef.current;
    const item = viewport?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!viewport || !item) return;
    const offset = item.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    viewport.scrollTop += offset - (viewport.clientHeight - item.offsetHeight) / 2;
  }, []);
  return (
    <div className="flex flex-col">
      <div className="text-muted-foreground border-b px-2 py-1.5 text-center text-xs">{label}</div>
      <ScrollArea className="h-56" viewportRef={viewportRef}>
        <div role="listbox" aria-label={label} className="flex flex-col gap-0.5 p-1 pr-2.5">
          {values.map((v) => (
            <Button
              key={v}
              type="button"
              role="option"
              aria-selected={v === selected}
              variant={v === selected ? 'default' : 'ghost'}
              size="sm"
              className="w-12 shrink-0 tabular-nums focus-visible:ring-0"
              onClick={() => onPick(v)}
            >
              {pad(v)}
            </Button>
          ))}
        </div>
      </ScrollArea>
    </div>
  );
}

/** Chọn giờ:phút bằng hai cột cuộn trong Popover. */
export function TimePicker({ id, value, onChange }: TimePickerProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [hours = 0, minutes = 0] = value.split(':').map(Number);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" className={cn(TRIGGER_CLASS)}>
          {pad(hours)}:{pad(minutes)}
          <ClockIcon className="text-muted-foreground" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="flex w-auto divide-x p-0" align="start">
        <TimeColumn label="Giờ" values={HOURS} selected={hours} onPick={(h) => onChange(`${pad(h)}:${pad(minutes)}`)} />
        <TimeColumn
          label="Phút"
          values={MINUTES}
          selected={minutes}
          onPick={(m) => {
            onChange(`${pad(hours)}:${pad(m)}`);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
