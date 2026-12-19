import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { fetchBacktest } from '../api';
import { fmtHkd, t } from '../i18n';
import { BacktestResponse, Lang } from '../types';

interface BacktestCalibrationProps {
  lang: Lang;
}

const EquityChart: React.FC<{ data: BacktestResponse['equity_curve']; lang: Lang }> = ({ data, lang }) => {
  if (!data.length) return null;
  const w = 540;
  const h = 230;
  const padL = 54;
  const padR = 16;
  const padT = 18;
  const padB = 30;

  const vals = data.flatMap((d) => [d.turfedge_pnl, d.trad_pnl, 0]);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = Math.max(maxV - minV, 100);

  const xOf = (i: number) => padL + (i / Math.max(data.length - 1, 1)) * (w - padL - padR);
  const yOf = (v: number) => padT + ((maxV - v) / span) * (h - padT - padB);

  const tePts = data.map((d, i) => `${xOf(i).toFixed(1)},${yOf(d.turfedge_pnl).toFixed(1)}`).join(' ');
  const trPts = data.map((d, i) => `${xOf(i).toFixed(1)},${yOf(d.trad_pnl).toFixed(1)}`).join(' ');
  const zeroY = yOf(0);

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="svg-chart" role="img" aria-label="Cumulative PnL Curve">
      {[0, 0.25, 0.5, 0.75, 1].map((f) => {
        const y = padT + f * (h - padT - padB);
        const v = maxV - f * span;
        return (
          <g key={f}>
            <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="var(--border-subtle)" strokeWidth="1" />
            <text x={padL - 6} y={y + 3} textAnchor="end" fontSize="9.5" fill="var(--text-muted)" className="mono">
              {fmtHkd(v)}
            </text>
          </g>
        );
      })}
      <line x1={padL} y1={zeroY} x2={w - padR} y2={zeroY} stroke="var(--border-strong)" strokeWidth="1" strokeDasharray="3 3" />
      <polyline fill="none" stroke="var(--accent-emerald)" strokeWidth="2.4" points={tePts} />
      <polyline fill="none" stroke="var(--accent-coral)" strokeWidth="2" strokeDasharray="5 3" points={trPts} />
      {[0, Math.floor(data.length / 2), data.length - 1].map((idx) => (
        <text
          key={idx}
          x={xOf(idx)}
          y={h - 8}
          textAnchor={idx === 0 ? 'start' : idx === data.length - 1 ? 'end' : 'middle'}
          fontSize="9.5"
          fill="var(--text-muted)"
          className="mono"
        >
          #{data[idx].race_idx} ({data[idx].race_date.slice(0, 7)})
        </text>
      ))}
    </svg>
  );
};

const CalibrationChart: React.FC<{ data: BacktestResponse['calibration_curve']; lang: Lang }> = ({ data, lang }) => {
  if (!data.length) return null;
  const w = 540;
  const h = 230;
  const padL = 44;
  const padR = 16;
  const padT = 18;
  const padB = 30;
  const maxP = 0.52;

  const xOf = (v: number) => padL + (v / maxP) * (w - padL - padR);
  const yOf = (v: number) => padT + ((maxP - v) / maxP) * (h - padT - padB);

  const pubPts = data.map((d) => `${xOf(d.pred).toFixed(1)},${yOf(d.pub_actual).toFixed(1)}`).join(' ');
  const finPts = data.map((d) => `${xOf(d.pred).toFixed(1)},${yOf(d.final_actual).toFixed(1)}`).join(' ');

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="svg-chart" role="img" aria-label="Calibration Reliability Curve">
      {[0, 0.1, 0.2, 0.3, 0.4, 0.5].map((p) => (
        <g key={p}>
          <line x1={padL} y1={yOf(p)} x2={w - padR} y2={yOf(p)} stroke="var(--border-subtle)" strokeWidth="1" />
          <text x={padL - 6} y={yOf(p) + 3} textAnchor="end" fontSize="9.5" fill="var(--text-muted)" className="mono">
            {(p * 100).toFixed(0)}%
          </text>
          <text x={xOf(p)} y={h - 8} textAnchor="middle" fontSize="9.5" fill="var(--text-muted)" className="mono">
            {(p * 100).toFixed(0)}%
          </text>
        </g>
      ))}
      <line x1={xOf(0)} y1={yOf(0)} x2={xOf(maxP)} y2={yOf(maxP)} stroke="var(--border-strong)" strokeWidth="1.2" strokeDasharray="4 4" />
      <polyline fill="none" stroke="var(--accent-amber)" strokeWidth="2" strokeDasharray="4 2" points={pubPts} />
      <polyline fill="none" stroke="var(--accent-sky)" strokeWidth="2.4" points={finPts} />
      {data.map((d) => (
        <g key={d.pred}>
          <circle cx={xOf(d.pred)} cy={yOf(d.pub_actual)} r="2.8" fill="var(--accent-amber)" />
          <circle cx={xOf(d.pred)} cy={yOf(d.final_actual)} r="3" fill="var(--accent-sky)" />
        </g>
      ))}
    </svg>
  );
};

