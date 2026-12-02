CREATE TABLE IF NOT EXISTS ai_player_model (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    base_url text NOT NULL,
    model_id text NOT NULL,
    api_key bytea NOT NULL
);
