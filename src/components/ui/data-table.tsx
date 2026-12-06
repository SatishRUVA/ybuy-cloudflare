"use client";

import { ArrowDown, ArrowUp, Copy, Lock, SearchX } from "lucide-react";
import { isValidElement, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils/cn";

export type DataTableColumn<T> = {
  key: string;
  header: string;
  cell: (row: T) => ReactNode;
  sortValue?: (row: T) => string | number;
  numeric?: boolean;
};

type DataTableProps<T> = {
  rows: T[];
  columns: DataTableColumn<T>[];
  rowKey: (row: T) => string;
  searchText?: (row: T) => string;
  searchPlaceholder?: string;
  onSearchChange?: (query: string) => void;
  filter?: {
    label: string;
    value: (row: T) => string;
  };
  emptyTitle?: string;
  emptyDescription?: string;
  loading?: boolean;
  error?: string | null;
  noAccess?: boolean;
  onRetry?: () => void;
  onRowClick?: (row: T) => void;
  pageSize?: number;
};

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** Shared staff list: client-side search/filter/sort/paging over an RPC result. */
export function DataTable<T>({
  rows,
  columns,
  rowKey,
  searchText,
  searchPlaceholder = "Search",
  onSearchChange,
  filter,
  emptyTitle = "Nothing here yet",
  emptyDescription = "No records match this view.",
  loading = false,
  error = null,
  noAccess = false,
  onRetry,
  onRowClick,
  pageSize = 8,
}: DataTableProps<T>) {
  const [query, setQuery] = useState("");
  const [filterValue, setFilterValue] = useState("All");
  const [sort, setSort] = useState<{ index: number; direction: 1 | -1 } | null>(null);
  const [page, setPage] = useState(0);

  const filtered = rows.filter((row) => {
    const matchesQuery =
      !query ||
      (searchText ? searchText(row) : JSON.stringify(row)).toLowerCase().includes(query.toLowerCase());
    const matchesFilter = !filter || filterValue === "All" || filter.value(row) === filterValue;
    return matchesQuery && matchesFilter;
  });

  if (sort && columns[sort.index]?.sortValue) {
    const valueOf = columns[sort.index]!.sortValue!;
    filtered.sort((a, b) => {
      const left = valueOf(a);
      const right = valueOf(b);
      const order = left < right ? -1 : left > right ? 1 : 0;
      return order * sort.direction;
    });
  }

  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, pages - 1);
  const shown = filtered.slice(current * pageSize, current * pageSize + pageSize);
  const filterOptions = filter
    ? ["All", ...Array.from(new Set(rows.map(filter.value))).sort()]
    : null;

  function toggleSort(index: number) {
    if (!columns[index]?.sortValue) return;
    setSort((prev) =>
      prev?.index === index
        ? { index, direction: prev.direction === 1 ? -1 : 1 }
        : { index, direction: 1 },
    );
    setPage(0);
  }

  function copyCsv() {
    const header = columns.map((column) => csvCell(column.header)).join(",");
    const body = filtered
      .map((row) =>
        columns
          .map((column) => {
            const node = column.cell(row);
            // Timestamps (<AdminTime iso>) export as exact UTC ISO strings.
            const iso = isValidElement<{ iso?: unknown }>(node) && typeof node.props.iso === "string" ? node.props.iso : "";
            const text = typeof node === "string" || typeof node === "number" ? String(node) : iso;
            return csvCell(text);
          })
          .join(","),
      )
      .join("\n");
    void navigator.clipboard?.writeText(`${header}\n${body}`).then(
      () => toast.success("CSV copied to clipboard"),
      () => toast.error("Could not copy CSV"),
    );
  }

  if (loading) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Loading records">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    );
  }
  if (error) return <ErrorState description={error} onRetry={onRetry} />;
  if (noAccess) {
    return (
      <EmptyState
        icon={Lock}
        title="No access"
        description="Your staff role does not include this view. Ask a Super Admin for access."
      />
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            onSearchChange?.(event.target.value);
            setPage(0);
          }}
          placeholder={searchPlaceholder}
          aria-label={searchPlaceholder}
          className="max-w-xs"
        />
        {filterOptions ? (
          <Select
            options={filterOptions.map((option) => ({ value: option, label: option }))}
            value={filterValue}
            onValueChange={(value) => {
              setFilterValue(value);
              setPage(0);
            }}
            aria-label={filter!.label}
            className="max-w-48"
          />
        ) : null}
        <button
          type="button"
          onClick={copyCsv}
          className="inline-flex min-h-12 items-center gap-2 rounded-md border border-border bg-card px-4 text-label-lg text-foreground hover:border-primary hover:text-primary"
        >
          <Copy aria-hidden="true" className="size-4" />
          Copy CSV
        </button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-border bg-card">
        <table className="w-full min-w-[640px] text-left text-body-md">
          <thead className="border-b border-border bg-surface-low text-label-md text-muted-foreground">
            <tr>
              {columns.map((column, index) => (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={
                    sort?.index === index
                      ? sort.direction === 1
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                  className={cn("px-4 py-3", column.numeric && "text-right")}
                >
                  {column.sortValue ? (
                    <button
                      type="button"
                      onClick={() => toggleSort(index)}
                      className="inline-flex items-center gap-1 hover:text-foreground"
                    >
                      {column.header}
                      {sort?.index === index ? (
                        sort.direction === 1 ? (
                          <ArrowUp aria-hidden="true" className="size-3.5" />
                        ) : (
                          <ArrowDown aria-hidden="true" className="size-3.5" />
                        )
                      ) : null}
                    </button>
                  ) : (
                    column.header
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.length ? (
              shown.map((row) => (
                <tr
                  key={rowKey(row)}
                  tabIndex={onRowClick ? 0 : undefined}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  onKeyDown={
                    onRowClick
                      ? (event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            onRowClick(row);
                          }
                        }
                      : undefined
                  }
                  className={cn(
                    "border-b border-border last:border-0",
                    onRowClick && "cursor-pointer hover:bg-surface-low focus-visible:bg-surface-low",
                  )}
                >
                  {columns.map((column) => (
                    <td key={column.key} className={cn("px-4 py-3", column.numeric && "text-right")}>
                      {column.cell(row)}
                    </td>
                  ))}
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={columns.length} className="px-4 py-8">
                  <EmptyState
                    icon={SearchX}
                    title={query || filterValue !== "All" ? "Nothing matches" : emptyTitle}
                    description={
                      query || filterValue !== "All"
                        ? "Clear the search or filter and try again."
                        : emptyDescription
                    }
                    className="border-0 bg-transparent py-6"
                  />
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-label-md text-muted-foreground">
        <span className="tabular-nums">
          {filtered.length ? `${current * pageSize + 1}–${Math.min((current + 1) * pageSize, filtered.length)} of ${filtered.length}` : "0 results"}
        </span>
        <span className="flex gap-2">
          <button
            type="button"
            disabled={current === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            className="inline-flex min-h-11 items-center rounded-md border border-border bg-card px-3 text-foreground disabled:opacity-50"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={(current + 1) * pageSize >= filtered.length}
            onClick={() => setPage((p) => p + 1)}
            className="inline-flex min-h-11 items-center rounded-md border border-border bg-card px-3 text-foreground disabled:opacity-50"
          >
            Next
          </button>
        </span>
      </div>
    </div>
  );
}
