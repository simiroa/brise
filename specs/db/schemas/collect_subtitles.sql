-- V142. Only YouTube RSS fallbacks. Keep success even when a user later removes the added section.
CREATE TABLE collect_subtitles (
    note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
    automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
    video_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('unavailable', 'missing_tool', 'temporary', 'added'))
);
CREATE INDEX idx_collect_subtitles_source ON collect_subtitles(automation_id, status);
