import { Fragment, type ReactNode } from 'react';
import { ChevronRight, Folder, Package, Warehouse } from 'lucide-react';
import type { FilterOptionOption, InputActionMeta, StylesConfig, SingleValue } from 'react-select';
import Select from '@/components/ui/react-select';
import { cn } from '@/lib/utils';

interface LocationNode {
  id: string;
  name: string;
  full_path: string;
  location?: string | null;
  description?: string | null;
  can_store_items?: boolean;
  is_warehouse?: boolean;
  children?: LocationNode[];
}

type LocationOption = {
  value: string;
  label: string;
  name: string;
  depth: number;
  /** Names of the parent locations, from the root down. */
  ancestors: string[];
  code: string;
  description: string;
  canStore: boolean;
  isWarehouse: boolean;
  /** Normalized text every search word is matched against. */
  search: string;
};

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

const selectStyles: StylesConfig<LocationOption, false> = {
  control: (base, state) => ({
    ...base,
    minHeight: 36,
    backgroundColor: 'var(--background)',
    borderColor: state.isFocused ? 'var(--ring)' : 'var(--input)',
    boxShadow: state.isFocused ? '0 0 0 1px var(--ring)' : base.boxShadow,
    cursor: 'text',
    ':hover': {
      borderColor: 'var(--ring)',
    },
  }),
  valueContainer: (base) => ({
    ...base,
    paddingLeft: 8,
  }),
  menu: (base) => ({
    ...base,
    backgroundColor: 'var(--background)',
    border: '1px solid var(--border)',
    boxShadow: '0 8px 24px rgb(0 0 0 / 0.18)',
  }),
  menuList: (base) => ({
    ...base,
    maxHeight: 320,
    padding: 4,
  }),
  option: (base, state) => ({
    ...base,
    padding: '5px 8px',
    borderRadius: 4,
    cursor: 'pointer',
    backgroundColor: state.isSelected
      ? 'var(--accent)'
      : state.isFocused
        ? 'var(--muted)'
        : 'transparent',
    color: 'var(--foreground)',
    ':active': { backgroundColor: 'var(--accent)' },
  }),
  placeholder: (base) => ({
    ...base,
    color: 'var(--muted-foreground)',
  }),
  singleValue: (base) => ({
    ...base,
    color: 'var(--foreground)',
  }),
  input: (base) => ({
    ...base,
    color: 'var(--foreground)',
  }),
  noOptionsMessage: (base) => ({
    ...base,
    color: 'var(--muted-foreground)',
    fontSize: 13,
  }),
};

const buildOptions = (
  nodes: LocationNode[],
  excludeId?: string,
  depth = 0,
  ancestors: string[] = [],
  options: LocationOption[] = []
): LocationOption[] => {
  nodes.forEach((node) => {
    if (node.id === excludeId) return;
    const code = node.location?.trim() || '';
    const description = node.description?.trim() || '';
    options.push({
      value: node.id,
      label: node.full_path || [...ancestors, node.name].join(' / '),
      name: node.name,
      depth,
      ancestors,
      code,
      description,
      canStore: Boolean(node.can_store_items),
      isWarehouse: Boolean(node.is_warehouse),
      search: normalize([...ancestors, node.name, code, description].join(' ')),
    });
    if (node.children && node.children.length > 0) {
      buildOptions(node.children, excludeId, depth + 1, [...ancestors, node.name], options);
    }
  });
  return options;
};

/** Every word of the query must appear somewhere in the location's path, code or description. */
const filterOption = (candidate: FilterOptionOption<LocationOption>, input: string) => {
  const words = normalize(input).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  if (candidate.data.value === '') return false;
  return words.every((word) => candidate.data.search.includes(word));
};

/** Wraps the parts of `text` that match a query word in <mark>. */
function highlight(text: string, input: string): ReactNode {
  const words = normalize(input).split(/\s+/).filter(Boolean);
  if (words.length === 0) return text;
  const normalized = normalize(text);
  const marks = new Array<boolean>(text.length).fill(false);
  words.forEach((word) => {
    let from = 0;
    while (from <= normalized.length - word.length) {
      const at = normalized.indexOf(word, from);
      if (at < 0) break;
      for (let i = at; i < at + word.length; i += 1) marks[i] = true;
      from = at + word.length;
    }
  });
  const parts: ReactNode[] = [];
  let start = 0;
  for (let i = 1; i <= text.length; i += 1) {
    if (i === text.length || marks[i] !== marks[start]) {
      const chunk = text.slice(start, i);
      parts.push(
        marks[start] ? (
          <mark key={start} className="rounded-sm bg-yellow-200/70 px-0 text-inherit dark:bg-yellow-500/30">
            {chunk}
          </mark>
        ) : (
          <Fragment key={start}>{chunk}</Fragment>
        )
      );
      start = i;
    }
  }
  return parts;
}

