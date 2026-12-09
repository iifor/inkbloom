CREATE TABLE IF NOT EXISTS ai_conversation_worlds (
    world_id text PRIMARY KEY,
    state jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now()
);
