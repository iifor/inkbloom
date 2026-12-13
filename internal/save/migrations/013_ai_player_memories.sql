-- Backfill the old newest-first arrays once, including on repeated schema setup.
-- Keep the legacy column unchanged for inspection until a profile is cleared.
DO $migration$
BEGIN
    IF to_regclass('ai_player_memories') IS NULL THEN
        CREATE TABLE ai_player_memories (
            seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            profile_id text NOT NULL REFERENCES ai_player_profiles(id) ON DELETE CASCADE,
            world_id text NOT NULL,
            memory_epoch bigint NOT NULL,
            payload jsonb NOT NULL,
            superseded boolean NOT NULL DEFAULT false
        );
        CREATE INDEX ai_player_memory_recall
            ON ai_player_memories (profile_id, world_id, memory_epoch, superseded, seq DESC);
        INSERT INTO ai_player_memories(profile_id, world_id, memory_epoch, payload)
            SELECT p.id, item->>'world', p.memory_epoch, item
            FROM ai_player_profiles p
            CROSS JOIN LATERAL jsonb_array_elements(p.memories) WITH ORDINALITY AS x(item,n)
            WHERE item->>'world' IS NOT NULL
            ORDER BY n DESC;
    END IF;
END $migration$;
