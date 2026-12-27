CREATE EXTENSION IF NOT EXISTS timescaledb;

CREATE TABLE users (
    id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL CHECK (role IN ('viewer', 'editor', 'admin')),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE monitors (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name            TEXT NOT NULL,
    url             TEXT NOT NULL,
    method          TEXT NOT NULL DEFAULT 'GET' CHECK (method IN ('GET', 'HEAD')),
    interval_s      INT  NOT NULL CHECK (interval_s BETWEEN 3 AND 3600),
    timeout_ms      INT  NOT NULL CHECK (timeout_ms BETWEEN 100 AND 30000),
    expected_status INT  NOT NULL DEFAULT 200,
    regions         TEXT[] NOT NULL,
    enabled         BOOLEAN NOT NULL DEFAULT true,
    is_public       BOOLEAN NOT NULL DEFAULT false,
    demo_service    TEXT UNIQUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE checks (
    time        TIMESTAMPTZ NOT NULL,
    monitor_id  BIGINT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
    region      TEXT NOT NULL,
    ok          BOOLEAN NOT NULL,
    status_code INT NOT NULL,
    latency_ms  DOUBLE PRECISION NOT NULL,
    error       TEXT NOT NULL DEFAULT ''
);
SELECT create_hypertable('checks', 'time', chunk_time_interval => INTERVAL '6 hours');
CREATE INDEX checks_monitor_time ON checks (monitor_id, time DESC);
SELECT add_retention_policy('checks', INTERVAL '3 days');

CREATE TABLE incidents (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    monitor_id  BIGINT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL CHECK (kind IN ('down', 'latency')),
    status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
    regions     TEXT[] NOT NULL,
    value       DOUBLE PRECISION NOT NULL,
    baseline    DOUBLE PRECISION NOT NULL,
    opened_at   TIMESTAMPTZ NOT NULL,
    resolved_at TIMESTAMPTZ
);
-- At most one active incident per monitor and kind. JetStream delivers at least
-- once, so this index is what makes processing a repeated anomaly idempotent.
CREATE UNIQUE INDEX incidents_active ON incidents (monitor_id, kind) WHERE status <> 'resolved';
CREATE INDEX incidents_opened ON incidents (opened_at DESC);

CREATE TABLE incident_events (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    incident_id BIGINT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    status      TEXT NOT NULL,
    actor       TEXT NOT NULL
);
CREATE INDEX incident_events_incident ON incident_events (incident_id, at);

CREATE TABLE audit_log (
    id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor     TEXT NOT NULL,
    action    TEXT NOT NULL,
    entity    TEXT NOT NULL,
    entity_id BIGINT NOT NULL,
    details   JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_log_at ON audit_log (at DESC);
