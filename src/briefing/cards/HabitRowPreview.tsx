import type { CSSProperties } from "react";
import { t } from "../../i18n/t";
import { IconCheck } from "../../components/icons";
import type { DayFmt } from "./habitCells";
import type { CountCellState } from "./habitCount";
import "./habitRow.css";

/** 왼쪽 표지 — 이모지 아이콘, 없으면 습관 색 점. 습관 색은 부모가 --habit-color 로 정한다. */
export function HabitGlyph({ icon }: { icon: string | null }) {
  return icon ? (
    <span className="brf-habit-glyph" aria-hidden>
      {icon}
    </span>
  ) : (
    <span className="brf-habit-glyph is-dot" aria-hidden />
  );
}

export interface StripCell {
  day: string;
  state: CountCellState;
  /** partial 칸의 채움 비율(25~99) — 습관 색이 이 %만큼 섞인다. */
  fill?: number;
  /** 툴팁 둘째 줄 덮어쓰기(횟수형 "5잔 / 목표 8잔 이상"). 없으면 상태별 기본 글자. */
  tip?: string;
}

/** 기간 잔디 — 칸마다 flex:1(폭을 가득 채움), 보기 전용. 오늘 칸은 늘 고리. 마우스를 올리면 칸이 커지고 날짜·결과 툴팁(data-tip, CSS)이 뜬다. */
export function HabitStripView({ cells, today, fmt }: { cells: StripCell[]; today: string; fmt: DayFmt }) {
  return (
    <span className="brf-habit-strip" aria-hidden>
      {cells.map(({ day, state, fill, tip }) => {
        const { date, weekday } = fmt(day);
        return (
          <span
            key={day}
            className={`brf-habit-cell is-${state}${day === today ? " is-today" : ""}`}
            style={fill != null ? ({ "--fill": fill } as CSSProperties) : undefined}
            data-testid="brf-habit-cell"
            data-day={day}
            data-state={state}
            data-tip={`${date} (${weekday})\n${tip ?? t(`briefing.habit_cell_${state}`)}`}
          />
        );
      })}
    </span>
  );
}

/**
 * 폼 위의 미리보기 — 카드 한 줄과 같은 모양(표지·제목·캡션·체크 버튼 겉모습·잔디)을 폼 값으로 그린다. 눌리지 않고 스크린리더에도 안 읽힌다
 * (라벨만 읽힌다). 데이터가 없어 칸은 부르는 쪽이 정한 상태 그대로.
 */
export function HabitRowPreview({
  title,
  icon,
  color,
  caption,
  cells,
  today,
  fmt,
  badge,
  stepper,
}: {
  title: string;
  icon: string | null;
  color: string;
  caption: string;
  cells: StripCell[];
  today: string;
  fmt: DayFmt;
  /** D-day 미리보기 — 체크 칩 대신 이 배지(예 "D-12"), 잔디는 그리지 않는다. */
  badge?: string;
  /** 횟수형 미리보기 — 체크 칩 대신 정지된 스테퍼 글자(예 "0/8잔"). */
  stepper?: string;
}) {
  return (
    <div data-testid="habit-preview">
      <div className="brf-habit-preview-label">{t("briefing.habit_preview")}</div>
      <div className="brf-habit-card brf-habit-preview" style={{ "--habit-color": color } as CSSProperties} aria-hidden>
        <div className="brf-habit-top">
          <div className="brf-habit-expand">
            <HabitGlyph icon={icon} />
            <span className="brf-habit-info">
              <span className="brf-habit-card-title" data-testid="habit-preview-title">
                {title || t("settings.timeline_routine_title_label")}
              </span>
              <span className="brf-habit-sub" data-testid="habit-preview-caption">
                {caption}
              </span>
            </span>
          </div>
          {stepper ? (
            <span className="brf-habit-stepper" data-testid="habit-preview-stepper">
              <span className="brf-habit-stepper-btn">−</span>
              <span className="brf-habit-stepper-value">{stepper}</span>
              <span className="brf-habit-stepper-btn">+</span>
            </span>
          ) : cells.length > 0 || !badge ? (
            <span className="brf-habit-check">
              <IconCheck size={12} strokeWidth={2} aria-hidden />
              {t("briefing.habit_btn_check")}
            </span>
          ) : (
            <span className="brf-habit-badge">{badge}</span>
          )}
        </div>
        {cells.length > 0 && <HabitStripView cells={cells} today={today} fmt={fmt} />}
      </div>
    </div>
  );
}
