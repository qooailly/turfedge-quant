import React from 'react';
import { RotateCcw } from 'lucide-react';
import { fmtPct, STYLE_LABELS, t } from '../i18n';
import { Lang, MeetingQueryParams, RaceData } from '../types';

interface SpeedMapViewProps {
  race: RaceData;
  params: MeetingQueryParams;
  onParamsChange: (patch: Partial<MeetingQueryParams>) => void;
  lang: Lang;
}

const STYLE_ROWS: Array<{ key: string; zh: string; en: string; descZh: string; descEn: string }> = [
  { key: 'Lead', zh: '放頭', en: 'Lead', descZh: 'SPD 領放搶欄', descEn: 'SPD Front-runner' },
  { key: 'Stalk', zh: '前置', en: 'Stalk', descZh: 'OP / EP 好位跟前', descEn: 'OP / EP Handy' },
  { key: 'Mid', zh: '中置', en: 'Mid', descZh: 'PCK 留守馬群中疊', descEn: 'PCK Mid-pack' },
  { key: 'Closer', zh: '後上', en: 'Closer', descZh: 'LP / C 末段追刺', descEn: 'LP / C Late closer' },
];

export const SpeedMapView: React.FC<SpeedMapViewProps> = ({
  race,
  params,
  onParamsChange,
  lang,
}) => {
  const isAwt = race.surface === 'AWT';
  const railVal = isAwt ? params.awt_rail : params.turf_rail;
  const paceVal = isAwt ? params.awt_pace : params.turf_pace;

  const setRail = (v: number) =>
    onParamsChange(isAwt ? { awt_rail: v } : { turf_rail: v });
  const setPace = (v: number) =>
    onParamsChange(isAwt ? { awt_pace: v } : { turf_pace: v });

  const n = race.runners.length;
  const drawZone = (draw: number) => {
    const ratio = draw / Math.max(n, 1);
    if (ratio <= 0.34) return 0; // Inner
    if (ratio <= 0.67) return 1; // Middle
    return 2; // Outer
  };

  return (
    <div>
      <div className="bias-controls">
        <div className="slider-box">
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700 }}>
            <span>
              {t(lang, `${race.surface_zh} 即日內外欄偏差 (θ_rail)`, `${race.surface} Live Rail Bias (θ_rail)`)}
            </span>
            <span className={`mono ${railVal > 0 ? 'text-emerald' : railVal < 0 ? 'text-amber' : 'text-secondary'}`}>
              {railVal >= 0 ? `+${railVal.toFixed(2)}` : railVal.toFixed(2)}
            </span>
          </div>
          <input
            id="rail-bias-slider"
            type="range"
            min={-1}
            max={1}
            step={0.1}
            value={railVal}
            onChange={(e) => setRail(Number(e.target.value))}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--text-muted)' }}>
            <span>{t(lang, '← 利外欄大外疊', '← Outer Bias')}</span>
            <span>{t(lang, '中性', 'Neutral')}</span>
            <span>{t(lang, '利內欄貼欄 →', 'Inner Rail →')}</span>
          </div>
        </div>

        <div className="slider-box">
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700 }}>
            <span>
              {t(lang, `${race.surface_zh} 即日步速偏差 (θ_pace)`, `${race.surface} Live Pace Bias (θ_pace)`)}
            </span>
            <span className={`mono ${paceVal > 0 ? 'text-emerald' : paceVal < 0 ? 'text-amber' : 'text-secondary'}`}>
              {paceVal >= 0 ? `+${paceVal.toFixed(2)}` : paceVal.toFixed(2)}
            </span>
          </div>
          <input
            id="pace-bias-slider"
            type="range"
            min={-1}
            max={1}
            step={0.1}
            value={paceVal}
            onChange={(e) => setPace(Number(e.target.value))}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--text-muted)' }}>
            <span>{t(lang, '← 利後上追馬', '← Closers Bias')}</span>
            <span>{t(lang, '中性', 'Neutral')}</span>
            <span>{t(lang, '利放頭前置 →', 'On-Pace →')}</span>
          </div>
        </div>

        <div className="slider-box" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
          <div>
            <div style={{ fontSize: 12, fontWeight: 700 }}>
              {t(lang, '跑道幾何與步速預測', 'Track Geometry & Pace')}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 4 }}>
              {race.distance}m · {t(lang, race.surface_zh, race.surface)} {race.rail_config} ·{' '}
              {t(lang, `直路 ${race.straight_m}m`, `Straight ${race.straight_m}m`)} ·{' '}
              {t(lang, race.pace_regime_zh, race.pace_regime)}
            </div>
          </div>
          <button
            type="button"
            className="btn"
            style={{ alignSelf: 'flex-start', marginTop: 8 }}
            onClick={() => {
              setRail(0);
              setPace(0);
            }}
          >
            <RotateCcw size={12} />
            <span>{t(lang, '重置偏差', 'Reset Biases')}</span>
          </button>
        </div>
      </div>

      {/* 4x3 Speed Map */}
      <section className="panel" style={{ marginBottom: 14 }}>
        <div className="panel-header">
          <h2 className="panel-title">
            {t(lang, '跑法 × 檔位空間分佈圖（即時聯動 Stage 1 評分）', 'Style × Draw Spatial Map (Live Stage-1 Coupled)')}
          </h2>
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {t(lang, '綠框＝值博膽 · 紅框＝飛大熱', 'Green = Anchor · Red = Faded Fav')}
          </span>
        </div>
        <div className="panel-body">
          <div className="speed-grid">
            <div className="speed-head">{t(lang, '跑法', 'Style')}</div>
            <div className="speed-head">{t(lang, `內檔 (1–${Math.round(n * 0.34)})`, `Inner (1–${Math.round(n * 0.34)})`)}</div>
            <div className="speed-head">{t(lang, `中檔 (${Math.round(n * 0.34) + 1}–${Math.round(n * 0.67)})`, `Middle (${Math.round(n * 0.34) + 1}–${Math.round(n * 0.67)})`)}</div>
            <div className="speed-head">{t(lang, `外檔 (${Math.round(n * 0.67) + 1}–${n})`, `Outer (${Math.round(n * 0.67) + 1}–${n})`)}</div>

            {STYLE_ROWS.map((row) => (
              <React.Fragment key={row.key}>
                <div className="speed-style-label">
                  <span>{t(lang, row.zh, row.en)}</span>
                  <span style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 500 }}>
                    {t(lang, row.descZh, row.descEn)}
                  </span>
                </div>
                {[0, 1, 2].map((zone) => {
                  const occupants = race.runners.filter(
                    (r) => r.style_group === row.key && drawZone(r.draw) === zone,
                  );
                  return (
                    <div key={zone} className="speed-cell">
                      {occupants.map((r) => {
                        const liveDelta = r.intraday_adj_breakdown.live_rail_adj + r.intraday_adj_breakdown.live_pace_adj;
                        return (
                          <div
                            key={r.horse_no}
                            className={`runner-chip ${
                              r.role === 'VALUE_ANCHOR' ? 'anchor' : r.role === 'FADED_FAV' ? 'faded' : ''
                            }`}
                          >
                            <span className="mono" style={{ fontWeight: 700 }}>#{r.horse_no}</span>
                            <span>{t(lang, r.horse_name_zh, r.horse_name)}</span>
                            <span className="mono text-muted">D{r.draw}</span>
                            {Math.abs(liveDelta) >= 0.05 && (
                              <span className={`mono ${liveDelta > 0 ? 'text-emerald' : 'text-coral'}`}>
                                {liveDelta > 0 ? `+${liveDelta.toFixed(1)}` : liveDelta.toFixed(1)}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </React.Fragment>
            ))}
          </div>
        </div>
      </section>

      {/* Final 200m / 400m Closing & Bias Impact Table */}
      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">
            {t(lang, '沿途走位、末段 400m/200m 分段與偏差調整明細', 'Running Positions, 400m/200m Sectionals & Live Bias')}
          </h2>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th className="sticky-col">{t(lang, '馬匹', 'Runner')}</th>
                <th className="num-col">{t(lang, '檔位', 'Draw')}</th>
                <th>{t(lang, '跑法 / 來源', 'Style / Src')}</th>
                <th>{t(lang, '實測沿途走位', 'Running Pos')}</th>
                <th className="num-col">{t(lang, '末段 400m', 'Final 400m')}</th>
                <th className="num-col">{t(lang, '末段 200m', 'L200m')}</th>
                <th className="num-col">{t(lang, '靜態幾何', 'Static')}</th>
                <th className="num-col">{t(lang, '內外欄調整', 'Live Rail')}</th>
                <th className="num-col">{t(lang, '步速調整', 'Live Pace')}</th>
                <th className="num-col">{t(lang, '模型勝率', 'Model%')}</th>
                <th className="num-col">{t(lang, '融合勝率', 'Final%')}</th>
              </tr>
            </thead>
            <tbody>
              {[...race.runners]
                .sort((a, b) => a.last_200m_split - b.last_200m_split)
                .map((r) => {
                  const ap = r.advanced_profile;
                  const vs = ap?.avg_final_400m_vs_field;
                  return (
                    <tr key={r.horse_no}>
                      <td className="sticky-col">
                        <span className="mono" style={{ fontWeight: 700, marginRight: 6 }}>#{r.horse_no}</span>
                        <strong>{t(lang, r.horse_name_zh, r.horse_name)}</strong>
                      </td>
                      <td className="num-col">{r.draw}</td>
                      <td>
                        <span className="tag tag-muted">{STYLE_LABELS[r.running_style]?.[lang] ?? r.running_style}</span>{' '}
                        {r.style_source === 'HKJC_HISTORY' && (
                          <span className="sim-src-pill">{t(lang, '實測', 'Real')}</span>
                        )}
                      </td>
                      <td className="mono text-secondary" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                        {ap?.recent_running_positions || '—'}
                      </td>
                      <td className="num-col mono" style={{ whiteSpace: 'nowrap' }}>
                        {ap?.avg_final_400m_s != null ? (
                          <>
                            <span>{ap.avg_final_400m_s.toFixed(2)}s</span>
                            {vs != null && (
                              <span className={vs >= 0 ? 'text-emerald' : 'text-coral'} style={{ marginLeft: 4, fontSize: 10.5 }}>
                                {vs >= 0 ? `+${vs.toFixed(2)}` : vs.toFixed(2)}
                              </span>
                            )}
                          </>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="num-col">{r.last_200m_split > 0 ? `${r.last_200m_split.toFixed(2)}s` : '—'}</td>
                      <td className="num-col text-secondary">
                        {r.intraday_adj_breakdown.static_spatial >= 0 ? '+' : ''}
                        {r.intraday_adj_breakdown.static_spatial.toFixed(2)}
                      </td>
                      <td className={`num-col ${r.intraday_adj_breakdown.live_rail_adj > 0 ? 'text-emerald' : r.intraday_adj_breakdown.live_rail_adj < 0 ? 'text-coral' : 'text-muted'}`}>
                        {r.intraday_adj_breakdown.live_rail_adj >= 0 ? '+' : ''}
                        {r.intraday_adj_breakdown.live_rail_adj.toFixed(2)}
                      </td>
                      <td className={`num-col ${r.intraday_adj_breakdown.live_pace_adj > 0 ? 'text-emerald' : r.intraday_adj_breakdown.live_pace_adj < 0 ? 'text-coral' : 'text-muted'}`}>
                        {r.intraday_adj_breakdown.live_pace_adj >= 0 ? '+' : ''}
                        {r.intraday_adj_breakdown.live_pace_adj.toFixed(2)}
                      </td>
                      <td className="num-col text-sky">{fmtPct(r.p_model)}</td>
                      <td className="num-col" style={{ fontWeight: 700 }}>{fmtPct(r.p_final)}</td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
export default SpeedMapView;
