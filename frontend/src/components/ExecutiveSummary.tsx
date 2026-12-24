import React, { useMemo, useState } from 'react';
import { Copy, FileText, Layers, Printer, Server, Sparkles, Trophy, X } from 'lucide-react';
import { fmtEv, fmtHkd, fmtOdds, fmtPct, STRATEGY_LABELS, t } from '../i18n';
import { DeploymentPick, Lang, MeetingResponse, TrioLegDeployment, WinLegDeployment } from '../types';
import { buildCantoneseFullDayCard } from '../utils/cantoneseCardExport';

interface ExecutiveSummaryProps {
  meeting: MeetingResponse;
  lastEtag: string | null;
  lastCacheHeader: string | null;
  lang: Lang;
  onSelectRace: (raceNo: number) => void;
  onOpenBetBuilder?: (raceNo: number) => void;
  onToast?: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

const fmtPickShort = (p: DeploymentPick, lang: Lang) =>
  `#${p.horse_no} ${lang === 'zh' ? p.horse_name_zh : p.horse_name}`;

export const ExecutiveSummary: React.FC<ExecutiveSummaryProps> = ({
  meeting,
  lastEtag,
  lastCacheHeader,
  lang,
  onSelectRace,
  onOpenBetBuilder,
  onToast,
}) => {
  const s = meeting.meeting_summary;
  const dep = meeting.meeting_deployment;
  const [sixUpMode, setSixUpMode] = useState<'compact' | 'standard' | 'sixd'>('compact');
  const [multiTab, setMultiTab] = useState<'DT' | 'TBL' | 'DBL'>('DT');
  const [cardModalOpen, setCardModalOpen] = useState(false);

  const cantoneseMarkdown = useMemo(
    () => (cardModalOpen ? buildCantoneseFullDayCard(meeting) : ''),
    [cardModalOpen, meeting],
  );

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast?.(t(lang, `已複製${label}！`, `Copied ${label}!`), 'ok');
    } catch {
      onToast?.(t(lang, '無法存取剪貼簿', 'Clipboard unavailable'), 'warn');
    }
  };

  const buildSixUpCopy = () => {
    if (!dep) return '';
    const su = dep.six_up;
    const isC = sixUpMode === 'compact';
    const isSixD = sixUpMode === 'sixd';
    const meta = isC ? su.compact : isSixD && su.six_d_2x6 ? su.six_d_2x6 : su.standard_2x6;
    const modeLabel = isC ? '核心省本版' : isSixD ? '六維雙選 (2×6)' : '雙選穩健版';
    const lines = [
      `【TurfEdge Quant】${meeting.venue_zh} ${meeting.meeting_date} · 六環彩 (${modeLabel})`,
      ...su.legs.map((l) => {
        const pair = isSixD && l.six_d_pair ? l.six_d_pair : [l.banker, l.backup];
        const picks = isC
          ? l.compact_pick_nos.map((no) => (no === l.banker.horse_no ? fmtPickShort(l.banker, lang) : fmtPickShort(l.backup, lang)))
          : isSixD
          ? pair.map((p) => `${fmtPickShort(p, lang)} (${(p.six_d_total ?? 0).toFixed(2)})`)
          : pair.map((p) => fmtPickShort(p, lang));
        return `第${l.leg_no}關 R${l.race_no} (${l.distance}m): ${picks.join(' / ')}`;
      }),
      `總注數: ${meta.combos} 注 · $10標準=$${meta.cost_10_hkd.toLocaleString()} · 靈活玩(每注$${meta.flexi_unit_hkd})=$${meta.flexi_total_hkd.toLocaleString()}`,
      `理論六關全中率: ${(meta.joint_hit_prob * 100).toFixed(3)}%`,
    ];
    return lines.join('\n');
  };

  const buildTrioSetCopy = (title: string, legs: TrioLegDeployment[], combos: number, cost10: number, flexiTotal: number, hitProb: number) => {
    const lines = [
      `【TurfEdge Quant】${meeting.venue_zh} ${meeting.meeting_date} · ${title}`,
      ...legs.map(
        (l, idx) =>
          `第${idx + 1}關 R${l.race_no} (${l.distance}m): 膽 ${fmtPickShort(l.banker, lang)} 拖 ${l.legs.map((x) => `#${x.horse_no}`).join('/')}`,
      ),
      `總注數: ${combos} 注 · $10標準=$${cost10.toLocaleString()} · 靈活玩=$${flexiTotal.toLocaleString()}`,
      `理論命中率: ${(hitProb * 100).toFixed(4)}%`,
    ];
    return lines.join('\n');
  };

  const buildWinSetCopy = (title: string, legs: WinLegDeployment[], combos: number, cost10: number, hitProb: number) => {
    const lines = [
      `【TurfEdge Quant】${meeting.venue_zh} ${meeting.meeting_date} · ${title}`,
      ...legs.map(
        (l, idx) =>
          `第${idx + 1}關 R${l.race_no}: ${l.picks.map((p) => fmtPickShort(p, lang)).join(' / ')}`,
      ),
      `總注數: ${combos} 注 · $10總額=$${cost10.toLocaleString()} · 理論勝出率 ${(hitProb * 100).toFixed(2)}%`,
    ];
    return lines.join('\n');
  };

  const ttLabel = dep ? dep.triple_trio.races.map((n) => `R${n}`).join('·') : '—';
  const suLabel = dep && dep.six_up.races.length ? `R${dep.six_up.races[0]}–R${dep.six_up.races[dep.six_up.races.length - 1]}` : '—';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Top KPI Grid */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '總場次 / 觀望 PASS', 'Total Races / PASS')}</div>
          <div className="kpi-val">
            {s.total_races}{' '}
            <span className="text-muted" style={{ fontSize: 15 }}>
              / {s.pass_races} PASS
            </span>
          </div>
          <div className="kpi-sub">{t(lang, '無正 EV 絕不強行湊單', 'Strict zero-stake discipline')}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '自動飛大熱場次', 'Fade-Favorite Races')}</div>
          <div className="kpi-val text-coral">{s.fade_favorite_races}</div>
          <div className="kpi-sub">{t(lang, '公眾大熱過熱已自動避開', 'Overbet public favorites flagged')}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '官方多寶過關賽程', 'Multi-Race Pools')}</div>
          <div className="kpi-val text-sky" style={{ fontSize: 17 }}>
            {ttLabel} <span className="text-muted" style={{ fontSize: 12 }}>|</span> {suLabel}
          </div>
          <div className="kpi-sub">
            {dep?.schedule_source === 'HKJC_LIVE'
              ? t(lang, '已對齊 HKJC 官方 3T / 孖T / 三寶賽程', 'Official HKJC TT / DT / TBL schedule')
              : t(lang, '預設六環彩尾六場及三T賽程', 'Derived standard pool schedule')}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '全日已武裝總注碼', 'Armed Daily Stake')}</div>
          <div className="kpi-val text-emerald">{fmtHkd(s.total_armed_stake_hkd)}</div>
          <div className="kpi-sub">
            {t(lang, `上限使用率 ${(s.daily_cap_utilization * 100).toFixed(1)}%`, `Cap used ${(s.daily_cap_utilization * 100).toFixed(1)}%`)}
            {s.daily_cap_scaled && ` · scaled ×${s.cap_scale_factor}`}
          </div>
        </div>
      </div>

      {/* Multi-Race Pools Deployment: Six Up & Triple Trio */}
      {dep && (
        <section className="panel">
          <div className="panel-header" style={{ flexWrap: 'wrap', gap: 8 }}>
            <h2 className="panel-title">
              <Layers size={14} className="text-amber" />
              <span>{t(lang, '過關與多寶彩池投注部署（六環彩 · 3T · 孖T · 三寶 · 孖寶）', 'Multi-Race Pool Deployment (Six Up · 3T · DT · Treble · Doubles)')}</span>
              <span className={`tag ${dep.schedule_source === 'HKJC_LIVE' ? 'tag-emerald' : 'tag-amber'}`}>
                {dep.schedule_source === 'HKJC_LIVE' ? t(lang, '官方賽程', 'HKJC Schedule') : t(lang, '推估賽程', 'Derived')}
              </span>
            </h2>
            <button
              id="open-cantonese-card-btn"
              type="button"
              className="btn btn-primary"
              style={{ padding: '5px 11px', fontSize: 11.5 }}
              onClick={() => setCardModalOpen(true)}
            >
              <FileText size={12} />
              <span>{t(lang, '生成粵語全日卡', 'Cantonese Full-Day Card')}</span>
            </button>
          </div>

          <div className="panel-body deploy-stack">
            {/* A. Six Up (尾六場) */}
            <div className="deploy-block">
              <div className="deploy-block-head">
                <div>
                  <div className="deploy-block-title">
                    <span className="tag tag-sky">6UP</span>
                    <strong>{t(lang, `六環彩精選（尾六場 ${suLabel} · 前兩名即過關）`, `Six Up Ticket (${suLabel} · Top 2 Advances)`)}</strong>
                  </div>
                  <div className="deploy-block-sub">
                    {sixUpMode === 'compact' ? (
                      <>
                        {dep.six_up.compact.combos} {t(lang, '注', 'combos')} · $10標準 {fmtHkd(dep.six_up.compact.cost_10_hkd)} ·{' '}
                        {t(lang, `靈活玩(每注$${dep.six_up.compact.flexi_unit_hkd})`, `Flexi ($${dep.six_up.compact.flexi_unit_hkd}/ea)`)}{' '}
                        <strong className="text-emerald">{fmtHkd(dep.six_up.compact.flexi_total_hkd)}</strong> ·{' '}
                        {t(lang, '六關全中率', 'Joint Top-2')}{' '}
                        <strong className="text-sky">{(dep.six_up.compact.joint_hit_prob * 100).toFixed(2)}%</strong>
                      </>
                    ) : sixUpMode === 'sixd' && dep.six_up.six_d_2x6 ? (
                      <>
                        {dep.six_up.six_d_2x6.combos} {t(lang, '注', 'combos')} · $10標準 {fmtHkd(dep.six_up.six_d_2x6.cost_10_hkd)} ·{' '}
                        {t(lang, `靈活玩(≥$100)`, 'Flexi (≥$100)')}{' '}
                        <strong className="text-emerald">{fmtHkd(dep.six_up.six_d_2x6.flexi_total_hkd)}</strong> ·{' '}
                        {t(lang, '六維盲評 Top 2 雙選（不設單膽）', '6D Blind Top-2 Pair (No Single)')} ·{' '}
                        <strong className="text-sky">{(dep.six_up.six_d_2x6.joint_hit_prob * 100).toFixed(2)}%</strong>
                      </>
                    ) : (
                      <>
                        {dep.six_up.standard_2x6.combos} {t(lang, '注', 'combos')} · $10標準 {fmtHkd(dep.six_up.standard_2x6.cost_10_hkd)} ·{' '}
                        {t(lang, `靈活玩(≥$100)`, 'Flexi (≥$100)')}{' '}
                        <strong className="text-emerald">{fmtHkd(dep.six_up.standard_2x6.flexi_total_hkd)}</strong> ·{' '}
                        {t(lang, '六關全中率', 'Joint Top-2')}{' '}
                        <strong className="text-sky">{(dep.six_up.standard_2x6.joint_hit_prob * 100).toFixed(2)}%</strong>
                      </>
                    )}
                  </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                  <div className="seg-group">
                    <button
                      type="button"
                      className={`seg-btn ${sixUpMode === 'compact' ? 'active' : ''}`}
                      onClick={() => setSixUpMode('compact')}
                    >
                      {t(lang, '核心省本版', 'Compact')}
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${sixUpMode === 'standard' ? 'active' : ''}`}
                      onClick={() => setSixUpMode('standard')}
                    >
                      {t(lang, '雙選穩健版', '2×6 Standard')}
                    </button>
                    <button
                      id="sixup-mode-sixd-btn"
                      type="button"
                      className={`seg-btn ${sixUpMode === 'sixd' ? 'active' : ''}`}
                      onClick={() => setSixUpMode('sixd')}
                    >
                      {t(lang, '六維雙選 (2×6)', '6D 2×6')}
                    </button>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: '4px 9px', fontSize: 11 }}
                    onClick={() => copyText(buildSixUpCopy(), t(lang, '六環彩', 'Six Up'))}
                  >
                    <Copy size={11} />
                    <span>{t(lang, '複製六環彩', 'Copy')}</span>
                  </button>
                </div>
              </div>

              <div className="sixup-grid">
                {dep.six_up.legs.map((leg) => {
                  const isSixD = sixUpMode === 'sixd' && Boolean(leg.six_d_pair);
                  const isSingle = sixUpMode === 'compact' && leg.compact_pick_nos.length === 1;
                  const p1 = isSixD && leg.six_d_pair ? leg.six_d_pair[0] : leg.banker;
                  const p2 = isSixD && leg.six_d_pair ? leg.six_d_pair[1] : leg.backup;
                  const hit = isSixD
                    ? leg.six_d_pair_top2_prob ?? leg.pair_top2_prob
                    : sixUpMode === 'compact'
                    ? leg.compact_hit_prob
                    : leg.pair_top2_prob;
                  return (
                    <button
                      key={leg.race_no}
                      type="button"
                      className="leg-card"
                      onClick={() => onSelectRace(leg.race_no)}
                    >
                      <div className="leg-card-top">
                        <span className="mono" style={{ fontWeight: 700 }}>
                          L{leg.leg_no} · R{leg.race_no}
                        </span>
                        <span className={`tag ${isSixD ? 'tag-sky' : isSingle ? 'tag-emerald' : 'tag-muted'}`}>
                          {isSixD
                            ? t(lang, '六維雙選', '6D Pair')
                            : isSingle
                            ? t(lang, '穩膽單選', 'Single')
                            : t(lang, '雙選', '2 Picks')}
                        </span>
                      </div>
                      <div className="leg-card-meta">
                        {leg.distance}m {leg.surface === 'AWT' ? 'AWT' : leg.rail_config} · {leg.post_time_hkt}
                      </div>
                      <div className="leg-pick-row">
                        <span className="tag tag-amber">{isSixD ? '1' : t(lang, '膽', 'B')}</span>
                        <span className="leg-horse">
                          #{p1.horse_no} {t(lang, p1.horse_name_zh, p1.horse_name)}
                        </span>
                        <span className="mono text-secondary" style={{ fontSize: 10.5, marginLeft: 'auto' }}>
                          {isSixD ? `${(p1.six_d_total ?? 0).toFixed(1)}分` : fmtPct(p1.p_top2, 0)}
                        </span>
                      </div>
                      <div className="leg-pick-row" style={{ opacity: isSingle ? 0.55 : 1 }}>
                        <span className="tag tag-sky">{isSixD ? '2' : t(lang, '副', '2')}</span>
                        <span className="leg-horse">
                          #{p2.horse_no} {t(lang, p2.horse_name_zh, p2.horse_name)}
                        </span>
                        <span className="mono text-secondary" style={{ fontSize: 10.5, marginLeft: 'auto' }}>
                          {isSixD ? `${(p2.six_d_total ?? 0).toFixed(1)}分` : fmtPct(p2.p_top2, 0)}
                        </span>
                      </div>
                      {!isSixD && leg.dark_horse && (
                        <div className="leg-pick-meta">
                          {t(lang, '冷腳參考', 'Longshot')}: #{leg.dark_horse.horse_no}{' '}
                          {t(lang, leg.dark_horse.horse_name_zh, leg.dark_horse.horse_name)} ({fmtOdds(leg.dark_horse.tote_odds)})
                        </div>
                      )}
                      <div className="leg-foot">
                        <span>{t(lang, '過關機率', 'Pass%')}</span>
                        <strong className="mono text-sky">{fmtPct(hit, 1)}</strong>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* B. Triple Trio (3T) */}
            <div className="deploy-block">
              <div className="deploy-block-head">
                <div>
                  <div className="deploy-block-title">
                    <span className="tag tag-amber">3T</span>
                    <strong>{t(lang, `三T 一膽四腳部署（${ttLabel}）`, `Triple Trio 1 Banker + 4 Legs (${ttLabel})`)}</strong>
                  </div>
                  <div className="deploy-block-sub">
                    {dep.triple_trio.total_combos} {t(lang, '注', 'combos')} · $10標準 {fmtHkd(dep.triple_trio.cost_10_hkd)} ·{' '}
                    {t(lang, `靈活玩(每注$${dep.triple_trio.flexi_unit_hkd})`, `Flexi ($${dep.triple_trio.flexi_unit_hkd}/ea)`)}{' '}
                    <strong className="text-emerald">{fmtHkd(dep.triple_trio.flexi_total_hkd)}</strong> ·{' '}
                    {t(lang, '三關全中率', 'Joint 3-Leg Hit')}{' '}
                    <strong className="text-amber">{(dep.triple_trio.joint_hit_prob * 100).toFixed(3)}%</strong>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '4px 9px', fontSize: 11 }}
                  onClick={() =>
                    copyText(
                      buildTrioSetCopy(
                        `三T (${ttLabel})`,
                        dep.triple_trio.legs,
                        dep.triple_trio.total_combos,
                        dep.triple_trio.cost_10_hkd,
                        dep.triple_trio.flexi_total_hkd,
                        dep.triple_trio.joint_hit_prob,
                      ),
                      t(lang, '三T', 'Triple Trio'),
                    )
                  }
                >
                  <Copy size={11} />
                  <span>{t(lang, '複製三T注單', 'Copy 3T')}</span>
                </button>
              </div>

              <div className="tt-grid">
                {dep.triple_trio.legs.map((leg, idx) => (
                  <button
                    key={leg.race_no}
                    type="button"
                    className="leg-card tt-leg-card"
                    onClick={() => (onOpenBetBuilder ? onOpenBetBuilder(leg.race_no) : onSelectRace(leg.race_no))}
                  >
                    <div className="leg-card-top">
                      <span className="mono" style={{ fontWeight: 700 }}>
                        {t(lang, `三T 第${idx + 1}關 · R${leg.race_no}`, `3T Leg ${idx + 1} · R${leg.race_no}`)}
                      </span>
                      <span className="tag tag-emerald">
                        {t(lang, `命中 ${fmtPct(leg.trio_hit_prob, 1)}`, `Hit ${fmtPct(leg.trio_hit_prob, 1)}`)}
                      </span>
                    </div>
                    <div className="leg-card-meta">
                      {t(lang, leg.class_zh ?? '', leg.class ?? '')} · {leg.distance}m {leg.surface === 'AWT' ? 'AWT' : leg.rail_config}
                    </div>
                    {(leg.anti_stack_note_zh || leg.smart_place_included) && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 3 }}>
                        {leg.anti_stack_note_zh && (
                          <span className="tag tag-sky" title={leg.anti_stack_note_zh}>
                            {t(lang, '防疊檔', 'Anti-Stack')}
                          </span>
                        )}
                        {leg.smart_place_included && (
                          <span className="tag tag-emerald">
                            {t(lang, '含聰明位置飛', 'Smart Place')}
                          </span>
                        )}
                      </div>
                    )}
                    <div className="leg-pick-row" style={{ marginTop: 4 }}>
                      <span className="tag tag-amber">{t(lang, '1膽', 'B')}</span>
                      <strong className="leg-horse">
                        #{leg.banker.horse_no} {t(lang, leg.banker.horse_name_zh, leg.banker.horse_name)}
                      </strong>
                      <span className="mono text-emerald" style={{ fontSize: 10.5, marginLeft: 'auto' }}>
                        P {fmtPct(leg.banker.p_top3, 0)}
                      </span>
                    </div>
                    <div className="tt-legs-wrap">
                      {leg.legs.map((lk) => (
                        <span key={lk.horse_no} className="horse-pill">
                          <span className="mono">#{lk.horse_no}</span> {t(lang, lk.horse_name_zh, lk.horse_name)}{' '}
                          <span className="mono text-muted">{fmtOdds(lk.tote_odds)}</span>
                        </span>
                      ))}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* C. Double Trio / Treble / Doubles */}
            <div className="deploy-block">
              <div className="deploy-block-head">
                <div className="deploy-block-title">
                  <Trophy size={13} className="text-emerald" />
                  <strong>{t(lang, '孖T · 三寶 · 孖寶過關精選', 'Double Trio · Treble · Doubles')}</strong>
                </div>
                <div className="seg-group">
                  <button
                    type="button"
                    className={`seg-btn ${multiTab === 'DT' ? 'active' : ''}`}
                    onClick={() => setMultiTab('DT')}
                  >
                    {t(lang, `孖T (${dep.double_trio.length})`, `DT (${dep.double_trio.length})`)}
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${multiTab === 'TBL' ? 'active' : ''}`}
                    onClick={() => setMultiTab('TBL')}
                  >
                    {t(lang, `三寶 (${dep.treble.length})`, `TBL (${dep.treble.length})`)}
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${multiTab === 'DBL' ? 'active' : ''}`}
                    onClick={() => setMultiTab('DBL')}
                  >
                    {t(lang, `孖寶 (${dep.doubles.length})`, `DBL (${dep.doubles.length})`)}
                  </button>
                </div>
              </div>

              {multiTab === 'DT' && (
                <div className="multi-card-grid">
                  {dep.double_trio.map((dt) => (
                    <div key={dt.pool_no} className={`leg-card ${dt.is_top_pick ? 'highlight' : ''}`}>
                      <div className="leg-card-top">
                        <span className="mono" style={{ fontWeight: 700 }}>
                          {t(lang, `孖T #${dt.pool_no}`, `DT #${dt.pool_no}`)} · R{dt.races.join(' & R')}
                        </span>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {dt.is_top_pick && <span className="tag tag-emerald">{t(lang, '首選', 'Best')}</span>}
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: '2px 6px', fontSize: 10 }}
                            onClick={() =>
                              copyText(
                                buildTrioSetCopy(
                                  `孖T R${dt.races.join(' & R')}`,
                                  dt.legs,
                                  dt.combos,
                                  dt.cost_10_hkd,
                                  dt.flexi_total_hkd,
                                  dt.joint_hit_prob,
                                ),
                                `孖T R${dt.races.join('/')}`,
                              )
                            }
                          >
                            <Copy size={10} />
                          </button>
                        </div>
                      </div>
                      {dt.legs.map((l) => (
                        <div key={l.race_no} className="multi-leg-line">
                          <span className="mono text-sky">R{l.race_no}</span>
                          <span>
                            <strong>#{l.banker.horse_no}</strong> {t(lang, l.banker.horse_name_zh, l.banker.horse_name)}{' '}
                            <span className="text-muted">拖</span>{' '}
                            <span className="mono">{l.legs.map((x) => `#${x.horse_no}`).join('/')}</span>
                          </span>
                          <span className="mono text-muted" style={{ marginLeft: 'auto' }}>{fmtPct(l.trio_hit_prob, 1)}</span>
                        </div>
                      ))}
                      <div className="leg-foot">
                        <span>{dt.combos}注 · {t(lang, `靈活玩 $${dt.flexi_total_hkd}`, `Flexi $${dt.flexi_total_hkd}`)}</span>
                        <strong className="mono text-emerald">{t(lang, '中率', 'Hit')} {(dt.joint_hit_prob * 100).toFixed(2)}%</strong>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {multiTab === 'TBL' && (
                <div className="multi-card-grid">
                  {dep.treble.map((tb) => (
                    <div key={tb.pool_no} className="leg-card">
                      <div className="leg-card-top">
                        <span className="mono" style={{ fontWeight: 700 }}>
                          {t(lang, `三寶 #${tb.pool_no}`, `TBL #${tb.pool_no}`)} · R{tb.races.join('→')}
                        </span>
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: '2px 6px', fontSize: 10 }}
                          onClick={() =>
                            copyText(
                              buildWinSetCopy(`三寶 R${tb.races.join('→')}`, tb.legs, tb.combos, tb.cost_10_hkd, tb.joint_win_prob),
                              `三寶 R${tb.races.join('→')}`,
                            )
                          }
                        >
                          <Copy size={10} />
                        </button>
                      </div>
                      {tb.legs.map((l) => (
                        <div key={l.race_no} className="multi-leg-line">
                          <span className="mono text-sky">R{l.race_no}</span>
                          <span>
                            {l.picks.map((p) => `#${p.horse_no} ${t(lang, p.horse_name_zh, p.horse_name)}`).join(' / ')}
                          </span>
                          <span className="mono text-muted" style={{ marginLeft: 'auto' }}>{fmtPct(l.combined_win_prob, 1)}</span>
                        </div>
                      ))}
                      <div className="leg-foot">
                        <span>{tb.combos}注 · $10={fmtHkd(tb.cost_10_hkd)}</span>
                        <strong className="mono text-sky">{t(lang, '過關勝率', 'Win%')} {(tb.joint_win_prob * 100).toFixed(2)}%</strong>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {multiTab === 'DBL' && (
                <div className="multi-card-grid">
                  {dep.doubles.map((db) => (
                    <div key={db.races.join('-')} className={`leg-card ${db.is_final_double ? 'highlight' : ''}`}>
                      <div className="leg-card-top">
                        <span className="mono" style={{ fontWeight: 700 }}>
                          {t(lang, '孖寶', 'Double')} R{db.races[0]}→R{db.races[1]}
                        </span>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {db.is_final_double && <span className="tag tag-amber">{t(lang, '尾場', 'Final')}</span>}
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: '2px 6px', fontSize: 10 }}
                            onClick={() =>
                              copyText(
                                buildWinSetCopy(`孖寶 R${db.races.join('→')}`, db.legs, db.combos, db.cost_10_hkd, db.joint_win_prob),
                                `孖寶 R${db.races.join('→')}`,
                              )
                            }
                          >
                            <Copy size={10} />
                          </button>
                        </div>
                      </div>
                      {db.legs.map((l) => (
                        <div key={l.race_no} className="multi-leg-line">
                          <span className="mono text-sky">R{l.race_no}</span>
                          <span>
                            {l.picks.map((p) => `#${p.horse_no} ${t(lang, p.horse_name_zh, p.horse_name)}`).join(' / ')}
                          </span>
                          <span className="mono text-muted" style={{ marginLeft: 'auto' }}>{fmtPct(l.combined_win_prob, 1)}</span>
                        </div>
                      ))}
                      <div className="leg-foot">
                        <span>{db.combos}注 · $10={fmtHkd(db.cost_10_hkd)}</span>
                        <strong className="mono text-emerald">{t(lang, '過關勝率', 'Win%')} {(db.joint_win_prob * 100).toFixed(1)}%</strong>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Full Card Tips & Multi-Pool Deployment Summary Table */}
      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">
            {t(
              lang,
              `全卡心水與彩池部署總表（${meeting.venue_zh} · ${meeting.meeting_date}）`,
              `All-Races Tips & Multi-Pool Deployment (${meeting.venue} · ${meeting.meeting_date})`,
            )}
          </h2>
          <button type="button" className="btn no-print" onClick={() => window.print()}>
            <Printer size={13} />
            <span>{t(lang, '列印 / 匯出 PDF', 'Print / Export PDF')}</span>
          </button>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th className="sticky-col">{t(lang, '場次 / 路程', 'Race')}</th>
                <th>{t(lang, '主膽（賠率 · 勝% · 位%）', 'Banker')}</th>
                <th>{t(lang, '4 核心配腳', '4 Legs')}</th>
                <th>{t(lang, '各彩池命中率與保本參考', 'Pool Hit Rates & Targets')}</th>
                <th>{t(lang, '策略 / 狀態', 'Status')}</th>
                <th className="num-col">{t(lang, '注碼', 'Stake')}</th>
                <th className="no-print">{t(lang, '部署', 'Build')}</th>
              </tr>
            </thead>
            <tbody>
              {meeting.races.map((r) => {
                const st = r.strategy;
                const sl = STRATEGY_LABELS[st.strategy_type] ?? { zh: st.strategy_type, en: st.strategy_type };
                const d = r.deployment;
                const banker = d ? r.runners.find((u) => u.horse_no === d.banker_no) : undefined;
                const legs = d ? d.leg_nos.map((no) => r.runners.find((u) => u.horse_no === no)).filter(Boolean) : [];
                return (
                  <tr key={r.race_no} onClick={() => onSelectRace(r.race_no)}>
                    <td className="sticky-col">
                      <span className="mono" style={{ fontWeight: 700, marginRight: 6 }}>R{r.race_no}</span>
                      <strong>{t(lang, r.race_name_zh, r.race_name)}</strong>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                        {r.post_time_hkt} · {r.distance}m{' '}
                        <span className={r.surface === 'AWT' ? 'text-amber' : 'text-sky'}>
                          {r.surface === 'AWT' ? 'AWT' : r.rail_config}
                        </span>{' '}
                        · {t(lang, r.class_zh, r.class)}
                      </div>
                    </td>
                    <td>
                      {banker ? (
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                            <span className="tag tag-amber">#{banker.horse_no}</span>
                            <strong>{t(lang, banker.horse_name_zh, banker.horse_name)}</strong>
                            {banker.tags.includes('FADED_FAV') && (
                              <span className="tag tag-coral">{t(lang, '飛', 'F')}</span>
                            )}
                          </div>
                          <div className="mono text-secondary" style={{ fontSize: 10.5, marginTop: 2 }}>
                            {fmtOdds(banker.tote_odds)} · W {fmtPct(banker.p_final, 1)} · P {fmtPct(banker.p_place, 0)}
                          </div>
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      <div className="legs-cell-wrap">
                        {legs.map((lk) =>
                          lk ? (
                            <span key={lk.horse_no} className="horse-pill">
                              <span className="mono">#{lk.horse_no}</span> {t(lang, lk.horse_name_zh, lk.horse_name)}{' '}
                              <span className="mono text-muted">{fmtOdds(lk.tote_odds)}</span>
                            </span>
                          ) : null,
                        )}
                      </div>
                    </td>
                    <td>
                      {d ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            <span className="tag tag-sky">{t(lang, `連贏 ${fmtPct(d.pools.QIN.hit_prob, 1)}`, `QIN ${fmtPct(d.pools.QIN.hit_prob, 1)}`)}</span>
                            <span className="tag tag-emerald">{t(lang, `位置Q ${fmtPct(d.pools.QPL.hit_prob, 1)}`, `QPL ${fmtPct(d.pools.QPL.hit_prob, 1)}`)}</span>
                            <span className="tag tag-muted">{t(lang, `單T ${fmtPct(d.pools.TRI.hit_prob, 1)}`, `TRI ${fmtPct(d.pools.TRI.hit_prob, 1)}`)}</span>
                            <span className="tag tag-amber">{t(lang, `四重 ${fmtPct(d.pools.QTT.hit_prob, 2)}`, `QTT ${fmtPct(d.pools.QTT.hit_prob, 2)}`)}</span>
                          </div>
                          <div className="mono text-muted" style={{ fontSize: 10 }}>
                            {t(lang, '連贏均賠≥', 'QIN≥')}{d.pools.QIN.min_avg_odds_plus5 ?? '—'}x ·{' '}
                            {t(lang, '四重$10≥', 'QTT$10≥')}{d.pools.QTT.breakeven_10 ? `$${d.pools.QTT.breakeven_10.toLocaleString()}` : '—'}
                          </div>
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'flex-start' }}>
                        {r.race_status === 'FINISHED' && r.official_result ? (
                          <>
                            <span className="tag tag-emerald">
                              {t(lang, `完場 ${r.official_result.top4.join('-')}`, `FT ${r.official_result.top4.join('-')}`)}
                            </span>
                            {r.result_evaluation?.banker_won && (
                              <span className="tag tag-amber">{t(lang, '膽馬贏馬', 'Banker Won')}</span>
                            )}
                            {!r.result_evaluation?.banker_won && r.result_evaluation?.banker_placed && (
                              <span className="tag tag-sky">{t(lang, '膽馬入三甲', 'Banker Placed')}</span>
                            )}
                          </>
                        ) : r.race_status === 'LOCKED_PRE_RACE' ? (
                          <>
                            <span className="tag tag-amber">{t(lang, '臨場已作實', 'Locked T-3m')}</span>
                            <span style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                              {t(lang, sl.zh, sl.en)}
                            </span>
                          </>
                        ) : (
                          <>
                            <span className={`tag ${st.decision_status === 'GO' ? 'tag-emerald' : st.decision_status === 'WATCHLIST' ? 'tag-amber' : 'tag-muted'}`}>
                              {st.decision_status}
                            </span>
                            <span style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                              {t(lang, sl.zh, sl.en)}
                            </span>
                          </>
                        )}
                      </div>
                    </td>
                    <td className="num-col" style={{ fontWeight: 700 }}>
                      {st.total_armed_stake_hkd > 0
                        ? fmtHkd(st.total_armed_stake_hkd)
                        : st.total_preview_stake_hkd > 0
                        ? `${fmtHkd(st.total_preview_stake_hkd)}*`
                        : '$0'}
                    </td>
                    <td className="no-print" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '3px 8px', fontSize: 10.5 }}
                        onClick={() => (onOpenBetBuilder ? onOpenBetBuilder(r.race_no) : onSelectRace(r.race_no))}
                      >
                        {t(lang, '投注部署', 'Build')}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Cross-Card Value Watchlist */}
      {dep && dep.value_watchlist.length > 0 && (
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              <Sparkles size={14} className="text-emerald" />
              <span>{t(lang, '全卡獨贏／位置／位置Q 值博觀察名單', 'Full-Card Win / Place / QPL Value Watchlist')}</span>
              <span className="tag tag-muted">Top {dep.value_watchlist.length}</span>
            </h2>
          </div>
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="sticky-col">{t(lang, '場次 / 馬匹', 'Race / Runner')}</th>
                  <th>{t(lang, '評級', 'Verdict')}</th>
                  <th className="num-col">{t(lang, '評分', 'Rtg')}</th>
                  <th className="num-col">{t(lang, '勝率 / 位置率', 'Win% / Pla%')}</th>
                  <th className="num-col">{t(lang, '獨贏 / EV', 'WIN / EV')}</th>
                  <th className="num-col">{t(lang, '位置 / EV', 'PLA / EV')}</th>
                  <th>{t(lang, '最佳位置Q配搭', 'Best Live QPL')}</th>
                </tr>
              </thead>
              <tbody>
                {dep.value_watchlist.map((w) => (
                  <tr
                    key={`${w.race_no}-${w.horse_no}`}
                    onClick={() => (onOpenBetBuilder ? onOpenBetBuilder(w.race_no) : onSelectRace(w.race_no))}
                  >
                    <td className="sticky-col">
                      <span className="mono text-sky" style={{ fontWeight: 700, marginRight: 5 }}>R{w.race_no}</span>
                      <span className="mono" style={{ fontWeight: 700, marginRight: 5 }}>#{w.horse_no}</span>
                      <strong>{t(lang, w.horse_name_zh, w.horse_name)}</strong>
                    </td>
                    <td>
                      <span className={`tag ${w.verdict === 'PLAY' ? 'tag-emerald' : 'tag-amber'}`}>
                        {w.verdict === 'PLAY' ? t(lang, '可博', 'Play') : t(lang, '觀察', 'Watch')}
                      </span>
                    </td>
                    <td className="num-col">{w.ih_index_v1.toFixed(1)}</td>
                    <td className="num-col">
                      <span className="text-sky">{fmtPct(w.p_final)}</span> /{' '}
                      <span className="text-emerald">{fmtPct(w.p_place, 0)}</span>
                    </td>
                    <td className="num-col">
                      {fmtOdds(w.tote_odds)}{' '}
                      <span className={w.win_ev >= 1.0 ? 'text-emerald' : 'text-coral'}>({fmtEv(w.win_ev)})</span>
                    </td>
                    <td className="num-col">
                      {fmtOdds(w.place_odds)}{' '}
                      <span className={(w.place_ev ?? 0) >= 1.0 ? 'text-emerald' : 'text-secondary'}>({fmtEv(w.place_ev)})</span>
                    </td>
                    <td>
                      {w.best_qpl_partner_no ? (
                        <span className="mono" style={{ fontSize: 11.5 }}>
                          #{w.horse_no}-#{w.best_qpl_partner_no} · {fmtOdds(w.best_qpl_odds)}{' '}
                          <span className={(w.best_qpl_ev ?? 0) >= 1.05 ? 'text-emerald' : 'text-secondary'}>
                            (EV {fmtEv(w.best_qpl_ev)})
                          </span>
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Source Health & Engineering Architecture Card */}
      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">
            <Server size={14} className="text-sky" />
            <span>{t(lang, '數據源健康與快取狀態', 'Data Source Health & Cache Telemetry')}</span>
          </h2>
          <div style={{ display: 'flex', gap: 8, fontSize: 11 }}>
            <span className="tag tag-muted">Edge Cache</span>
            <span className="tag tag-sky">ETag {lastEtag ?? '—'}</span>
            <span className="tag tag-emerald">X-Cache: {lastCacheHeader ?? '—'}</span>
          </div>
        </div>
        <div className="panel-body">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
            {Object.entries(meeting.source_status).map(([key, info]) => (
              <div key={key} className="metric-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span className="mono" style={{ fontSize: 11.5, fontWeight: 700 }}>{key}</span>
                  <span className={`tag ${info.status === 'Active' || info.status === 'Live' || info.status === 'Parsed' || info.status === 'Live API' ? 'tag-emerald' : 'tag-amber'}`}>
                    {info.status}
                  </span>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  {t(lang, info.detail_zh, info.detail_en)}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {cardModalOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Cantonese Full-Day Card"
          onClick={() => setCardModalOpen(false)}
        >
          <div
            className="panel"
            style={{ width: 'min(920px, 94vw)', maxHeight: '86vh', display: 'flex', flexDirection: 'column' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="panel-header" style={{ flexWrap: 'wrap', gap: 8 }}>
              <h3 className="panel-title">
                <FileText size={14} className="text-sky" />
                <span>{t(lang, '粵語全日六維盲評卡（Markdown）', 'Cantonese Full-Day 6D Card (Markdown)')}</span>
              </h3>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  id="copy-cantonese-card-btn"
                  type="button"
                  className="btn btn-primary"
                  style={{ padding: '4px 10px', fontSize: 11.5 }}
                  onClick={() => copyText(cantoneseMarkdown, t(lang, '粵語全日卡 Markdown', 'Cantonese Card Markdown'))}
                >
                  <Copy size={12} />
                  <span>{t(lang, '複製 Markdown', 'Copy Markdown')}</span>
                </button>
                <button
                  id="close-cantonese-card-btn"
                  type="button"
                  className="btn"
                  style={{ padding: '4px 8px', fontSize: 11.5 }}
                  onClick={() => setCardModalOpen(false)}
                >
                  <X size={13} />
                  <span>{t(lang, '關閉', 'Close')}</span>
                </button>
              </div>
            </div>
            <div className="panel-body">
              <pre id="cantonese-card-pre" className="card-export-pre">
                {cantoneseMarkdown}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
export default ExecutiveSummary;
