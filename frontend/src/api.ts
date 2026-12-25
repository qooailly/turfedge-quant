import {
  BacktestResponse,
  LedgerResponse,
  MeetingQueryParams,
  MeetingResponse,
} from './types';

let lastMeetingEtag: string | null = null;
let lastMeetingKey: string | null = null;
let lastMeetingData: MeetingResponse | null = null;

export interface MeetingFetchResult {
  data: MeetingResponse;
  etag: string | null;
  status: number;
  cacheHeader: string | null;
}

export async function fetchMeeting(params: MeetingQueryParams): Promise<MeetingFetchResult> {
  const qs = new URLSearchParams({
    mode: params.mode,
    bankroll: String(params.bankroll),
    daily_cap: String(params.daily_cap),
    kelly: String(params.kelly),
    rebate: String(params.rebate),
    min_ev: String(params.min_ev),
    turf_rail: String(params.turf_rail),
    turf_pace: String(params.turf_pace),
    awt_rail: String(params.awt_rail),
    awt_pace: String(params.awt_pace),
    exclude_pc: String(Boolean(params.exclude_pc)),
  });
  if (params.meeting_date) qs.set('meeting_date', params.meeting_date);
  if (params.venue) qs.set('venue', params.venue);
  const key = qs.toString();
  const headers: Record<string, string> = {};
  if (lastMeetingKey === key && lastMeetingEtag) {
    headers['If-None-Match'] = lastMeetingEtag;
  }

  const res = await fetch(`/api/meeting?${key}`, { headers });
  const etag = res.headers.get('etag');
  const cacheHeader = res.headers.get('x-cache');

  if (res.status === 304 && lastMeetingData) {
    return {
      data: lastMeetingData,
      etag: etag || lastMeetingEtag,
      status: 304,
      cacheHeader: cacheHeader || '304',
    };
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: Failed to load meeting`);
  }
  const data: MeetingResponse = await res.json();
  lastMeetingKey = key;
  lastMeetingEtag = etag;
  lastMeetingData = data;
  return { data, etag, status: res.status, cacheHeader };
}

export async function fetchMeetingsHistory(): Promise<import('./types').MeetingsHistoryResponse> {
  const res = await fetch('/api/meetings/history');
  if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to load meetings history`);
  return res.json();
}

export interface RaceLiveOddsResult {
  ok: boolean;
  race_no: number;
  frozen: boolean;
  needs_full_refresh: boolean;
  cache_hit?: boolean;
  race_status?: string;
  minutes_to_post?: number | null;
  odds_updated_at: string;
  hkjc_last_update?: string | null;
  race?: MeetingResponse['races'][number];
}

