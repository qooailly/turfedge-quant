import { Lang } from './types';

export function t(lang: Lang, zh: string, en: string): string {
  return lang === 'zh' ? zh : en;
}

export function fmtPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  return `${(v * 100).toFixed(digits)}%`;
}

export function fmtOdds(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  return v.toFixed(1);
}

export function fmtEv(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  return v.toFixed(2);
}

export function fmtHkd(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  const sign = v < 0 ? '-' : '';
  return `${sign}$${Math.round(Math.abs(v)).toLocaleString('en-US')}`;
}

export const STYLE_LABELS: Record<string, { zh: string; en: string }> = {
  SPD: { zh: '放頭', en: 'Lead' },
  OP: { zh: '前置', en: 'Stalk' },
  EP: { zh: '跟前', en: 'Handy' },
  PCK: { zh: '中置', en: 'Mid' },
  LP: { zh: '後上', en: 'Off' },
  C: { zh: '留後', en: 'Closer' },
};

export const STRATEGY_LABELS: Record<string, { zh: string; en: string }> = {
  FADE_FAV_VALUE_ANCHOR: { zh: '自動飛大熱 · 值博膽', en: 'Fade Fav · Value Anchor' },
  VALUE_ANCHOR: { zh: '值博膽組合', en: 'Value Anchor' },
  ANCHORLESS_PORTFOLIO: { zh: '無單膽分散組合', en: 'Anchorless EV Basket' },
  PASS_NO_EDGE: { zh: '無正 EV · 觀望 Pass', en: 'No Edge · Pass' },
};

export const FACTOR_LABELS: Record<string, { zh: string; en: string }> = {
  base_form_vs_par: { zh: '班次往績對比標準', en: 'Recent Form vs Par' },
  lifecycle_conditioning: { zh: '馬齡／休賽／體重／獸醫', en: 'Lifecycle & Vet' },
  discrete_v1_triggers: { zh: '香港規律觸發器', en: 'HK Discrete Triggers' },
  orthogonal_residuals_net: { zh: '路程／場地／掛牌殘差', en: 'Dist / Surf / Going Res.' },
  spatial_rail_map_adj: { zh: '檔位＋移欄＋即日偏差', en: 'Draw / Rail / Live Bias' },
  drafting_incident_adj: { zh: '三疊望空／受阻寬恕', en: 'Drafting & Incident Adj.' },
  connection_surface_delta: { zh: '騎練場地協同效率', en: 'Jockey × Trainer Delta' },
};
