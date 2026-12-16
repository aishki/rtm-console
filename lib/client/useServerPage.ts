"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ListFilter } from "@/lib/listFilters";
import type { RowsPage } from "@/lib/server/ledgerPage";
import type { PagerProps } from "@/components/ui/Pager";

/** While the list keeps changing, the page on screen is read again at most this often. */
const REFRESH_MS = 2000;

interface ServerPage<T> {
  page: RowsPage<T> | null;
  pager: PagerProps | null;
  /** Change the rows on screen at once (a step just taken on one), before the page is read again. */
  patch: (change: (rows: T[]) => T[]) => void;
}

/**
 * One page of a list the server keeps: the Instance Ledger or the investigation register (the stream carries their
 * counts). `read` fetches a page and must be the same function on every render. A new filter goes back to page 1.
 * `changed` is anything that differs when the list changed (its aggregates): the page on screen is then read again, at
 * most every REFRESH_MS. The last page read stays on screen while the next loads.
 */
export function useServerPage<T>(
  read: (filter: ListFilter, page: number, size: number) => Promise<RowsPage<T>>, filter: ListFilter, changed: unknown, initialSize: number,
): ServerPage<T> {
  const filterKey = JSON.stringify(filter);
  const [paging, setPaging] = useState({ page: 1, size: initialSize, key: filterKey });
  // Reset during render, not in an effect, so the request after a filter change already asks for page 1.
  if (paging.key !== filterKey) setPaging(p => ({ ...p, page: 1, key: filterKey }));
  const pageNo = paging.key === filterKey ? paging.page : 1;
  const [data, setData] = useState<RowsPage<T> | null>(null);
  const [refresh, setRefresh] = useState(0);
  const lastRead = useRef(0);
  const seen = useRef(changed);

  const request = JSON.stringify([filterKey, pageNo, paging.size, refresh]);
  useEffect(() => {
    const [key, page, size] = JSON.parse(request) as [string, number, number];
    let live = true;
    lastRead.current = Date.now();
    // A failed read keeps the last page on screen; the next change tries again.
    read(JSON.parse(key) as ListFilter, page, size).then(r => { if (live) setData(r); }, () => {});
    return () => { live = false; };
  }, [read, request]);

  useEffect(() => {
    if (seen.current === changed) return;
    seen.current = changed;
    const id = setTimeout(() => setRefresh(n => n + 1), Math.max(0, lastRead.current + REFRESH_MS - Date.now()));
    return () => clearTimeout(id);
  }, [changed]);

  const pager: PagerProps | null = data && {
    total: data.matching, slice: data.slice, size: paging.size,
    onPage: page => setPaging(p => ({ ...p, page })),
    onSize: size => setPaging(p => ({ ...p, size, page: 1 })),
  };
  const patch = useCallback((change: (rows: T[]) => T[]) => setData(d => d && { ...d, rows: change(d.rows) }), []);
  return { page: data, pager, patch };
}
