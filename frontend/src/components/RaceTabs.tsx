import React from 'react';
import { t } from '../i18n';
import { Lang, RaceData, RaceSubTab, TopSection } from '../types';

interface RaceTabsProps {
  races: RaceData[];
  section: TopSection;
  selectedRaceNo: number;
  raceSubTab: RaceSubTab;
  lang: Lang;
  onSelectRace: (raceNo: number) => void;
  onSelectSubTab: (subTab: RaceSubTab) => void;
}

export const RaceTabs: React.FC<RaceTabsProps> = ({
  races,
  section,
  selectedRaceNo,
  raceSubTab,
  lang,
  onSelectRace,
  onSelectSubTab,
}) => {
  const subTabs: Array<{ id: RaceSubTab; zh: string; en: string }> = [
    { id: 'overview', zh: '賽事總覽', en: 'Overview' },
    { id: 'speedmap', zh: '步速圖', en: 'Speed Map' },
    { id: 'evmatrix', zh: '投注部署', en: 'Bet Builder' },
    { id: 'simulator', zh: '模擬器', en: 'Simulator' },
  ];

  return (
    <nav className="race-strip" aria-label="Race & Sub-View Navigation">
      <div className="container">
        <div className="race-strip-bar">
          <div className="race-strip-inner" role="tablist" aria-label="Races">
            {races.map((r) => {
              const isSelected = section === 'race' && selectedRaceNo === r.race_no;
              const isFinished = r.race_status === 'FINISHED';
              const isLocked = r.race_status === 'LOCKED_PRE_RACE';
              return (
                <button
                  key={r.race_no}
                  id={`race-tab-${r.race_no}`}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={`race-tab ${isSelected ? 'active' : ''} ${isFinished ? 'finished' : ''}`}
                  onClick={() => onSelectRace(r.race_no)}
                  title={`R${r.race_no} ${t(lang, r.race_name_zh, r.race_name)} · ${r.surface === 'AWT' ? 'AWT' : r.rail_config} · ${isFinished ? t(lang, '已完場', 'Official Result') : isLocked ? t(lang, '臨場已鎖定', 'Pre-Race Locked') : t(lang, '待開跑', 'Upcoming')}`}
                >
                  <span className="mono">R{r.race_no}</span>
                  <span className={`race-tab-surf mono ${r.surface === 'AWT' ? 'awt' : ''}`}>
                    {r.surface === 'AWT' ? 'AWT' : r.rail_config}
                  </span>
                  {isFinished ? (
                    <span className="race-mini-ft">{t(lang, '完', 'FT')}</span>
                  ) : isLocked ? (
                    <span className="race-mini-lk">{t(lang, '鎖', 'LK')}</span>
                  ) : (
                    <span className="race-live-dot" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>

          {section === 'race' && (
            <div className="race-subtabs-inline" role="tablist" aria-label="Race Views">
              {subTabs.map((st) => (
                <button
                  key={st.id}
                  id={`subtab-${st.id === 'evmatrix' ? 'evmatrix' : st.id}`}
                  type="button"
                  role="tab"
                  aria-selected={raceSubTab === st.id}
                  className={`race-subtab-btn ${raceSubTab === st.id ? 'active' : ''}`}
                  onClick={() => onSelectSubTab(st.id)}
                >
                  {t(lang, st.zh, st.en)}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </nav>
  );
};
