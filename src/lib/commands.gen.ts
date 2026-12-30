// AUTO-GENERATED — DO NOT EDIT

export type AppError = { code: "NOT_FOUND"|"VALIDATION"|"CONFLICT"|"IO"|"DB"; message: string };

export interface NoteSummary {
  id: string;
  folder_id: string;
  title: string;
  year: number;
  is_favorite: boolean;
  content_locked?: boolean;
  past?: boolean;
  exported_at: string | null;
  has_image: boolean;
  tag_names: string[];
  region: string | null;
  region_names?: string[];
  status: string | null;
  icon: string | null;
  lat: number | null;
  lng: number | null;
  created_at: string;
  updated_at: string;
  month: number | null;
  day: number | null;
  end_year?: number | null;
  end_month?: number | null;
  end_day?: number | null;
  remind?: boolean;
  start_time?: string | null;
  end_time?: string | null;
  remind_offset_min?: number | null;
  rrule?: string | null;
  snippet?: string | null;
}

export interface NoteDetail {
  note: NoteSummary;
  sections: Section[];
  sources: Source[];
  attachments: Attachment[];
}

export interface Section {
  id: string;
  name: string;
  body_md: string;
  position: number;
  kind: 'text' | 'diagram' | 'sheet' | 'slide' | 'page';
  ai_origin?: string | null;
  updated_at?: string | null;
}

export interface Source {
  id: string;
  name: string;
  ext: string;
  body: string;
  position: number;
  truncated?: boolean;
}

export interface Attachment {
  id: string;
  name: string;
  kind: 'image' | 'doc' | 'link' | 'audio' | 'note' | 'internal' | 'chart' | 'bookmark';
  rel_path: string | null;
  url: string | null;
  ext_path?: string | null;
  size_bytes: number | null;
  position: number;
  transcript?: string | null;
  transcript_inserted?: boolean;
}

export interface Folder {
  id: string;
  workspace_id: string;
  name: string;
  position: number;
  is_open: boolean;
  note_count: number;
  color_hue: number | null;
  icon: string | null;
  rules: string | null;
  search_excluded: boolean;
  ai_excluded: boolean;
  auto_role?: string | null;
  parent_id?: string | null;
  brain_bundle?: boolean;
  effective_search_excluded?: boolean;
  effective_ai_excluded?: boolean;
}

export interface ActivityItem {
  id: string;
  workspace_id: string;
  note_id: string | null;
  kind: string;
  summary: string;
  payload: string | null;
  created_at: string;
  note_title: string | null;
  note_alive: boolean;
}

export interface NotePlanMeta {
  id: string;
  folder_id: string;
  title?: string;
  updated_at?: string;
}

export interface PlanSourceNote {
  id: string;
  title: string;
  bodyMd: string;
}

export interface AiPlanOut {
  title: string;
  summary: string;
  actions: { id: string, type: 'create_note' | 'update_note' | 'delete_note' | 'merge_notes', description: string, payload: { noteId?: string, sourceNoteIds?: string[], title?: string, bodyMd?: string, folderId?: string, sourceNotes?: PlanSourceNote[] } }[];
  applyScope?: { workspaceId?: string, noteRevisions: { [key: string]: string }, noteFolderIds: { [key: string]: string }, folderIds: string[] };
  truncatedCount?: number;
  filteredOutOfScopeCount?: number;
}

export interface AiPlanAction {
  action_id: string;
  kind: 'create_note' | 'update_note' | 'delete_note' | 'merge_notes';
  payload: { note_id?: string, source_note_ids?: string[], title?: string, body_md?: string, folder_id?: string };
}

export interface AiPlanScope {
  note_revisions: { [key: string]: string };
  note_folder_ids: { [key: string]: string };
  folder_ids: string[];
}

export interface AiPlanActionResult {
  action_id: string;
  status: 'applied' | 'already_applied' | 'failed';
  note_id?: string;
  error?: string;
}

export interface AiHistoryItem {
  id: string;
  workspace_id: string;
  note_id?: string;
  action_type: 'operation.outcome';
  prompt_or_input?: string;
  result_text: string;
  created_at: string;
}

export interface AiUsageRow {
  workspace_id: string;
  day: string;
  action_type: string;
  provider: string;
  calls: number;
}

export interface CallLogEntry {
  ts: string;
  id: string;
  op?: string;
  caller?: string;
  provider: string;
  model: string;
  fallback_used: boolean;
  note_id?: string;
  attempts: number;
  http_status?: number;
  duration_ms?: number;
  prompt_bytes: number;
  response_bytes?: number;
  outcome?: 'ok' | 'error' | 'deadline' | 'cancelled';
  error?: string;
  prompt_head?: string;
  response_head?: string;
  request_id?: string;
  discard_reason?: string;
  tokens_in?: number;
  tokens_out?: number;
  tokens_estimated?: boolean;
  profile_id?: string;
}

export interface AiUsageStat {
  calls: number;
  ok: number;
  err: number;
  tokens_in: number;
  tokens_out: number;
  estimated_calls: number;
  ms_p50?: number;
}

export interface AiProfileUsage {
  today: AiUsageStat;
  window: AiUsageStat;
  top_features: { feature: string, calls: number }[];
  cap: number;
}

export interface UsageDailyRow {
  day: string;
  feature: string;
  tier: 'T0' | 'T1' | 'T2';
  provider: string;
  model: string;
  calls: number;
  ok: number;
  err: number;
  tokens_in: number;
  tokens_out: number;
  estimated_calls: number;
  ms_p50?: number;
  est_cost?: number;
}

export interface AiEfficiencyReport {
  days: number;
  rows: UsageDailyRow[];
  week_remote_cost: number;
  week_unpriced_calls: number;
  local_pct?: number;
  quality: { window_days: number, tidy_moves: number, corrections: number, undos: number, correction_rate?: number };
  savings: { skipped_calls: number, unestimated_calls: number, tokens_saved: number, cost_saved: number };
}

export interface CallsSummary {
  total: number;
  by_outcome: { [key: string]: number };
  by_provider: { [key: string]: number };
  median_duration_ms?: number;
  p90_duration_ms?: number;
  discard_reasons: { [key: string]: number };
}

export interface AttachmentThumb {
  id: string;
  rel_path: string;
}

export interface AttachmentQueryItem {
  id: string;
  note_id: string;
  name: string;
  kind: string;
  rel_path: string | null;
  size_bytes: number | null;
  created_at: string;
  title: string;
  year: number;
  thumb_rel_path: string | null;
}

export interface BrainRefineChange {
  kind: 'split' | 'merge' | 'drop' | 'move' | 'rewrite' | 'assume';
  why: string;
}

export interface BrainResortLive {
  run_id: string;
  done: number;
  total: number;
}

export interface BrainResortDone {
  run_id: string;
  status: string;
  moved: number;
  left: number;
  stopped: boolean;
  cap_reached: boolean;
}

export interface BrainRefineOption {
  label: string;
  line: string;
  text: string | null;
  loop_warning?: boolean;
}

export interface BrainRefineQuestion {
  kind: string;
  line: string;
  ask: string;
  candidates: string[];
  default?: number;
  options: BrainRefineOption[];
  blocking?: boolean;
}

export interface BrainNlSystemProblem {
  level: string;
  code: string;
  line: string;
  message: string;
  params?: any;
}

export interface BrainCardRefine {
  when: string;
  steps: string[];
  notify: string;
  changes: BrainRefineChange[];
  questions: BrainRefineQuestion[];
  note: string;
  skipped_ai: boolean;
  ai_rejected?: boolean;
  ai_unavailable?: string;
  system_problems: BrainNlSystemProblem[];
}

export interface BrainLineSegment {
  kind: 'txt' | 'folder' | 'note' | 'verb' | 'prev' | 'hole' | 'instr' | 'when' | 'free' | 'assumed' | 'cond';
  text: string;
  from: number;
  to: number;
  hint?: string;
}

export interface BrainCond {
  field: string;
  op: string;
  value?: string;
  n?: number;
  unit?: string;
  from?: string;
}

export interface BrainStepSubject {
  kind: 'folder' | 'note' | 'prev' | 'hole';
  name: string | null;
}

export interface BrainStepDest {
  kind: 'folder' | 'same_place' | 'hole';
  name: string | null;
}

export interface BrainVerbMatch {
  id: string;
  kind: string;
  wiki_mode: 'add' | 'update' | 'rewrite' | null;
  canonical: string;
  word: string;
  ending: 'terminal' | 'connective';
  is_synonym: boolean;
  ambiguous_synonym: boolean;
  notice: string | null;
}

export interface BrainStepParse {
  subject: BrainStepSubject | null;
  scope_mode: 'new' | 'changed' | 'all' | null;
  conds: BrainCond[];
  guide: string | null;
  guide_is_folder: boolean;
  instruction: string | null;
  verb: BrainVerbMatch | null;
  extra_verbs: BrainVerbMatch[];
  has_connective: boolean;
  ambiguous_verb: string | null;
  dest: BrainStepDest | null;
  holes: string[];
  unknown: string[];
  vague_words: string[];
  mixed_when: string | null;
  mixed_notify: string | null;
}

export interface BrainAssumedValue {
  word: string;
  value: string;
}

export interface BrainWhenParse {
  trigger_kind: 'repeat' | 'arrive' | 'after' | 'manual' | null;
  freq: 'daily' | 'weekday' | 'weekend' | 'weekly' | 'monthly' | null;
  days: string[];
  month_day: number | null;
  month_end: boolean;
  time: string | null;
  delay_min: number | null;
  after_action: string | null;
  assumed: BrainAssumedValue[];
  unknown: string[];
  times?: string[];
  interval_hours?: number | null;
  quiet?: boolean | null;
  event?: 'new' | 'edit' | 'tag' | 'status' | 'moved' | null;
  count?: number | null;
  folder?: string | null;
  after_on?: 'done' | 'ok' | 'fail' | null;
}

export interface BrainNotifyParse {
  channel: 'chat' | 'report' | 'toast' | 'silent' | null;
  hint: string | null;
  unknown: string[];
}

export interface BrainLineParse {
  role: 'when' | 'step' | 'notify';
  raw: string;
  segments: BrainLineSegment[];
  step: BrainStepParse | null;
  when: BrainWhenParse | null;
  notify: BrainNotifyParse | null;
}

export interface BrainStatus {
  enabled: boolean;
  wiki_folder_id: string | null;
  wiki_index_note_id: string | null;
  last_tidy_at: string | null;
  pending: number;
  topics: number;
  calls_today: number;
  call_cap: number;
  calls_per_note: number | null;
  roles: number;
}

export interface BrainEnableResult {
  wiki_folder_id: string;
  wiki_index_note_id: string;
  created_folder_ids: string[];
}

export interface BrainMethodInfo {
  method: string;
  undo: string | null;
  update: number | null;
  presets: BrainPresetInfo[];
}

export interface BrainMethodMapRow {
  folder_id: string;
  name: string;
  key: string;
  suggested: string;
  fixed: boolean;
}

export interface BrainPresetInfo {
  id: string;
  name: string;
  base: string;
  use: string;
}

export interface BrainMethodPreview {
  rows: BrainMethodMapRow[];
  cards_new: string[];
  cards_stop: string[];
  cards_keep: string[];
}

export interface BrainRun {
  id: string;
  automation_id: string;
  automation_kind: string;
  trigger: 'schedule' | 'manual' | 'arrive' | 'after';
  dry_run: boolean;
  started_at: string;
  finished_at: string | null;
  status: 'running' | 'ok' | 'partial' | 'failed' | 'undone';
  notes_scanned: number;
  applied_count: number;
  skipped_count: number;
  ai_calls: number;
  model_used: string | null;
  redactions: number;
  error_code: string | null;
  report: any;
  plan: any;
  pending_undo: number;
}

export interface TidyPreviewItem {
  note_id: string;
  title: string;
  folder_before: string;
  folder_after: string | null;
  tags_before: string[];
  tags_after: string[];
  date_before: string | null;
  date_after: string | null;
  region_before: string | null;
  region_after: string | null;
  role: string | null;
  topic_hint: string | null;
  stale: boolean;
  hold: string | null;
}

export interface TidyPreview {
  run_id: string;
  status: string;
  error_code: string | null;
  ai_calls: number;
  expires_at: string | null;
  expired: boolean;
  applied_run_id: string | null;
  items: TidyPreviewItem[];
  excluded: { note_id: string, title: string, reason: string }[];
}

export interface TidyApplyResult {
  run_id: string;
  applied: number;
  skipped: { note_id: string, reason: string }[];
  failed: number;
}

export interface UndoReport {
  undone: number;
  conflicts: number;
  unrestorable: number;
  skipped: { note_id: string | null, kind: string, reason: string }[];
}

export interface NoteChange {
  run_id: string;
  at: string;
  note_id: string;
  title: string;
  moved_to_folder_name: string | null;
  tags_added: string[];
  date: string | null;
  region: string | null;
  status: string | null;
  sections_written: number;
  links_added: number;
  created: boolean;
  trashed: boolean;
}

export interface ChatMetrics {
  answers: number;
  down: number;
  regen: number;
  loop_cap: number;
  cited: number;
  decision_undo: number;
  days: number;
}

export interface BrainSummary {
  material: number;
  record: number;
  topics: number;
  links: number;
  pending: number;
  needs_review: number;
  unverified: number;
}

export interface BrainProposal {
  kind: 'review' | 'merge' | 'rule' | 'trial';
  id: string;
  title: string;
  note_id: string | null;
  keep_id: string | null;
  keep_title: string | null;
  drop_id: string | null;
  drop_title: string | null;
  folder_id: string | null;
  reason: string | null;
  line: string | null;
  key: string | null;
  flag?: 'unsure' | 'suspicious' | null;
  meta_overwrite?: MetaOverwriteItem[];
  trial?: TrialItem;
}

export interface TrialItem {
  suggestion_id: string;
  role_name: string;
  move_to: string | null;
  fields: string[];
}

export interface ProposedRole {
  builtin?: string;
  id?: string;
  kind: string;
  name: string;
  instruction: string;
  condition: string;
  trigger_kind: string;
  trigger: any;
  scope: any;
  result: any;
  config: any;
  grade_overrides: any;
}

