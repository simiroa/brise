import { addRefToChat, dayLabel, useCanAddToChat } from "../../../lib/addToChat";
import { t } from "../../../i18n/t";
import { IconChat } from "../../icons";

/** [챗에 추가](chat-answer-ui W8) — 이 날을 챗의 맥락으로. 날짜 칸을 챗에 끌어다 놓는 것의 키보드·메뉴 대체. 날짜 칩 옆 아이콘 버튼(E7). */
export function AddDayToChatButton({ day }: { day: string }) {
  if (!useCanAddToChat()) return null;
  return (
    <button
      type="button"
      className="icon-btn"
      data-testid="cal-add-chat"
      style={{ flex: "none" }}
      title={t("search.chat_add_to")}
      aria-label={t("search.chat_add_to")}
      onClick={() => addRefToChat({ t: "day", day }, dayLabel(day))}
    >
      <IconChat size={16} aria-hidden />
    </button>
  );
}
