import { D1Database, OverlayMap, PortfolioTicket, SnapshotPoint } from "./types";

interface LedgerRow {
  id: number;
  meeting_date: string;
  race_no: number;
  race_name_zh: string;
  race_name_en: string;
  locked_at: string;
  execution_mode: string;
  alpha_used: number;
  strategy_type: string;
  tickets_json: string;
  total_stake_hkd: number;
  avg_ev: number;
  status: "LOCKED" | "SETTLED";
  result_top4_json: string | null;
  payout_hkd: number | null;
  pnl_hkd: number | null;
  settled_at: string | null;
}

interface OverlayRow {
  race_no: number;
  horse_no: number;
  tote_odds: number | null;
  aus_odds: number | null;
  base_form_vs_par: number | null;
}

interface SnapshotRow {
  horse_no: number;
  captured_at: string;
  hk_odds: number | null;
  pla_odds: number | null;
  aus_odds: number | null;
}

export async function listLedger(db: D1Database) {
  const { results } = await db
    .prepare("SELECT * FROM t2m_audit_ledger ORDER BY id DESC")
    .all<LedgerRow>();

  let settledStake = 0;
  let settledPnl = 0;
  let lockedStake = 0;

  const entries = (results || []).map((r) => {
    const tickets = JSON.parse(r.tickets_json) as PortfolioTicket[];
    const top4 = r.result_top4_json ? (JSON.parse(r.result_top4_json) as number[]) : null;
    if (r.status === "SETTLED") {
      settledStake += Number(r.total_stake_hkd);
      settledPnl += Number(r.pnl_hkd ?? 0);
    } else {
      lockedStake += Number(r.total_stake_hkd);
    }
    return {
      id: r.id,
      meeting_date: r.meeting_date,
      race_no: r.race_no,
      race_name_zh: r.race_name_zh,
      race_name_en: r.race_name_en,
      locked_at: r.locked_at,
      execution_mode: r.execution_mode,
      alpha_used: r.alpha_used,
      strategy_type: r.strategy_type,
      tickets,
      total_stake_hkd: r.total_stake_hkd,
      avg_ev: r.avg_ev,
      status: r.status,
      result_top4: top4,
      payout_hkd: r.payout_hkd,
      pnl_hkd: r.pnl_hkd,
      settled_at: r.settled_at,
    };
  });

  return {
    summary: {
      total_entries: entries.length,
      locked_count: entries.filter((e) => e.status === "LOCKED").length,
      settled_count: entries.filter((e) => e.status === "SETTLED").length,
      locked_stake_hkd: Math.round(lockedStake),
      settled_stake_hkd: Math.round(settledStake),
      settled_pnl_hkd: Math.round(settledPnl),
      settled_roi_pct:
        settledStake > 0 ? Math.round((settledPnl / settledStake) * 10000) / 100 : 0,
    },
    entries,
  };
}

export async function insertT2mLock(
  db: D1Database,
  payload: {
    meeting_date: string;
    race_no: number;
    race_name_zh: string;
    race_name_en: string;
    execution_mode: string;
    alpha_used: number;
    strategy_type: string;
    tickets: PortfolioTicket[];
    total_stake_hkd: number;
    avg_ev: number;
  },
) {
  const lockedAt = new Date().toISOString();
  const res = await db
    .prepare(
      `INSERT INTO t2m_audit_ledger (
        meeting_date, race_no, race_name_zh, race_name_en,
        locked_at, execution_mode, alpha_used, strategy_type,
        tickets_json, total_stake_hkd, avg_ev, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'LOCKED')`,
    )
    .bind(
      payload.meeting_date,
      payload.race_no,
      payload.race_name_zh,
      payload.race_name_en,
      lockedAt,
      payload.execution_mode,
      payload.alpha_used,
      payload.strategy_type,
      JSON.stringify(payload.tickets),
      payload.total_stake_hkd,
      payload.avg_ev,
    )
    .run();

  return {
    id: res.meta.last_row_id ?? 0,
    locked_at: lockedAt,
    status: "LOCKED" as const,
  };
}

export async function getLedgerEntry(db: D1Database, lockId: number): Promise<LedgerRow | null> {
  return db
    .prepare("SELECT * FROM t2m_audit_ledger WHERE id = ?")
    .bind(lockId)
    .first<LedgerRow>();
}

export async function settleT2mLock(db: D1Database, lockId: number, top4: number[]) {
  const row = await getLedgerEntry(db, lockId);
  if (!row) return null;

  const tickets = JSON.parse(row.tickets_json) as PortfolioTicket[];
  const totalStake = Number(row.total_stake_hkd);
  const first = top4[0];
  const second = top4[1];
  let payout = 0;

  for (const t of tickets) {
    const stake = Number(t.stake_hkd || t.preview_stake_hkd || 0);
    if (stake <= 0) continue;
    const nos = t.horse_nos || [];
    const odds = Number(t.odds || 0);
    if (t.pool === "WIN" && nos.length === 1 && nos[0] === first) {
      payout += stake * odds;
    } else if (
      t.pool === "QIN" &&
      nos.length === 2 &&
      ((nos[0] === first && nos[1] === second) || (nos[0] === second && nos[1] === first))
    ) {
      payout += stake * odds;
    } else if (t.pool === "FCT" && nos.length === 2 && nos[0] === first && nos[1] === second) {
      payout += stake * odds;
    }
  }

  payout = Math.round(payout * 10) / 10;
  const pnl = Math.round((payout - totalStake) * 10) / 10;
  const settledAt = new Date().toISOString();

  await db
    .prepare(
      `UPDATE t2m_audit_ledger
       SET status = 'SETTLED', result_top4_json = ?, payout_hkd = ?, pnl_hkd = ?, settled_at = ?
       WHERE id = ?`,
    )
    .bind(JSON.stringify(top4), payout, pnl, settledAt, lockId)
    .run();

  return {
    id: lockId,
    status: "SETTLED" as const,
    result_top4: top4,
    payout_hkd: payout,
    pnl_hkd: pnl,
    settled_at: settledAt,
  };
}

