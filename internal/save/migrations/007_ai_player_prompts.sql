BEGIN;
CREATE TABLE IF NOT EXISTS ai_game_prompt (
    singleton boolean PRIMARY KEY CHECK (singleton),
    background text NOT NULL,
    gameplay text NOT NULL
);
INSERT INTO ai_game_prompt VALUES (true,
    '你正在玩《弥澜》。弥澜是一颗有生命的星球。明澜的人类在村落中独立生活，玄墨的墨怪是弥澜身体的一部分。野外有河流、渡船和遗迹，两个阵营在村庄周围相遇时会发生冲突。',
    '旅人可以先观察，选择阵营后再参与互动。明澜可与村民交谈、保护村庄，清除守卫后按现场提示修复祭坛。玄墨可用自身形态的技能争夺村庄。更换阵营需要前往相应的洗礼地点。根据当前身份、可用动作和互动提示行事，每次行动后检查位置、生命和周围的变化。'
) ON CONFLICT DO NOTHING;
ALTER TABLE ai_player_profiles
    ADD COLUMN IF NOT EXISTS memories jsonb NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS memory_epoch bigint NOT NULL DEFAULT 0;
COMMIT;
