import asyncio
import contextlib
import json
import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta

import asyncpg
import nats
from fastapi import FastAPI, HTTPException, Request, Response
from nats.errors import TimeoutError as NatsTimeout
from nats.js.api import AckPolicy, ConsumerConfig, DeliverPolicy
from nats.js.errors import NotFoundError
from opentelemetry import propagate, trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

from .detector import Check, Detector, Event
from .stats import error_budget, holt_forecast

log = logging.getLogger("analytics")
tracer = trace.get_tracer("analytics")
STALE = timedelta(minutes=2)


def parse_check(data: bytes) -> Check:
    raw = json.loads(data)
    return Check(
        monitor_id=raw["monitorId"],
        region=raw["region"],
        at=datetime.fromisoformat(raw["time"]),
        ok=raw["ok"],
        latency_ms=raw["latencyMs"],
    )


def encode_event(e: Event) -> bytes:
    return json.dumps(
        {
            "monitorId": e.monitor_id,
            "kind": e.kind,
            "regions": e.regions,
            "value": e.value,
            "baseline": e.baseline,
            "at": e.at.isoformat(),
        }
    ).encode()


async def build_detector(pool: asyncpg.Pool) -> Detector:
    """Restore state from the database, so a restart does not blind us."""
    detector = Detector()
    rows = await pool.fetch(
        """SELECT time, monitor_id, region, ok, latency_ms FROM checks
           WHERE time > now() - INTERVAL '15 minutes' ORDER BY time"""
    )
    for r in rows:
        detector.warm_up(Check(r["monitor_id"], r["region"], r["time"], r["ok"], r["latency_ms"]))
    for r in await pool.fetch("SELECT monitor_id, kind FROM incidents WHERE status <> 'resolved'"):
        detector.restore(r["monitor_id"], r["kind"], datetime.now(UTC))
    log.info("detector warmed up with %d checks", len(rows))
    return detector


async def consume(app: FastAPI) -> None:
    js = app.state.nats.jetstream()
    detector = await build_detector(app.state.pool)
    config = ConsumerConfig(ack_policy=AckPolicy.EXPLICIT, deliver_policy=DeliverPolicy.NEW, max_ack_pending=500)
    sub = await js.pull_subscribe("checks.result", durable="analytics", stream="PULSE", config=config)
    app.state.ready = True
    while True:
        try:
            messages = await sub.fetch(100, timeout=1)
        except (NatsTimeout, TimeoutError):
            continue
        for msg in messages:
            try:
                check = parse_check(msg.data)
            except (KeyError, TypeError, ValueError):
                log.exception("malformed check dropped")
                await msg.term()
                continue
            if datetime.now(UTC) - check.at < STALE:
                for event in detector.add(check):
                    with tracer.start_as_current_span(
                        f"anomaly.{event.type}", context=propagate.extract(msg.headers or {})
                    ):
                        log.info("%s %s monitor=%d %s", event.type, event.kind, event.monitor_id, event.regions)
                        await js.publish(f"anomaly.{event.type}", encode_event(event))
            await msg.ack()


async def supervise(app: FastAPI) -> None:
    """Keep the consumer alive. State is rebuilt from the database every time."""
    while True:
        try:
            await consume(app)
        except NotFoundError:
            log.warning("stream does not exist yet, waiting for the core")
        except Exception:
            log.exception("consumer failed, restarting")
        app.state.ready = False
        await asyncio.sleep(2)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
    provider = None
    if os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT"):
        provider = TracerProvider()
        provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
        trace.set_tracer_provider(provider)
    app.state.ready = False
    app.state.pool = await asyncpg.create_pool(os.environ["DATABASE_URL"], min_size=1, max_size=5)
    app.state.nats = await nats.connect(
        os.getenv("NATS_URL", "nats://nats:4222"), name="pulse-analytics", max_reconnect_attempts=-1
    )
    task = asyncio.create_task(supervise(app))
    yield
    task.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await task
    await app.state.nats.close()
    await app.state.pool.close()
    if provider:
        provider.shutdown()


app = FastAPI(title="Pulse analytics", lifespan=lifespan)
FastAPIInstrumentor.instrument_app(app, excluded_urls="healthz,readyz")


@app.get("/healthz")
async def healthz() -> dict[str, bool]:
    return {"ok": True}


@app.get("/readyz")
async def readyz(request: Request, response: Response) -> dict[str, bool]:
    ready = request.app.state.ready
    if not ready:
        response.status_code = 503
    return {"ok": ready}


@app.get("/monitors/{monitor_id}/report")
async def report(monitor_id: int, request: Request) -> dict:
    """Last 24 hours: availability, percentiles, error budget and MTTR."""
    pool: asyncpg.Pool = request.app.state.pool
    row = await pool.fetchrow(
        """SELECT count(*) AS total, count(*) FILTER (WHERE NOT ok) AS failed,
                  percentile_cont(ARRAY[0.5, 0.95, 0.99]) WITHIN GROUP (ORDER BY latency_ms)
                      FILTER (WHERE ok) AS p
           FROM checks WHERE monitor_id = $1 AND time > now() - INTERVAL '24 hours'""",
        monitor_id,
    )
    if not row["total"]:
        raise HTTPException(404, "no data")
    regions = await pool.fetch(
        """SELECT region, percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE ok) AS p50,
                  100.0 * count(*) FILTER (WHERE ok) / count(*) AS uptime
           FROM checks WHERE monitor_id = $1 AND time > now() - INTERVAL '24 hours'
           GROUP BY region ORDER BY region""",
        monitor_id,
    )
    incidents = await pool.fetchrow(
        """SELECT count(*) AS n, extract(epoch FROM avg(resolved_at - opened_at)) AS mttr
           FROM incidents WHERE monitor_id = $1 AND opened_at > now() - INTERVAL '24 hours'""",
        monitor_id,
    )
    total, failed = row["total"], row["failed"]
    p50, p95, p99 = row["p"] or (None, None, None)
    return {
        "checks": total,
        "uptime": 100 * (total - failed) / total,
        "p50": p50,
        "p95": p95,
        "p99": p99,
        "errorBudget": error_budget(total, failed),
        "incidents": incidents["n"],
        "mttrSeconds": float(incidents["mttr"]) if incidents["mttr"] is not None else None,
        "regions": [{"region": r["region"], "p50": r["p50"], "uptime": float(r["uptime"])} for r in regions],
    }


@app.get("/monitors/{monitor_id}/forecast")
async def forecast(monitor_id: int, request: Request) -> dict:
    """Median latency per minute for the last hour and the next 15 minutes."""
    rows = await request.app.state.pool.fetch(
        """SELECT time_bucket('1 minute', time) AS at,
                  percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) AS p50
           FROM checks WHERE monitor_id = $1 AND ok AND time > now() - INTERVAL '1 hour'
           GROUP BY 1 ORDER BY 1""",
        monitor_id,
    )
    if len(rows) < 10:
        raise HTTPException(404, "not enough data")
    last = rows[-1]["at"]
    predicted = holt_forecast([r["p50"] for r in rows], steps=15)
    return {
        "history": [{"at": r["at"], "value": r["p50"]} for r in rows],
        "forecast": [
            {"at": last + timedelta(minutes=i), "value": v, "low": lo, "high": hi}
            for i, (v, lo, hi) in enumerate(predicted, 1)
        ],
    }
