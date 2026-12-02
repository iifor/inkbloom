BEGIN;
CREATE TABLE IF NOT EXISTS azure_speech_config (
    singleton boolean PRIMARY KEY CHECK (singleton),
    region text NOT NULL,
    api_key bytea NOT NULL
);
CREATE TABLE IF NOT EXISTS azure_speech_voices (
    id text PRIMARY KEY,
    voice jsonb NOT NULL
);
COMMIT;
