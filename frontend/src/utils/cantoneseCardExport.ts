import { MeetingResponse, RaceData, Runner } from '../types';

const STRUCT_ZH: Record<string, string> = {
  'knife+banker': '雙開（刀＋膽）',
  banker: '單膽',
  knife: '單刀',
  PASS: '空場避戰',
};

const OVERLAY_ZH: Record<string, string> = {
  HIGH: '高 Overlay',
  MEDIUM: '中 Overlay',
  LOW: '低 Overlay',
};

const MARGIN_ZH: Record<string, string> = {
  ADVANTAGE: '優勢場',
  BALANCED: '均衡場',
  TIGHT: '膠著混戰',
};

function isPurtonOrChadwick(r: Runner | undefined): boolean {
  if (!r) return false;
  return (
    r.jockey_zh.includes('潘頓') ||
    r.jockey_zh.includes('蔡明紹') ||
    /purton|chadwick/i.test(r.jockey)
  );
}

function fmtRunnerScore(r: Runner | undefined): string {
  if (!r) return '—';
  const score = r.six_d ? r.six_d.total_12.toFixed(2) : '—';
  const resTag = r.six_d?.dual_resonance ? '★' : '';
  return `#${r.horse_no} ${r.horse_name_zh}${resTag} (${score}/12)`;
}

function fmtOddsRef(race: RaceData): string {
  const sd = race.six_d_summary;
  if (!sd) return '—';
  const byNo = new Map(race.runners.map((r) => [r.horse_no, r]));
  const parts: string[] = [];
  const b = sd.official_banker_no !== null ? byNo.get(sd.official_banker_no) : undefined;
  const k = sd.knife_no !== null ? byNo.get(sd.knife_no) : undefined;
  if (b) parts.push(`膽 ${b.tote_odds.toFixed(1)}x`);
  if (k) parts.push(`刀 ${k.tote_odds.toFixed(1)}x`);
  if (!parts.length && sd.opinion_banker_no !== null) {
    const op = byNo.get(sd.opinion_banker_no);
    if (op) parts.push(`意 ${op.tote_odds.toFixed(1)}x`);
  }
  const ov = OVERLAY_ZH[sd.overlay_tier] ?? sd.overlay_tier;
  return `${parts.join(' / ') || '—'} · ${ov}`;
}

