import React, { useState } from 'react';
import { fmtEv, fmtHkd, fmtOdds, t } from '../i18n';
import { Lang, MeetingQueryParams, RaceData } from '../types';

interface EvMatrixViewProps {
  race: RaceData;
  params: MeetingQueryParams;
  onParamsChange: (patch: Partial<MeetingQueryParams>) => void;
  totalDailyArmed: number;
  lang: Lang;
}

export const EvMatrixView: React.FC<EvMatrixViewProps> = ({
  race,
  params,
  onParamsChange,
  totalDailyArmed,
  lang,
}) => {
  const [pool, setPool] = useState<'QIN' | 'FCT'>('QIN');
  const [metric, setMetric] = useState<'EV' | 'ODDS'>('EV');

  const mx = race.exotic_matrix;
  const evMatrix = pool === 'QIN' ? mx.live_qin_ev : mx.live_fct_ev;
  const oddsMatrix = pool === 'QIN' ? mx.live_qin_odds : mx.live_fct_odds;
  const probMatrix = pool === 'QIN' ? mx.qin_prob : mx.fct_prob;
  const effMinEv = race.strategy.effective_min_ev;

  const capPct = Math.min(100, (totalDailyArmed / Math.max(params.daily_cap, 1)) * 100);

  return (
    <div>
      <div className="bias-controls">
        <div className="slider-box">
          <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 8 }}>
            {t(lang, '彩池與顯示指標', 'Pool & Display Metric')}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <div className="seg-group">
              <button
                type="button"
                className={`seg-btn ${pool === 'QIN' ? 'active' : ''}`}
                onClick={() => setPool('QIN')}
              >
                {t(lang, '連贏 QIN', 'Quinella')}
              </button>
              <button
                type="button"
                className={`seg-btn ${pool === 'FCT' ? 'active' : ''}`}
                onClick={() => setPool('FCT')}
              >
                {t(lang, '二重彩 FCT', 'Forecast')}
              </button>
            </div>
            <div className="seg-group">
              <button
                type="button"
                className={`seg-btn ${metric === 'EV' ? 'active' : ''}`}
                onClick={() => setMetric('EV')}
              >
                EV
              </button>
              <button
                type="button"
                className={`seg-btn ${metric === 'ODDS' ? 'active' : ''}`}
                onClick={() => setMetric('ODDS')}
              >
                {t(lang, '賠率', 'Odds')}
              </button>
            </div>
          </div>
        </div>

        <div className="slider-box">
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700 }}>
            <span>{t(lang, '最小 EV 門檻 (min_ev)', 'Minimum EV Gate')}</span>
            <span className="mono text-sky">{params.min_ev.toFixed(2)}</span>
          </div>
          <input
            type="range"
            min={1.0}
            max={1.2}
            step={0.01}
            value={params.min_ev}
            onChange={(e) => onParamsChange({ min_ev: Number(e.target.value) })}
          />
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {t(
              lang,
              `生效門檻（含回扣調整）：${effMinEv.toFixed(2)} · 遞減 Stern l2=${mx.stern_params.l2}, l3=${mx.stern_params.l3}`,
              `Effective gate: ${effMinEv.toFixed(2)} · Decaying Stern l2=${mx.stern_params.l2}, l3=${mx.stern_params.l3}`,
            )}
          </div>
        </div>

        <div className="slider-box">
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700 }}>
            <span>{t(lang, '本金與全日上限', 'Bankroll & Daily Cap')}</span>
            <span className="mono">
              {fmtHkd(totalDailyArmed)} / {fmtHkd(params.daily_cap)}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <label className="param-pill" style={{ flex: 1 }}>
              <span>Bank</span>
              <input
                type="number"
                step={1000}
                min={1000}
                value={params.bankroll}
                onChange={(e) => onParamsChange({ bankroll: Number(e.target.value) || 10000 })}
                style={{ width: '100%' }}
              />
            </label>
            <label className="param-pill" style={{ flex: 1 }}>
              <span>Cap</span>
              <input
                type="number"
                step={250}
                min={250}
                value={params.daily_cap}
                onChange={(e) => onParamsChange({ daily_cap: Number(e.target.value) || 2500 })}
                style={{ width: '100%' }}
              />
            </label>
          </div>
          <div className="cap-meter">
            <div
              className={`cap-meter-fill ${capPct >= 95 ? 'full' : capPct >= 75 ? 'warn' : ''}`}
              style={{ width: `${capPct}%` }}
            />
          </div>
        </div>
      </div>

      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">
            {pool === 'QIN'
              ? t(lang, `R${race.race_no} 連贏 (QIN) 期望值熱力矩陣（${mx.horse_nos.length}×${mx.horse_nos.length}）`, `R${race.race_no} Quinella EV Heatmap`)
              : t(lang, `R${race.race_no} 二重彩 (FCT) 期望值熱力矩陣（行＝第一名，列＝第二名）`, `R${race.race_no} Forecast EV Heatmap (Row=1st, Col=2nd)`)}
          </h2>
          <div style={{ display: 'flex', gap: 6, fontSize: 10.5 }}>
            <span className="tag matrix-ev-high">EV ≥ 1.25</span>
            <span className="tag matrix-ev-mid">EV ≥ {effMinEv.toFixed(2)}</span>
            <span className="tag matrix-ev-neutral">0.95–{(effMinEv - 0.01).toFixed(2)}</span>
            <span className="tag matrix-ev-low">&lt; 0.95</span>
          </div>
        </div>

        <div className="panel-body table-scroll">
          <table className="matrix-table">
            <thead>
              <tr>
                <th>#</th>
                {mx.horse_nos.map((no) => (
                  <th key={no}>#{no}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {mx.horse_nos.map((rowNo, i) => (
                <tr key={rowNo}>
                  <th>#{rowNo}</th>
                  {mx.horse_nos.map((colNo, j) => {
                    if (i === j) {
                      return (
                        <td key={colNo} className="matrix-cell matrix-diag">
                          —
                        </td>
                      );
                    }
                    const ev = evMatrix[i][j];
                    const od = oddsMatrix[i][j];
                    const pr = probMatrix[i][j];
                    let cls = 'matrix-ev-neutral';
                    if (ev !== null) {
                      if (ev >= 1.25) cls = 'matrix-ev-high';
                      else if (ev >= effMinEv) cls = 'matrix-ev-mid';
                      else if (ev < 0.95) cls = 'matrix-ev-low';
                    }
                    return (
                      <td
                        key={colNo}
                        className={`matrix-cell ${cls}`}
                        title={`#${rowNo}-${colNo} | Prob ${(pr * 100).toFixed(2)}% | Odds ${fmtOdds(od)} | EV ${fmtEv(ev)}`}
                      >
                        {metric === 'EV' ? fmtEv(ev) : fmtOdds(od)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
export default EvMatrixView;
