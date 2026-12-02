BEGIN;
CREATE TABLE IF NOT EXISTS ai_game_prompt (
    singleton boolean PRIMARY KEY CHECK (singleton),
    background text NOT NULL,
    gameplay text NOT NULL
);
INSERT INTO ai_game_prompt VALUES (true,
    '你正在玩《重彩》。这是一个关于颜色与墨的联机开放世界。村民在村落里生活，野外有作物和遗迹，河上有船，墨怪也会出没。',
    '人类可以与村民交谈、采集、用画笔恢复颜色。感染后会变成墨怪，可以使用墨怪的攻击和技能，伙伴能用画笔帮你恢复人形。靠近感兴趣的对象，留意出现的互动提示。每做一步，都看看位置、生命和周围的反馈，再决定下一步。'
) ON CONFLICT DO NOTHING;
ALTER TABLE ai_player_profiles
    ADD COLUMN IF NOT EXISTS memories jsonb NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS memory_epoch bigint NOT NULL DEFAULT 0;
COMMIT;