export async function fetchRaceLiveOdds(
  raceNo: number,
  params: MeetingQueryParams,
): Promise<RaceLiveOddsResult> {
  const qs = new URLSearchParams({
    mode: params.mode,
    bankroll: String(params.bankroll),
    daily_cap: String(params.daily_cap),
    kelly: String(params.kelly),
    rebate: String(params.rebate),
    min_ev: String(params.min_ev),
    turf_rail: String(params.turf_rail),
    turf_pace: String(params.turf_pace),
    awt_rail: String(params.awt_rail),
    awt_pace: String(params.awt_pace),
    exclude_pc: String(Boolean(params.exclude_pc)),
  });
  const res = await fetch(`/api/race/${raceNo}/odds?${qs.toString()}`);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: Failed to refresh race ${raceNo} odds`);
  }
  return res.json();
}

export async function fetchBacktest(): Promise<BacktestResponse> {
  const res = await fetch('/api/backtest');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchLedger(): Promise<LedgerResponse> {
  const res = await fetch('/api/audit-ledger');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export function getAdminHeaders(token: string): Record<string, string> {
  return token.trim() ? { 'X-Admin-Token': token.trim() } : {};
}

export async function postAdminSyncLive(token: string): Promise<{ ok: boolean; status: number; detail?: string; version?: number }> {
  const res = await fetch('/api/admin/sync/live', {
    method: 'POST',
    headers: getAdminHeaders(token),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: `HTTP ${res.status}` }));
    return { ok: false, status: res.status, detail: err.detail };
  }
  const data = await res.json();
  return { ok: true, status: res.status, version: data.version };
}

export async function postAdminSyncFull(token: string): Promise<{ ok: boolean; status: number; detail?: string; version?: number }> {
  const res = await fetch('/api/admin/sync/full', {
    method: 'POST',
    headers: getAdminHeaders(token),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: `HTTP ${res.status}` }));
    return { ok: false, status: res.status, detail: err.detail };
  }
  const data = await res.json();
  return { ok: true, status: res.status, version: data.version };
}

export async function postAdminSyncAdvanced(token: string): Promise<{
  ok: boolean;
  status: number;
  detail?: string;
  phase?: string;
  fetched?: number;
  remaining?: number;
  coverage?: {
    total_runners: number;
    history_parsed: number;
    sectional_synced: number;
    barrier_trials_matched: number;
  };
}> {
  const res = await fetch('/api/admin/sync/advanced', {
    method: 'POST',
    headers: getAdminHeaders(token),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: `HTTP ${res.status}` }));
    return { ok: false, status: res.status, detail: err.detail };
  }
  const data = await res.json();
  return {
    ok: true,
    status: res.status,
    phase: data.phase,
    fetched: data.fetched,
    remaining: data.remaining,
    coverage: data.coverage,
  };
}

export async function postLockT2m(
  raceNo: number,
  params: MeetingQueryParams,
  token: string,
): Promise<{ ok: boolean; status: number; detail?: string; tickets_locked?: number }> {
  const res = await fetch(`/api/admin/lock-t2m/${raceNo}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAdminHeaders(token),
    },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: `HTTP ${res.status}` }));
    return { ok: false, status: res.status, detail: err.detail };
  }
  const data = await res.json();
  return { ok: true, status: res.status, tickets_locked: data.tickets_locked };
}

export async function postSettleLock(
  lockId: number,
  top4: number[] | null,
  token: string,
): Promise<{ ok: boolean; status: number; detail?: string; settlement?: any }> {
  const res = await fetch(`/api/admin/settle/${lockId}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAdminHeaders(token),
    },
    body: JSON.stringify({ top4 }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: `HTTP ${res.status}` }));
    return { ok: false, status: res.status, detail: err.detail };
  }
  const data = await res.json();
  return { ok: true, status: res.status, settlement: data.settlement };
}

export async function postUploadCsv(
  file: File,
  token: string,
): Promise<{ ok: boolean; status: number; detail?: string; rows_applied?: number }> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch('/api/admin/upload-csv', {
    method: 'POST',
    headers: getAdminHeaders(token),
    body: form,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: `HTTP ${res.status}` }));
    return { ok: false, status: res.status, detail: err.detail };
  }
  const data = await res.json();
  return { ok: true, status: res.status, rows_applied: data.rows_applied };
}

export async function fetchResultsArchive(): Promise<import('./types').ResultsArchiveResponse> {
  const res = await fetch('/api/results-archive');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function postAdminSyncLifecycle(token: string): Promise<{
  ok: boolean;
  status: number;
  detail?: string;
  locked_races?: number[];
  results_captured?: number[];
  sectionals_synced?: number[];
  ledger_settled?: number;
}> {
  const res = await fetch('/api/admin/sync/lifecycle', {
    method: 'POST',
    headers: getAdminHeaders(token),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: `HTTP ${res.status}` }));
    return { ok: false, status: res.status, detail: err.detail };
  }
  const data = await res.json();
  return {
    ok: true,
    status: res.status,
    locked_races: data.locked_races,
    results_captured: data.results_captured,
    sectionals_synced: data.sectionals_synced,
    ledger_settled: data.ledger_settled,
  };
}