export async function getOverlays(db: D1Database): Promise<OverlayMap> {
  const { results } = await db.prepare("SELECT * FROM custom_overlays").all<OverlayRow>();
  const out: OverlayMap = {};
  for (const r of results || []) {
    const ov: { tote_odds?: number; aus_odds?: number; base_form_vs_par?: number } = {};
    if (r.tote_odds !== null && r.tote_odds !== undefined) ov.tote_odds = Number(r.tote_odds);
    if (r.aus_odds !== null && r.aus_odds !== undefined) ov.aus_odds = Number(r.aus_odds);
    if (r.base_form_vs_par !== null && r.base_form_vs_par !== undefined) {
      ov.base_form_vs_par = Number(r.base_form_vs_par);
    }
    if (Object.keys(ov).length > 0) {
      out[`${r.race_no}:${r.horse_no}`] = ov;
    }
  }
  return out;
}

export async function upsertOverlays(
  db: D1Database,
  rows: Array<{
    race_no: number;
    horse_no: number;
    tote_odds?: number | null;
    aus_odds?: number | null;
    base_form_vs_par?: number | null;
  }>,
): Promise<number> {
  if (!rows.length) return 0;
  const now = new Date().toISOString();
  const stmts = rows.map((r) =>
    db
      .prepare(
        `INSERT INTO custom_overlays (race_no, horse_no, tote_odds, aus_odds, base_form_vs_par, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(race_no, horse_no) DO UPDATE SET
           tote_odds = COALESCE(excluded.tote_odds, custom_overlays.tote_odds),
           aus_odds = COALESCE(excluded.aus_odds, custom_overlays.aus_odds),
           base_form_vs_par = COALESCE(excluded.base_form_vs_par, custom_overlays.base_form_vs_par),
           updated_at = excluded.updated_at`,
      )
      .bind(
        r.race_no,
        r.horse_no,
        r.tote_odds ?? null,
        r.aus_odds ?? null,
        r.base_form_vs_par ?? null,
        now,
      ),
  );
  await db.batch(stmts);
  return rows.length;
}

export async function clearOverlays(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM custom_overlays").run();
}

export async function recordOddsSnapshotsBatch(
  db: D1Database,
  meetingDate: string,
  capturedAt: string,
  items: Array<{
    race_no: number;
    horse_no: number;
    hk_odds: number | null;
    pla_odds: number | null;
    aus_odds: number | null;
  }>,
): Promise<void> {
  if (!items.length) return;
  const stmts = items.map((it) =>
    db
      .prepare(
        `INSERT INTO odds_snapshots (meeting_date, race_no, horse_no, captured_at, hk_odds, pla_odds, aus_odds)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(meetingDate, it.race_no, it.horse_no, capturedAt, it.hk_odds, it.pla_odds, it.aus_odds),
  );
  // Keep batches bounded for D1 limits
  for (let i = 0; i < stmts.length; i += 80) {
    await db.batch(stmts.slice(i, i + 80));
  }
}

export async function getRaceSnapshots(
  db: D1Database,
  meetingDate: string,
  raceNo: number,
): Promise<Record<number, SnapshotPoint[]>> {
  const { results } = await db
    .prepare(
      `SELECT horse_no, captured_at, hk_odds, pla_odds, aus_odds
       FROM odds_snapshots
       WHERE meeting_date = ? AND race_no = ?
       ORDER BY id ASC`,
    )
    .bind(meetingDate, raceNo)
    .all<SnapshotRow>();

  const out: Record<number, SnapshotPoint[]> = {};
  for (const r of results || []) {
    if (r.hk_odds === null) continue;
    const arr = out[r.horse_no] || [];
    arr.push({
      time: r.captured_at,
      hk_odds: r.hk_odds,
      pla_odds: r.pla_odds,
      aus_odds: r.aus_odds,
    });
    out[r.horse_no] = arr.slice(-18);
  }
  return out;
}

export async function getMeetingSnapshots(
  db: D1Database,
  meetingDate: string,
): Promise<Record<string, SnapshotPoint[]>> {
  const { results } = await db
    .prepare(
      `SELECT race_no, horse_no, captured_at, hk_odds, pla_odds, aus_odds
       FROM (
         SELECT race_no, horse_no, captured_at, hk_odds, pla_odds, aus_odds, id,
                ROW_NUMBER() OVER (PARTITION BY race_no, horse_no ORDER BY id DESC) AS rn
         FROM odds_snapshots
         WHERE meeting_date = ?
       )
       WHERE rn <= 18
       ORDER BY id ASC`,
    )
    .bind(meetingDate)
    .all<SnapshotRow & { race_no: number }>();

  const out: Record<string, SnapshotPoint[]> = {};
  for (const r of results || []) {
    if (r.hk_odds === null) continue;
    const key = `${r.race_no}:${r.horse_no}`;
    const arr = out[key] || [];
    arr.push({
      time: r.captured_at,
      hk_odds: r.hk_odds,
      pla_odds: r.pla_odds,
      aus_odds: r.aus_odds,
    });
    out[key] = arr;
  }
  return out;
}
