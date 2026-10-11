import { useId, useMemo, useState } from 'react';
import { CheckIcon, ChevronUpDownIcon } from '@heroicons/react/20/solid';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export interface SearchSelectOption {
  value: string;
  label: string;
  /** Chữ phụ mờ bên phải (diện tích công viên…). */
  detail?: string;
  /** Từ khoá tìm kiếm thêm, không hiển thị (tên khác, tên cũ…). */
  keywords?: string;
}

interface SearchSelectProps {
  label: string;
  options: readonly SearchSelectOption[];
  value: string | null;
  onChange: (value: string) => void;
  placeholder: string;
  searchPlaceholder: string;
  disabled?: boolean;
  /** Danh sách dài thì chỉ vẽ chừng này mục khớp đầu tiên — gõ thêm để thu hẹp. */
  maxVisible?: number;
}

/** Bỏ dấu để gõ "ha noi", "cong vien tao dan" vẫn khớp. */
export function foldVietnamese(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

/**
 * Lọc lựa chọn theo chuỗi gõ: không phân biệt hoa thường và dấu, khớp mọi
 * từ (thứ tự tuỳ ý) — "tao dan cv" vẫn ra "Công viên Tao Đàn".
 */
export function filterOptions<T extends SearchSelectOption>(options: readonly T[], query: string): T[] {
  const words = foldVietnamese(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...options];
  return options.filter((o) => {
    const haystack = foldVietnamese(o.keywords ? `${o.label} ${o.keywords}` : o.label);
    return words.every((w) => haystack.includes(w));
  });
}

/**
 * Combobox có ô tìm kiếm (Popover + Command của shadcn). Lọc bằng
 * `filterOptions` thay cho bộ lọc của cmdk để gõ không dấu vẫn khớp; cmdk lo
 * phím ↑/↓, Enter, Esc.
 */
export function SearchSelect({
  label,
  options,
  value,
  onChange,
  placeholder,
  searchPlaceholder,
  disabled = false,
  maxVisible = 200,
}: SearchSelectProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const id = useId();

  const selected = options.find((o) => o.value === value) ?? null;
  const matches = useMemo(() => filterOptions(options, query), [options, query]);
  const shown = matches.slice(0, maxVisible);

  const handleOpenChange = (next: boolean): void => {
    // Mở lại thì bắt đầu với ô tìm kiếm trống.
    if (next) setQuery('');
    setOpen(next);
  };

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            disabled={disabled}
            className="w-full justify-between px-3 font-normal hover:bg-white hover:text-foreground focus-visible:ring-0 data-[state=open]:border-ring"
          >
            <span className={cn('truncate', !selected && 'text-muted-foreground')}>
              {selected ? selected.label : placeholder}
            </span>
            <ChevronUpDownIcon className="text-muted-foreground size-4" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-(--radix-popover-trigger-width) min-w-72 p-0" align="start">
          <Command shouldFilter={false}>
            <CommandInput
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              value={query}
              onValueChange={setQuery}
            />
            <CommandList>
              <CommandEmpty>Không có kết quả</CommandEmpty>
              {shown.map((option) => (
                <CommandItem
                  key={option.value}
                  value={option.value}
                  onSelect={() => {
                    onChange(option.value);
                    setOpen(false);
                  }}
                  className="justify-between"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <CheckIcon
                      className={cn(
                        'text-primary size-4 shrink-0',
                        option.value === value ? 'opacity-100' : 'opacity-0',
                      )}
                      aria-hidden="true"
                    />
                    <span className={cn('truncate', option.value === value && 'text-primary font-medium')}>
                      {option.label}
                    </span>
                  </span>
                  {option.detail && (
                    <small className="text-muted-foreground shrink-0 text-xs">{option.detail}</small>
                  )}
                </CommandItem>
              ))}
            </CommandList>
            {matches.length > shown.length && (
              <p className="text-muted-foreground border-t px-3 py-2 text-xs">
                Còn {matches.length - shown.length} kết quả nữa — gõ thêm để thu hẹp.
              </p>
            )}
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}
