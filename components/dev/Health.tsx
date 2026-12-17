"use client";

import { DATA_OUT_USD_PER_GB, dataOutCost, useDevStatus } from "@/lib/client/devStatus";
import { C, Card, AWS_OWNER, NotYet, Row, etTime, fmtBytes, fmtNum, fmtUsd, since } from "./ui";

/** What the stream sent browsers per Eastern day, and the estimated AWS charge for it. */
function DataOut({ days, since: startedAt }: { days: { day: string; bytes: number }[]; since: string }) {
  const most = Math.max(1, ...days.map(d => d.bytes));
  const total = days.reduce((n, d) => n + d.bytes, 0);
  return (
    <Card id="data-out" title="Data out to browsers" sub={`estimated at $${DATA_OUT_USD_PER_GB} per GB · since ${etTime(startedAt)} ET`} right={<span className="num font-mono text-xs text-[#d6d0e6]">≈ {fmtUsd(dataOutCost(total))} in all</span>}>
      <p className="m-0 max-w-[760px] text-[13px] leading-normal text-[#8d84a6]">
        What the live stream wrote, per Eastern day, before compression. Data leaving the server is what AWS bills by the gigabyte, and the stream is most of it. An estimate of this app&apos;s share, not the bill; it starts again when the server restarts.
      </p>
      {days.length === 0
        ? <span className="text-sm text-[#8d84a6]">Nothing sent since the server started.</span>
        : (
          <div className="flex flex-col gap-1.5">
            {days.slice().reverse().map(d => (
              <div key={d.day} className="grid grid-cols-[92px_1fr_80px_64px] items-center gap-3 text-[13px]">
                <span className="num font-mono text-[#d6d0e6]">{d.day}</span>
                <div className="h-1.5 rounded-pill bg-[#1a1230]"><div className="h-1.5 rounded-pill bg-[#a98bff]" style={{ width: `${Math.max(1, (d.bytes / most) * 100)}%` }} /></div>
                <span className="num text-right font-mono text-[#ece8f6]">{fmtBytes(d.bytes)}</span>
                <span className="num text-right font-mono text-[#d6d0e6]">{fmtUsd(dataOutCost(d.bytes))}</span>
              </div>
            ))}
          </div>
        )}
      <NotYet item="Not planned yet · needs AWS permission" owner={AWS_OWNER}>The real daily bill would come from AWS Cost Explorer, which needs read permission (ce:GetCostAndUsage) on the server&apos;s IAM role. Only the AWS account owner can grant it.</NotYet>
    </Card>
  );
}

/** The server, its database and its write queue now; the hourly and midnight history comes with backlog item 38. */
export function Health() {
  const { status: s } = useDevStatus();
  if (!s) return <p className="m-0 font-mono text-sm text-[#8d84a6]">Reading the server…</p>;
  const w = s.writes;
  const biggest = s.db?.tables[0]?.bytes ?? 0;
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 text-[28px] font-semibold tracking-[-0.02em]">Health</h1>
        <p className="m-0 max-w-[720px] text-sm leading-normal text-[#8d84a6]">The server, its database and its write queue as they are now, read every 10 seconds while this page is open.</p>
      </div>

      {w && w.dropped > 0 && (
        <div role="alert" className="flex flex-col gap-1 rounded-16 border border-[#ff5a7a55] bg-[#ff5a7a14] px-5 py-4 text-sm">
          <b style={{ color: C.red }}>{fmtNum(w.dropped)} write{w.dropped === 1 ? " was" : "s were"} dropped since the server started</b>
          <span className="text-[#d6d0e6]">A write is dropped only when retrying cannot fix it, after 3 tries. The last problem is below; the server log on CGSPH has each one in full.</span>
        </div>
      )}

      <div className="flex flex-wrap items-stretch gap-3.5">
        <Card title="Server" className="flex-[1_1_320px]">
          <div>
            <Row k="Up for" v={since(s.server.startedAt)} />
            <Row k="Started" v={`${etTime(s.server.startedAt)} ET`} />
            <Row k="Commit" v={s.server.commit ?? "not a git checkout"} />
            <Row k="Node" v={s.server.node} />
            <Row k="Memory in use" v={`${fmtNum(s.server.rssMb)} MB · heap ${fmtNum(s.server.heapMb)} MB`} />
            <Row k="Store" v={s.server.store} />
          </div>
        </Card>
        <Card title="Write queue" sub="database writes wait here in order" className="flex-[1_1_320px]">
          {w ? (
            <div>
              <Row k="Waiting" v={fmtNum(w.queued)} />
              <Row k="Failed tries in a row" v={fmtNum(w.failing)} tone={w.failing ? C.amber : undefined} />
              <Row k="Dropped since start-up" v={fmtNum(w.dropped)} tone={w.dropped ? C.red : undefined} />
              <div className="flex flex-col gap-1 pt-2 text-[13px]">
                <span className="text-[#8d84a6]">Last problem</span>
                <span className="break-words font-mono text-xs leading-normal text-[#d6d0e6]">{w.lastProblem ? `${etTime(w.lastProblem.at)} ET · ${w.lastProblem.text}` : "none since start-up"}</span>
              </div>
            </div>
          ) : <span className="text-sm text-[#8d84a6]">This server has no database (memory store), so nothing is queued.</span>}
        </Card>
      </div>

      <DataOut days={s.streams.sent} since={s.server.startedAt} />

      <Card title="Tables" sub={s.db ? `${fmtBytes(s.db.bytes)} in all · largest first` : undefined}>
        {s.dbError && <span className="text-sm" style={{ color: C.red }}>{s.dbError}</span>}
        {!s.db && !s.dbError && <span className="text-sm text-[#8d84a6]">No database on this server.</span>}
        {s.db && (
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="text-left text-xs text-[#8d84a6]">
                <th scope="col" className="pb-2 font-medium">Table</th>
                <th scope="col" className="hidden pb-2 font-medium sm:table-cell">Share</th>
                <th scope="col" className="pb-2 text-right font-medium">Rows (est.)</th>
                <th scope="col" className="pb-2 text-right font-medium">Size</th>
              </tr>
            </thead>
            <tbody>
              {s.db.tables.map(t => (
                <tr key={t.name} className="border-t border-[#1b1330]">
                  <td className="py-2 font-mono text-[#ece8f6]">{t.name}</td>
                  <td className="hidden w-[40%] py-2 pr-4 sm:table-cell">
                    <div className="h-1.5 rounded-pill bg-[#1a1230]"><div className="h-1.5 rounded-pill bg-[#a98bff]" style={{ width: `${biggest ? Math.max(1, (t.bytes / biggest) * 100) : 0}%` }} /></div>
                  </td>
                  <td className="num py-2 text-right font-mono text-[#d6d0e6]">{fmtNum(t.rows)}</td>
                  <td className="num py-2 text-right font-mono text-[#ece8f6]">{fmtBytes(t.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <div className="flex flex-wrap items-stretch gap-3.5">
        <Card title="Hourly checks" sub="daily_health rows" className="flex-[1_1_420px]">
          <NotYet item="Backlog item 38 · daily_health">
            Each hour the server will write a row (open and acknowledged call-outs, oldest open, database size, write failures), plus a midnight summary per day. Export CSV and Write a row now arrive with it.
          </NotYet>
        </Card>
        <Card title="Midnight summaries" sub="day · created · acked · oldest open · DB size" className="flex-[1_1_420px]">
          <NotYet item="Backlog item 38 · daily_health">The summaries table fills from the first midnight after the table is deployed.</NotYet>
        </Card>
      </div>
    </>
  );
}
