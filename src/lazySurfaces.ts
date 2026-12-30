/**
 * 앱의 지연 로드 화면 레지스트리 — 화면마다 **정의는 여기 한 번**이다(src/lib/lazyPreload.ts 머리 주석).
 *
 * 한 곳에 모으는 이유: 같은 모달을 여러 파일이 각자 lazy() 로 만들면(AI 일괄 정리 모달 6벌, AI 계획 검토 5벌,
 * 시트 차트 3벌이었다) 한 정의를 미리 받아도 다른 정의는 여전히 대기 화면을 거친다. 새 지연 화면은 여기에
 * 추가하고, 여는 버튼에 preloadIntentProps(X) 를 펼친다. 맨 React.lazy 는 check:surface ⓔ 가 막는다.
 *
 * idle: 그 창 그룹이 부팅을 마친 뒤 한가할 때 미리 받는다 — 자주 쓰는 화면만("main" = 본 창, "settings" = 설정 창).
 * 나머지는 여는 버튼의 의도(마우스 올림·포커스·누르기 시작)로 받는다.
 */
import { lazyPreload } from "./lib/lazyPreload";

export const LazyActivityHistoryPanel = lazyPreload(() => import("./components/ActivityHistoryPanel").then((m) => ({ default: m.ActivityHistoryPanel })), { name: "LazyActivityHistoryPanel" });
export const AiActionsCard = lazyPreload(() => import("./components/settings/AiActionsCard").then((m) => ({ default: m.AiActionsCard })), { name: "AiActionsCard", idle: "settings" });
export const AiAgentReviewModal = lazyPreload(() => import("./components/AiAgentReviewModal").then((m) => ({ default: m.AiAgentReviewModal })), { name: "AiAgentReviewModal" });
export const AiBatchOrganizeModal = lazyPreload(() => import("./components/AiBatchOrganizeModal").then((m) => ({ default: m.AiBatchOrganizeModal })), { name: "AiBatchOrganizeModal" });
export const AiCapabilityCatalog = lazyPreload(() => import("./components/settings/AiCapabilityCatalog").then((m) => ({ default: m.AiCapabilityCatalog })), { name: "AiCapabilityCatalog", idle: "settings" });
export const AiChatSection = lazyPreload(() => import("./components/settings/AiChatSection").then((m) => ({ default: m.AiChatSection })), { name: "AiChatSection", idle: "settings" });
export const AiPermissionsSection = lazyPreload(() => import("./components/settings/AiPermissionsSection").then((m) => ({ default: m.AiPermissionsSection })), { name: "AiPermissionsSection", idle: "settings" });
export const AiPresetsSection = lazyPreload(() => import("./components/settings/AiPresetsSection").then((m) => ({ default: m.AiPresetsSection })), { name: "AiPresetsSection", idle: "settings" });
export const AiProviderSection = lazyPreload(() => import("./components/settings/AiProviderSection").then((m) => ({ default: m.AiProviderSection })), { name: "AiProviderSection", idle: "settings" });
export const AskAiModal = lazyPreload(() => import("./components/AskAiModal").then((m) => ({ default: m.AskAiModal })), { name: "AskAiModal", idle: "main" });
export const BrainSection = lazyPreload(() => import("./components/settings/BrainSection").then((m) => ({ default: m.BrainSection })), { name: "BrainSection", idle: "settings" });
export const BrainReviewModal = lazyPreload(() => import("./components/brain/BrainReviewModal").then((m) => ({ default: m.BrainReviewModal })), { name: "BrainReviewModal" });
export const TidyPreviewModal = lazyPreload(() => import("./components/settings/TidyPreviewModal").then((m) => ({ default: m.TidyPreviewModal })), { name: "TidyPreviewModal" });
export const RoleProposalModal = lazyPreload(() => import("./components/brain/RoleProposalModal").then((m) => ({ default: m.RoleProposalModal })), { name: "RoleProposalModal" });
export const BriefTab = lazyPreload(() => import("./components/home/BriefTab").then((m) => ({ default: m.BriefTab })), { name: "BriefTab", idle: "main" });
export const CalendarTab = lazyPreload(() => import("./components/home/CalendarTab").then((m) => ({ default: m.CalendarTab })), { name: "CalendarTab", idle: "main" });
export const ChatViewPanel = lazyPreload(() => import("./components/leftpanel/chat/ChatViewPanel").then((m) => ({ default: m.ChatViewPanel })), { name: "ChatViewPanel" });
/** 더보기 "노트 맥락" 패널 — 부팅 번들에 넣지 않는다(열 때만). */
export const NoteContextPanel = lazyPreload(() => import("./components/editor/NoteContextPanel").then((m) => ({ default: m.NoteContextPanel })), { name: "NoteContextPanel" });
export const ChartEditor = lazyPreload(() => import("./components/sheet/ChartEditor").then((m) => ({ default: m.ChartEditor })), { name: "ChartEditor" });
export const ChartRefPreview = lazyPreload(() => import("./components/preview/ChartRefPreview").then((m) => ({ default: m.ChartRefPreview })), { name: "ChartRefPreview" });
export const CollectSection = lazyPreload(() => import("./components/settings/CollectSection").then((m) => ({ default: m.CollectSection })), { name: "CollectSection", idle: "settings" });
export const DashboardSection = lazyPreload(() => import("./components/settings/DashboardSection").then((m) => ({ default: m.DashboardSection })), { name: "DashboardSection", idle: "settings" });
export const AttachmentsSection = lazyPreload(() => import("./components/settings/AttachmentsSection").then((m) => ({ default: m.AttachmentsSection })), { name: "AttachmentsSection", idle: "settings" });
export const DataManagementSection = lazyPreload(() => import("./components/settings/DataManagementSection").then((m) => ({ default: m.DataManagementSection })), { name: "DataManagementSection", idle: "settings" });
/** 달력의 날짜 상세(축·브리프 훅·briefing.css) — 좌측 패널(부팅 번들)의 사이드바 달력이 지연 조각으로 쓴다. 달력 탭은 정적 import 로 같은 조각을 공유한다. */
export const DayDetailBody = lazyPreload(() => import("./components/home/calendar/DayDetailPanel").then((m) => ({ default: m.DayDetailBody })), { name: "DayDetailBody", idle: "main" });
export const DiagramSection = lazyPreload(() => import("./components/diagram/DiagramSection").then((m) => ({ default: m.DiagramSection })), { name: "DiagramSection", idle: "main" });
export const DocPreview = lazyPreload(() => import("./components/preview/DocPreview").then((m) => ({ default: m.DocPreview })), { name: "DocPreview" });
export const EditorPanel = lazyPreload(() => import("./components/EditorPanel").then((m) => ({ default: m.EditorPanel })), { name: "EditorPanel", idle: "main" });
export const EmojiGrid = lazyPreload(() => import("./components/emoji/EmojiGrid").then((m) => ({ default: m.EmojiGrid })), { name: "EmojiGrid" });
export const ReportModal = lazyPreload(() => import("./components/leftpanel/chat/ReportModal").then((m) => ({ default: m.ReportModal })), { name: "ReportModal" });
export const NotebookContextModal = lazyPreload(() => import("./components/NotebookContextModal").then((m) => ({ default: m.NotebookContextModal })), { name: "NotebookContextModal" });
export const MapCanvas = lazyPreload(() => import("./components/diagram/MapCanvas").then((m) => ({ default: m.MapCanvas })), { name: "MapCanvas", idle: "main" });
export const PointPreview = lazyPreload(() => import("./components/preview/PointPreview").then((m) => ({ default: m.PointPreview })), { name: "PointPreview" });
export const HabitForm = lazyPreload(() => import("./components/settings/briefing/HabitForm").then((m) => ({ default: m.HabitForm })), { name: "HabitForm" });
export const GraphTab = lazyPreload(() => import("./components/home/graph/GraphTab").then((m) => ({ default: m.GraphTab })), { name: "GraphTab", idle: "main" });
export const HomeMapPane = lazyPreload(() => import("./components/home/HomeMapPane").then((m) => ({ default: m.HomeMapPane })), { name: "HomeMapPane", idle: "main" });
// HTML 계열 섹션(`page`)·샌드박스 렌더러 — dompurify(≈33KB)를 끌고 오므로 반드시 지연 청크(모바일 부팅 여유 보호, P0-5).
export const HtmlCodeEditor = lazyPreload(() => import("./components/html/HtmlCodeEditor").then((m) => ({ default: m.HtmlCodeEditor })), { name: "HtmlCodeEditor" });
export const HtmlSandboxFrame = lazyPreload(() => import("./components/html/HtmlSandboxFrame").then((m) => ({ default: m.HtmlSandboxFrame })), { name: "HtmlSandboxFrame" });
export const PageSection = lazyPreload(() => import("./components/html/PageSection").then((m) => ({ default: m.PageSection })), { name: "PageSection" });
export const MobileSheetEdit = lazyPreload(() => import("./mobile/MobileSheetEdit").then((m) => ({ default: m.MobileSheetEdit })), { name: "MobileSheetEdit" });
export const ImagePreview = lazyPreload(() => import("./components/preview/ImagePreview").then((m) => ({ default: m.ImagePreview })), { name: "ImagePreview", idle: "main" });
export const InternalNotePreview = lazyPreload(() => import("./components/preview/InternalNotePreview").then((m) => ({ default: m.InternalNotePreview })), { name: "InternalNotePreview" });
export const LazyAiConfirmModal = lazyPreload(() => import("./components/AiConfirmModal").then((m) => ({ default: m.AiConfirmModal })), { name: "LazyAiConfirmModal", idle: "main" });
export const LazyAiResultModal = lazyPreload(() => import("./components/AiResultModal").then((m) => ({ default: m.AiResultModal })), { name: "LazyAiResultModal", idle: "main" });
export const LazyArchiveModal = lazyPreload(() => import("./components/ArchiveModal").then((m) => ({ default: m.ArchiveModal })), { name: "LazyArchiveModal" });
export const LazyBrowserAuxOverlay = lazyPreload(() => import("./components/BrowserAuxOverlay").then((m) => ({ default: m.BrowserAuxOverlay })), { name: "LazyBrowserAuxOverlay" });
export const LazyExportModal = lazyPreload(() => import("./components/export/ExportModal").then((m) => ({ default: m.ExportModalHost })), { name: "LazyExportModal" });
export const LazyFilterModal = lazyPreload(() => import("./components/leftpanel/FilterModal").then((m) => ({ default: m.FilterModal })), { name: "LazyFilterModal" });
export const LazyFeatureBriefModal = lazyPreload(() => import("./components/onboarding/FeatureBriefModal").then((m) => ({ default: m.FeatureBriefModal })), { name: "LazyFeatureBriefModal" });
export const LazyFolderOrganizeModal = lazyPreload(() => import("./components/FolderOrganizeModal").then((m) => ({ default: m.FolderOrganizeModal })), { name: "LazyFolderOrganizeModal" });
export const LazyOnboardingWizard = lazyPreload(() => import("./components/onboarding/OnboardingWizard").then((m) => ({ default: m.OnboardingWizard })), { name: "LazyOnboardingWizard" });
export const LazySettingsPanel = lazyPreload(() => import("./components/SettingsPanel").then((m) => ({ default: m.SettingsPanel })), { name: "LazySettingsPanel" });
export const LazyTrashModal = lazyPreload(() => import("./components/TrashModal").then((m) => ({ default: m.TrashModal })), { name: "LazyTrashModal" });
export const LicenseSection = lazyPreload(() => import("./components/settings/LicenseSection").then((m) => ({ default: m.LicenseSection })), { name: "LicenseSection", idle: "settings" });
export const LinkReaderPreview = lazyPreload(() => import("./components/preview/LinkReaderPreview").then((m) => ({ default: m.LinkReaderPreview })), { name: "LinkReaderPreview" });
export const NoteDatesList = lazyPreload(() => import("./components/attachments/NoteDatesList").then((m) => ({ default: m.NoteDatesList })), { name: "NoteDatesList" });
export const NotePreview = lazyPreload(() => import("./components/preview/NotePreview").then((m) => ({ default: m.NotePreview })), { name: "NotePreview", idle: "main" });
export const NoteRegionsList = lazyPreload(() => import("./components/attachments/NoteRegionsList").then((m) => ({ default: m.NoteRegionsList })), { name: "NoteRegionsList" });
export const NotificationsSection = lazyPreload(() => import("./components/settings/NotificationsSection").then((m) => ({ default: m.NotificationsSection })), { name: "NotificationsSection", idle: "settings" });
export const PetSection = lazyPreload(() => import("./components/settings/PetSection").then((m) => ({ default: m.PetSection })), { name: "PetSection", idle: "settings" });
export const PresetManageModal = lazyPreload(() => import("./components/presets/PresetManageModal").then((m) => ({ default: m.PresetManageModal })), { name: "PresetManageModal" });
export const RegionExpanded = lazyPreload(() => import("./components/leftpanel/expanded/RegionExpanded").then((m) => ({ default: m.RegionExpanded })), { name: "RegionExpanded" });
export const RegionPreview = lazyPreload(() => import("./components/preview/RegionPreview").then((m) => ({ default: m.RegionPreview })), { name: "RegionPreview" });
export const SectionPreview = lazyPreload(() => import("./components/preview/SectionPreview").then((m) => ({ default: m.SectionPreview })), { name: "SectionPreview", idle: "main" });
export const HtmlAssist = lazyPreload(() => import("./components/assist/HtmlAssist").then((m) => ({ default: m.HtmlAssist })), { name: "HtmlAssist" });
export const SheetAssist = lazyPreload(() => import("./components/assist/SheetAssist").then((m) => ({ default: m.SheetAssist })), { name: "SheetAssist", idle: "main" });
export const SheetChart = lazyPreload(() => import("./components/sheet/SheetChart").then((m) => ({ default: m.SheetChart })), { name: "SheetChart", idle: "main" });
export const SheetSection = lazyPreload(() => import("./components/sheet/SheetSection").then((m) => ({ default: m.SheetSection })), { name: "SheetSection", idle: "main" });
export const SourcePreview = lazyPreload(() => import("./components/preview/SourcePreview").then((m) => ({ default: m.SourcePreview })), { name: "SourcePreview", idle: "main" });
export const SyncSection = lazyPreload(() => import("./components/settings/SyncSection").then((m) => ({ default: m.SyncSection })), { name: "SyncSection", idle: "settings" });
export const TextAssist = lazyPreload(() => import("./components/assist/TextAssist").then((m) => ({ default: m.TextAssist })), { name: "TextAssist", idle: "main" });
export const TimelineTab = lazyPreload(() => import("./components/home/timeline/TimelineTab").then((m) => ({ default: m.TimelineTab })), { name: "TimelineTab", idle: "main" });
export const VideoPreview = lazyPreload(() => import("./components/preview/VideoPreview").then((m) => ({ default: m.VideoPreview })), { name: "VideoPreview" });
export const ViewSection = lazyPreload(() => import("./components/settings/ViewSection").then((m) => ({ default: m.ViewSection })), { name: "ViewSection", idle: "settings" });
export const WorldMapGL = lazyPreload(() => import("./components/map/WorldMapGL").then((m) => ({ default: m.WorldMapGL })), { name: "WorldMapGL", idle: "main" });
// 챗 쓰기 미리보기(chat-answer-ui W3) — 폰(/app)은 쓰기 칩을 그리지 않는데 diff 코드까지 모바일 부팅에 실리던 것을 뺀다(check:bundle).
export const LazyWritePreviews = lazyPreload(() => import("./components/leftpanel/chat/WritePreview").then((m) => ({ default: m.WritePreviews })), { name: "LazyWritePreviews", idle: "main" });
// 만들고 채우기 카드(chat-answer-ui W5) — 제안이 온 답에만 쓰고 마크다운 렌더러를 함께 쓴다. 모바일 부팅 여유가 얇아 뺀다(check:bundle).
export const LazyCreateCard = lazyPreload(() => import("./components/leftpanel/chat/CreateCard").then((m) => ({ default: m.CreateCard })), { name: "LazyCreateCard", idle: "main" });
// 근거·검색 카드 — 끌기(lib/noteDrag)를 끌고 와서 폰 부팅에서 뺀다(chat-answer-ui W7).
export const LazyChatSearchToolCard = lazyPreload(() => import("./components/leftpanel/chat/ChatSearchToolCard").then((m) => ({ default: m.ChatSearchToolCard })), { name: "LazyChatSearchToolCard", idle: "main" });
// 예약 칩·배달 카드 — 예약을 쓰는 대화에만 나온다(폰 부팅 여유).
export const LazyRunChip = lazyPreload(() => import("./components/leftpanel/chat/ScheduledRunParts").then((m) => ({ default: m.RunChip })), { name: "LazyRunChip" });
export const LazyScheduleCard = lazyPreload(() => import("./components/leftpanel/chat/ScheduleCard").then((m) => ({ default: m.ScheduleCard })), { name: "LazyScheduleCard", idle: "main" });
export const LazyScheduledCard = lazyPreload(() => import("./components/leftpanel/chat/ScheduledRunParts").then((m) => ({ default: m.ScheduledCard })), { name: "LazyScheduledCard" });
// 쓰기 제안(폰엔 안 그린다)·기억 칩·기억 추출 모달 — 그 일이 있는 대화에만(폰 부팅 여유).
export const LazyWriteChips = lazyPreload(() => import("./components/leftpanel/chat/WriteParts").then((m) => ({ default: m.WriteChips })), { name: "LazyWriteChips", idle: "main" });
export const LazyMemoryChips = lazyPreload(() => import("./components/leftpanel/chat/MemoryChips").then((m) => ({ default: m.MemoryChips })), { name: "LazyMemoryChips" });
export const LazyChatMemoryExtractModal = lazyPreload(() => import("./components/leftpanel/chat/ChatMemoryExtractModal").then((m) => ({ default: m.ChatMemoryExtractModal })), { name: "LazyChatMemoryExtractModal" });
export const LazyChatPlacesMap = lazyPreload(() => import("./components/leftpanel/chat/formats/PlacesMap"), { name: "LazyChatPlacesMap" });
// 챗 마크다운 렌더러 — tiptap markdown·확장 세트(mdSerialize 청크 ≈718KB)를 끌고 와서 부팅 번들에 들이면 안 된다(check:bundle).
export const LazyChatMarkdown = lazyPreload(() => import("./components/leftpanel/chat/ChatMarkdown").then((m) => ({ default: m.ChatMarkdown })), { name: "LazyChatMarkdown", idle: "main" });
// 사이드바 챗 입력 상자(TipTap) — 정적으로 import 하면 tiptap 코어·확장(≈400KB)이 부팅 번들에 들어온다(check:bundle).
export const LazyChatRichComposer = lazyPreload(() => import("./components/leftpanel/chat/ChatRichComposer").then((m) => ({ default: m.ChatRichComposer })), { name: "LazyChatRichComposer", idle: "main" });
