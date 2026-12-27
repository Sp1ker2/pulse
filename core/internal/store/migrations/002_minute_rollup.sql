-- 24h uptime over raw checks would scan ~1M rows per dashboard refresh.
-- The rollup is maintained incrementally; the newest minutes come from raw data.
CREATE MATERIALIZED VIEW checks_1m
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT time_bucket('1 minute', time) AS bucket,
       monitor_id,
       count(*)                   AS total,
       count(*) FILTER (WHERE ok) AS ok_count
FROM checks
GROUP BY 1, 2
WITH NO DATA;

SELECT add_continuous_aggregate_policy('checks_1m',
    start_offset => INTERVAL '10 minutes',
    end_offset => INTERVAL '1 minute',
    schedule_interval => INTERVAL '1 minute');