export function buildCantoneseFullDayCard(meeting: MeetingResponse): string {
  const races = [...meeting.races].sort((a, b) => a.race_no - b.race_no);
  const firstPost = races[0]?.post_time_hkt ?? '—';
  const lastPost = races[races.length - 1]?.post_time_hkt ?? '—';
  const tel = meeting.telemetry;
  const windStr =
    tel.wind_kph !== null && tel.wind_kph !== undefined
      ? `${tel.wind_dir_zh ?? ''}風 ${tel.wind_kph}km/h ${tel.wind_regime_zh ?? ''}`.trim()
      : tel.wind_zh || '—';

  const totalStake = races.reduce((acc, r) => acc + (r.six_d_summary?.suggested_stake_hkd ?? 0), 0);
  const excludePcOn = Boolean(meeting.config.exclude_purton_chadwick);
  const hasOverseas = meeting.meta?.betfair_mode === 'live';
  const lockTime = meeting.meta?.last_synced_at
    ? meeting.meta.last_synced_at.slice(11, 16) + ' UTC'
    : '即時抓盤';
  const sourceLabel =
    meeting.data_mode === 'HKJC_LIVE'
      ? `HKJC 實盤＋HKO 天氣（同步 ${lockTime}）`
      : `離線參考資料（同步 ${lockTime}）`;

  let knifeCount = 0;
  let bankerCount = 0;
  let dualCount = 0;
  let passCount = 0;
  let pcFormalBankerCount = 0;
  const dualRaces: string[] = [];

  for (const r of races) {
    const sd = r.six_d_summary;
    const st = sd?.structure ?? 'PASS';
    if (st === 'knife') knifeCount++;
    else if (st === 'banker') bankerCount++;
    else if (st === 'knife+banker') {
      dualCount++;
      dualRaces.push(`R${r.race_no}`);
    } else passCount++;

    if (sd?.official_banker_no !== null && sd?.official_banker_no !== undefined) {
      const b = r.runners.find((u) => u.horse_no === sd.official_banker_no);
      if (isPurtonOrChadwick(b)) pcFormalBankerCount++;
    }
  }

  const suRaces = meeting.meeting_deployment?.six_up.races ?? [];
  const suRange =
    suRaces.length >= 2 ? `R${suRaces[0]}–R${suRaces[suRaces.length - 1]}` : '不足 6 場，不設六環';

  const lines: string[] = [];

  // 1. Header line
  lines.push(
    `${meeting.venue_zh} ${meeting.meeting_date}｜${races.length} 場｜${tel.going_zh} / ${meeting.rail_summary} / ${windStr}｜頭場 ${firstPost}｜建議總注 HK$${totalStake}｜${sourceLabel}｜只供研究・唔代下注`,
  );
  lines.push('');

  // 2. Conditions line
  lines.push(
    `地況／天氣：${tel.weather_zh || tel.going_zh}｜尾場時間：${lastPost}（香港時間）｜外盤對照：${
      hasOverseas ? 'Betfair 即時對照中' : '未能即時對照（未設定 BETFAIR_APP_KEY，以馬會盤口為準）'
    }`,
  );
  if (meeting.empirical_bias && meeting.empirical_bias.total_today_finished > 0) {
    lines.push(
      `實戰偏差（已完成 ${meeting.empirical_bias.total_today_finished} 場）：草地轉彎 θ_rail=${meeting.empirical_bias.Turf.theta_rail.toFixed(2)} / θ_pace=${meeting.empirical_bias.Turf.theta_pace.toFixed(2)}${
        meeting.empirical_bias.Turf_Straight
          ? `｜直路1000 θ_rail=${meeting.empirical_bias.Turf_Straight.theta_rail.toFixed(2)}`
          : ''
      }`,
    );
  }
  lines.push('');

  // 3. Full-day Markdown summary table
  lines.push('### 全日六維量化盲評摘要表（先盲評 12 分・後揭賠率）');
  lines.push('');
  lines.push('| 場 | 時間 | 結構 | 正式膽（六維實分） | 次選／刀（六維實分） | 賠率參考（後揭・Overlay） | 建議注碼 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const r of races) {
    const sd = r.six_d_summary;
    const byNo = new Map(r.runners.map((u) => [u.horse_no, u]));
    const b = sd?.official_banker_no !== null && sd?.official_banker_no !== undefined ? byNo.get(sd.official_banker_no) : undefined;
    const k = sd?.knife_no !== null && sd?.knife_no !== undefined ? byNo.get(sd.knife_no) : undefined;
    const st = sd ? STRUCT_ZH[sd.structure] ?? sd.structure : '—';
    lines.push(
      `| R${r.race_no} | ${r.post_time_hkt} | ${st} | ${fmtRunnerScore(b)} | ${fmtRunnerScore(k)} | ${fmtOddsRef(r)} | $${sd?.suggested_stake_hkd ?? 0} |`,
    );
  }
  lines.push('');

  // 4. Stats line
  lines.push(
    `**統計**：刀 ${knifeCount} 場｜膽 ${bankerCount} 場｜雙開 ${dualCount} 場${
      dualRaces.length ? `（${dualRaces.join('、')}）` : ''
    }｜空場 ${passCount} 場｜六圈範圍 ${suRange}｜外盤：${
      hasOverseas ? '已對照' : '未能即時對照'
    }｜潘蔡規則：${excludePcOn ? '已開啟' : '已關閉（預設）'}（香港盤潘蔡正式膽 ${pcFormalBankerCount} 場）`,
  );
  lines.push('');

  // 5. Six Up reference table
  if (meeting.meeting_deployment && meeting.meeting_deployment.six_up.legs.length >= 6) {
    lines.push('### 六環彩參考表（尾六場每關六維 Top 2 雙選・不設單膽）');
    lines.push('');
    lines.push('| 關次 | 場次 | 距離／跑道 | 六維雙選 A | 六維雙選 B | 兩駒六維分數 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const leg of meeting.meeting_deployment.six_up.legs) {
      const pair = leg.six_d_pair ?? [leg.banker, leg.backup];
      lines.push(
        `| 第${leg.leg_no}關 | R${leg.race_no} | ${leg.distance}m ${leg.surface === 'AWT' ? 'AWT' : leg.rail_config} | #${pair[0].horse_no} ${pair[0].horse_name_zh} | #${pair[1].horse_no} ${pair[1].horse_name_zh} | ${(pair[0].six_d_total ?? 0).toFixed(2)} / ${(pair[1].six_d_total ?? 0).toFixed(2)} |`,
      );
    }
    lines.push('');
  }

  // 6. Per-race short notes
  lines.push('### 分場短評');
  lines.push('');
  for (const r of races) {
    const sd = r.six_d_summary;
    if (!sd) continue;
    const byNo = new Map(r.runners.map((u) => [u.horse_no, u]));
    const focusRunners = sd.focus3_nos.map((no) => byNo.get(no)).filter((x): x is Runner => Boolean(x));
    const lead = focusRunners[0];
    const risks: string[] = [];
    if (sd.strict_gate_reasons_zh.length) risks.push(`嚴審：${sd.strict_gate_reasons_zh.join('、')}`);
    if (sd.draw_cliff.status !== 'NONE') risks.push(sd.draw_cliff.note_zh);
    if (sd.drift_warning_zh) risks.push(sd.drift_warning_zh);
    if (sd.smart_place_nos.length) risks.push(`異常聰明位置飛：${sd.smart_place_nos.map((n) => `#${n}`).join('、')}`);

    lines.push(
      `#### R${r.race_no} ${r.race_name_zh}（${r.class_zh} ${r.distance}m ${r.surface === 'AWT' ? '全天候' : `${r.rail_config} 欄`}・${r.going_zh}）`,
    );
    lines.push(
      `- **結構與注碼**：${STRUCT_ZH[sd.structure] ?? sd.structure}｜建議 $${sd.suggested_stake_hkd}｜${MARGIN_ZH[sd.margin_tier] ?? sd.margin_tier}（Top1–Top3 差 ${sd.margin_gap_1_3.toFixed(2)} 分，Top1–Top4 差 ${sd.margin_gap_1_4.toFixed(2)} 分）｜${OVERLAY_ZH[sd.overlay_tier] ?? sd.overlay_tier}`,
    );
    lines.push(
      `- **證據鏈**：資料（實盤排位／近績／步速／HKO 風向）→ 六維實分最高 ${
        lead ? `#${lead.horse_no} ${lead.horse_name_zh} ${lead.six_d?.total_12.toFixed(2)}/12` : '—'
      } → ${
        sd.official_banker_no !== null
          ? `正式膽 #${sd.official_banker_no}`
          : '不設正式膽'
      }${sd.knife_no !== null ? `，${sd.knife_complementary ? '互補' : '次選'}刀 #${sd.knife_no}` : ''}`,
    );
    if (lead?.six_d) {
      lines.push(`- **六維拆解（#${lead.horse_no} ${lead.horse_name_zh}）**：${lead.six_d.evidence_zh}`);
    }
    if (risks.length) {
      lines.push(`- **風險提示**：${risks.join('；')}`);
    }
    if (sd.opinion_banker_no !== null) {
      const op = byNo.get(sd.opinion_banker_no);
      lines.push(
        `- **意見膽**：#${sd.opinion_banker_no} ${op?.horse_name_zh ?? ''}（${sd.opinion_reason_zh ?? '未過正式膽閘'}）`,
      );
    }
    lines.push(
      `- **Focus3 審計**：${sd.focus3_nos.map((n) => `#${n}`).join(', ')}（只供賽後審計，cover ≠ 兌現）`,
    );
    lines.push('');
  }

  // 7. Footer hard rules (honest reflection of exclude_pc toggle)
  lines.push('---');
  lines.push(
    `**硬規則提示**：1) 先六維盲評（滿分 12 分）後揭賠率，賠率只作 Overlay 調注；2) 潘頓／蔡明紹限制：**${
      excludePcOn ? '已開啟（永不作香港盤正式膽）' : '已關閉（預設允許，可於設定手動開啟）'
    }**；3) 獨贏 ≤ 3.0 倍無 cover、唔做串關獨膽；4) 臨場回飛 > 5% 減注唔換馬；5) Focus3 只供審計（cover ≠ 兌現）；6) 本系統只供研究參考，不代下注，注碼市場永遠為香港馬會十進制，不發明賠率或精確勝率百分點。`,
  );

  return lines.join('\n');
}