export interface ProposalRow {
  def: ProposedRole;
  ok: boolean;
  reason?: string;
  status: 'new' | 'changed' | 'same';
}

export interface FolderRef {
  id: string;
  name: string;
}

export interface RoleRow {
  id: string;
  kind: 'move' | 'meta' | 'answer';
  name: string;
  instruction: string;
  condition: string;
  trigger_kind: 'arrive' | 'repeat' | 'after' | 'manual';
  trigger: any;
  scope: any;
  result: any;
  config: any;
  grade_overrides: any;
  trial_left: number;
  rank: number;
  enabled: boolean;
  rides_tidy: boolean;
  scope_folders: FolderRef[];
  dest_folders: FolderRef[];
}

export interface AutomationGroup {
  id: string;
  name: string;
  trigger_kind: 'arrive' | 'repeat' | 'after' | 'manual';
  trigger: any;
  rank: number;
  enabled: boolean;
  preset_id: string | null;
  preset_version: number | null;
  steps: string[];
  step_rows: AutomationStep[];
  passed?: boolean;
  passed_at?: string | null;
  rules?: AgentRules;
}

export interface CheckIssue {
  step_id: string | null;
  code: string;
  params: any;
}

export interface GroupCheckReport {
  ok: boolean;
  issues: CheckIssue[];
  warnings: CheckIssue[];
  infos?: CheckIssue[];
  passed_at: string | null;
}

export interface AgentRules {
  skip_recent_human_days: number;
  max_per_run: number;
  skip_after_failures: number;
  agent_note: string;
  reprocess_on_change?: boolean;
  guide_notes?: string[];
}

export interface GroupDraft {
  trigger_kind: 'arrive' | 'repeat' | 'after' | 'manual';
  trigger: any;
  steps: DraftStep[];
  notify: 'chat' | 'report' | 'silent' | 'fail' | 'approve' | null;
  notes: string[];
}

export interface DraftStep {
  id: string | null;
  kind: string;
  name: string;
  instruction: string;
  condition: string;
  scope: any;
  result: any;
  config: any;
  input_source: 'prev' | 'folder';
}

export interface AutomationStep {
  id: string;
  step_no: number;
  kind: string;
  builtin_key: string | null;
  name: string;
  instruction: string;
  condition: string;
  scope: any;
  result: any;
  config: any;
  notify: 'chat' | 'report' | 'silent' | 'fail' | 'approve' | null;
  input_source: 'prev' | 'folder';
  held: boolean;
  rides_tidy: boolean;
  trial_left: number;
  grade_overrides: any;
  trigger_kind: string;
  trigger: any;
  rank: number;
  scope_folders: FolderRef[];
  dest_folders: FolderRef[];
}

export interface BuiltinRow {
  id: string;
  key: string;
  enabled: boolean;
  kind: string;
  trigger_kind: string;
  trigger: any;
  rank: number;
  notify: 'chat' | 'report' | 'silent' | 'fail' | 'approve';
  profile_id: string;
  scope_folders: FolderRef[];
  dest_folders: FolderRef[];
  wiki_folders: FolderRef[];
}

export interface ScopePreview {
  notes: number;
  calls: number;
  rides_tidy: boolean;
}

export interface StepEstimate {
  step_id: string;
  kind: string;
  notes: number;
  calls: number;
  tokens: number;
}

export interface GroupEstimate {
  steps: StepEstimate[];
  notes: number;
  calls: number;
  tokens: number;
}

export interface MetaOverwriteItem {
  suggestion_id: string;
  field: 'date' | 'region';
  current: string;
  proposed: string;
}

export interface BrainProposals {
  enabled: boolean;
  items: BrainProposal[];
}

export interface CollectedNote {
  note_id: string;
  title: string;
  excerpt: string | null;
  source_id: string | null;
  source_name: string | null;
  source_kind: string | null;
  collected_at: string;
  tags: string[];
}

export interface BriefingNoteQuote {
  note_id: string;
  title: string;
  text: string;
}

export interface RecentWorkNote {
  note_id: string;
  title: string;
  folder_name: string | null;
  last_at: string;
}

export interface ResumeRow {
  kind: 'last_work' | 'recent_change' | 'decision' | 'open_item';
  note_id: string;
  section_id: string | null;
  title: string;
  text: string | null;
  at: string | null;
}

export interface CalendarMark {
  id: string;
  workspace_id: string;
  source_id: string | null;
  uid: string | null;
  title: string;
  year: number | null;
  month: number;
  day: number;
  repeat: string;
  lunar: boolean;
  day_off: boolean;
  color_hue: number | null;
  created_at: string;
  updated_at: string;
}

