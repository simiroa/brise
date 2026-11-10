import { callSilent } from "./invoke";
import type { CollectSourceListOutput, PetChatHistoryOutput, SyncStatusOutput } from "./commands.gen";

/**
 * 기능 첫 진입 안내 — 처음 들어온 화면(패널·설정 페이지·모달)의 **중앙**을 덮는 큰 카드(그릴 2026-10-30,
 * docs/GRILL-2026-10-30-feature-intro.md). 설정 토글을 켤 때 뜨는 기능 브리핑(featureBriefs.ts)과는 다른
 * 부류다 — 그쪽은 그대로 두고 "본 것" 목록(seen_feature_briefs)만 같이 쓴다.
 *
 * i18n 키는 리터럴로 쓴다(check-i18n 의 미사용 키 검사는 소스에 리터럴로 나온 문자열만 인정한다).
 */
export interface FeatureIntro {
  id: string;
  titleKey: string;
  stepKeys: string[];
  /** 데이터가 어디로 가는지 등 고지 한 줄. */
  noticeKey?: string;
  /** 이미 쓰던 사용자는 업데이트 뒤에 띄우지 않는다(소급 금지) — 쓴 흔적이 있으면 true. */
  wasUsed: () => Promise<boolean>;
}

export const FEATURE_INTROS: FeatureIntro[] = [
  {
    id: "chat_intro",
    titleKey: "featureIntro.chat_title",
    stepKeys: ["featureIntro.chat_step_1", "featureIntro.chat_step_2", "featureIntro.chat_step_3"],
    noticeKey: "featureIntro.chat_notice",
    wasUsed: () =>
      callSilent<PetChatHistoryOutput>("pet_chat_history", {})
        .then((r) => (r?.messages?.length ?? 0) > 0)
        .catch(() => false), // silent-ok: callSilent 가 실패를 진단 로그에 남겼다 — 확인 못 하면 안내를 띄운다
  },
  {
    id: "collect_intro",
    titleKey: "featureIntro.collect_title",
    stepKeys: ["featureIntro.collect_step_1", "featureIntro.collect_step_2", "featureIntro.collect_step_3"],
    noticeKey: "featureIntro.collect_notice",
    wasUsed: () =>
      callSilent<CollectSourceListOutput>("collect_source_list", {})
        .then((r) => (r?.sources?.length ?? 0) > 0)
        .catch(() => false), // silent-ok: callSilent 가 실패를 진단 로그에 남겼다 — 확인 못 하면 안내를 띄운다
  },
  {
    id: "sync_intro",
    titleKey: "featureIntro.sync_title",
    stepKeys: ["featureIntro.sync_step_1", "featureIntro.sync_step_2", "featureIntro.sync_step_3"],
    noticeKey: "featureIntro.sync_notice",
    wasUsed: () =>
      callSilent<SyncStatusOutput>("sync_status", {})
        .then((r) => !!r?.enabled)
        .catch(() => false), // silent-ok: callSilent 가 실패를 진단 로그에 남겼다 — 확인 못 하면 안내를 띄운다
  },
];

export function getFeatureIntro(id: string | undefined): FeatureIntro | undefined {
  return id ? FEATURE_INTROS.find((i) => i.id === id) : undefined;
}
