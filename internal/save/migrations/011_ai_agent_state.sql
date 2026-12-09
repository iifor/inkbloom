CREATE TABLE IF NOT EXISTS ai_player_agent_state (
    profile_id text NOT NULL REFERENCES ai_player_profiles(id) ON DELETE CASCADE,
    world_id text NOT NULL,
    memory_epoch bigint NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    state jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (profile_id, world_id)
);
