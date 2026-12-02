CREATE TABLE IF NOT EXISTS ai_player_profiles (
    id text PRIMARY KEY,
    nickname text NOT NULL,
    goal text NOT NULL DEFAULT '',
    room text NOT NULL DEFAULT '' CHECK (room = '' OR room ~ '^[A-F0-9]{6}$'),
    enabled boolean NOT NULL DEFAULT false,
    model_source text NOT NULL CHECK (model_source IN ('default', 'catalog', 'custom')),
    base_url text NOT NULL DEFAULT '',
    model_id text NOT NULL DEFAULT '',
    api_key bytea NOT NULL DEFAULT ''::bytea,
    CONSTRAINT ai_player_profiles_name UNIQUE (room, nickname)
);