function LocationIcon({ option, className }: { option: LocationOption; className?: string }) {
  const Icon = option.isWarehouse ? Warehouse : option.canStore ? Package : Folder;
  return (
    <Icon
      className={cn(
        'h-4 w-4 shrink-0',
        option.isWarehouse ? 'text-primary' : option.canStore ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground',
        className
      )}
      aria-hidden
    />
  );
}

function Breadcrumb({ parts, input }: { parts: string[]; input?: string }) {
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={`${index}-${part}`}>
          {index > 0 ? <ChevronRight className="mx-0.5 inline h-3 w-3 shrink-0 align-[-2px] opacity-60" aria-hidden /> : null}
          <span>{input ? highlight(part, input) : part}</span>
        </Fragment>
      ))}
    </>
  );
}

/** Row in the open list: a tree while browsing, a flat list with full paths while searching. */
function MenuOption({ option, input }: { option: LocationOption; input: string }) {
  const searching = input.trim().length > 0;
  const meta = (
    <>
      {option.code ? (
        <span className="shrink-0 rounded bg-muted px-1.5 py-px font-mono text-[11px] text-muted-foreground">
          {searching ? highlight(option.code, input) : option.code}
        </span>
      ) : null}
    </>
  );

  if (searching) {
    return (
      <div className="flex min-w-0 items-start gap-2">
        <LocationIcon option={option} className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium">{highlight(option.name, input)}</span>
            {meta}
          </div>
          {option.ancestors.length > 0 ? (
            <div className="truncate text-xs text-muted-foreground">
              <Breadcrumb parts={option.ancestors} input={input} />
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-2" title={option.label}>
      {/* Tree guides: one column per level */}
      {Array.from({ length: option.depth }).map((_, index) => (
        <span key={index} className="h-5 w-2.5 shrink-0 border-l border-border" aria-hidden />
      ))}
      <LocationIcon option={option} />
      <span
        className={cn(
          'truncate text-sm',
          option.depth === 0 ? 'font-semibold' : option.canStore ? 'font-medium' : 'text-foreground/80'
        )}
      >
        {option.name}
      </span>
      {meta}
      {option.description ? (
        <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">{option.description}</span>
      ) : null}
    </div>
  );
}

/** The chosen location in the closed field: parents muted, the location itself bold. */
function SelectedValue({ option }: { option: LocationOption }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5" title={option.label}>
      <LocationIcon option={option} />
      {option.ancestors.length > 0 ? (
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          <Breadcrumb parts={option.ancestors} />
          <ChevronRight className="mx-0.5 inline h-3 w-3 align-[-2px] opacity-60" aria-hidden />
        </span>
      ) : null}
      <span className="shrink-0 truncate font-medium">{option.name}</span>
      {option.code ? (
        <span className="shrink-0 rounded bg-muted px-1.5 py-px font-mono text-[11px] text-muted-foreground">
          {option.code}
        </span>
      ) : null}
    </div>
  );
}

type Props = {
  locations: LocationNode[];
  value: string | null;
  onChange: (value: string | null) => void;
  onInputChange?: (value: string, meta: InputActionMeta) => void;
  onMenuOpen?: () => void;
  isLoading?: boolean;
  excludeId?: string;
  isDisabled?: boolean;
  emptyLabel?: string;
  placeholder?: string;
};

export function LocationParentSelect({
  locations,
  value,
  onChange,
  onInputChange,
  onMenuOpen,
  isLoading = false,
  excludeId,
  isDisabled = false,
  emptyLabel = 'No parent',
  placeholder = 'Select parent location',
}: Props) {
  const emptyOption: LocationOption = {
    value: '',
    label: emptyLabel,
    name: emptyLabel,
    depth: 0,
    ancestors: [],
    code: '',
    description: '',
    canStore: false,
    isWarehouse: false,
    search: '',
  };
  const options = [emptyOption].concat(buildOptions(locations, excludeId));
  const selected = options.find((option) => option.value === (value ?? '')) || options[0];

  return (
    <Select<LocationOption>
      classNamePrefix="rs"
      isSearchable
      isClearable={false}
      options={options}
      value={selected}
      placeholder={placeholder}
      menuPlacement="auto"
      styles={selectStyles}
      isLoading={isLoading}
      isDisabled={isDisabled}
      onMenuOpen={onMenuOpen}
      onInputChange={onInputChange}
      filterOption={filterOption}
      noOptionsMessage={({ inputValue }) =>
        inputValue ? `No location matches "${inputValue}"` : 'No locations'
      }
      onChange={(option: SingleValue<LocationOption>) =>
        onChange(option?.value ? option.value : null)
      }
      formatOptionLabel={(option, { context, inputValue }) => {
        if (option.value === '') {
          return <span className="text-sm text-muted-foreground">{option.name}</span>;
        }
        if (context === 'value') {
          return <SelectedValue option={option} />;
        }
        return <MenuOption option={option} input={inputValue} />;
      }}
    />
  );
}
