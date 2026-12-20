import React from 'react';
import { BarChart3, BookOpenCheck, ClipboardList } from 'lucide-react';
import { t } from '../i18n';
import { Lang, RaceData, TopSection } from '../types';

interface RaceTabsProps {
  races: RaceData[];
  section: TopSection;
  selectedRaceNo: number;
  lang: Lang;
  onSelectSection: (section: TopSection) => void;
  onSelectRace: (raceNo: number) => void;
}

export const RaceTabs: React.FC<RaceTabsProps> = ({
  races,
  section,
  selectedRaceNo,
  lang,
  onSelectSection,
  onSelectRace,
}) => {
  return (
    <nav className="race-strip" aria-label="Race & Section Navigation">
      <div className="container">
        <div className="race-strip-inner">
          <button
            id="nav-summary"
            type="button"
            className={`race-tab ${section === 'summary' ? 'section-active' : ''}`}
            onClick={() => onSelectSection('summary')}
          >
            <ClipboardList size={12} />
            <span>{t(lang, '全卡部署', 'Full Card')}</span>
          </button>

          <div className="strip-divider" />

          {races.map((r) => {
            const isSelected = section === 'race' && selectedRaceNo === r.race_no;
            const st = r.strategy;
            let badge: React.ReactNode = null;
            if (r.race_status === 'FINISHED') {
              badge = <span className="tag tag-emerald">{t(lang, '完', 'FT')}</span>;
            } else if (r.race_status === 'LOCKED_PRE_RACE') {
              badge = <span className="tag tag-amber">{t(lang, '鎖', 'LK')}</span>;
            } else if (st.decision_status === 'PASS') {
              badge = <span className="tag tag-muted">P</span>;
            } else if (st.fade_favorite) {
              badge = <span className="tag tag-coral">{t(lang, '飛', 'F')}</span>;
            } else if (st.has_steam) {
              badge = <span className="tag tag-emerald">S</span>;
            } else {
              badge = <span className="tag tag-emerald">+</span>;
            }
            return (
              <button
                key={r.race_no}
                id={`race-tab-${r.race_no}`}
                type="button"
                className={`race-tab ${isSelected ? 'active' : ''}`}
                onClick={() => onSelectRace(r.race_no)}
                title={`R${r.race_no} ${t(lang, r.race_name_zh, r.race_name)} · ${r.surface === 'AWT' ? 'AWT' : r.rail_config} · ${r.race_status === 'FINISHED' ? t(lang, '已完場', 'Official Result') : r.race_status === 'LOCKED_PRE_RACE' ? t(lang, '臨場已鎖定', 'Pre-Race Locked') : st.decision_status === 'PASS' ? 'PASS' : st.fade_favorite ? t(lang, '飛大熱', 'Fade Fav') : st.has_steam ? 'STEAM' : 'EV+'}`}
              >
                <span className="mono">R{r.race_no}</span>
                <span className={`tag ${r.surface === 'AWT' ? 'tag-amber' : 'tag-sky'}`}>
                  {r.surface === 'AWT' ? 'AWT' : r.rail_config}
                </span>
                {badge}
              </button>
            );
          })}

          <div className="strip-divider" />

          <button
            id="nav-backtest"
            type="button"
            className={`race-tab ${section === 'backtest' ? 'section-active' : ''}`}
            onClick={() => onSelectSection('backtest')}
          >
            <BarChart3 size={12} />
            <span>{t(lang, '回測校準', 'Backtest')}</span>
          </button>

          <button
            id="nav-ledger"
            type="button"
            className={`race-tab ${section === 'ledger' ? 'section-active' : ''}`}
            onClick={() => onSelectSection('ledger')}
          >
            <BookOpenCheck size={12} />
            <span>{t(lang, 'T-2m 帳本', 'Ledger')}</span>
          </button>
        </div>
      </div>
    </nav>
  );
};