export interface CalendarSource {
  id: string;
  workspace_id: string;
  name: string;
  url: string | null;
  enabled: boolean;
  color_hue: number | null;
  fetched_at: string | null;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface CalendarMarkHide {
  source: string;
  iso_day: string;
}

export interface CalendarMarkImport {
  uid: string | null;
  title: string;
  year: number | null;
  month: number;
  day: number;
  repeat: string;
  day_off: boolean;
}

export interface CaptureStatus {
  ledger_enabled: boolean;
  running: boolean;
  port: number;
  token: string;
}

export interface PendingSubtitle {
  note_id: string;
  title: string;
  video_id: string;
  status: string;
}

export interface DetectedChatSession {
  id: string;
  kind: string;
  project: string;
  title: string;
  last_prompt: string;
  prompt_count: number;
  last_active_at: string | null;
  relative_time: string;
}

export interface CollectSource {
  id: string;
  workspace_id: string;
  kind: string;
  name: string;
  config: string;
  enabled: boolean;
  dry_run: boolean;
  show_in_briefing: boolean;
  target_folder_id: string | null;
  post_process: string;
  post_process_model: string | null;
  interval_minutes: number | null;
  last_run_at: string | null;
  last_status: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface DryRunItem {
  title: string;
  guid: string;
  seen: boolean;
  preview: string;
}

export interface CollectHistoryNote {
  note_id: string;
  title: string;
  source_name: string | null;
  collected_at: string;
}

export interface CollectRecentNote {
  note_id: string;
  title: string;
  source_name: string | null;
  url: string | null;
  collected_at: string;
  snippet: string;
}

export interface CollectActionStat {
  action_type: string;
  calls: number;
  providers: CollectProviderBreakdown[];
}

export interface CollectProviderBreakdown {
  provider: string;
  calls: number;
}

export interface LocalCandidate {
  key: string;
  kind: string;
  label: string;
  detail: string;
  recent_count: number;
  last_seen_at: string | null;
  source_id: string | null;
  config: string;
}

export interface BoardTodoItem {
  section_id: string;
  line_index: number;
  text: string;
  checked: boolean;
}

export interface BoardNote {
  id: string;
  title: string;
  year: number;
  month: number | null;
  day: number | null;
  end_year: number | null;
  end_month: number | null;
  end_day: number | null;
  remind: boolean;
  updated_at: string;
  unchecked_count: number;
  items: BoardTodoItem[];
}

export interface BoardColumn {
  status: string | null;
  status_label: string | null;
  notes: BoardNote[];
  total?: number;
}

export interface BoardResult {
  columns: BoardColumn[];
  total_matched: number;
  cap: number;
  capped: boolean;
}

export interface TodoToggleResult {
  note_id: string;
  section_id: string;
  line_index: number;
  checked: boolean;
  updated_at: string;
}

export interface CalendarItem {
  note_id: string;
  folder_id: string;
  title: string;
  kind: string;
  span_start: string;
  span_end: string;
  year: number;
  month: number | null;
  day: number | null;
  end_year: number | null;
  end_month: number | null;
  end_day: number | null;
  start_time: string | null;
  end_time: string | null;
  is_occurrence: boolean | null;
  remind: boolean;
  date_id: string;
  position: number;
  remind_offset_min: number | null;
  rrule: string | null;
}

export interface CalendarResult {
  year: number;
  month: number;
  items: CalendarItem[];
}

export interface TimelineNoteItem {
  note_id: string;
  title: string;
  kind: string;
  year: number;
  month: number | null;
  day: number | null;
  end_year: number | null;
  end_month: number | null;
  end_day: number | null;
  folder_id: string;
}

export interface TimelineYearBucket {
  folder_id: string;
  year: number;
  count: number;
}

export interface TimelineEra {
  id: string;
  name: string;
  from_year: number;
  to_year: number;
  position: number;
}

export interface TimelineResult {
  from_year: number;
  to_year: number;
  items: TimelineNoteItem[];
  year_buckets: TimelineYearBucket[];
  eras: TimelineEra[];
  total_matched: number;
  cap: number;
  capped: boolean;
}

export interface GraphNode {
  id: string;
  folder_id: string;
  title: string;
  year: number;
  snippet: string;
  degree: number;
}

export interface GraphEdge {
  source: string;
  target: string;
  kind: 'backlink' | 'related';
  weight: number;
}

export interface GraphResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  total: number;
  cap: number;
  capped: boolean;
  edge_total: number;
  edge_cap: number;
  edges_capped: boolean;
}

export interface CoverImageResult {
  note_id: string;
  rel_path: string | null;
  attachment_id: string | null;
}

export interface DueReminder {
  note_id: string;
  title: string;
  kind: string;
  fire_at: string | null;
  related_date_id: string | null;
}

export interface ScheduleTodayResult {
  items: DueReminder[];
}

export interface DiagEntry {
  id: string;
  ts: string;
  level: 'info' | 'warn' | 'error';
  source: string;
  feature: string;
  code: string;
  message: string;
  count: number;
}

export interface DiagWorkerStatus {
  name: string;
  last_beat: string | null;
  state: 'alive' | 'stale' | 'stopped';
}

export interface DiagNotice {
  feature: string;
  code: string;
  params: { [key: string]: string };
  ts: string;
}

export interface AutoBackupEntry {
  name: string;
  path: string;
  created_at: string;
  size_bytes: number;
}

export interface DocExportSection {
  name: string;
  doc: unknown;
}

export interface GeocodeResult {
  label: string;
  lat: number;
  lng: number;
}

export interface Habit {
  id: string;
  workspace_id: string;
  title: string;
  icon: string | null;
  hue: number | null;
  weekday_mask: number;
  position: number;
  archived_at: string | null;
  created_at: string;
  time_of_day: string;
  target_per_week: number | null;
  target_per_month: number | null;
  ends_on: string | null;
  remind_at: string | null;
  kind: string;
  count_target: number | null;
  count_dir: string | null;
  count_unit: string | null;
  count_period: string | null;
  remind_days_before: string | null;
  starts_on: string | null;
}

export interface HabitDay {
  day: string;
  scheduled: boolean;
  done: boolean;
  count: number;
}

export interface HabitWeekRow {
  habit: Habit;
  days: HabitDay[];
  done_count: number;
  scheduled_count: number;
  rate: number | null;
  streak: number;
  lifetime_done: number;
  lifetime_due: number;
  lifetime_rate: number | null;
  goal_done: number;
  due_today: boolean;
  skipped_today: boolean;
  goal_days: HabitDay[];
}

export interface HabitWeek {
  from: string;
  to: string;
  today: string;
  rows: HabitWeekRow[];
  done_count: number;
  scheduled_count: number;
  rate: number | null;
}

export interface HabitTodayItem {
  habit_id: string;
  title: string;
  icon: string | null;
  done: boolean;
  due_today: boolean;
  goal: string | null;
  goal_done: number;
  streak: number;
  lifetime_rate: number | null;
  remind_at: string | null;
  ends_on: string | null;
  count: number | null;
  count_target: number | null;
  count_dir: string | null;
  count_unit: string | null;
}

export interface HabitHistoryDay {
  day: string;
  scheduled: number;
  done: number;
  count: number;
}

export interface HabitPeriod {
  from: string;
  to: string;
  done: number;
  n: number;
  met: boolean;
  current: boolean;
}

export interface HabitHistory {
  from: string;
  to: string;
  days: HabitHistoryDay[];
  periods: HabitPeriod[];
  streak: number;
}

export interface LiveViewMissing {
  kind: 'folder' | 'tag' | 'status' | 'sheet' | 'chart' | 'section' | 'attachment' | 'point';
  name: string;
}

export interface LiveViewResult {
  valid: boolean;
  title: string;
  tool: string;
  data: any;
  missing: LiveViewMissing[];
  capped: boolean;
  provenance?: string | null;
}

export interface QueuedSection {
  kind: string;
  title?: string;
  body: string;
}

export interface NoteKnowledge {
  note_id: string;
  kind: string;
  description: string | null;
  lifecycle: string;
  superseded_by: string | null;
  superseded_by_title: string | null;
  stale_after: string | null;
  generated_by: string;
  generated_at: string | null;
  trust: string;
  verified_at: string | null;
  changed_since_verify: boolean;
}

export interface NoteContextOrigin {
  author_kind: string;
  generated_by: string;
  model: string | null;
  external: string | null;
  source_count: number;
  source_url_count: number;
}

export interface NoteContextVerification {
  trust: string;
  verified_at: string | null;
  changed_since_verify: boolean;
  ai_edited_after_verify: boolean;
}

export interface NoteContextFreshness {
  generated_at: string | null;
  verified_at: string | null;
  stale_after: string | null;
  basis_at: string | null;
}

export interface NoteContextTrace {
  at: string;
  automation_id: string | null;
  automation_name: string | null;
  action: string;
  reason: string;
  n: number;
  run_id: string | null;
  undoable: boolean;
}

export interface NoteContext {
  knowledge: NoteKnowledge;
  origin: NoteContextOrigin;
  verification: NoteContextVerification;
  freshness: NoteContextFreshness;
  trace: NoteContextTrace[];
  signals: string[];
  ai_view: string | null;
  ai_excluded: boolean;
}

export interface NoteCitation {
  id: string;
  key: string;
  resource: string;
  title: string | null;
  author: string | null;
  last_modified: string | null;
  created_at: string;
}

export interface NoteFiles {
  note_id: string;
  title: string;
  attachments: Attachment[];
}

export interface NoteRegion {
  id: string;
  note_id: string;
  name: string;
  lat: number;
  lng: number;
  position: number;
}

export interface RegionRegistryEntry {
  name: string;
  lat: number;
  lng: number;
}

export interface NoteDate {
  id: string;
  note_id: string;
  position: number;
  year: number;
  month: number | null;
  day: number | null;
  end_year: number | null;
  end_month: number | null;
  end_day: number | null;
  remind: boolean;
  created_at: string;
  start_time: string | null;
  end_time: string | null;
  remind_offset_min: number | null;
  rrule: string | null;
  label: string | null;
}

export interface PetSearchHit {
  note_id: string;
  title: string;
  snippet: string;
}

export interface PetChatView {
  tool: string;
  data: any;
}

export interface PetWebSource {
  title: string;
  url: string;
}

export interface PlannedWrite {
  id: string;
  tool: string;
  args: any;
  summary: string;
  note_id?: string;
  note_title?: string;
  from_web: boolean;
}

export interface ChatPlanItem {
  tool: string;
  args: any;
}

export interface ChatTarget {
  note_id: string;
  section_id?: string;
}

export interface PetAsset {
  mood: string;
  kind: string;
  frames?: number;
  cycle_ms?: number;
  data_url: string;
}

export interface PetPackageClip {
  name: string;
  row: number;
  frames: number;
}

export interface PetInstallFailure {
  name: string;
  reason: string;
}

export interface PetPackage {
  id: string;
  display_name: string;
  description: string;
  sprite_version_number: number;
  rows: number;
  selected: boolean;
  dialect: string;
  has_preview: boolean;
  clips: PetPackageClip[];
}

export interface PetMessage {
  role: string;
  text: string;
  created_at: string;
  meta?: string;
}

export interface PetSessionHit {
  session_id: string;
  match_count: number;
  snippets: string[];
}

export interface PetSessionSummary {
  id: string;
  title: string;
  live: boolean;
  created_at: string;
  closed_at?: string;
  message_count: number;
  preview: string;
}

export interface RoutineToggleResult {
  note_id: string;
  occur_on: string;
  done: boolean;
}

export interface RoutineTodayItem {
  note_id: string;
  title: string;
  done: boolean;
  time: string | null;
}

export interface RoutineTodayResult {
  items: RoutineTodayItem[];
}

export interface RoutineDay {
  date: string;
  done: number;
  due: number;
}

export interface RoutineHistoryResult {
  days: RoutineDay[];
  from: string;
  to: string;
}

export interface SectionTrashEntry {
  id: string;
  name: string;
  kind: string;
  note_id: string;
  note_title: string;
  note_deleted: boolean;
  deleted_at: string;
}

export interface DocImportDropped {
  kind: string;
  count: number;
}

export interface DocImportImage {
  rel_path: string;
  attachment_id: string;
}

export interface SnapshotMeta {
  id: string;
  taken_at: string;
}

export interface SnapshotListItem {
  id: string;
  taken_at: string;
  section_count: number;
}

export interface SnapshotSection {
  section_id: string;
  title: string;
  kind: string;
  body_md: string;
}

export interface SnapshotDetail {
  id: string;
  note_id: string;
  taken_at: string;
  sections: SnapshotSection[];
}

export interface RestoreResult {
  note_id: string;
  updated_at: string;
  restored_count: number;
  recreated_count: number;
  extra_count: number;
  safety_snapshot_id: string;
}

export interface Suggestion {
  id: string;
  kind: string;
  note_id: string;
  note_title: string;
  related_note_id: string;
  related_note_title: string;
  payload: string;
  score: number;
  created_at: string;
}

export interface ShellInstallInfo {
  available: boolean;
  version_code: number | null;
  version_name: string | null;
  sha256: string | null;
  size_bytes: number | null;
  install_url: string | null;
}

export interface AgentSkillInstall {
  skill_path: string;
  cli_path: string;
  mcp_command: string;
}

export interface SyncStatus {
  enabled: boolean;
  running: boolean;
  bound_addr: string | null;
  port: number;
  token: string;
  url: string | null;
  qr_svg: string | null;
  bind_stale: boolean;
}

export interface TimelineRoutine {
  id: string;
  workspace_id: string;
  title: string;
  weekday_mask: number;
  start_time: string;
  end_time: string;
  color_hue: number | null;
  skip_holidays: boolean;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface WeatherEntry {
  time: string;
  temp_c: number;
  symbol_1h: string | null;
  symbol_6h: string | null;
  temp_max_6h: number | null;
  temp_min_6h: number | null;
  humidity_pct?: number | null;
  wind_ms?: number | null;
  pressure_hpa?: number | null;
  uv_index?: number | null;
  cloud_pct?: number | null;
  precip_mm?: number | null;
  precip_prob_pct?: number | null;
}

export interface ContextSection {
  section: string;
  body: string;
  updated_at: string | null;
}

export interface NamedRef {
  id: string;
  name: string;
}

export interface NotebookContext {
  workspace_id: string;
  sections: ContextSection[];
  decisions: NamedRef[];
  rule_folders: NamedRef[];
  wiki_index_note_id: string | null;
}

export interface Workspace {
  id: string;
  name: string;
  created_at: string;
  folder_count: number;
  note_count: number;
  bg_image_path: string | null;
  icon: string | null;
}

export interface RegionEntry {
  id: string;
  workspace_id: string;
  name: string;
  position: number;
}

export interface EraEntry {
  id: string;
  workspace_id: string;
  name: string;
  from_year: number;
  to_year: number;
  position: number;
}

export interface StatusEntry {
  id: string;
  workspace_id: string;
  name: string;
  position: number;
}

export interface ActivityListInput {
  workspace_id?: string;
  limit?: number;
}
export type ActivityListOutput = ActivityItem[];

export interface AgentSkillInstallInput {}
export type AgentSkillInstallOutput = AgentSkillInstall;

export interface AiApplyOrganizeInput {
  id: string;
  title?: string;
  year?: number;
  tag_names?: string[];
  region?: string;
  lat?: number;
  lng?: number;
  source_urls?: string[];
  folder_id?: string;
  clear_fields?: string[];
  remove_source_urls?: string[];
}
export interface AiApplyOrganizeOutput {
  applied: string[];
}

export interface AiApplyPlanInput {
  workspace_id: string;
  scope: AiPlanScope;
  execution_id: string;
  actions: AiPlanAction[];
}
export type AiApplyPlanOutput = AiPlanActionResult[];

export interface AiCallAnnotateInput {
  request_id: string;
  discard_reason: 'wrong' | 'too_long' | 'bad_format' | 'other';
}
export interface AiCallAnnotateOutput {
  ok: boolean;
}

export interface AiCallsActiveInput {}
export interface AiCallsActiveOutput {
  items: CallLogEntry[];
}

export interface AiCallsRecentInput {
  limit?: number;
}
export interface AiCallsRecentOutput {
  items: CallLogEntry[];
}

export interface AiCallsSummaryInput {
  days: number;
}
export type AiCallsSummaryOutput = CallsSummary;

export interface AiCancelCallInput {
  id?: string;
  request_id?: string;
}
export interface AiCancelCallOutput {
  cancelled: boolean;
  count: number;
}

export interface AiCleanupTextInput {
  text: string;
  profile_id?: string;
  request_id?: string;
}
export interface AiCleanupTextOutput {
  cleaned: string;
}

export interface AiEfficiencyReportInput {
  days: number;
}
export type AiEfficiencyReportOutput = AiEfficiencyReport;

export interface AiGenerateFromPromptInput {
  prompt: string;
  context_text?: string;
  profile_id?: string;
  request_id?: string;
  preset_id?: string;
  purpose?: 'transform' | 'generate' | 'json' | 'extract' | 'page';
}
export interface AiGenerateFromPromptOutput {
  generated: string;
}

export interface AiGetHistoryInput {
  workspace_id: string;
  limit?: number;
}
export interface AiGetHistoryOutput {
  items: AiHistoryItem[];
}

export interface AiGetUsageInput {
  workspace_id?: string;
  since?: string;
}
export interface AiGetUsageOutput {
  rows: AiUsageRow[];
}

export interface AiOpenrouterConnectInput {}
export interface AiOpenrouterConnectOutput {
  api_key: string;
}

export interface AiOrganizeNoteInput {
  id: string;
  fields?: string[];
  profile_id?: string;
  custom_prompt?: string;
  request_id?: string;
}
export interface AiOrganizeNoteOutput {
  title?: string;
  year?: number;
  tag_names?: string[];
  region?: string;
  folder_id?: string;
  folder_name?: string;
  lat?: number;
  lng?: number;
  source_urls?: string[];
  confidence: number;
}

export interface AiPlanFinalizeInput {
  raw: string;
  kind: 'split' | 'fill' | 'folder' | 'workspace' | 'merge_pair';
  allowed_note_ids: string[];
  notes_meta: NotePlanMeta[];
  folder_id?: string;
  source_notes?: PlanSourceNote[];
  allowed_kinds?: string[];
}
export type AiPlanFinalizeOutput = AiPlanOut | null;

export interface AiPlanFolderInput {
  folder_id: string;
  instruction?: string;
  destinations?: string[];
  allowed_kinds?: string[];
  request_id?: string;
}
export type AiPlanFolderOutput = AiPlanOut | null;

export interface AiPlanMergeDraftInput {
  base_plan: AiPlanOut;
  draft_raw?: string;
  source_notes?: PlanSourceNote[];
  allowed_note_ids: string[];
  notes_meta: NotePlanMeta[];
  folder_id?: string;
}
export type AiPlanMergeDraftOutput = AiPlanOut | null;

export interface AiProfileUsageInput {
  profile_id: string;
  days: number;
}
export type AiProfileUsageOutput = AiProfileUsage;

export interface AiTestConnectionInput {
  provider: 'ollama' | 'openai' | 'claude' | 'gemini' | 'minimax' | 'openrouter';
  endpoint?: string;
  api_key?: string;
}
export interface AiTestConnectionOutput {
  ok: boolean;
  latency_ms: number;
  models?: string[];
}

export interface AiTestConnectionBeforeEnableInput {
  provider: 'ollama' | 'openai' | 'claude' | 'gemini' | 'minimax' | 'openrouter';
  endpoint?: string;
  api_key?: string;
}
export interface AiTestConnectionBeforeEnableOutput {
  ok: boolean;
  latency_ms: number;
  models?: string[];
}

export interface AiTranslateTextInput {
  text: string;
  target_lang: 'fr' | 'en' | 'ko';
  profile_id?: string;
  request_id?: string;
}
export interface AiTranslateTextOutput {
  translated: string;
}

export interface AttachmentAddBookmarkInput {
  note_id: string;
  section_id: string;
  anchor: string;
  name: string;
}
export type AttachmentAddBookmarkOutput = Attachment;

export interface AttachmentAddBytesInput {
  note_id: string;
  name: string;
  data_base64: string;
}
export type AttachmentAddBytesOutput = Attachment;

export interface AttachmentAddChartInput {
  note_id: string;
  section_id: string;
  chart_id: string;
  name: string;
}
export type AttachmentAddChartOutput = Attachment;

export interface AttachmentAddFileInput {
  note_id: string;
  file_path: string;
  mode?: string;
}
export type AttachmentAddFileOutput = Attachment;

export interface AttachmentAddFootnoteInput {
  note_id: string;
  text: string;
  anchor_text?: string;
}
export type AttachmentAddFootnoteOutput = Attachment;

export interface AttachmentAddInternalInput {
  note_id: string;
  target_note_id: string;
  name: string;
}
export type AttachmentAddInternalOutput = Attachment;

export interface AttachmentAddLinkInput {
  note_id: string;
  name: string;
  url: string;
}
export type AttachmentAddLinkOutput = Attachment;

export interface AttachmentFetchReaderInput {
  id: string;
}
export interface AttachmentFetchReaderOutput {
  title: string | null;
  text: string;
  truncated: boolean;
}

export interface AttachmentOpenInput {
  id: string;
}
export interface AttachmentOpenOutput {
  ok: boolean;
}

export interface AttachmentQueryInput {
  kinds?: string[];
  query?: string;
  offset?: number;
  limit?: number;
  workspace_id?: string;
  sort?: string;
}
export interface AttachmentQueryOutput {
  items: AttachmentQueryItem[];
}

export interface AttachmentReadTextInput {
  id: string;
}
export interface AttachmentReadTextOutput {
  text: string;
  truncated: boolean;
}

export interface AttachmentRemoveInput {
  id: string;
}
export interface AttachmentRemoveOutput {
  deleted: boolean;
}

export interface AttachmentRenameInput {
  id: string;
  name: string;
}
export type AttachmentRenameOutput = Attachment;

export interface AttachmentRevealInput {
  id: string;
}
export interface AttachmentRevealOutput {
  ok: boolean;
}

export interface AttachmentThumbsInput {
  note_id: string;
}
export interface AttachmentThumbsOutput {
  thumbs: AttachmentThumb[];
}

export interface AttachmentThumbsForIdsInput {
  ids: string[];
}
export interface AttachmentThumbsForIdsOutput {
  thumbs: AttachmentThumb[];
}

export interface AttachmentTranscriptMarkInsertedInput {
  attachment_id: string;
}
export interface AttachmentTranscriptMarkInsertedOutput {
  ok: boolean;
}

export interface AttachmentsBaseDirInput {}
export interface AttachmentsBaseDirOutput {
  base: string;
}

export interface AudioTranscribeInput {
  note_id: string;
  attachment_id: string;
}
export interface AudioTranscribeOutput {
  text: string;
}

export interface AutomationCardSaveFrameInput {
  group_id: string;
  when?: unknown;
  steps?: unknown;
  notify?: string;
}
export type AutomationCardSaveFrameOutput = AutomationGroup;

export interface AutomationCardSaveLinesInput {
  group_id: string;
  when?: string;
  steps?: unknown;
  notify?: string;
  prune?: boolean;
  status_keys?: unknown;
}
export type AutomationCardSaveLinesOutput = AutomationGroup;

export interface AutomationDeleteInput {
  id: string;
}
export interface AutomationDeleteOutput {
  ok: boolean;
}

export interface AutomationGroupCheckInput {
  group_id: string;
  dry?: boolean;
}
export type AutomationGroupCheckOutput = GroupCheckReport;

export interface AutomationGroupDeleteInput {
  group_id: string;
}
export interface AutomationGroupDeleteOutput { group_id: string, deleted_step_ids: string[] }

export interface AutomationGroupDraftInput {
  group_id: string;
  prompt: string;
}
export type AutomationGroupDraftOutput = GroupDraft;

export interface AutomationGroupEstimateInput {
  group_id: string;
}
export type AutomationGroupEstimateOutput = GroupEstimate;

export interface AutomationGroupExportInput {
  group_id: string;
}
export interface AutomationGroupExportOutput {
  json: string;
}

export interface AutomationGroupImportInput {
  workspace_id: string;
  json: string;
  replace_group_id?: string;
}
export interface AutomationGroupImportOutput { group: AutomationGroup, unmatched_folders: string[] }

export interface AutomationGroupReorderInput {
  workspace_id: string;
  group_ids: string[];
}
export interface AutomationGroupReorderOutput {
  ok: boolean;
}

export interface AutomationGroupResetInput {
  group_id: string;
}
export type AutomationGroupResetOutput = AutomationGroup;

export interface AutomationGroupSaveInput {
  workspace_id: string;
  group_id?: string;
  name: string;
  trigger_kind: string;
  trigger?: unknown;
  enabled: boolean;
  rules?: AgentRules;
}
export type AutomationGroupSaveOutput = AutomationGroup;

export interface AutomationListInput {
  workspace_id: string;
}
export interface AutomationListOutput { roles: RoleRow[], paused: boolean, builtins: BuiltinRow[], tidy_profile_id: string, groups: AutomationGroup[] }

export interface AutomationProfileUsageInput {
  profile_id: string;
}
export interface AutomationProfileUsageOutput { count: number, services: string[], presets: number, roles: number }

export interface AutomationReorderInput {
  workspace_id: string;
  ids: string[];
}
export interface AutomationReorderOutput {
  ok: boolean;
}

export interface AutomationRunChangesInput {
  run_id?: string;
  note_id?: string;
  since?: string;
}
export interface AutomationRunChangesOutput { changes: NoteChange[] }

export interface AutomationSaveInput {
  workspace_id: string;
  id?: string;
  kind: string;
  name: string;
  instruction?: string;
  condition?: string;
  trigger_kind: string;
  trigger?: unknown;
  scope?: unknown;
  result?: unknown;
  config?: unknown;
  grade_overrides?: unknown;
  rank?: number;
  model?: string;
  group_id?: string;
  step_no?: number;
  input_source?: string;
}
export interface AutomationSaveOutput { id: string }

export interface AutomationScopePreviewInput {
  workspace_id: string;
  scope: unknown;
}
export type AutomationScopePreviewOutput = ScopePreview;

export interface AutomationSetEnabledInput {
  id: string;
  enabled: boolean;
}
export interface AutomationSetEnabledOutput {
  ok: boolean;
}

export interface AutomationSetProfileInput {
  id: string;
  profile_id?: string;
  notify?: string;
}
export interface AutomationSetProfileOutput {
  ok: boolean;
}

export interface AutomationStepMoveInput {
  automation_id: string;
  group_id: string;
  step_no: number;
}
export interface AutomationStepMoveOutput { groups: AutomationGroup[], removed_group_id: string | null }

export interface BackupAutoListInput {
  limit: number;
}
export type BackupAutoListOutput = AutoBackupEntry[];

export interface BackupAutoRunInput {}
export interface BackupAutoRunOutput {
  backup_path: string;
  size_bytes: number;
  excluded_reference_count: number;
}

export interface BackupAutoStatusInput {}
export interface BackupAutoStatusOutput {
  last_backup_at: string | null;
  interval: string;
  keep: number;
  last_error: string | null;
}

export interface BackupCreateInput {
  dest_path: string;
}
export interface BackupCreateOutput {
  backup_path: string;
  size_bytes: number;
  excluded_reference_count: number;
}

export interface BackupRestoreInput {
  zip_path: string;
  confirm: 'RESTORE';
}
export interface BackupRestoreOutput {
  backup_path: string;
  note_count: number;
}

export interface BrainApplyRolesInput {
  workspace_id: string;
  defs: ProposedRole[];
  start?: boolean;
}
export interface BrainApplyRolesOutput {
  ok: boolean;
}

export interface BrainCardRefineInput {
  workspace_id: string;
  group_id?: string;
  name?: string;
  when: string;
  steps: string[];
  notify: string;
  locale?: string;
}
export type BrainCardRefineOutput = BrainCardRefine;

export interface BrainDecisionRecordInput {
  workspace_id: string;
  kind: string;
  before: string;
  after: string;
}
export interface BrainDecisionRecordOutput { recorded: boolean }

export interface BrainDigestInput {
  workspace_id: string;
  since: string;
}
export type BrainDigestOutput = BrainSummary;

export interface BrainDisableInput {
  workspace_id: string;
}
export interface BrainDisableOutput {
  ok: boolean;
}

export interface BrainEnableInput {
  workspace_id: string;
}
export type BrainEnableOutput = BrainEnableResult;

export interface BrainEnsureSourceInput {
  workspace_id: string;
}
export interface BrainEnsureSourceOutput { folder_id: string | null }

export interface BrainLineParseInput {
  role: string;
  text: string;
  folders?: string[];
  notes?: string[];
  workspace_id?: string;
  locale?: string;
}
export type BrainLineParseOutput = BrainLineParse;

export interface BrainMethodApplyInput {
  workspace_id: string;
  method: string;
  map: Record<string, string>;
  keep_acts?: boolean;
}
export interface BrainMethodApplyOutput {
  ok: boolean;
}

export interface BrainMethodInfoInput {
  workspace_id: string;
}
export type BrainMethodInfoOutput = BrainMethodInfo;

export interface BrainMethodPreviewInput {
  workspace_id: string;
  method: string;
}
export type BrainMethodPreviewOutput = BrainMethodPreview;

export interface BrainMethodUndoInput {
  workspace_id: string;
}
export interface BrainMethodUndoOutput {
  ok: boolean;
}

export interface BrainNoteRoleInput {
  note_id: string;
}
export interface BrainNoteRoleOutput {
  index: boolean;
  stalled: boolean;
}

export interface BrainPresetDeleteInput {
  workspace_id: string;
  method: string;
}
export interface BrainPresetDeleteOutput {
  ok: boolean;
}

export interface BrainPresetExportInput {
  workspace_id: string;
  method: string;
  path: string;
}
export interface BrainPresetExportOutput {
  ok: boolean;
}

export interface BrainPresetImportInput {
  workspace_id: string;
  path: string;
}
export interface BrainPresetImportOutput {
  method: string;
  name: string;
  unmatched_folders: string[];
}

export interface BrainPresetSaveInput {
  workspace_id: string;
  name?: string;
  use_line?: string;
}
export interface BrainPresetSaveOutput {
  method: string;
}

export interface BrainProposalsInput {
  workspace_id: string;
}
export type BrainProposalsOutput = BrainProposals;

export interface BrainProposeRolesInput {
  workspace_id: string;
  current_defs: ProposedRole[];
  request: string;
  start?: boolean;
}
export type BrainProposeRolesOutput = ProposalRow[];

export interface BrainResortStartInput {
  workspace_id: string;
  resume?: boolean;
}
export interface BrainResortStartOutput {
  run_id: string;
}

export interface BrainResortStatusInput {
  workspace_id: string;
}
export interface BrainResortStatusOutput {
  running: BrainResortLive | null;
  last: BrainResortDone | null;
}

export interface BrainResortStopInput {
  workspace_id: string;
}
export interface BrainResortStopOutput {
  ok: boolean;
}

export interface BrainReviewDoneInput {
  note_id: string;
}
export interface BrainReviewDoneOutput { ok: boolean }

export interface BrainRunAllInput {
  workspace_id: string;
}
export interface BrainRunAllOutput { queued: number, skipped_answer: number, skipped_unchecked: number }

export interface BrainRunGetInput {
  run_id: string;
}
export type BrainRunGetOutput = BrainRun;

export interface BrainRunGroupInput {
  group_id: string;
  limit?: number;
}
export interface BrainRunGroupOutput { run_id: string, group_id: string }

export interface BrainRunUndoInput {
  run_id: string;
  note_ids?: string[];
}
export type BrainRunUndoOutput = UndoReport;

export interface BrainRunsListInput {
  workspace_id: string;
  limit?: number;
  surface?: string;
}
export interface BrainRunsListOutput {
  runs: BrainRun[];
}

export interface BrainStatusInput {
  workspace_id: string;
}
export type BrainStatusOutput = BrainStatus;

export interface BrainSummaryResumeInput {
  note_id: string;
}
export interface BrainSummaryResumeOutput {
  resumed: number;
}

export interface BrainTidyApplyInput {
  run_id: string;
  item_ids: string[];
}
export type BrainTidyApplyOutput = TidyApplyResult;

export interface BrainTidyPreviewInput {
  group_id: string;
  limit: number;
}
export interface BrainTidyPreviewOutput { run_id: string, group_id: string }

export interface BrainTidyPreviewGetInput {
  run_id: string;
}
export type BrainTidyPreviewGetOutput = TidyPreview;

export interface BrainTopicMergeInput {
  keep_id: string;
  drop_id: string;
}
export interface BrainTopicMergeOutput { run_id: string }

export interface BriefingBlockCreateInput {
  workspace_id?: string;
  day: string;
  start_time: string;
  end_time: string;
  title: string;
  folder_id?: string;
  memo?: string;
  remind_offset_min?: number;
}
export interface BriefingBlockCreateOutput {
  note_id: string;
  date_id: string;
}

export interface BriefingNoteQuoteInput {
  workspace_id?: string;
  exclude_note_id?: string;
}
export interface BriefingNoteQuoteOutput {
  quote: BriefingNoteQuote | null;
}

export interface BriefingRecentCollectedInput {
  workspace_id?: string;
  since?: string;
  limit?: number;
}
export interface BriefingRecentCollectedOutput {
  items: CollectedNote[];
  new_count: number;
}

export interface BriefingRecentNotesInput {
  workspace_id?: string;
  limit?: number;
}
export interface BriefingRecentNotesOutput {
  items: RecentWorkNote[];
}

export interface BriefingResumeInput {
  workspace_id?: string;
  folder_id: string;
}
export interface BriefingResumeOutput {
  rows: ResumeRow[];
}

export interface CalendarFetchIcsInput {
  url: string;
}
export interface CalendarFetchIcsOutput {
  text: string;
}

export interface CalendarMarkCreateInput {
  workspace_id?: string;
  title: string;
  year?: number;
  month: number;
  day: number;
  repeat: string;
  lunar?: boolean;
  day_off?: boolean;
  color_hue?: number;
}
export type CalendarMarkCreateOutput = CalendarMark;

export interface CalendarMarkDeleteInput {
  id: string;
}
export interface CalendarMarkDeleteOutput {
  ok: boolean;
}

export interface CalendarMarkSetHiddenInput {
  workspace_id?: string;
  source: string;
  iso_day: string;
  hidden: boolean;
}
export interface CalendarMarkSetHiddenOutput {
  ok: boolean;
}

export interface CalendarMarkUpdateInput {
  id: string;
  title: string;
  year?: number;
  month: number;
  day: number;
  repeat: string;
  lunar?: boolean;
  day_off?: boolean;
  color_hue?: number;
}
export type CalendarMarkUpdateOutput = CalendarMark;

export interface CalendarMarksListInput {
  workspace_id?: string;
}
export interface CalendarMarksListOutput {
  sources: CalendarSource[];
  marks: CalendarMark[];
  hides: CalendarMarkHide[];
}

export interface CalendarSourceDeleteInput {
  id: string;
}
export interface CalendarSourceDeleteOutput {
  ok: boolean;
}

export interface CalendarSourceSaveInput {
  workspace_id?: string;
  source_id?: string;
  name: string;
  url?: string;
  marks: CalendarMarkImport[];
}
export interface CalendarSourceSaveOutput {
  source: CalendarSource;
  skipped: number;
}

export interface CalendarSourceUpdateInput {
  id: string;
  name?: string;
  enabled?: boolean;
}
export type CalendarSourceUpdateOutput = CalendarSource;

export interface CaptureSetLedgerEnabledInput {
  enabled: boolean;
}
export type CaptureSetLedgerEnabledOutput = CaptureStatus;

export interface CaptureStatusInput {}
export type CaptureStatusOutput = CaptureStatus;

export interface ChatDecisionSaveInput {
  title: string;
  body_md: string;
  year: number;
  month: number;
  day: number;
  evidence_note_ids?: string[];
}
export interface ChatDecisionSaveOutput {
  note_id: string;
}

export interface ChatDecisionUndoInput {
  note_id: string;
}
export interface ChatDecisionUndoOutput {
  ok: boolean;
}

export interface ChatMetricsInput {
  days?: number;
}
export type ChatMetricsOutput = ChatMetrics;

export interface ChatPlanApplyInput {
  items: ChatPlanItem[];
  write_id?: string;
  hunks?: boolean[];
}
export interface ChatPlanApplyOutput {
  applied: number;
  undo_token: string;
  targets: ChatTarget[];
  section_updated_at?: string;
  snapshots: number;
}

export interface ChatPlanUndoInput {
  undo_token: string;
  write_id?: string;
}
export type ChatPlanUndoOutput = UndoReport;

export interface ChatRuleAddInput {
  folder_id: string;
  reason: string;
  key: string;
}
export interface ChatRuleAddOutput {
  added: boolean;
}

export interface ChatRuleRemoveInput {
  folder_id: string;
  reason: string;
}
export interface ChatRuleRemoveOutput {
  ok: boolean;
}

export interface ChatSignalLogInput {
  kind: string;
  reason?: string;
  note_ids?: string[];
  key?: string;
}
export interface ChatSignalLogOutput {
  ok: boolean;
}

export interface CollectDetectChatSessionsInput {}
export interface CollectDetectChatSessionsOutput {
  sessions: DetectedChatSession[];
}

export interface CollectDetectLocalInput {
  workspace_id?: string;
}
export interface CollectDetectLocalOutput {
  candidates: LocalCandidate[];
}

export interface CollectGetStatsInput {
  workspace_id?: string;
  since?: string;
}
export interface CollectGetStatsOutput {
  per_action: CollectActionStat[];
  total_today: number;
  total_since: number;
}

export interface CollectHistoryInput {
  workspace_id?: string;
  limit?: number;
}
export interface CollectHistoryOutput {
  items: CollectHistoryNote[];
  subtitle_pending: PendingSubtitle[];
}

export interface CollectImportLocalInput {
  workspace_id?: string;
  key: string;
}
export type CollectImportLocalOutput = CollectSource;

export interface CollectResolveYoutubeChannelInput {
  url: string;
}
export interface CollectResolveYoutubeChannelOutput {
  feed_url: string;
}

export interface CollectSourceAddNlInput {
  workspace_id?: string;
  input: string;
}
export type CollectSourceAddNlOutput = CollectSource;

export interface CollectSourceCreateInput {
  workspace_id?: string;
  kind: string;
  name: string;
  config: string;
  dry_run?: boolean;
  target_folder_id?: string;
  post_process?: string;
  post_process_model?: string;
  interval_minutes?: number;
  show_in_briefing?: boolean;
}
export type CollectSourceCreateOutput = CollectSource;

export interface CollectSourceDeleteInput {
  id: string;
}
export interface CollectSourceDeleteOutput {
  ok: boolean;
}

export interface CollectSourceDryRunInput {
  id: string;
}
export interface CollectSourceDryRunOutput { ok: boolean, items: DryRunItem[], error: string | null }

export interface CollectSourceListInput {
  workspace_id?: string;
}
export interface CollectSourceListOutput {
  sources: CollectSource[];
}

export interface CollectSourceRunNowInput {
  id: string;
}
export interface CollectSourceRunNowOutput { ok: boolean, added: number, error: string | null }

export interface CollectSourceSetEnabledInput {
  id: string;
  enabled: boolean;
}
export interface CollectSourceSetEnabledOutput {
  ok: boolean;
}

export interface CollectSourceUpdateInput {
  id: string;
  name?: string;
  config?: string;
  dry_run?: boolean;
  target_folder_id?: string;
  post_process?: string;
  post_process_model?: string;
  interval_minutes?: number;
  show_in_briefing?: boolean;
}
export type CollectSourceUpdateOutput = CollectSource;

export interface CollectSubtitleRetryInput {
  note_id: string;
  video_id: string;
  confirm_add: boolean;
}
export interface CollectSubtitleRetryOutput {
  status: string;
}

export interface CollectYtdlpInstallInput {}
export interface CollectYtdlpInstallOutput {
  ok: boolean;
}

export interface CollectYtdlpStatusInput {}
export interface CollectYtdlpStatusOutput {
  installed: boolean;
}

export interface CollectedRecentInput {
  workspace_id?: string;
  since?: string;
  source?: string;
  limit?: number;
}
export interface CollectedRecentOutput {
  items: CollectRecentNote[];
}

export interface DashboardBoardInput {
  workspace_id: string;
}
export type DashboardBoardOutput = BoardResult;

export interface DashboardCalendarInput {
  workspace_id: string;
  year: number;
  month: number;
}
export type DashboardCalendarOutput = CalendarResult;

export interface DashboardGraphInput {
  workspace_id: string;
  limit?: number;
}
export type DashboardGraphOutput = GraphResult;

export interface DashboardTimelineInput {
  workspace_id: string;
  from_year: number;
  to_year: number;
}
export type DashboardTimelineOutput = TimelineResult;

export interface DataDirOpenInput {}
export interface DataDirOpenOutput {
  ok: boolean;
}

export interface DataLocationApplyInput {
  path: string;
}
export interface DataLocationApplyOutput {
  split: boolean;
  restart_required: boolean;
}

export interface DataLocationGetInput {}
export interface DataLocationGetOutput {
  root: string;
  attachments_dir: string;
  backups_dir: string;
  is_default: boolean;
  split: boolean;
}

export interface DataLocationInspectInput {
  path: string;
}
export interface DataLocationInspectOutput {
  path: string;
  cloud_provider: string | null;
  writable: boolean;
  has_existing_data: boolean;
  free_bytes: number | null;
  total_bytes: number | null;
  current_data_bytes: number;
}

export interface DataSubdirOpenInput {
  kind: string;
}
export interface DataSubdirOpenOutput {
  ok: boolean;
}

export interface DbResetInput {
  confirm: 'RESET';
}
export interface DbResetOutput {
  backup_path: string;
}

export interface DbStatsInput {}
export interface DbStatsOutput {
  note_count: number;
  attachment_count: number;
  distinct_note_days: number;
  db_size_bytes: number;
  attachments_size_bytes: number;
  image_size_bytes: number;
  disk_free_bytes: number | null;
}

export interface DiagRecentInput {
  limit?: number;
}
export interface DiagRecentOutput {
  items: DiagEntry[];
}

export interface DiagRecordInput {
  source: string;
  feature: string;
  code: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}
export interface DiagRecordOutput {
  ok: boolean;
}

export interface DiagStatusInput {}
export interface DiagStatusOutput {
  workers: DiagWorkerStatus[];
  log_dir: string;
}

export interface DiagTakeNoticesInput {}
export interface DiagTakeNoticesOutput {
  items: DiagNotice[];
}

export interface DocImportHtmlInput {
  note_id: string;
  file_path: string;
}
export interface DocImportHtmlOutput {
  name: string;
  html: string;
  image_count: number;
  dropped: DocImportDropped[];
  attachment_ids: string[];
  images: DocImportImage[];
}

export interface DocRenderPagesInput {
  file_path: string;
}
export interface DocRenderPagesOutput {
  pages: string[];
  page_count: number;
  truncated: boolean;
}

export interface ExportAllInput {
  dest_dir: string;
}
export interface ExportAllOutput {
  note_count: number;
  bundle_path: string;
}

export interface ExportDiagramPngInput {
  dest_path: string;
  data_base64: string;
}
export interface ExportDiagramPngOutput {
  written_path: string;
}

export interface ExportDocxInput {
  note_id: string;
  dest_path: string;
  title: string;
  sections: DocExportSection[];
  paper: 'a4-portrait' | 'a4-landscape' | 'b5-portrait' | 'b5-landscape' | 'letter-portrait' | 'letter-landscape';
  margin: 'narrow' | 'normal' | 'wide';
}
export interface ExportDocxOutput {
  written_path: string;
  image_count: number;
  skipped_images: number;
}

export interface ExportFolderInput {
  id: string;
  dest_path: string;
}
export interface ExportFolderOutput {
  exported_count: number;
  skipped_count: number;
  written_dir: string;
}

export interface ExportFolderBundleInput {
  id: string;
  dest_dir: string;
}
export interface ExportFolderBundleOutput {
  note_count: number;
  bundle_path: string;
}

export interface ExportHtmlInput {
  note_id: string;
  dest_path: string;
  html: string;
}
export interface ExportHtmlOutput {
  written_path: string;
  image_count: number;
  skipped_images: number;
}

export interface ExportHtmlInlineInput {
  note_id: string;
  html: string;
}
export interface ExportHtmlInlineOutput {
  html: string;
  image_count: number;
  skipped_images: number;
}

export interface ExportHwpxInput {
  note_id: string;
  dest_path: string;
  title: string;
  sections: DocExportSection[];
  paper: 'a4-portrait' | 'a4-landscape' | 'b5-portrait' | 'b5-landscape' | 'letter-portrait' | 'letter-landscape';
  margin: 'narrow' | 'normal' | 'wide';
}
export interface ExportHwpxOutput {
  written_path: string;
  image_count: number;
  skipped_images: number;
}

export interface ExportNoteInput {
  id: string;
  dest_path: string;
}
export interface ExportNoteOutput {
  written_path: string;
  exported_at: string;
}

export interface ExportOkfInput {
  id: string;
  dest_dir: string;
}
export interface ExportOkfOutput {
  path: string;
}

export interface ExportOpenInput {
  path: string;
  reveal: boolean;
}
export interface ExportOpenOutput {}

export interface ExportSectionMdInput {
  id: string;
  dest_path: string;
}
export interface ExportSectionMdOutput {
  written_path: string;
}

export interface ExportSheetCsvInput {
  dest_path: string;
  csv: string;
}
export interface ExportSheetCsvOutput {
  written_path: string;
}

export interface ExportWorkspaceBundleInput {
  id: string;
  dest_dir: string;
}
export interface ExportWorkspaceBundleOutput {
  note_count: number;
  bundle_path: string;
}

export interface FolderCreateInput {
  name: string;
  workspace_id?: string;
  color_hue?: number | null;
  icon?: string | null;
  rules?: string | null;
  parent_id?: string | null;
}
export type FolderCreateOutput = Folder;

export interface FolderFilesInput {
  id: string;
}
export interface FolderFilesOutput {
  notes: NoteFiles[];
  total_bytes: number;
}

export interface FolderListInput {
  workspace_id?: string;
}
export interface FolderListOutput {
  folders: Folder[];
  notes_by_folder: Record<string, NoteSummary[]>;
}

export interface FolderListMetaInput {
  workspace_id?: string;
}
export interface FolderListMetaOutput {
  folders: Folder[];
  notes_by_folder: Record<string, NoteSummary[]>;
}

export interface FolderMoveInput {
  id: string;
  parent_id: string | null;
  before_id: string | null;
}
export type FolderMoveOutput = Folder;

export interface FolderRenameInput {
  id: string;
  name: string;
}
export type FolderRenameOutput = Folder;

export interface FolderSetAutoRoleInput {
  folder_id: string;
  role?: string;
}
export type FolderSetAutoRoleOutput = Folder;

export interface FolderSetColorInput {
  id: string;
  color_hue: number | null;
}
export type FolderSetColorOutput = Folder;

export interface FolderSetExclusionsInput {
  id: string;
  search_excluded: boolean;
  ai_excluded: boolean;
}
export type FolderSetExclusionsOutput = Folder;

export interface FolderSetIconInput {
  id: string;
  icon: string | null;
}
export type FolderSetIconOutput = Folder;

export interface FolderSetOpenInput {
  id: string;
  is_open: boolean;
}
export interface FolderSetOpenOutput {
  ok: boolean;
}

export interface FolderSetParentInput {
  id: string;
  parent_id: string | null;
}
export type FolderSetParentOutput = Folder;

export interface FolderSetRulesInput {
  id: string;
  rules: string | null;
}
export type FolderSetRulesOutput = Folder;

export interface FontDownloadInput {
  id: string;
}
export interface FontDownloadOutput {
  started: boolean;
}

export interface FontStatusInput {}
export interface FontStatusOutput {
  installed: string[];
  downloading: object;
}

export interface FontsBaseDirInput {}
export interface FontsBaseDirOutput {
  base: string;
}

export interface GeoTimezoneInput {
  lat: number;
  lng: number;
}
export interface GeoTimezoneOutput {
  time_zone: string | null;
}

export interface GeocodeReverseInput {
  lat: number;
  lng: number;
  lang?: string;
}
export interface GeocodeReverseOutput {
  label: string | null;
}

export interface GeocodeSearchInput {
  query: string;
  lang?: string;
}
export interface GeocodeSearchOutput {
  results: GeocodeResult[];
}

export interface GraphSuggestionAcceptInput {
  id: string;
  source_note_id?: string;
}
export interface GraphSuggestionAcceptOutput {
  ok: boolean;
}

export interface GraphSuggestionDismissInput {
  id: string;
}
export interface GraphSuggestionDismissOutput {
  ok: boolean;
}

export interface HabitCheckInput {
  habit_id: string;
  day: string;
  done: boolean;
  count?: number;
}
export interface HabitCheckOutput {
  habit_id: string;
  day: string;
  done: boolean;
}

export interface HabitChecksClearInput {
  habit_id: string;
}
export interface HabitChecksClearOutput {
  habit_id: string;
  cleared: number;
}

export interface HabitCreateInput {
  workspace_id?: string;
  title: string;
  icon?: string;
  hue?: number;
  weekday_mask?: number;
  time_of_day?: string;
  target_per_week?: number;
  target_per_month?: number;
  ends_on?: string;
  remind_at?: string;
  kind?: string;
  count_target?: number;
  count_dir?: string;
  count_unit?: string;
  count_period?: string;
  remind_days_before?: string;
  starts_on?: string;
}
export type HabitCreateOutput = Habit;

export interface HabitDeleteInput {
  id: string;
}
export interface HabitDeleteOutput {
  ok: boolean;
}

export interface HabitHistoryInput {
  workspace_id?: string;
  from: string;
  to: string;
  habit_id?: string;
  week_start?: string;
}
export type HabitHistoryOutput = HabitHistory;

export interface HabitListInput {
  workspace_id?: string;
}
export interface HabitListOutput {
  habits: Habit[];
}

export interface HabitListArchivedInput {
  workspace_id?: string;
}
export interface HabitListArchivedOutput {
  habits: Habit[];
}

export interface HabitReorderInput {
  workspace_id?: string;
  ids: string[];
}
export interface HabitReorderOutput {
  ok: boolean;
}

export interface HabitSetArchivedInput {
  id: string;
  archived: boolean;
}
export type HabitSetArchivedOutput = Habit;

export interface HabitSkipInput {
  habit_id: string;
  day: string;
  skipped: boolean;
}
export interface HabitSkipOutput {
  habit_id: string;
  day: string;
  skipped: boolean;
}

export interface HabitTodayInput {
  workspace_id?: string;
  day?: string;
}
export interface HabitTodayOutput {
  items: HabitTodayItem[];
}

export interface HabitUpdateInput {
  id: string;
  title?: string;
  icon?: string;
  hue?: number;
  weekday_mask?: number;
  archived?: boolean;
  time_of_day?: string;
  target_per_week?: number;
  target_per_month?: number;
  ends_on?: string;
  remind_at?: string;
  kind?: string;
  count_target?: number;
  count_dir?: string;
  count_unit?: string;
  count_period?: string;
  remind_days_before?: string;
  starts_on?: string;
}
export type HabitUpdateOutput = Habit;

export interface HabitWeekInput {
  workspace_id?: string;
  day: string;
  week_start?: string;
  goal_week_start?: string;
}
export type HabitWeekOutput = HabitWeek;

export interface ImportBundleInput {
  bundle_path: string;
  mode: 'merge' | 'replace' | 'add_notebook' | 'hash_merge';
  target_workspace_id?: string;
  update_existing?: boolean;
}
export interface ImportBundleOutput {
  imported_notes: number;
  skipped: number;
  backup_path?: string;
}

export interface KnowledgeDropInput {
  client: string;
  body: string;
  title?: string;
}
export interface KnowledgeDropOutput {
  note_id: string;
}

export interface KnowledgeGetInput {
  note_id: string;
}
export interface KnowledgeGetOutput {
  markdown: string;
}

export interface KnowledgeIndexInput {
  folder_id?: string;
}
export interface KnowledgeIndexOutput {
  markdown: string;
}

export interface KnowledgeLogInput {
  since: string;
  until?: string;
}
export interface KnowledgeLogOutput {
  markdown: string;
}

export interface LinkCardResolveInput {
  url: string;
}
export interface LinkCardResolveOutput {
  status: string;
  title: string | null;
  site_name: string | null;
  thumb_path: string | null;
  reason: string | null;
}

export interface LinkPreviewInput {
  workspace_id?: string;
  url: string;
}
export interface LinkPreviewOutput {
  ok: boolean;
  title: string;
  summary: string;
  target_note_id?: string;
  target_note_title?: string;
}

export interface LinkSuggestInput {
  workspace_id?: string;
  note_id: string;
  url: string;
}
export interface LinkSuggestOutput {
  ok: boolean;
}

export interface LiveViewExpandInput {
  note_id: string;
  md: string;
}
export interface LiveViewExpandOutput {
  md: string;
}

export interface LiveViewReadInput {
  source: string;
  note_id?: string;
}
export type LiveViewReadOutput = LiveViewResult;

export interface MigrationImportEnexInput {
  folder_id: string;
  enex_path: string;
}
export interface MigrationImportEnexOutput {
  imported: number;
  skipped: number;
  note_ids: string[];
}

export interface MigrationImportMarkdownInput {
  folder_id: string;
  source_dir: string;
}
export interface MigrationImportMarkdownOutput {
  imported: number;
  skipped: number;
  note_ids: string[];
}

export interface MigrationImportNotionInput {
  folder_id: string;
  zip_path: string;
}
export interface MigrationImportNotionOutput {
  imported: number;
  skipped: number;
  note_ids: string[];
}

export interface NoteAiBriefInput {
  note_id: string;
}
export type NoteAiBriefOutput = string | null;

export interface NoteAiPointsInput {
  note_id: string;
}
export type NoteAiPointsOutput = string | null;

export interface NoteArchiveInput {
  id: string;
}
export interface NoteArchiveOutput {
  ok: boolean;
}

export interface NoteArchivedCountInput {
  workspace_id?: string;
}
export interface NoteArchivedCountOutput {
  count: number;
}

export interface NoteArchivedListInput {
  workspace_id?: string;
}
export type NoteArchivedListOutput = NoteSummary[];

export interface NoteCitationsListInput {
  note_id: string;
}
export interface NoteCitationsListOutput {
  citations: NoteCitation[];
}

export interface NoteContextGetInput {
  note_id: string;
}
export type NoteContextGetOutput = NoteContext;

export interface NoteCoverImageInput {
  note_id: string;
}
export type NoteCoverImageOutput = CoverImageResult;

export interface NoteCreateInput {
  folder_id: string;
  title?: string;
  year?: number;
  month?: number;
  day?: number;
}
export type NoteCreateOutput = NoteDetail;

export interface NoteCreateQueuedInput {
  id: string;
  workspace_id?: string;
  folder_id?: string;
  title?: string;
  created_at?: string;
  body_md?: string;
  sections?: QueuedSection[];
  year?: number;
  month?: number;
  day?: number;
}
export interface NoteCreateQueuedOutput {
  note_id: string;
  created: boolean;
}

export interface NoteDateAddInput {
  note_id: string;
  year: number;
  month?: number;
  day?: number;
  end_year?: number;
  end_month?: number;
  end_day?: number;
  start_time?: string;
  end_time?: string;
  remind?: boolean;
  remind_offset_min?: number;
  rrule?: string;
  label?: string;
}
export interface NoteDateAddOutput {
  id: string;
}

export interface NoteDateMakePrimaryInput {
  id: string;
}
export interface NoteDateMakePrimaryOutput {
  ok: boolean;
}

export interface NoteDateRemoveInput {
  id: string;
}
export interface NoteDateRemoveOutput {
  ok: boolean;
}

export interface NoteDateReorderInput {
  note_id: string;
  ordered_ids: string[];
}
export interface NoteDateReorderOutput {
  ok: boolean;
}

export interface NoteDateUpdateInput {
  id: string;
  year: number;
  month: number | null;
  day: number | null;
  end_year: number | null;
  end_month: number | null;
  end_day: number | null;
  start_time: string | null;
  end_time: string | null;
  remind: boolean;
  remind_offset_min: number | null;
  rrule: string | null;
  label: string | null;
}
export type NoteDateUpdateOutput = NoteDate;

export interface NoteDatesListInput {
  note_id: string;
}
export interface NoteDatesListOutput {
  dates: NoteDate[];
}

export interface NoteDeleteInput {
  id: string;
}
export interface NoteDeleteOutput {
  deleted: boolean;
}

export interface NoteGetInput {
  id: string;
}
export type NoteGetOutput = NoteDetail;

export interface NoteGetManyInput {
  ids: string[];
}
export interface NoteGetManyOutput {
  notes: NoteDetail[];
}

export interface NoteKnowledgeGetInput {
  note_id: string;
}
export type NoteKnowledgeGetOutput = NoteKnowledge;

export interface NoteLifecycleSetInput {
  note_id: string;
  lifecycle?: string;
  superseded_by?: string;
  stale_after?: string;
}
export type NoteLifecycleSetOutput = NoteKnowledge;

export interface NoteMarkCollectedInput {
  note_id: string;
}
export interface NoteMarkCollectedOutput {
  ok: boolean;
}

export interface NoteMarkOpenedInput {
  id: string;
}
export interface NoteMarkOpenedOutput {
  ok: boolean;
}

export interface NotePurgeInput {
  id: string;
  trash_workspace_id?: string;
}
export interface NotePurgeOutput {
  deleted: boolean;
}

export interface NoteQueryInput {
  workspace_id?: string;
  folder_ids?: string[];
  include_children?: boolean;
  year_from?: number;
  year_to?: number;
  updated_from?: string;
  updated_to?: string;
  created_from?: string;
  created_to?: string;
  favorites_only?: boolean;
  include_archived?: boolean;
  tags?: string[];
  tag_mode?: 'or' | 'and';
  exclude_tags?: string[];
  region?: unknown;
  statuses?: string[];
  exclude_statuses?: string[];
  coords?: unknown;
  query?: string;
  sort?: 'year_asc' | 'year_desc' | 'updated_desc' | 'created_desc' | 'title_asc';
  offset?: number;
  limit?: number;
}
export interface NoteQueryOutput {
  notes: NoteSummary[];
  total: number;
}

export interface NoteRecordHistogramInput {
  workspace_id?: string;
  axis?: 'updated' | 'created' | 'union';
  from: string;
  to: string;
}
export interface NoteRecordHistogramOutput {
  counts: unknown;
}

export interface NoteRegionAddInput {
  note_id: string;
  name: string;
  lat: number;
  lng: number;
  position: number;
}
export interface NoteRegionAddOutput {
  id: string;
}

export interface NoteRegionMoveInput {
  id: string;
  lat: number;
  lng: number;
}
export interface NoteRegionMoveOutput {
  ok: boolean;
}

export interface NoteRegionRemoveInput {
  id: string;
}
export interface NoteRegionRemoveOutput {
  ok: boolean;
}

export interface NoteRegionReorderInput {
  note_id: string;
  ordered_ids: string[];
}
export interface NoteRegionReorderOutput {
  ok: boolean;
}

export interface NoteRegionsListInput {
  note_id: string;
}
export interface NoteRegionsListOutput {
  regions: NoteRegion[];
}

export interface NoteRelatedInput {
  id: string;
  limit?: number;
}
export interface NoteRelatedOutput {
  notes: NoteSummary[];
  reasons: { note_id: string, backlinks: number, shared_attachments: number, shared_tags: number }[];
}

export interface NoteRelatedExcludeInput {
  id_1: string;
  id_2: string;
}
export interface NoteRelatedExcludeOutput {
  ok: boolean;
}

export interface NoteRelatedHiddenCountInput {
  id: string;
}
export interface NoteRelatedHiddenCountOutput {
  count: number;
}

export interface NoteRelatedRestoreInput {
  id: string;
}
export interface NoteRelatedRestoreOutput {
  count: number;
}

export interface NoteRestoreInput {
  id: string;
}
export interface NoteRestoreOutput {
  ok: boolean;
}

export interface NoteSetIconInput {
  id: string;
  icon: string | null;
}
export type NoteSetIconOutput = NoteSummary;

export interface NoteSetLocationInput {
  id: string;
  lat: number | null;
  lng: number | null;
}
export type NoteSetLocationOutput = NoteSummary;

export interface NoteSetRegionInput {
  id: string;
  region: string | null;
}
export type NoteSetRegionOutput = NoteSummary;

export interface NoteSetStatusInput {
  id: string;
  status: string | null;
}
export type NoteSetStatusOutput = NoteSummary;

export interface NoteSetTagsInput {
  id: string;
  tag_names: string[];
}
export interface NoteSetTagsOutput {
  tag_names: string[];
}

export interface NoteSnapshotCaptureInput {
  note_id: string;
}
export type NoteSnapshotCaptureOutput = SnapshotMeta;

export interface NoteSnapshotGetInput {
  id: string;
}
export type NoteSnapshotGetOutput = SnapshotDetail;

export interface NoteSnapshotListInput {
  note_id: string;
}
export type NoteSnapshotListOutput = SnapshotListItem[];

export interface NoteSnapshotRestoreInput {
  id: string;
}
export type NoteSnapshotRestoreOutput = RestoreResult;

export interface NoteSummariesMapInput {
  ids: string[];
}
export interface NoteSummariesMapOutput {
  notes: Record<string, NoteSummary>;
}

export interface NoteTagsIndexInput {
  workspace_id?: string;
}
export interface NoteTagsIndexOutput {
  tags_by_note: Record<string, string[]>;
}

export interface NoteToggleContentLockInput {
  id: string;
}
export interface NoteToggleContentLockOutput {
  content_locked: boolean;
}

export interface NoteToggleFavoriteInput {
  id: string;
}
export interface NoteToggleFavoriteOutput {
  is_favorite: boolean;
}

export interface NoteTrashCountInput {
  workspace_id?: string;
}
export interface NoteTrashCountOutput {
  count: number;
}

export interface NoteTrashListInput {
  workspace_id?: string;
}
export type NoteTrashListOutput = NoteSummary[];

export interface NoteUnarchiveInput {
  id: string;
}
export interface NoteUnarchiveOutput {
  ok: boolean;
}

export interface NoteUpdateInput {
  id: string;
  title?: string;
  year?: number;
  folder_id?: string;
  remind?: boolean;
}
export type NoteUpdateOutput = NoteSummary;

export interface NoteVerifyInput {
  note_id: string;
  verified: boolean;
}
export type NoteVerifyOutput = NoteKnowledge;

export interface NoteYearHistogramInput {
  workspace_id?: string;
}
export interface NoteYearHistogramOutput {
  counts: unknown;
}

export interface NotebookContextAppendInput {
  workspace_id?: string;
  section: string;
  text: string;
}
export type NotebookContextAppendOutput = NotebookContext;

export interface NotebookContextGetInput {
  workspace_id?: string;
}
export type NotebookContextGetOutput = NotebookContext;

export interface NotebookContextSetInput {
  workspace_id?: string;
  section: string;
  body: string;
}
export type NotebookContextSetOutput = NotebookContext;

export interface NotifySendInput {
  title: string;
  body: string;
}
export interface NotifySendOutput {
  ok: boolean;
}

export interface PetAssetClearInput {
  mood: string;
}
export interface PetAssetClearOutput {
  ok: boolean;
}

export interface PetAssetPreviewInput {
  path: string;
}
export interface PetAssetPreviewOutput {
  kind: string;
  data_url: string;
}

export interface PetAssetSetInput {
  mood: string;
  path: string;
  frames?: number;
  cycle_ms?: number;
}
export interface PetAssetSetOutput {
  ok: boolean;
}

export interface PetAssetsListInput {}
export interface PetAssetsListOutput {
  items: PetAsset[];
}

export interface PetBubbleClipInput {
  payload: string;
}
export interface PetBubbleClipOutput {
  ok: boolean;
}

export interface PetBubbleCloseInput {}
export interface PetBubbleCloseOutput {
  ok: boolean;
}

export interface PetBubbleNoticeInput {
  text: string;
  note_id?: string;
}
export interface PetBubbleNoticeOutput {
  shown: boolean;
}

export interface PetBubbleResizeInput {
  height: number;
}
export interface PetBubbleResizeOutput {
  ok: boolean;
}

export interface PetBubbleStateInput {}
export interface PetBubbleStateOutput {
  mode: string;
  text: string;
  note_id?: string;
  action?: string;
}

export interface PetBubbleToggleInput {}
export interface PetBubbleToggleOutput {
  open: boolean;
}

export interface PetChatInput {
  message: string;
  active_note_id?: string;
  active_note_title?: string;
  active_note_excerpt?: string;
  image_base64?: string;
  image_mime?: string;
  display_text?: string;
  context?: string;
  allow_write?: boolean;
  show_evidence?: boolean;
  fail_text?: string;
  allow_model_knowledge?: boolean;
  allow_web?: boolean;
  request_id?: string;
  profile_id?: string;
}
export interface PetChatOutput {
  reply: string;
  action: 'answer' | 'create_note' | 'create_section' | 'search' | 'propose_plan' | 'need_capability';
  note_id?: string;
  note_title?: string;
  section_title?: string;
  section_body?: string;
  hits: PetSearchHit[];
  plan_kind?: 'fill_note' | 'rename_plan' | 'prune_plan';
  plan_id?: string;
  vision_status?: 'used' | 'fallback_text';
  user_created_at?: string;
  capability?: string;
  stale_knowledge?: boolean;
  next?: string;
  views?: PetChatView[];
  web_sources?: PetWebSource[];
  planned_writes?: PlannedWrite[];
  from_web?: boolean;
  assistant_created_at?: string;
}

export interface PetChatClearInput {}
export interface PetChatClearOutput {
  cleared: number;
}

export interface PetChatDeleteInput {
  created_at: string;
  role: string;
}
export interface PetChatDeleteOutput {
  deleted: number;
  messages: PetMessage[];
}

export interface PetChatHistoryInput {
  limit?: number;
}
export interface PetChatHistoryOutput {
  messages: PetMessage[];
}

export interface PetChatReadAttachInput {
  path: string;
}
export interface PetChatReadAttachOutput {
  kind: string;
  name: string;
  mime?: string;
  base64?: string;
  excerpt?: string;
}

export interface PetChatRewindInput {
  created_at: string;
}
export interface PetChatRewindOutput {
  truncated: number;
  messages: PetMessage[];
}

export interface PetChatSectionMarkInput {
  created_at: string;
  note_id?: string;
  section_id?: string;
  new_note?: boolean;
}
export interface PetChatSectionMarkOutput {
  marked: boolean;
}

export interface PetCloseInput {}
export interface PetCloseOutput {
  closed: boolean;
}

export interface PetConversationSaveInput {
  messages: PetMessage[];
  title?: string;
}
export interface PetConversationSaveOutput {
  note_id: string;
  title: string;
}

export interface PetMenuPopupInput {}
export interface PetMenuPopupOutput {
  ok: boolean;
}

export interface PetNoteCreateInput {
  text: string;
  title?: string;
  folder_id?: string;
  status?: string;
}
export interface PetNoteCreateOutput {
  note_id: string;
  title: string;
}

export interface PetOpenMainInput {
  note_id?: string;
}
export interface PetOpenMainOutput {
  ok: boolean;
}

export interface PetPackageAssetInput {
  id?: string;
  preview?: boolean;
}
export interface PetPackageAssetOutput {
  data_url: string;
}

export interface PetPackageInstallInput {
  path: string;
}
export interface PetPackageInstallOutput {
  ok: boolean;
}

export interface PetPackageInstallUrlInput {
  url: string;
}
export interface PetPackageInstallUrlOutput {
  ok: boolean;
}

export interface PetPackageRemoveInput {
  id: string;
}
export interface PetPackageRemoveOutput {
  ok: boolean;
}

export interface PetPackageSelectInput {
  id: string;
}
export interface PetPackageSelectOutput {
  ok: boolean;
}

export interface PetPackagesImportCodexInput {}
export interface PetPackagesImportCodexOutput {
  installed: string[];
  failed: PetInstallFailure[];
}

export interface PetPackagesListInput {}
export interface PetPackagesListOutput {
  items: PetPackage[];
}

export interface PetPositionResetInput {}
export interface PetPositionResetOutput {
  x: number;
  y: number;
}

export interface PetRecentQuestionsInput {
  limit?: number;
}
export interface PetRecentQuestionsOutput {
  questions: string[];
}

export interface PetScreenshotCaptureInput {}
export interface PetScreenshotCaptureOutput {
  title: string;
  name: string;
  data_base64: string;
  summary: string;
  ai_summary_status: 'generated' | 'disabled' | 'unsupported_or_failed' | 'timeout';
}

export interface PetSessionDeleteInput {
  session_id: string;
}
export interface PetSessionDeleteOutput {
  was_live: boolean;
}

export interface PetSessionListInput {}
export interface PetSessionListOutput {
  sessions: PetSessionSummary[];
}

export interface PetSessionNewInput {}
export interface PetSessionNewOutput {
  session_id: string;
  archived_id?: string;
  messages: PetMessage[];
}

export interface PetSessionOpenInput {
  session_id: string;
}
export interface PetSessionOpenOutput {
  session_id: string;
  messages: PetMessage[];
}

export interface PetSessionSearchInput {
  query: string;
}
export interface PetSessionSearchOutput {
  hits: PetSessionHit[];
}

export interface PetSetEnabledInput {
  enabled: boolean;
}
export interface PetSetEnabledOutput {
  ok: boolean;
}

export interface PetSetPositionInput {
  x: number;
  y: number;
}
export interface PetSetPositionOutput {
  ok: boolean;
}

export interface PetSetVisibleInput {
  visible: boolean;
}
export interface PetSetVisibleOutput {
  ok: boolean;
}

export interface PetThemeInput {}
export interface PetThemeOutput {
  theme: string;
  accent: string;
  font_scale: number;
  capture_screenshot: boolean;
  surface_style: string;
  sheet_alpha: number;
  ai_enabled: boolean;
  pet_dblclick_action: string;
  chat_write_enabled: boolean;
}

export interface PhrasePackSaveInput {
  name: string;
  items: { text: string, source?: string }[];
}
export interface PhrasePackSaveOutput {
  id: string;
  file_name: string;
}

export interface PhrasePacksListInput {}
export interface PhrasePacksListOutput {
  packs: { id: string, name: string, items: { text: string, source?: string }[] }[];
}

export interface RegionRegistryInput {
  workspace_id?: string;
}
export interface RegionRegistryOutput {
  entries: RegionRegistryEntry[];
}

export interface RoutineHistoryInput {
  workspace_id: string;
  from: string;
  to: string;
}
export type RoutineHistoryOutput = RoutineHistoryResult;

export interface RoutineTodayInput {
  workspace_id: string;
}
export type RoutineTodayOutput = RoutineTodayResult;

export interface RoutineToggleInput {
  note_id: string;
  occur_on: string;
  done: boolean;
}
export type RoutineToggleOutput = RoutineToggleResult;

export interface ScheduleTodayInput {
  workspace_id: string;
}
export type ScheduleTodayOutput = ScheduleTodayResult;

export interface SearchNotesInput {
  query: string;
  year_from?: number;
  year_to?: number;
  workspace_id?: string;
  limit?: number;
  scope?: 'all' | 'title' | 'body';
}
export interface SearchNotesOutput {
  results: NoteSummary[];
  total: number;
}

export interface SectionCreateInput {
  note_id: string;
  name?: string;
}
export type SectionCreateOutput = Section;

export interface SectionCreateWithBodyInput {
  note_id: string;
  name?: string;
  body_md: string;
  kind?: 'text' | 'diagram' | 'sheet' | 'page';
  ai_origin?: string;
}
export type SectionCreateWithBodyOutput = Section;

export interface SectionDeleteInput {
  id: string;
}
export interface SectionDeleteOutput {
  deleted: boolean;
}

export interface SectionFetchRemoteImagesInput {
  section_id: string;
  expected_updated_at?: string;
}
export interface SectionFetchRemoteImagesOutput {
  body_md: string;
  updated_at: string;
  section_updated_at: string;
  downloaded: number;
  failed: number;
  blocked: number;
  attachment_ids: string[];
}

export interface SectionImportFileInput {
  note_id: string;
  file_path: string;
}
export interface SectionImportFileOutput {
  sections: Section[];
  truncated: boolean;
}

export interface SectionImportScanInput {
  paths: string[];
}
export interface SectionImportScanOutput {
  files: string[];
  skipped: number;
}

export interface SectionMoveInput {
  id: string;
  target_note_id: string;
}
export interface SectionMoveOutput {
  ok: boolean;
}

export interface SectionPurgeInput {
  id: string;
}
export interface SectionPurgeOutput {
  deleted: boolean;
}

export interface SectionReorderInput {
  note_id: string;
  ordered_ids: string[];
}
export interface SectionReorderOutput {
  ok: boolean;
}

export interface SectionRestoreInput {
  id: string;
}
export interface SectionRestoreOutput {
  ok: boolean;
}

export interface SectionTrashListInput {
  workspace_id?: string;
}
export type SectionTrashListOutput = SectionTrashEntry[];

export interface SectionUpdateInput {
  id: string;
  name?: string;
  body_md?: string;
  ai_origin?: string;
  expected_updated_at?: string;
}
export interface SectionUpdateOutput {
  updated_at: string;
  section_updated_at: string;
}

export interface SectionWindowCloseInput {
  section_id: string;
}
export interface SectionWindowCloseOutput {
  closed: boolean;
}

export interface SectionWindowListInput {}
export interface SectionWindowListOutput {
  section_ids: string[];
}

export interface SectionWindowOpenInput {
  note_id: string;
  section_id: string;
  title: string;
  x?: number;
  y?: number;
}
export interface SectionWindowOpenOutput {
  opened: boolean;
}

export interface SettingsGetAllInput {}
export interface SettingsGetAllOutput {
  settings: Record<string, unknown>;
}

export interface SettingsSetInput {
  entries: Record<string, unknown>;
  expected_workspace_id?: string;
}
export interface SettingsSetOutput {
  ok: boolean;
}

export interface SheetSetCellsInput {
  section_id: string;
  cells: Record<string, unknown>;
}
export interface SheetSetCellsOutput {
  updated_at: string;
  section_updated_at: string;
}

export interface ShellInstallInfoInput {}
export type ShellInstallInfoOutput = ShellInstallInfo;

export interface SlidePreviewRenderInput {
  attachment_id: string;
}
export interface SlidePreviewRenderOutput {
  pdf_path: string | null;
  reason: string | null;
}

export interface SourceAddFileInput {
  note_id: string;
  file_path: string;
  original_policy?: 'keep' | 'discard';
}
export type SourceAddFileOutput = Source;

export interface SourceAddTextInput {
  note_id: string;
  name: string;
  body: string;
}
export type SourceAddTextOutput = Source;

export interface SourceDeleteInput {
  id: string;
}
export interface SourceDeleteOutput {
  deleted: boolean;
}

export interface SourceRenameInput {
  id: string;
  name: string;
}
export type SourceRenameOutput = Source;

export interface SuggestionSetStatusInput {
  id: string;
  status: 'pending' | 'dismissed' | 'accepted';
}
export interface SuggestionSetStatusOutput {
  ok: boolean;
}

export interface SuggestionsListInput {
  workspace_id?: string;
  status?: 'pending' | 'dismissed' | 'accepted';
}
export interface SuggestionsListOutput {
  suggestions: Suggestion[];
}

export interface SyncRegenerateTokenInput {}
export type SyncRegenerateTokenOutput = SyncStatus;

export interface SyncSetEnabledInput {
  enabled: boolean;
}
export type SyncSetEnabledOutput = SyncStatus;

export interface SyncStatusInput {}
export type SyncStatusOutput = SyncStatus;

export interface TagColorsInput {
  workspace_id?: string;
}
export interface TagColorsOutput {
  colors: Record<string, number>;
}

export interface TagCountsInput {
  workspace_id?: string;
}
export interface TagCountsOutput {
  counts: Record<string, number>;
}

export interface TagDeleteInput {
  name: string;
}
export interface TagDeleteOutput {
  ok: boolean;
  affected: number;
}

export interface TagMergeInput {
  from: string[];
  to: string;
}
export interface TagMergeOutput {
  ok: boolean;
  affected: number;
}

export interface TagRenameInput {
  from: string;
  to: string;
}
export interface TagRenameOutput {
  ok: boolean;
  affected: number;
}

export interface TagSetColorInput {
  name: string;
  color_hue: number | null;
}
export interface TagSetColorOutput {
  ok: boolean;
}

export interface ThemeDefaultsInput {}
export interface ThemeDefaultsOutput {
  entries: Record<string, unknown>;
}

export interface ThemeExportInput {
  path: string;
}
export interface ThemeExportOutput {
  ok: boolean;
}

export interface ThemeReadInput {
  path: string;
}
export interface ThemeReadOutput {
  entries: Record<string, unknown>;
  skipped_unknown: number;
  source: string;
}

export interface TimelineRoutineCreateInput {
  workspace_id?: string;
  title: string;
  weekday_mask: number;
  start_time: string;
  end_time: string;
  color_hue?: number;
  skip_holidays?: boolean;
}
export type TimelineRoutineCreateOutput = TimelineRoutine;

export interface TimelineRoutineDeleteInput {
  id: string;
}
export interface TimelineRoutineDeleteOutput {
  ok: boolean;
}

export interface TimelineRoutineListInput {
  workspace_id?: string;
}
export interface TimelineRoutineListOutput {
  routines: TimelineRoutine[];
}

export interface TimelineRoutineUpdateInput {
  id: string;
  title?: string;
  weekday_mask?: number;
  start_time?: string;
  end_time?: string;
  color_hue?: number;
  skip_holidays?: boolean;
}
export type TimelineRoutineUpdateOutput = TimelineRoutine;

export interface TodoToggleInput {
  note_id: string;
  section_id: string;
  line_index: number;
  expected_checked: boolean;
}
export type TodoToggleOutput = TodoToggleResult;

export interface WeatherForecastInput {
  lat: number;
  lng: number;
}
export interface WeatherForecastOutput {
  entries: WeatherEntry[];
}

export interface WebSearchTestInput {
  provider?: 'auto' | 'off' | 'tavily' | 'brave' | 'naver';
  creds?: unknown;
}
export interface WebSearchTestOutput {
  ok: boolean;
  backend: 'tavily' | 'brave' | 'naver' | 'unconfigured' | 'off';
  count: number;
  error?: string;
}

export interface WorkspaceBgBaseDirInput {}
export interface WorkspaceBgBaseDirOutput {
  base: string;
}

export interface WorkspaceClearBgImageInput {
  id: string;
}
export type WorkspaceClearBgImageOutput = Workspace;

export interface WorkspaceCreateInput {
  name: string;
  copy_settings_from?: string;
}
export type WorkspaceCreateOutput = Workspace;

export interface WorkspaceDeleteInput {
  id: string;
}
export interface WorkspaceDeleteOutput {
  deleted_note_count: number;
}

export interface WorkspaceDuplicateInput {
  id: string;
  name: string;
}
export type WorkspaceDuplicateOutput = Workspace;

export interface WorkspaceEraAddInput {
  workspace_id?: string;
  name: string;
  from_year: number;
  to_year: number;
}
export type WorkspaceEraAddOutput = EraEntry;

export interface WorkspaceEraListInput {
  workspace_id?: string;
}
export interface WorkspaceEraListOutput {
  eras: EraEntry[];
}

export interface WorkspaceEraRemoveInput {
  id: string;
}
export interface WorkspaceEraRemoveOutput {
  deleted: boolean;
}

export interface WorkspaceListInput {}
export interface WorkspaceListOutput {
  workspaces: Workspace[];
  active_id: string;
}

export interface WorkspaceRegionAddInput {
  workspace_id?: string;
  name: string;
}
export type WorkspaceRegionAddOutput = RegionEntry;

export interface WorkspaceRegionListInput {
  workspace_id?: string;
}
export interface WorkspaceRegionListOutput {
  regions: RegionEntry[];
}

export interface WorkspaceRegionRemoveInput {
  id: string;
}
export interface WorkspaceRegionRemoveOutput {
  deleted: boolean;
}

export interface WorkspaceRenameInput {
  id: string;
  name: string;
}
export type WorkspaceRenameOutput = Workspace;

export interface WorkspaceReorderInput {
  ids: string[];
}
export interface WorkspaceReorderOutput {
  ok: boolean;
}

export interface WorkspaceSetBgImageInput {
  id: string;
  file_path: string;
}
export type WorkspaceSetBgImageOutput = Workspace;

export interface WorkspaceSetIconInput {
  id: string;
  icon: string | null;
}
export type WorkspaceSetIconOutput = Workspace;

export interface WorkspaceStatusAddInput {
  workspace_id?: string;
  name: string;
}
export type WorkspaceStatusAddOutput = StatusEntry;

export interface WorkspaceStatusListInput {
  workspace_id?: string;
}
export interface WorkspaceStatusListOutput {
  statuses: StatusEntry[];
}

export interface WorkspaceStatusRemoveInput {
  id: string;
}
export interface WorkspaceStatusRemoveOutput {
  deleted: boolean;
}

export interface WorkspaceStatusRenameInput {
  id: string;
  name: string;
}
export type WorkspaceStatusRenameOutput = StatusEntry;

export type CommandName =
  | 'activity_list'
  | 'agent_skill_install'
  | 'ai_apply_organize'
  | 'ai_apply_plan'
  | 'ai_call_annotate'
  | 'ai_calls_active'
  | 'ai_calls_recent'
  | 'ai_calls_summary'
  | 'ai_cancel_call'
  | 'ai_cleanup_text'
  | 'ai_efficiency_report'
  | 'ai_generate_from_prompt'
  | 'ai_get_history'
  | 'ai_get_usage'
  | 'ai_openrouter_connect'
  | 'ai_organize_note'
  | 'ai_plan_finalize'
  | 'ai_plan_folder'
  | 'ai_plan_merge_draft'
  | 'ai_profile_usage'
  | 'ai_test_connection'
  | 'ai_test_connection_before_enable'
  | 'ai_translate_text'
  | 'attachment_add_bookmark'
  | 'attachment_add_bytes'
  | 'attachment_add_chart'
  | 'attachment_add_file'
  | 'attachment_add_footnote'
  | 'attachment_add_internal'
  | 'attachment_add_link'
  | 'attachment_fetch_reader'
  | 'attachment_open'
  | 'attachment_query'
  | 'attachment_read_text'
  | 'attachment_remove'
  | 'attachment_rename'
  | 'attachment_reveal'
  | 'attachment_thumbs'
  | 'attachment_thumbs_for_ids'
  | 'attachment_transcript_mark_inserted'
  | 'attachments_base_dir'
  | 'audio_transcribe'
  | 'automation_card_save_frame'
  | 'automation_card_save_lines'
  | 'automation_delete'
  | 'automation_group_check'
  | 'automation_group_delete'
  | 'automation_group_draft'
  | 'automation_group_estimate'
  | 'automation_group_export'
  | 'automation_group_import'
  | 'automation_group_reorder'
  | 'automation_group_reset'
  | 'automation_group_save'
  | 'automation_list'
  | 'automation_profile_usage'
  | 'automation_reorder'
  | 'automation_run_changes'
  | 'automation_save'
  | 'automation_scope_preview'
  | 'automation_set_enabled'
  | 'automation_set_profile'
  | 'automation_step_move'
  | 'backup_auto_list'
  | 'backup_auto_run'
  | 'backup_auto_status'
  | 'backup_create'
  | 'backup_restore'
  | 'brain_apply_roles'
  | 'brain_card_refine'
  | 'brain_decision_record'
  | 'brain_digest'
  | 'brain_disable'
  | 'brain_enable'
  | 'brain_ensure_source'
  | 'brain_line_parse'
  | 'brain_method_apply'
  | 'brain_method_info'
  | 'brain_method_preview'
  | 'brain_method_undo'
  | 'brain_note_role'
  | 'brain_preset_delete'
  | 'brain_preset_export'
  | 'brain_preset_import'
  | 'brain_preset_save'
  | 'brain_proposals'
  | 'brain_propose_roles'
  | 'brain_resort_start'
  | 'brain_resort_status'
  | 'brain_resort_stop'
  | 'brain_review_done'
  | 'brain_run_all'
  | 'brain_run_get'
  | 'brain_run_group'
  | 'brain_run_undo'
  | 'brain_runs_list'
  | 'brain_status'
  | 'brain_summary_resume'
  | 'brain_tidy_apply'
  | 'brain_tidy_preview'
  | 'brain_tidy_preview_get'
  | 'brain_topic_merge'
  | 'briefing_block_create'
  | 'briefing_note_quote'
  | 'briefing_recent_collected'
  | 'briefing_recent_notes'
  | 'briefing_resume'
  | 'calendar_fetch_ics'
  | 'calendar_mark_create'
  | 'calendar_mark_delete'
  | 'calendar_mark_set_hidden'
  | 'calendar_mark_update'
  | 'calendar_marks_list'
  | 'calendar_source_delete'
  | 'calendar_source_save'
  | 'calendar_source_update'
  | 'capture_set_ledger_enabled'
  | 'capture_status'
  | 'chat_decision_save'
  | 'chat_decision_undo'
  | 'chat_metrics'
  | 'chat_plan_apply'
  | 'chat_plan_undo'
  | 'chat_rule_add'
  | 'chat_rule_remove'
  | 'chat_signal_log'
  | 'collect_detect_chat_sessions'
  | 'collect_detect_local'
  | 'collect_get_stats'
  | 'collect_history'
  | 'collect_import_local'
  | 'collect_resolve_youtube_channel'
  | 'collect_source_add_nl'
  | 'collect_source_create'
  | 'collect_source_delete'
  | 'collect_source_dry_run'
  | 'collect_source_list'
  | 'collect_source_run_now'
  | 'collect_source_set_enabled'
  | 'collect_source_update'
  | 'collect_subtitle_retry'
  | 'collect_ytdlp_install'
  | 'collect_ytdlp_status'
  | 'collected_recent'
  | 'dashboard_board'
  | 'dashboard_calendar'
  | 'dashboard_graph'
  | 'dashboard_timeline'
  | 'data_dir_open'
  | 'data_location_apply'
  | 'data_location_get'
  | 'data_location_inspect'
  | 'data_subdir_open'
  | 'db_reset'
  | 'db_stats'
  | 'diag_recent'
  | 'diag_record'
  | 'diag_status'
  | 'diag_take_notices'
  | 'doc_import_html'
  | 'doc_render_pages'
  | 'export_all'
  | 'export_diagram_png'
  | 'export_docx'
  | 'export_folder'
  | 'export_folder_bundle'
  | 'export_html'
  | 'export_html_inline'
  | 'export_hwpx'
  | 'export_note'
  | 'export_okf'
  | 'export_open'
  | 'export_section_md'
  | 'export_sheet_csv'
  | 'export_workspace_bundle'
  | 'folder_create'
  | 'folder_files'
  | 'folder_list'
  | 'folder_list_meta'
  | 'folder_move'
  | 'folder_rename'
  | 'folder_set_auto_role'
  | 'folder_set_color'
  | 'folder_set_exclusions'
  | 'folder_set_icon'
  | 'folder_set_open'
  | 'folder_set_parent'
  | 'folder_set_rules'
  | 'font_download'
  | 'font_status'
  | 'fonts_base_dir'
  | 'geo_timezone'
  | 'geocode_reverse'
  | 'geocode_search'
  | 'graph_suggestion_accept'
  | 'graph_suggestion_dismiss'
  | 'habit_check'
  | 'habit_checks_clear'
  | 'habit_create'
  | 'habit_delete'
  | 'habit_history'
  | 'habit_list'
  | 'habit_list_archived'
  | 'habit_reorder'
  | 'habit_set_archived'
  | 'habit_skip'
  | 'habit_today'
  | 'habit_update'
  | 'habit_week'
  | 'import_bundle'
  | 'knowledge_drop'
  | 'knowledge_get'
  | 'knowledge_index'
  | 'knowledge_log'
  | 'link_card_resolve'
  | 'link_preview'
  | 'link_suggest'
  | 'live_view_expand'
  | 'live_view_read'
  | 'migration_import_enex'
  | 'migration_import_markdown'
  | 'migration_import_notion'
  | 'note_ai_brief'
  | 'note_ai_points'
  | 'note_archive'
  | 'note_archived_count'
  | 'note_archived_list'
  | 'note_citations_list'
  | 'note_context_get'
  | 'note_cover_image'
  | 'note_create'
  | 'note_create_queued'
  | 'note_date_add'
  | 'note_date_make_primary'
  | 'note_date_remove'
  | 'note_date_reorder'
  | 'note_date_update'
  | 'note_dates_list'
  | 'note_delete'
  | 'note_get'
  | 'note_get_many'
  | 'note_knowledge_get'
  | 'note_lifecycle_set'
  | 'note_mark_collected'
  | 'note_mark_opened'
  | 'note_purge'
  | 'note_query'
  | 'note_record_histogram'
  | 'note_region_add'
  | 'note_region_move'
  | 'note_region_remove'
  | 'note_region_reorder'
  | 'note_regions_list'
  | 'note_related'
  | 'note_related_exclude'
  | 'note_related_hidden_count'
  | 'note_related_restore'
  | 'note_restore'
  | 'note_set_icon'
  | 'note_set_location'
  | 'note_set_region'
  | 'note_set_status'
  | 'note_set_tags'
  | 'note_snapshot_capture'
  | 'note_snapshot_get'
  | 'note_snapshot_list'
  | 'note_snapshot_restore'
  | 'note_summaries_map'
  | 'note_tags_index'
  | 'note_toggle_content_lock'
  | 'note_toggle_favorite'
  | 'note_trash_count'
  | 'note_trash_list'
  | 'note_unarchive'
  | 'note_update'
  | 'note_verify'
  | 'note_year_histogram'
  | 'notebook_context_append'
  | 'notebook_context_get'
  | 'notebook_context_set'
  | 'notify_send'
  | 'pet_asset_clear'
  | 'pet_asset_preview'
  | 'pet_asset_set'
  | 'pet_assets_list'
  | 'pet_bubble_clip'
  | 'pet_bubble_close'
  | 'pet_bubble_notice'
  | 'pet_bubble_resize'
  | 'pet_bubble_state'
  | 'pet_bubble_toggle'
  | 'pet_chat'
  | 'pet_chat_clear'
  | 'pet_chat_delete'
  | 'pet_chat_history'
  | 'pet_chat_read_attach'
  | 'pet_chat_rewind'
  | 'pet_chat_section_mark'
  | 'pet_close'
  | 'pet_conversation_save'
  | 'pet_menu_popup'
  | 'pet_note_create'
  | 'pet_open_main'
  | 'pet_package_asset'
  | 'pet_package_install'
  | 'pet_package_install_url'
  | 'pet_package_remove'
  | 'pet_package_select'
  | 'pet_packages_import_codex'
  | 'pet_packages_list'
  | 'pet_position_reset'
  | 'pet_recent_questions'
  | 'pet_screenshot_capture'
  | 'pet_session_delete'
  | 'pet_session_list'
  | 'pet_session_new'
  | 'pet_session_open'
  | 'pet_session_search'
  | 'pet_set_enabled'
  | 'pet_set_position'
  | 'pet_set_visible'
  | 'pet_theme'
  | 'phrase_pack_save'
  | 'phrase_packs_list'
  | 'region_registry'
  | 'routine_history'
  | 'routine_today'
  | 'routine_toggle'
  | 'schedule_today'
  | 'search_notes'
  | 'section_create'
  | 'section_create_with_body'
  | 'section_delete'
  | 'section_fetch_remote_images'
  | 'section_import_file'
  | 'section_import_scan'
  | 'section_move'
  | 'section_purge'
  | 'section_reorder'
  | 'section_restore'
  | 'section_trash_list'
  | 'section_update'
  | 'section_window_close'
  | 'section_window_list'
  | 'section_window_open'
  | 'settings_get_all'
  | 'settings_set'
  | 'sheet_set_cells'
  | 'shell_install_info'
  | 'slide_preview_render'
  | 'source_add_file'
  | 'source_add_text'
  | 'source_delete'
  | 'source_rename'
  | 'suggestion_set_status'
  | 'suggestions_list'
  | 'sync_regenerate_token'
  | 'sync_set_enabled'
  | 'sync_status'
  | 'tag_colors'
  | 'tag_counts'
  | 'tag_delete'
  | 'tag_merge'
  | 'tag_rename'
  | 'tag_set_color'
  | 'theme_defaults'
  | 'theme_export'
  | 'theme_read'
  | 'timeline_routine_create'
  | 'timeline_routine_delete'
  | 'timeline_routine_list'
  | 'timeline_routine_update'
  | 'todo_toggle'
  | 'weather_forecast'
  | 'web_search_test'
  | 'workspace_bg_base_dir'
  | 'workspace_clear_bg_image'
  | 'workspace_create'
  | 'workspace_delete'
  | 'workspace_duplicate'
  | 'workspace_era_add'
  | 'workspace_era_list'
  | 'workspace_era_remove'
  | 'workspace_list'
  | 'workspace_region_add'
  | 'workspace_region_list'
  | 'workspace_region_remove'
  | 'workspace_rename'
  | 'workspace_reorder'
  | 'workspace_set_bg_image'
  | 'workspace_set_icon'
  | 'workspace_status_add'
  | 'workspace_status_list'
  | 'workspace_status_remove'
  | 'workspace_status_rename';
