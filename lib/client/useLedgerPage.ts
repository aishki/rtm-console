"use client";

import { useEffect, useRef, useState } from "react";
import type { ListFilter } from "@/lib/listFilters";
import type { LedgerPage } from "@/lib/server/ledgerPage";
import type { PagerProps } from "@/components/ui/Pager";
import { api } from "./api";

/** While the ledger keeps changing, the page on screen is read again at most this often. */
const REFRESH_MS = 2000;

/**
 * One page of the Instance Ledger, read from the server (the stream carries only the newest call-outs). A new filter
 * goes back to page 1. `changed` is anything that differs when the ledger changed (the call-out aggregates): the page
 * on screen is then read again, at most every REFRESH_MS. The last page read stays on screen while the next loads.
 */
export function useLedgerPage(filter: ListFilter, changed: unknown): { page: LedgerPage | null; pager: PagerProps | null } {
  const filterKey = JSON.stringify(filter);
  const [paging, setPaging] = useState({ page: 1, size: 50, key: filterKey });
  // Reset during render, not in an effect, so the request after a filter change already asks for page 1.
  if (paging.key !== filterKey) setPaging(p => ({ ...p, page: 1, key: filterKey }));
  const pageNo = paging.key === filterKey ? paging.page : 1;
  const [data, setData] = useState<LedgerPage | null>(null);
  const [refresh, setRefresh] = useState(0);
  const lastRead = useRef(0);
  const seen = useRef(changed);

  const request = JSON.stringify([filterKey, pageNo, paging.size, refresh]);
  useEffect(() => {
    const [key, page, size] = JSON.parse(request) as [string, number, number];
    let live = true;
    lastRead.current = Date.now();
    // A failed read keeps the last page on screen; the next change tries again.
    api.ledgerPage(JSON.parse(key) as ListFilter, page, size).then(r => { if (live) setData(r); }, () => {});
    return () => { live = false; };
  }, [request]);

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
  return { page: data, pager };
}
