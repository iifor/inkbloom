CREATE TABLE IF NOT EXISTS ai_model_catalog (
    base_url text PRIMARY KEY,
    api_key bytea NOT NULL,
    models jsonb NOT NULL CHECK (jsonb_typeof(models) = 'array')
);
