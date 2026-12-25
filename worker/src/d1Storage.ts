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

export async function listLedger(
  db: D1Database,
  archiveOverride?: Awaited<ReturnType<typeof getResultsArchiveSummary>>,
) {
  try {
    const [{ results: manualRows }, archive, pendingLockRes, cardVenueRes] = await Promise.all([
      db
        .prepare(
          "SELECT * FROM t2m_audit_ledger WHERE NOT (meeting_date = '2026-12-16' AND id <= 3) ORDER BY id DESC",
        )
        .all<LedgerRow>(),
      archiveOverride ? Promise.resolve(archiveOverride) : getResultsArchiveSummary(db, 200),
      db
        .prepare(
          `SELECT l.meeting_date, l.venue, l.race_no, l.post_time_hkt, l.locked_at,
                  l.minutes_before_post, l.banker_no, l.banker_name_zh, l.banker_odds,
                  l.legs_json, l.alpha_used
           FROM race_pre_race_locks l
           LEFT JOIN race_official_results r
             ON l.meeting_date = r.meeting_date AND l.venue = r.venue AND l.race_no = r.race_no
           WHERE r.race_no IS NULL
           ORDER BY l.meeting_date DESC, l.race_no DESC`,
        )
        .all<{
          meeting_date: string;
          venue: string;
          race_no: number;
          post_time_hkt: string | null;
          locked_at: string;
          minutes_before_post: number | null;
          banker_no: number | null;
          banker_name_zh: string | null;
          banker_odds: number | null;
          legs_json: string;
          alpha_used: number | null;
        }>(),
      db
        .prepare(
          `SELECT meeting_date, venue, race_no, race_name_zh FROM meeting_card_archive`,
        )
        .all<{ meeting_date: string; venue: string; race_no: number; race_name_zh: string | null }>(),
    ]);

    const cardMeta = new Map<string, { venue: string; race_name_zh: string }>();
    for (const c of cardVenueRes.results || []) {
      cardMeta.set(`${c.meeting_date}:${c.race_no}`, {
        venue: c.venue,
        race_name_zh: c.race_name_zh || "",
      });
    }

    let settledStake = 0;
    let settledPnl = 0;
    let lockedStake = 0;
    const meetings = new Set<string>();

    const manualEntries = (manualRows || []).map((r) => {
      const tickets = JSON.parse(r.tickets_json || "[]") as PortfolioTicket[];
      const top4 = r.result_top4_json ? (JSON.parse(r.result_top4_json) as number[]) : null;
      const meta = cardMeta.get(`${r.meeting_date}:${r.race_no}`);
      const venue = meta?.venue || "";
      if (venue) meetings.add(`${r.meeting_date}:${venue}`);
      else meetings.add(r.meeting_date);
      if (r.status === "SETTLED") {
        settledStake += Number(r.total_stake_hkd);
        settledPnl += Number(r.pnl_hkd ?? 0);
      } else {
        lockedStake += Number(r.total_stake_hkd);
      }
      return {
        id: r.id,
        meeting_date: r.meeting_date,
        venue,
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
        record_source: "MANUAL_T2M" as const,
        can_manual_settle: r.status === "LOCKED",
        archive_detail: null,
      };
    });

    const build1B4LTickets = (bankerNo: number | null, legs: number[], stakeEach = 10): PortfolioTicket[] => {
      if (bankerNo === null || !legs.length) return [];
      return legs.map((lg) => ({
        pool: "QIN" as const,
        selection: `${Math.min(bankerNo, lg)}-${Math.max(bankerNo, lg)}`,
        horse_nos: [bankerNo, lg],
        label: `連贏 #${bankerNo}+#${lg}`,
        label_en: `QIN #${bankerNo}+#${lg}`,
        prob: 0,
        odds: 0,
        ev: 0,
        kelly_fraction: 0,
        preview_stake_hkd: stakeEach,
        stake_hkd: stakeEach,
        status: "SETTLED",
        uses_faded_fav: false,
      }));
    };

    let synthId = -1;
    const archiveEntries = archive.races.map((rc) => {
      meetings.add(`${rc.meeting_date}:${rc.venue}`);
      const tickets = build1B4LTickets(rc.banker_no, rc.legs, 10);
      const stake = 40;
      const payout = Math.round(rc.qin_1b4l_return * 10) / 10;
      const pnl = Math.round((payout - stake) * 10) / 10;
      settledStake += stake;
      settledPnl += pnl;
      return {
        id: synthId--,
        meeting_date: rc.meeting_date,
        venue: rc.venue,
        race_no: rc.race_no,
        race_name_zh: rc.race_name_zh,
        race_name_en: `${rc.venue} R${rc.race_no}`,
        locked_at: rc.locked_at || `${rc.meeting_date}T00:00:00Z`,
        execution_mode: rc.has_pre_race_lock ? "T-3m Auto Lock" : "Official Archive",
        alpha_used: 0,
        strategy_type: "VALUE_ANCHOR",
        tickets,
        total_stake_hkd: stake,
        avg_ev: 0,
        status: "SETTLED" as const,
        result_top4: rc.top4,
        payout_hkd: payout,
        pnl_hkd: pnl,
        settled_at: rc.locked_at || `${rc.meeting_date}T00:00:00Z`,
        record_source: rc.has_pre_race_lock
          ? ("AUTO_PRE_RACE_LOCK" as const)
          : ("OFFICIAL_ARCHIVE" as const),
        can_manual_settle: false,
        archive_detail: {
          banker_no: rc.banker_no,
          banker_name_zh: rc.banker_name_zh,
          banker_odds: rc.banker_odds,
          legs: rc.legs,
          banker_won: rc.banker_won,
          banker_placed: rc.banker_placed,
          qin_1b4l_hit: rc.qin_1b4l_hit,
          qin_1b4l_return: rc.qin_1b4l_return,
          qpl_1b4l_hits: rc.qpl_1b4l_hits,
          qpl_1b4l_return: rc.qpl_1b4l_return,
          tri_1b4l_hit: rc.tri_1b4l_hit,
          tri_1b4l_return: rc.tri_1b4l_return,
          win_div: rc.win_div,
          qin_div: rc.qin_div,
          tri_div: rc.tri_div,
          winner_draw: rc.winner_draw,
          surface: rc.surface,
          distance: rc.distance,
          rail_config: rc.rail_config,
          has_pre_race_lock: rc.has_pre_race_lock,
        },
      };
    });

    const pendingLockEntries = (pendingLockRes.results || []).map((lk) => {
      const legsRaw = JSON.parse(lk.legs_json || "[]") as Array<{ horse_no: number }>;
      const legNos = legsRaw.map((x) => Number(x.horse_no)).filter((n) => n > 0);
      const tickets = build1B4LTickets(lk.banker_no, legNos, 10);
      const stake = tickets.length * 10;
      const meta = cardMeta.get(`${lk.meeting_date}:${lk.race_no}`);
      meetings.add(`${lk.meeting_date}:${lk.venue}`);
      lockedStake += stake;
      return {
        id: synthId--,
        meeting_date: lk.meeting_date,
        venue: lk.venue,
        race_no: Number(lk.race_no),
        race_name_zh: meta?.race_name_zh || `${lk.venue} 第 ${lk.race_no} 場`,
        race_name_en: `${lk.venue} R${lk.race_no}`,
        locked_at: lk.locked_at,
        execution_mode: "T-3m Auto Lock",
        alpha_used: lk.alpha_used ?? 0,
        strategy_type: "VALUE_ANCHOR",
        tickets,
        total_stake_hkd: stake,
        avg_ev: 0,
        status: "LOCKED" as const,
        result_top4: null,
        payout_hkd: null,
        pnl_hkd: null,
        settled_at: null,
        record_source: "AUTO_PRE_RACE_LOCK" as const,
        can_manual_settle: false,
        archive_detail: {
          banker_no: lk.banker_no,
          banker_name_zh: lk.banker_name_zh || "",
          banker_odds: lk.banker_odds,
          legs: legNos,
          banker_won: false,
          banker_placed: false,
          qin_1b4l_hit: false,
          qin_1b4l_return: 0,
          qpl_1b4l_hits: 0,
          qpl_1b4l_return: 0,
          tri_1b4l_hit: false,
          tri_1b4l_return: 0,
          win_div: null,
          qin_div: null,
          tri_div: null,
          winner_draw: null,
          surface: "",
          distance: 0,
          rail_config: "",
          has_pre_race_lock: true,
        },
      };
    });

    const entries = [...manualEntries, ...pendingLockEntries, ...archiveEntries].sort((a, b) => {
      if (a.meeting_date !== b.meeting_date) return a.meeting_date < b.meeting_date ? 1 : -1;
      if (a.race_no !== b.race_no) return b.race_no - a.race_no;
      return b.id - a.id;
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
        manual_entries_count: manualEntries.length,
        live_archive_count: archiveEntries.length + pendingLockEntries.length,
        meetings_count: meetings.size,
        archive_kpis: archive.kpis,
      },
      entries,
    };
  } catch {
    return {
      summary: {
        total_entries: 0,
        locked_count: 0,
        settled_count: 0,
        locked_stake_hkd: 0,
        settled_stake_hkd: 0,
        settled_pnl_hkd: 0,
        settled_roi_pct: 0,
        manual_entries_count: 0,
        live_archive_count: 0,
        meetings_count: 0,
        archive_kpis: null,
      },
      entries: [],
    };
  }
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
  try {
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
  } catch {
    return {};
  }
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
  try {
    const { results } = await db
      .prepare(
        `SELECT horse_no, captured_at, hk_odds, pla_odds, aus_odds
         FROM odds_snapshots
         WHERE meeting_date = ? AND race_no = ?
         ORDER BY id DESC
         LIMIT 260`,
      )
      .bind(meetingDate, raceNo)
      .all<SnapshotRow>();

    const out: Record<number, SnapshotPoint[]> = {};
    const rows = (results || []).slice().reverse();
    for (const r of rows) {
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
  } catch {
    return {};
  }
}

export async function getMeetingSnapshots(
  db: D1Database,
  meetingDate: string,
): Promise<Record<string, SnapshotPoint[]>> {
  try {
    const { results } = await db
      .prepare(
        `SELECT race_no, horse_no, captured_at, hk_odds, pla_odds, aus_odds
         FROM odds_snapshots
         WHERE meeting_date = ?
         ORDER BY id DESC
         LIMIT 1800`,
      )
      .bind(meetingDate)
      .all<SnapshotRow & { race_no: number }>();

    const out: Record<string, SnapshotPoint[]> = {};
    const rows = (results || []).slice().reverse();
    for (const r of rows) {
      if (r.hk_odds === null) continue;
      const key = `${r.race_no}:${r.horse_no}`;
      const arr = out[key] || [];
      arr.push({
        time: r.captured_at,
        hk_odds: r.hk_odds,
        pla_odds: r.pla_odds,
        aus_odds: r.aus_odds,
      });
      out[key] = arr.slice(-18);
    }
    return out;
  } catch {
    return {};
  }
}

export interface HorseAdvancedRow {
  brand_code: string;
  horse_name_zh: string | null;
  runs_parsed: number;
  true_running_style: string | null;
  avg_early_pos_pct: number | null;
  avg_mid_pos_pct: number | null;
  avg_finish_gain: number | null;
  recent_running_positions: string | null;
  avg_early_400m_vs_field: number | null;
  avg_final_400m_s: number | null;
  avg_final_400m_vs_field: number | null;
  avg_last_200m_s: number | null;
  avg_last_200m_fatigue: number | null;
  sectional_runs_count: number;
  bt_date: string | null;
  bt_pos: string | null;
  bt_time: string | null;
  bt_comment_zh: string | null;
  recent_races_json: string | null;
  updated_at: string;
}

export interface SectionalCacheRow {
  race_key: string;
  race_date: string;
  race_no: number;
  distance: number | null;
  median_first_sec: number | null;
  median_final_400m: number | null;
  median_last_200m: number | null;
  entries_json: string;
  fetched_at: string;
}

export async function getAdvancedProfiles(
  db: D1Database,
): Promise<Record<string, HorseAdvancedRow>> {
  try {
    const { results } = await db
      .prepare("SELECT * FROM horse_advanced_profiles ORDER BY updated_at DESC LIMIT 500")
      .all<HorseAdvancedRow>();
    const out: Record<string, HorseAdvancedRow> = {};
    for (const r of results || []) {
      out[r.brand_code] = r;
    }
    return out;
  } catch {
    return {};
  }
}

export async function upsertHorseProfilesBatch(
  db: D1Database,
  rows: Array<{
    brand_code: string;
    horse_name_zh: string | null;
    runs_parsed: number;
    true_running_style: string | null;
    avg_early_pos_pct: number | null;
    avg_mid_pos_pct: number | null;
    avg_finish_gain: number | null;
    recent_running_positions: string;
    recent_races_json: string;
    updated_at: string;
  }>,
): Promise<void> {
  if (!rows.length) return;
  const stmts = rows.map((r) =>
    db
      .prepare(
        `INSERT INTO horse_advanced_profiles (
           brand_code, horse_name_zh, runs_parsed, true_running_style,
           avg_early_pos_pct, avg_mid_pos_pct, avg_finish_gain,
           recent_running_positions, recent_races_json, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(brand_code) DO UPDATE SET
           horse_name_zh = COALESCE(excluded.horse_name_zh, horse_advanced_profiles.horse_name_zh),
           runs_parsed = excluded.runs_parsed,
           true_running_style = COALESCE(excluded.true_running_style, horse_advanced_profiles.true_running_style),
           avg_early_pos_pct = excluded.avg_early_pos_pct,
           avg_mid_pos_pct = excluded.avg_mid_pos_pct,
           avg_finish_gain = excluded.avg_finish_gain,
           recent_running_positions = excluded.recent_running_positions,
           recent_races_json = excluded.recent_races_json,
           updated_at = excluded.updated_at`,
      )
      .bind(
        r.brand_code,
        r.horse_name_zh,
        r.runs_parsed,
        r.true_running_style,
        r.avg_early_pos_pct,
        r.avg_mid_pos_pct,
        r.avg_finish_gain,
        r.recent_running_positions,
        r.recent_races_json,
        r.updated_at,
      ),
  );
  for (let i = 0; i < stmts.length; i += 40) {
    await db.batch(stmts.slice(i, i + 40));
  }
}

export async function getSectionalCacheKeys(db: D1Database): Promise<Set<string>> {
  try {
    const { results } = await db
      .prepare("SELECT race_key FROM race_sectional_cache")
      .all<{ race_key: string }>();
    return new Set((results || []).map((r) => r.race_key));
  } catch {
    return new Set();
  }
}

export async function getSectionalCacheEntries(
  db: D1Database,
  keys: string[],
): Promise<Record<string, SectionalCacheRow>> {
  const out: Record<string, SectionalCacheRow> = {};
  if (!keys.length) return out;
  for (let i = 0; i < keys.length; i += 50) {
    const chunk = keys.slice(i, i + 50);
    const placeholders = chunk.map(() => "?").join(",");
    const { results } = await db
      .prepare(`SELECT * FROM race_sectional_cache WHERE race_key IN (${placeholders})`)
      .bind(...chunk)
      .all<SectionalCacheRow>();
    for (const r of results || []) {
      out[r.race_key] = r;
    }
  }
  return out;
}

export async function upsertSectionalCacheBatch(
  db: D1Database,
  rows: SectionalCacheRow[],
): Promise<void> {
  if (!rows.length) return;
  const stmts = rows.map((r) =>
    db
      .prepare(
        `INSERT OR REPLACE INTO race_sectional_cache (
           race_key, race_date, race_no, distance,
           median_first_sec, median_final_400m, median_last_200m,
           entries_json, fetched_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        r.race_key,
        r.race_date,
        r.race_no,
        r.distance,
        r.median_first_sec,
        r.median_final_400m,
        r.median_last_200m,
        r.entries_json,
        r.fetched_at,
      ),
  );
  for (let i = 0; i < stmts.length; i += 30) {
    await db.batch(stmts.slice(i, i + 30));
  }
}

export async function updateHorseSectionalAggregatesBatch(
  db: D1Database,
  rows: Array<{
    brand_code: string;
    avg_early_400m_vs_field: number | null;
    avg_final_400m_s: number | null;
    avg_final_400m_vs_field: number | null;
    avg_last_200m_s: number | null;
    avg_last_200m_fatigue: number | null;
    sectional_runs_count: number;
  }>,
): Promise<void> {
  if (!rows.length) return;
  const stmts = rows.map((r) =>
    db
      .prepare(
        `UPDATE horse_advanced_profiles
         SET avg_early_400m_vs_field = ?,
             avg_final_400m_s = ?,
             avg_final_400m_vs_field = ?,
             avg_last_200m_s = ?,
             avg_last_200m_fatigue = ?,
             sectional_runs_count = ?
         WHERE brand_code = ?`,
      )
      .bind(
        r.avg_early_400m_vs_field,
        r.avg_final_400m_s,
        r.avg_final_400m_vs_field,
        r.avg_last_200m_s,
        r.avg_last_200m_fatigue,
        r.sectional_runs_count,
        r.brand_code,
      ),
  );
  for (let i = 0; i < stmts.length; i += 50) {
    await db.batch(stmts.slice(i, i + 50));
  }
}

export async function updateHorseBarrierTrialsBatch(
  db: D1Database,
  rows: Array<{
    brand_code: string;
    bt_date: string | null;
    bt_pos: string | null;
    bt_time: string | null;
    bt_comment_zh: string | null;
  }>,
): Promise<void> {
  if (!rows.length) return;
  const stmts = rows.map((r) =>
    db
      .prepare(
        `UPDATE horse_advanced_profiles
         SET bt_date = ?, bt_pos = ?, bt_time = ?, bt_comment_zh = ?
         WHERE brand_code = ?`,
      )
      .bind(r.bt_date, r.bt_pos, r.bt_time, r.bt_comment_zh, r.brand_code),
  );
  for (let i = 0; i < stmts.length; i += 50) {
    await db.batch(stmts.slice(i, i + 50));
  }
}

export async function getSyncMeta(db: D1Database, key: string): Promise<string | null> {
  try {
    const row = await db
      .prepare("SELECT value FROM advanced_sync_meta WHERE key = ?")
      .bind(key)
      .first<{ value: string }>();
    return row?.value ?? null;
  } catch {
    return null;
  }
}

export async function setSyncMeta(db: D1Database, key: string, value: string): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO advanced_sync_meta (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(key, value, now)
    .run();
}

// ============================================================
// v4.0 Permanent Archive: Racecards, Pre-Race Locks,
// Official Results, Performance Tracking & Empirical Bias
// ============================================================

import type {
  DividendsMap,
  EmpiricalBiasSummary,
  FrozenOddsSnapshot,
  LockedLegPick,
  OfficialFinisher,
  OfficialRaceResult,
  PreRaceLock,
  RaceResultEvaluation,
  RawRace,
  SurfaceEmpiricalBias,
} from "./types";

function roundBias(v: number, digits = 3): number {
  const f = Math.pow(10, digits);
  return Math.round(v * f) / f;
}

function clampBias(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export async function upsertMeetingCardArchiveBatch(
  db: D1Database,
  meetingDate: string,
  venue: string,
  races: RawRace[],
  lockedRaceNos: Set<number> = new Set(),
  finishedRaceNos: Set<number> = new Set(),
): Promise<void> {
  const writable = races.filter(
    (r) => r.runners.length > 0 && !lockedRaceNos.has(r.race_no) && !finishedRaceNos.has(r.race_no) && !r.restored_from_archive,
  );
  if (!writable.length) return;
  const now = new Date().toISOString();
  const stmts = writable.map((r) => {
    // Strip transient evaluation/result fields before storing canonical raw race card
    const clean: RawRace = { ...r };
    delete clean.pre_race_lock;
    delete clean.official_result;
    delete clean.result_evaluation;
    delete clean.race_status;
    delete clean.minutes_to_post;
    delete clean.restored_from_archive;
    return db
      .prepare(
        `INSERT INTO meeting_card_archive (
           meeting_date, venue, race_no, race_name_zh, post_time_hkt,
           surface, rail_config, distance, raw_race_json, captured_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(meeting_date, venue, race_no) DO UPDATE SET
           race_name_zh = excluded.race_name_zh,
           post_time_hkt = excluded.post_time_hkt,
           surface = excluded.surface,
           rail_config = excluded.rail_config,
           distance = excluded.distance,
           raw_race_json = excluded.raw_race_json,
           captured_at = excluded.captured_at`,
      )
      .bind(
        meetingDate,
        venue,
        r.race_no,
        r.race_name_zh,
        r.post_time_hkt,
        r.surface,
        r.rail_config,
        r.distance,
        JSON.stringify(clean),
        now,
      );
  });
  for (let i = 0; i < stmts.length; i += 10) {
    await db.batch(stmts.slice(i, i + 10));
  }
}

export async function getMeetingCardArchive(
  db: D1Database,
  meetingDate: string,
  venue: string,
): Promise<Record<number, RawRace>> {
  try {
    const { results } = await db
      .prepare(
        `SELECT race_no, raw_race_json FROM meeting_card_archive
         WHERE meeting_date = ? AND venue = ?
         ORDER BY race_no ASC`,
      )
      .bind(meetingDate, venue)
      .all<{ race_no: number; raw_race_json: string }>();
    const out: Record<number, RawRace> = {};
    for (const r of results || []) {
      try {
        out[Number(r.race_no)] = JSON.parse(r.raw_race_json) as RawRace;
      } catch {
        // skip corrupted row
      }
    }
    return out;
  } catch {
    return {};
  }
}

interface PreRaceLockRow {
  meeting_date: string;
  venue: string;
  race_no: number;
  post_time_hkt: string | null;
  locked_at: string;
  minutes_before_post: number | null;
  lock_source: string;
  banker_no: number | null;
  banker_name_zh: string | null;
  banker_odds: number | null;
  banker_p_final: number | null;
  legs_json: string;
  final_odds_json: string;
  runners_eval_json: string;
  strategy_json: string;
  alpha_used: number | null;
}

function rowToPreRaceLock(r: PreRaceLockRow): PreRaceLock {
  return {
    meeting_date: r.meeting_date,
    venue: r.venue,
    race_no: Number(r.race_no),
    post_time_hkt: r.post_time_hkt || "—",
    locked_at: r.locked_at,
    minutes_before_post: r.minutes_before_post !== null ? Number(r.minutes_before_post) : null,
    lock_source: r.lock_source,
    banker_no: r.banker_no !== null ? Number(r.banker_no) : null,
    banker_name_zh: r.banker_name_zh || "",
    banker_odds: r.banker_odds !== null ? Number(r.banker_odds) : null,
    banker_p_final: r.banker_p_final !== null ? Number(r.banker_p_final) : null,
    legs: JSON.parse(r.legs_json || "[]") as LockedLegPick[],
    final_odds: JSON.parse(r.final_odds_json || '{"win":{},"pla":{}}') as FrozenOddsSnapshot,
    runners_eval: JSON.parse(r.runners_eval_json || "[]"),
    alpha_used: r.alpha_used !== null ? Number(r.alpha_used) : null,
  };
}

export async function getPreRaceLocksForMeeting(
  db: D1Database,
  meetingDate: string,
  venue: string,
): Promise<Record<number, PreRaceLock>> {
  try {
    const { results } = await db
      .prepare(
        `SELECT * FROM race_pre_race_locks WHERE meeting_date = ? AND venue = ? ORDER BY race_no ASC`,
      )
      .bind(meetingDate, venue)
      .all<PreRaceLockRow>();
    const out: Record<number, PreRaceLock> = {};
    for (const r of results || []) {
      out[Number(r.race_no)] = rowToPreRaceLock(r);
    }
    return out;
  } catch {
    return {};
  }
}

export async function upsertPreRaceLock(
  db: D1Database,
  lock: PreRaceLock & { strategy_json?: string },
): Promise<boolean> {
  // INSERT OR IGNORE preserves the immutable pre-race lock forever
  const res = await db
    .prepare(
      `INSERT OR IGNORE INTO race_pre_race_locks (
         meeting_date, venue, race_no, post_time_hkt, locked_at,
         minutes_before_post, lock_source, banker_no, banker_name_zh,
         banker_odds, banker_p_final, legs_json, final_odds_json,
         runners_eval_json, strategy_json, alpha_used
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      lock.meeting_date,
      lock.venue,
      lock.race_no,
      lock.post_time_hkt,
      lock.locked_at,
      lock.minutes_before_post,
      lock.lock_source,
      lock.banker_no,
      lock.banker_name_zh,
      lock.banker_odds,
      lock.banker_p_final,
      JSON.stringify(lock.legs),
      JSON.stringify(lock.final_odds),
      JSON.stringify(lock.runners_eval || []),
      lock.strategy_json || "{}",
      lock.alpha_used,
    )
    .run();
  return (res.meta.changes ?? 0) > 0;
}

interface OfficialResultRow {
  meeting_date: string;
  venue: string;
  race_no: number;
  race_name_zh: string | null;
  surface: string | null;
  rail_config: string | null;
  distance: number | null;
  going_zh: string | null;
  race_class_zh: string | null;
  field_size: number | null;
  top4_json: string;
  finishers_json: string;
  dividends_json: string;
  winner_draw: number | null;
  winner_early_pos: number | null;
  top3_avg_draw_pct: number | null;
  top3_avg_early_pct: number | null;
  sectional_synced: number;
  fetched_at: string;
}

function rowToOfficialResult(r: OfficialResultRow): OfficialRaceResult {
  return {
    meeting_date: r.meeting_date,
    venue: r.venue,
    race_no: Number(r.race_no),
    race_name_zh: r.race_name_zh || "",
    surface: r.surface || "Turf",
    rail_config: r.rail_config || "A",
    distance: Number(r.distance || 1400),
    going_zh: r.going_zh || "好地",
    race_class_zh: r.race_class_zh || "",
    field_size: Number(r.field_size || 0),
    top4: JSON.parse(r.top4_json || "[]") as number[],
    finishers: JSON.parse(r.finishers_json || "[]") as OfficialFinisher[],
    dividends: JSON.parse(r.dividends_json || "{}") as DividendsMap,
    winner_draw: r.winner_draw !== null ? Number(r.winner_draw) : null,
    winner_early_pos: r.winner_early_pos !== null ? Number(r.winner_early_pos) : null,
    top3_avg_draw_pct: r.top3_avg_draw_pct !== null ? Number(r.top3_avg_draw_pct) : null,
    top3_avg_early_pct: r.top3_avg_early_pct !== null ? Number(r.top3_avg_early_pct) : null,
    sectional_synced: Boolean(r.sectional_synced),
    fetched_at: r.fetched_at,
  };
}

export async function getOfficialResultsForMeeting(
  db: D1Database,
  meetingDate: string,
  venue: string,
): Promise<Record<number, OfficialRaceResult>> {
  try {
    const { results } = await db
      .prepare(
        `SELECT * FROM race_official_results WHERE meeting_date = ? AND venue = ? ORDER BY race_no ASC`,
      )
      .bind(meetingDate, venue)
      .all<OfficialResultRow>();
    const out: Record<number, OfficialRaceResult> = {};
    for (const r of results || []) {
      out[Number(r.race_no)] = rowToOfficialResult(r);
    }
    return out;
  } catch {
    return {};
  }
}

export async function upsertOfficialResult(db: D1Database, res: OfficialRaceResult): Promise<void> {
  await db
    .prepare(
      `INSERT INTO race_official_results (
         meeting_date, venue, race_no, race_name_zh, surface, rail_config,
         distance, going_zh, race_class_zh, field_size, top4_json,
         finishers_json, dividends_json, winner_draw, winner_early_pos,
         top3_avg_draw_pct, top3_avg_early_pct, sectional_synced, fetched_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(meeting_date, venue, race_no) DO UPDATE SET
         race_name_zh = excluded.race_name_zh,
         surface = excluded.surface,
         rail_config = excluded.rail_config,
         distance = excluded.distance,
         going_zh = excluded.going_zh,
         race_class_zh = excluded.race_class_zh,
         field_size = excluded.field_size,
         top4_json = excluded.top4_json,
         finishers_json = excluded.finishers_json,
         dividends_json = excluded.dividends_json,
         winner_draw = excluded.winner_draw,
         winner_early_pos = excluded.winner_early_pos,
         top3_avg_draw_pct = excluded.top3_avg_draw_pct,
         top3_avg_early_pct = excluded.top3_avg_early_pct,
         fetched_at = excluded.fetched_at`,
    )
    .bind(
      res.meeting_date,
      res.venue,
      res.race_no,
      res.race_name_zh,
      res.surface,
      res.rail_config,
      res.distance,
      res.going_zh,
      res.race_class_zh,
      res.field_size,
      JSON.stringify(res.top4),
      JSON.stringify(res.finishers),
      JSON.stringify(res.dividends),
      res.winner_draw,
      res.winner_early_pos,
      res.top3_avg_draw_pct,
      res.top3_avg_early_pct,
      res.sectional_synced ? 1 : 0,
      res.fetched_at,
    )
    .run();
}

export async function markResultSectionalSynced(
  db: D1Database,
  meetingDate: string,
  venue: string,
  raceNo: number,
): Promise<void> {
  await db
    .prepare(
      `UPDATE race_official_results SET sectional_synced = 1 WHERE meeting_date = ? AND venue = ? AND race_no = ?`,
    )
    .bind(meetingDate, venue, raceNo)
    .run();
}

interface HistoricalPerfRow {
  meeting_date: string;
  venue: string;
  race_no: number;
  surface: string | null;
  rail_config: string | null;
  distance: number | null;
  has_pre_race_lock: number;
  banker_no: number | null;
  legs_json: string;
  top4_json: string;
  winner_no: number | null;
  winner_win_div: number | null;
  banker_won: number;
  banker_placed: number;
  qin_1b4l_hit: number;
  qin_1b4l_return: number;
  qpl_1b4l_hits: number;
  qpl_1b4l_return: number;
  tri_1b4l_hit: number;
  tri_1b4l_return: number;
  model_logloss: number | null;
  pub_logloss: number | null;
  final_logloss: number | null;
  final_brier: number | null;
  pub_brier: number | null;
  evaluated_at: string;
}

export async function upsertHistoricalPerformance(
  db: D1Database,
  meta: {
    meeting_date: string;
    venue: string;
    race_no: number;
    surface: string;
    rail_config: string;
    distance: number;
  },
  ev: RaceResultEvaluation,
): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO historical_race_performance (
         meeting_date, venue, race_no, surface, rail_config, distance,
         has_pre_race_lock, banker_no, legs_json, top4_json, winner_no,
         winner_win_div, banker_won, banker_placed, qin_1b4l_hit,
         qin_1b4l_return, qpl_1b4l_hits, qpl_1b4l_return, tri_1b4l_hit,
         tri_1b4l_return, model_logloss, pub_logloss, final_logloss,
         final_brier, pub_brier, evaluated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(meeting_date, venue, race_no) DO UPDATE SET
         has_pre_race_lock = excluded.has_pre_race_lock,
         banker_no = excluded.banker_no,
         legs_json = excluded.legs_json,
         top4_json = excluded.top4_json,
         winner_no = excluded.winner_no,
         winner_win_div = excluded.winner_win_div,
         banker_won = excluded.banker_won,
         banker_placed = excluded.banker_placed,
         qin_1b4l_hit = excluded.qin_1b4l_hit,
         qin_1b4l_return = excluded.qin_1b4l_return,
         qpl_1b4l_hits = excluded.qpl_1b4l_hits,
         qpl_1b4l_return = excluded.qpl_1b4l_return,
         tri_1b4l_hit = excluded.tri_1b4l_hit,
         tri_1b4l_return = excluded.tri_1b4l_return,
         model_logloss = excluded.model_logloss,
         pub_logloss = excluded.pub_logloss,
         final_logloss = excluded.final_logloss,
         final_brier = excluded.final_brier,
         pub_brier = excluded.pub_brier,
         evaluated_at = excluded.evaluated_at`,
    )
    .bind(
      meta.meeting_date,
      meta.venue,
      meta.race_no,
      meta.surface,
      meta.rail_config,
      meta.distance,
      ev.has_pre_race_lock ? 1 : 0,
      ev.banker_no,
      JSON.stringify(ev.legs),
      JSON.stringify(ev.top4),
      ev.winner_no,
      ev.winner_win_div,
      ev.banker_won ? 1 : 0,
      ev.banker_placed ? 1 : 0,
      ev.qin_1b4l_hit ? 1 : 0,
      ev.qin_1b4l_return,
      ev.qpl_1b4l_hits,
      ev.qpl_1b4l_return,
      ev.tri_1b4l_hit ? 1 : 0,
      ev.tri_1b4l_return,
      ev.model_logloss,
      ev.pub_logloss,
      ev.final_logloss,
      ev.final_brier,
      ev.pub_brier,
      now,
    )
    .run();
}

export async function getPerformanceForMeeting(
  db: D1Database,
  meetingDate: string,
  venue: string,
): Promise<Record<number, RaceResultEvaluation>> {
  try {
    const { results } = await db
      .prepare(
        `SELECT * FROM historical_race_performance WHERE meeting_date = ? AND venue = ? ORDER BY race_no ASC`,
      )
      .bind(meetingDate, venue)
      .all<HistoricalPerfRow>();
    const out: Record<number, RaceResultEvaluation> = {};
    for (const r of results || []) {
      out[Number(r.race_no)] = {
        has_pre_race_lock: Boolean(r.has_pre_race_lock),
        banker_no: r.banker_no !== null ? Number(r.banker_no) : null,
        legs: JSON.parse(r.legs_json || "[]") as number[],
        top4: JSON.parse(r.top4_json || "[]") as number[],
        winner_no: r.winner_no !== null ? Number(r.winner_no) : null,
        winner_win_div: r.winner_win_div !== null ? Number(r.winner_win_div) : null,
        banker_won: Boolean(r.banker_won),
        banker_placed: Boolean(r.banker_placed),
        qin_1b4l_hit: Boolean(r.qin_1b4l_hit),
        qin_1b4l_return: Number(r.qin_1b4l_return || 0),
        qpl_1b4l_hits: Number(r.qpl_1b4l_hits || 0),
        qpl_1b4l_return: Number(r.qpl_1b4l_return || 0),
        tri_1b4l_hit: Boolean(r.tri_1b4l_hit),
        tri_1b4l_return: Number(r.tri_1b4l_return || 0),
        model_logloss: r.model_logloss !== null ? Number(r.model_logloss) : null,
        pub_logloss: r.pub_logloss !== null ? Number(r.pub_logloss) : null,
        final_logloss: r.final_logloss !== null ? Number(r.final_logloss) : null,
        final_brier: r.final_brier !== null ? Number(r.final_brier) : null,
        pub_brier: r.pub_brier !== null ? Number(r.pub_brier) : null,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export async function getEmpiricalTrackBiasStats(
  db: D1Database,
  meetingDate: string,
  venue: string,
): Promise<EmpiricalBiasSummary> {
  const emptySurf = (s: string): SurfaceEmpiricalBias => ({
    today_n: 0,
    hist_n: 0,
    raw_today_rail: 0,
    raw_today_pace: 0,
    raw_hist_rail: 0,
    raw_hist_pace: 0,
    theta_rail: 0,
    theta_pace: 0,
    note_zh: `${s} 尚無完場樣本，暫以中性基準 0.00 運作`,
    note_en: `${s}: no finished sample yet (neutral prior 0.00)`,
  });

  try {
    const { results } = await db
      .prepare(
        `SELECT meeting_date, venue, surface, rail_config, top3_avg_draw_pct, top3_avg_early_pct
         FROM race_official_results
         WHERE venue = ? AND top3_avg_draw_pct IS NOT NULL
         ORDER BY meeting_date DESC, race_no DESC
         LIMIT 200`,
      )
      .bind(venue)
      .all<{
        meeting_date: string;
        venue: string;
        surface: string;
        rail_config: string;
        top3_avg_draw_pct: number | null;
        top3_avg_early_pct: number | null;
      }>();

    const rows = results || [];
    const buildForSurface = (surface: "Turf" | "AWT"): SurfaceEmpiricalBias => {
      const todayRows = rows.filter((r) => r.meeting_date === meetingDate && (r.surface || "Turf") === surface);
      const histRows = rows.filter((r) => r.meeting_date < meetingDate && (r.surface || "Turf") === surface);
      const calcRaw = (arr: typeof rows) => {
        if (!arr.length) return { rail: 0, pace: 0 };
        const drawMean =
          arr.reduce((s, r) => s + Number(r.top3_avg_draw_pct ?? 0.5), 0) / arr.length;
        const earlyArr = arr.filter((r) => r.top3_avg_early_pct !== null);
        const earlyMean = earlyArr.length
          ? earlyArr.reduce((s, r) => s + Number(r.top3_avg_early_pct ?? 0.5), 0) / earlyArr.length
          : 0.5;
        // Positive rail = inside draw advantage (avg draw pct < 0.5)
        // Positive pace = front-runner advantage (avg early pct < 0.5)
        return {
          rail: clampBias((0.5 - drawMean) * 2.2, -1, 1),
          pace: clampBias((0.5 - earlyMean) * 2.0, -1, 1),
        };
      };
      const tRaw = calcRaw(todayRows);
      const hRaw = calcRaw(histRows);
      const nT = todayRows.length;
      const nH = histRows.length;
      const tRail = clampBias(tRaw.rail * (nT / (nT + 6)), -0.45, 0.45);
      const tPace = clampBias(tRaw.pace * (nT / (nT + 6)), -0.45, 0.45);
      const hRail = clampBias(hRaw.rail * (nH / (nH + 20)), -0.25, 0.25);
      const hPace = clampBias(hRaw.pace * (nH / (nH + 20)), -0.25, 0.25);
      const rail = roundBias(clampBias(tRail + hRail, -0.55, 0.55), 3);
      const pace = roundBias(clampBias(tPace + hPace, -0.55, 0.55), 3);
      const label = surface === "AWT" ? "泥地 AWT" : "草地";
      const noteZh =
        nT === 0 && nH === 0
          ? `${label} 尚無完場樣本，暫以中性基準運作`
          : `${label} 實測偏差（今日 ${nT} 場 · 歷史 ${nH} 場）：內外欄 ${rail >= 0 ? "+" : ""}${rail.toFixed(2)} · 步速 ${pace >= 0 ? "+" : ""}${pace.toFixed(2)}`;
      const noteEn =
        nT === 0 && nH === 0
          ? `${surface}: no finished sample yet`
          : `${surface} empirical (today ${nT} · hist ${nH}): rail ${rail >= 0 ? "+" : ""}${rail.toFixed(2)} · pace ${pace >= 0 ? "+" : ""}${pace.toFixed(2)}`;
      return {
        today_n: nT,
        hist_n: nH,
        raw_today_rail: roundBias(tRaw.rail, 3),
        raw_today_pace: roundBias(tRaw.pace, 3),
        raw_hist_rail: roundBias(hRaw.rail, 3),
        raw_hist_pace: roundBias(hRaw.pace, 3),
        theta_rail: rail,
        theta_pace: pace,
        note_zh: noteZh,
        note_en: noteEn,
      };
    };

    const turf = buildForSurface("Turf");
    const awt = buildForSurface("AWT");
    return {
      Turf: turf,
      AWT: awt,
      total_today_finished: turf.today_n + awt.today_n,
      total_hist_archived: turf.hist_n + awt.hist_n,
    };
  } catch {
    return {
      Turf: emptySurf("草地"),
      AWT: emptySurf("泥地 AWT"),
      total_today_finished: 0,
      total_hist_archived: 0,
    };
  }
}

export async function getResultsArchiveSummary(db: D1Database, limitRaces = 120) {
  try {
    const [{ results: perfRows }, { results: resRows }, { results: lockRows }] = await Promise.all([
      db
        .prepare(
          `SELECT * FROM historical_race_performance
           ORDER BY meeting_date DESC, race_no DESC
           LIMIT ?`,
        )
        .bind(limitRaces)
        .all<HistoricalPerfRow>(),
      db
        .prepare(
          `SELECT meeting_date, venue, race_no, race_name_zh, surface, rail_config,
                  distance, field_size, top4_json, dividends_json, winner_draw,
                  top3_avg_draw_pct, top3_avg_early_pct, sectional_synced, fetched_at
           FROM race_official_results
           ORDER BY meeting_date DESC, race_no DESC
           LIMIT ?`,
        )
        .bind(limitRaces)
        .all<{
          meeting_date: string;
          venue: string;
          race_no: number;
          race_name_zh: string | null;
          surface: string | null;
          rail_config: string | null;
          distance: number | null;
          field_size: number | null;
          top4_json: string;
          dividends_json: string;
          winner_draw: number | null;
          top3_avg_draw_pct: number | null;
          top3_avg_early_pct: number | null;
          sectional_synced: number;
          fetched_at: string;
        }>(),
      db
        .prepare(
          `SELECT meeting_date, venue, race_no, banker_no, banker_name_zh, banker_odds,
                  legs_json, minutes_before_post, locked_at
           FROM race_pre_race_locks
           ORDER BY meeting_date DESC, race_no DESC
           LIMIT ?`,
        )
        .bind(limitRaces)
        .all<{
          meeting_date: string;
          venue: string;
          race_no: number;
          banker_no: number | null;
          banker_name_zh: string | null;
          banker_odds: number | null;
          legs_json: string;
          minutes_before_post: number | null;
          locked_at: string;
        }>(),
    ]);

    const resMap = new Map<string, NonNullable<typeof resRows>[number]>();
    for (const r of resRows || []) resMap.set(`${r.meeting_date}:${r.venue}:${r.race_no}`, r);
    const lockMap = new Map<string, NonNullable<typeof lockRows>[number]>();
    for (const l of lockRows || []) lockMap.set(`${l.meeting_date}:${l.venue}:${l.race_no}`, l);

    const perfs = perfRows || [];
    const meetings = new Set<string>();
    let lockedCount = 0;
    let bankerWins = 0;
    let bankerPlaces = 0;
    let qinHits = 0;
    let qinReturn = 0;
    let qplHits = 0;
    let qplReturn = 0;
    let triHits = 0;
    let triReturn = 0;
    let finalLlSum = 0;
    let pubLlSum = 0;
    let llCount = 0;
    let finalBrierSum = 0;
    let pubBrierSum = 0;
    let brierCount = 0;

    const races = perfs.map((p) => {
      const k = `${p.meeting_date}:${p.venue}:${p.race_no}`;
      meetings.add(`${p.meeting_date}:${p.venue}`);
      const rm = resMap.get(k);
      const lm = lockMap.get(k);
      const divs = rm ? (JSON.parse(rm.dividends_json || "{}") as DividendsMap) : {};
      const top4 = JSON.parse(p.top4_json || "[]") as number[];
      const legs = JSON.parse(p.legs_json || "[]") as number[];

      if (p.has_pre_race_lock) lockedCount++;
      if (p.banker_won) bankerWins++;
      if (p.banker_placed) bankerPlaces++;
      if (p.qin_1b4l_hit) qinHits++;
      qinReturn += Number(p.qin_1b4l_return || 0);
      qplHits += Number(p.qpl_1b4l_hits || 0);
      qplReturn += Number(p.qpl_1b4l_return || 0);
      if (p.tri_1b4l_hit) triHits++;
      triReturn += Number(p.tri_1b4l_return || 0);
      if (p.final_logloss !== null && p.pub_logloss !== null) {
        finalLlSum += Number(p.final_logloss);
        pubLlSum += Number(p.pub_logloss);
        llCount++;
      }
      if (p.final_brier !== null && p.pub_brier !== null) {
        finalBrierSum += Number(p.final_brier);
        pubBrierSum += Number(p.pub_brier);
        brierCount++;
      }

      return {
        meeting_date: p.meeting_date,
        venue: p.venue,
        race_no: Number(p.race_no),
        race_name_zh: rm?.race_name_zh || `第 ${p.race_no} 場`,
        surface: p.surface || rm?.surface || "Turf",
        rail_config: p.rail_config || rm?.rail_config || "A",
        distance: Number(p.distance || rm?.distance || 1400),
        sectional_synced: Boolean(rm?.sectional_synced),
        has_pre_race_lock: Boolean(p.has_pre_race_lock),
        locked_at: lm?.locked_at || null,
        minutes_before_post: lm?.minutes_before_post ?? null,
        banker_no: p.banker_no !== null ? Number(p.banker_no) : null,
        banker_name_zh: lm?.banker_name_zh || "",
        banker_odds: lm?.banker_odds ?? null,
        legs,
        top4,
        winner_no: p.winner_no !== null ? Number(p.winner_no) : null,
        winner_draw: rm?.winner_draw ?? null,
        banker_won: Boolean(p.banker_won),
        banker_placed: Boolean(p.banker_placed),
        qin_1b4l_hit: Boolean(p.qin_1b4l_hit),
        qin_1b4l_return: Number(p.qin_1b4l_return || 0),
        qpl_1b4l_hits: Number(p.qpl_1b4l_hits || 0),
        qpl_1b4l_return: Number(p.qpl_1b4l_return || 0),
        tri_1b4l_hit: Boolean(p.tri_1b4l_hit),
        tri_1b4l_return: Number(p.tri_1b4l_return || 0),
        win_div: divs.WIN?.[0]?.dividend ?? p.winner_win_div ?? null,
        qin_div: divs.QIN?.[0]?.dividend ?? null,
        tri_div: divs.TRI?.[0]?.dividend ?? null,
        qtt_div: divs.QTT?.[0]?.dividend ?? null,
        final_logloss: p.final_logloss !== null ? Number(p.final_logloss) : null,
        pub_logloss: p.pub_logloss !== null ? Number(p.pub_logloss) : null,
      };
    });

    const n = perfs.length;
    const qinCost = n * 40; // 4 combos × $10
    const qplCost = n * 40; // 4 combos × $10
    const triCost = n * 60; // C(4,2)=6 combos × $10
    return {
      total_archived_races: n,
      total_meetings: meetings.size,
      pre_race_locked_races: lockedCount,
      kpis: {
        banker_win_pct: n > 0 ? roundBias((bankerWins / n) * 100, 1) : 0,
        banker_place_pct: n > 0 ? roundBias((bankerPlaces / n) * 100, 1) : 0,
        qin_hits: qinHits,
        qin_stake_hkd: qinCost,
        qin_return_hkd: Math.round(qinReturn * 10) / 10,
        qin_roi_pct: qinCost > 0 ? roundBias(((qinReturn - qinCost) / qinCost) * 100, 1) : 0,
        qpl_hits: qplHits,
        qpl_stake_hkd: qplCost,
        qpl_return_hkd: Math.round(qplReturn * 10) / 10,
        qpl_roi_pct: qplCost > 0 ? roundBias(((qplReturn - qplCost) / qplCost) * 100, 1) : 0,
        tri_hits: triHits,
        tri_stake_hkd: triCost,
        tri_return_hkd: Math.round(triReturn * 10) / 10,
        tri_roi_pct: triCost > 0 ? roundBias(((triReturn - triCost) / triCost) * 100, 1) : 0,
        final_logloss: llCount > 0 ? roundBias(finalLlSum / llCount, 4) : null,
        pub_logloss: llCount > 0 ? roundBias(pubLlSum / llCount, 4) : null,
        final_brier: brierCount > 0 ? roundBias(finalBrierSum / brierCount, 4) : null,
        pub_brier: brierCount > 0 ? roundBias(pubBrierSum / brierCount, 4) : null,
      },
      races,
    };
  } catch {
    return {
      total_archived_races: 0,
      total_meetings: 0,
      pre_race_locked_races: 0,
      kpis: {
        banker_win_pct: 0,
        banker_place_pct: 0,
        qin_hits: 0,
        qin_stake_hkd: 0,
        qin_return_hkd: 0,
        qin_roi_pct: 0,
        qpl_hits: 0,
        qpl_stake_hkd: 0,
        qpl_return_hkd: 0,
        qpl_roi_pct: 0,
        tri_hits: 0,
        tri_stake_hkd: 0,
        tri_return_hkd: 0,
        tri_roi_pct: 0,
        final_logloss: null,
        pub_logloss: null,
        final_brier: null,
        pub_brier: null,
      },
      races: [],
    };
  }
}

export async function autoSettleLedgerByRace(
  db: D1Database,
  meetingDate: string,
  raceNo: number,
  top4: number[],
  dividends: DividendsMap,
): Promise<number> {
  if (top4.length < 2) return 0;
  try {
    const { results } = await db
      .prepare(
        `SELECT * FROM t2m_audit_ledger WHERE meeting_date = ? AND race_no = ? AND status = 'LOCKED'`,
      )
      .bind(meetingDate, raceNo)
      .all<LedgerRow>();
    const locked = results || [];
    if (!locked.length) return 0;

    const first = top4[0];
    const second = top4[1];
    const winDiv = dividends.WIN?.find((d) => d.nums[0] === first)?.dividend;
    const qinPair = [Math.min(first, second), Math.max(first, second)].join(",");
    const qinDiv = dividends.QIN?.find(
      (d) =>
        d.nums.length === 2 &&
        [Math.min(d.nums[0], d.nums[1]), Math.max(d.nums[0], d.nums[1])].join(",") === qinPair,
    )?.dividend;
    const fctDiv = dividends.FCT?.find((d) => d.nums[0] === first && d.nums[1] === second)?.dividend;
    const settledAt = new Date().toISOString();

    for (const row of locked) {
      const tickets = JSON.parse(row.tickets_json || "[]") as PortfolioTicket[];
      const totalStake = Number(row.total_stake_hkd);
      let payout = 0;
      for (const t of tickets) {
        const stake = Number(t.stake_hkd || t.preview_stake_hkd || 0);
        if (stake <= 0) continue;
        const nos = t.horse_nos || [];
        const fallbackOdds = Number(t.odds || 0);
        if (t.pool === "WIN" && nos.length === 1 && nos[0] === first) {
          payout += stake * (winDiv ? winDiv / 10 : fallbackOdds);
        } else if (
          t.pool === "QIN" &&
          nos.length === 2 &&
          ((nos[0] === first && nos[1] === second) || (nos[0] === second && nos[1] === first))
        ) {
          payout += stake * (qinDiv ? qinDiv / 10 : fallbackOdds);
        } else if (t.pool === "FCT" && nos.length === 2 && nos[0] === first && nos[1] === second) {
          payout += stake * (fctDiv ? fctDiv / 10 : fallbackOdds);
        }
      }
      payout = Math.round(payout * 10) / 10;
      const pnl = Math.round((payout - totalStake) * 10) / 10;
      await db
        .prepare(
          `UPDATE t2m_audit_ledger
           SET status = 'SETTLED', result_top4_json = ?, payout_hkd = ?, pnl_hkd = ?, settled_at = ?
           WHERE id = ?`,
        )
        .bind(JSON.stringify(top4), payout, pnl, settledAt, row.id)
        .run();
    }
    return locked.length;
  } catch {
    return 0;
  }
}

export async function isD1Available(db: D1Database): Promise<boolean> {
  try {
    // Must read at least 1 row so Cloudflare D1's daily row-read quota (code 7500) is detected accurately.
    await db.prepare("SELECT race_no FROM race_official_results LIMIT 1").first();
    return true;
  } catch {
    return false;
  }
}

export async function getHistoricalBiasRows(
  db: D1Database,
  meetingDate: string,
  venue: string,
): Promise<
  Array<{
    meeting_date: string;
    venue: string;
    surface: string;
    distance: number | null;
    top3_avg_draw_pct: number | null;
    top3_avg_early_pct: number | null;
  }>
> {
  try {
    const { results } = await db
      .prepare(
        `SELECT meeting_date, venue, surface, distance, top3_avg_draw_pct, top3_avg_early_pct
         FROM race_official_results
         WHERE venue = ? AND meeting_date < ? AND top3_avg_draw_pct IS NOT NULL
         ORDER BY meeting_date DESC
         LIMIT 120`,
      )
      .bind(venue, meetingDate)
      .all<{
        meeting_date: string;
        venue: string;
        surface: string;
        distance: number | null;
        top3_avg_draw_pct: number | null;
        top3_avg_early_pct: number | null;
      }>();
    return results || [];
  } catch {
    return [];
  }
}

export interface ArchivedMeetingSummary {
  meeting_date: string;
  venue: string;
  venue_zh: string;
  total_races: number;
  finished_races: number;
  locked_races: number;
}

export async function listArchivedMeetings(db: D1Database): Promise<ArchivedMeetingSummary[]> {
  try {
    const [{ results: cardRows }, { results: resRows }, { results: lockRows }] = await Promise.all([
      db
        .prepare(
          `SELECT meeting_date, venue, COUNT(*) AS cnt
           FROM meeting_card_archive
           GROUP BY meeting_date, venue
           ORDER BY meeting_date DESC, venue ASC
           LIMIT 60`,
        )
        .all<{ meeting_date: string; venue: string; cnt: number }>(),
      db
        .prepare(
          `SELECT meeting_date, venue, COUNT(*) AS cnt
           FROM race_official_results
           GROUP BY meeting_date, venue`,
        )
        .all<{ meeting_date: string; venue: string; cnt: number }>(),
      db
        .prepare(
          `SELECT meeting_date, venue, COUNT(*) AS cnt
           FROM race_pre_race_locks
           GROUP BY meeting_date, venue`,
        )
        .all<{ meeting_date: string; venue: string; cnt: number }>(),
    ]);

    const finMap = new Map<string, number>();
    for (const r of resRows || []) finMap.set(`${r.meeting_date}:${r.venue}`, Number(r.cnt));
    const lockMap = new Map<string, number>();
    for (const l of lockRows || []) lockMap.set(`${l.meeting_date}:${l.venue}`, Number(l.cnt));

    const merged = new Map<string, ArchivedMeetingSummary>();
    for (const c of cardRows || []) {
      const k = `${c.meeting_date}:${c.venue}`;
      merged.set(k, {
        meeting_date: c.meeting_date,
        venue: c.venue,
        venue_zh: c.venue === "HV" ? "跑馬地" : "沙田",
        total_races: Number(c.cnt),
        finished_races: finMap.get(k) ?? 0,
        locked_races: lockMap.get(k) ?? 0,
      });
    }
    // Include meetings present in official results even if card archive had fewer rows
    for (const r of resRows || []) {
      const k = `${r.meeting_date}:${r.venue}`;
      if (!merged.has(k)) {
        merged.set(k, {
          meeting_date: r.meeting_date,
          venue: r.venue,
          venue_zh: r.venue === "HV" ? "跑馬地" : "沙田",
          total_races: Number(r.cnt),
          finished_races: Number(r.cnt),
          locked_races: lockMap.get(k) ?? 0,
        });
      }
    }

    return Array.from(merged.values()).sort((a, b) => {
      if (a.meeting_date !== b.meeting_date) return a.meeting_date < b.meeting_date ? 1 : -1;
      return a.venue.localeCompare(b.venue);
    });
  } catch {
    return [];
  }
}

export async function listIncompleteArchivedRaces(
  db: D1Database,
  beforeIsoDate: string,
  limit = 2,
): Promise<Array<{ meeting_date: string; venue: string; race_no: number; raw_race_json: string }>> {
  try {
    const { results } = await db
      .prepare(
        `SELECT c.meeting_date, c.venue, c.race_no, c.raw_race_json
         FROM meeting_card_archive c
         LEFT JOIN race_official_results r
           ON c.meeting_date = r.meeting_date AND c.venue = r.venue AND c.race_no = r.race_no
         WHERE c.meeting_date < ? AND r.race_no IS NULL
         ORDER BY c.meeting_date DESC, c.race_no ASC
         LIMIT ?`,
      )
      .bind(beforeIsoDate, limit)
      .all<{ meeting_date: string; venue: string; race_no: number; raw_race_json: string }>();
    return results || [];
  } catch {
    return [];
  }
}