export const BacktestCalibration: React.FC<BacktestCalibrationProps> = ({ lang }) => {
  const [data, setData] = useState<BacktestResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    fetchBacktest()
      .then(setData)
      .catch((e) => setErr(String(e)));
  }, []);

  if (err) return <div className="panel panel-body text-coral">{err}</div>;
  if (!data) {
    return (
      <div className="panel loading-panel">
        <Loader2 size={20} className="spin" />
        <span>{t(lang, '載入 240 場向前滾動回測數據…', 'Loading 240-race walk-forward audit…')}</span>
      </div>
    );
  }

  const k = data.kpis;
  return (
    <div>
      <div style={{ marginBottom: 12, fontSize: 12, color: 'var(--text-secondary)' }}>
        <strong style={{ color: 'var(--text-primary)' }}>
          {t(lang, 'SQLite 持久化向前滾動樣本外回測', 'SQLite Walk-Forward Out-of-Sample Audit')}
        </strong>{' '}
        · {data.total_races} {t(lang, '場', 'races')} · {data.seasons}
        <span className="tag tag-amber" style={{ marginLeft: 8 }}>
          {t(lang, '模擬歷史示範集', 'Simulated Benchmark Dataset')}
        </span>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">{t(lang, 'Log-Loss (越低越準)', 'Log-Loss (Lower = Better)')}</div>
          <div className="kpi-val text-sky">{k.final_logloss.toFixed(4)}</div>
          <div className="kpi-sub">
            {t(lang, `純彩池 ${k.pub_logloss.toFixed(4)} (${k.logloss_delta.toFixed(4)})`, `Public ${k.pub_logloss.toFixed(4)} (${k.logloss_delta.toFixed(4)})`)}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Brier Score</div>
          <div className="kpi-val">{k.final_brier.toFixed(4)}</div>
          <div className="kpi-sub">{t(lang, `純彩池 ${k.pub_brier.toFixed(4)}`, `Public ${k.pub_brier.toFixed(4)}`)}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">{t(lang, 'TurfEdge 累計 ROI', 'TurfEdge ROI')}</div>
          <div className={`kpi-val ${k.turfedge_roi_pct >= 0 ? 'text-emerald' : 'text-coral'}`}>
            {k.turfedge_roi_pct >= 0 ? '+' : ''}
            {k.turfedge_roi_pct.toFixed(2)}%
          </div>
          <div className="kpi-sub">
            {t(lang, `淨盈虧 ${fmtHkd(k.turfedge_pnl_hkd)} · 跳過 ${k.passed_pct}% 場次`, `P&L ${fmtHkd(k.turfedge_pnl_hkd)} · Passed ${k.passed_pct}%`)}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '傳統大熱 1B+4L ROI', 'Trad. Fav 1B+4L ROI')}</div>
          <div className="kpi-val text-coral">{k.trad_roi_pct.toFixed(2)}%</div>
          <div className="kpi-sub">{t(lang, `淨盈虧 ${fmtHkd(k.trad_pnl_hkd)}`, `P&L ${fmtHkd(k.trad_pnl_hkd)}`)}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '最大回撤 (Max DD)', 'Max Drawdown')}</div>
          <div className="kpi-val text-amber">{fmtHkd(k.turfedge_max_drawdown_hkd)}</div>
          <div className="kpi-sub">{t(lang, `傳統大熱 ${fmtHkd(k.trad_max_drawdown_hkd)}`, `Trad. Fav ${fmtHkd(k.trad_max_drawdown_hkd)}`)}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '飛大熱場次 ROI', 'Fade-Fav ROI')}</div>
          <div className={`kpi-val ${k.fade_fav_roi_pct >= 0 ? 'text-emerald' : 'text-coral'}`}>
            {k.fade_fav_roi_pct >= 0 ? '+' : ''}
            {k.fade_fav_roi_pct.toFixed(2)}%
          </div>
          <div className="kpi-sub">{k.fade_fav_races} {t(lang, '場觸發飛大熱', 'races faded')}</div>
        </div>
      </div>

      <div className="charts-two-col">
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">{t(lang, '累計盈虧曲線對比 (HK$)', 'Cumulative P&L Comparison (HK$)')}</h2>
            <div style={{ display: 'flex', gap: 10, fontSize: 10.5 }}>
              <span className="text-emerald">━ TurfEdge EV Kelly</span>
              <span className="text-coral">╌ Trad. Fav 1B+4L</span>
            </div>
          </div>
          <div className="panel-body">
            <EquityChart data={data.equity_curve} lang={lang} />
          </div>
        </section>

        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">{t(lang, '機率校準曲線 (Reliability)', 'Calibration Curve (Predicted vs Actual)')}</h2>
            <div style={{ display: 'flex', gap: 10, fontSize: 10.5 }}>
              <span className="text-sky">━ p_final</span>
              <span className="text-amber">╌ p_public</span>
              <span className="text-muted">╌ Ideal</span>
            </div>
          </div>
          <div className="panel-body">
            <CalibrationChart data={data.calibration_curve} lang={lang} />
            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 6 }}>
              {t(
                lang,
                '留意右上高勝率區：香港彩池（黃線）明顯低於理想線，代表大熱普遍過熱；融合模型（藍線）有效修正偏差。',
                'Note the top-right favorite region: HK public pool (amber) falls below the ideal diagonal (overbet favorites), while blended p_final (sky) tracks closer to true outcomes.',
              )}
            </div>
          </div>
        </section>
      </div>

      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">{t(lang, '按跑道分項驗證', 'Surface Breakdown')}</h2>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t(lang, '跑道', 'Surface')}</th>
                <th className="num-col">{t(lang, '場次', 'Races')}</th>
                <th className="num-col">{t(lang, '彩池 Log-Loss', 'Public LL')}</th>
                <th className="num-col">{t(lang, '融合 Log-Loss', 'Final LL')}</th>
                <th className="num-col">TurfEdge ROI</th>
                <th className="num-col">{t(lang, '傳統大熱 ROI', 'Trad. Fav ROI')}</th>
              </tr>
            </thead>
            <tbody>
              {data.surface_breakdown.map((row) => (
                <tr key={row.surface}>
                  <td>
                    <span className={`tag ${row.surface === 'AWT' ? 'tag-amber' : 'tag-sky'}`}>
                      {row.surface}
                    </span>
                  </td>
                  <td className="num-col">{row.races}</td>
                  <td className="num-col text-secondary">{row.pub_logloss.toFixed(4)}</td>
                  <td className="num-col text-sky" style={{ fontWeight: 700 }}>{row.final_logloss.toFixed(4)}</td>
                  <td className={`num-col ${row.turfedge_roi_pct >= 0 ? 'text-emerald' : 'text-coral'}`} style={{ fontWeight: 700 }}>
                    {row.turfedge_roi_pct >= 0 ? '+' : ''}
                    {row.turfedge_roi_pct.toFixed(2)}%
                  </td>
                  <td className="num-col text-coral">{row.trad_roi_pct.toFixed(2)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
export default BacktestCalibration;
