"""Streaming anomaly detection. Pure logic: no I/O and no clock of its own.

Latency is compared with the median and MAD of recent normal checks. Unlike
mean and standard deviation, they are barely moved by single outliers. An
incident needs several bad checks in a row in at least half of the regions, so
one slow answer or one broken network path does not wake anybody up.
"""

from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from statistics import median
from typing import Literal

Kind = Literal["down", "latency"]

WINDOW = 60  # normal checks that form the baseline
MIN_SAMPLES = 15
Z_THRESHOLD = 6.0
MIN_RATIO = 1.8
MIN_DELTA_MS = 80.0
SLOW_STREAK = 3
FAIL_STREAK = 2
RECOVERY_STREAK = 3
ADOPT_AFTER = 200  # this many slow checks in a row are the new normal
REANNOUNCE = timedelta(seconds=30)
REGION_TTL = timedelta(hours=2)


@dataclass(frozen=True)
class Check:
    monitor_id: int
    region: str
    at: datetime
    ok: bool
    latency_ms: float


@dataclass(frozen=True)
class Event:
    type: Literal["opened", "cleared"]
    monitor_id: int
    kind: Kind
    at: datetime
    regions: list[str] = field(default_factory=list)
    value: float = 0.0
    baseline: float = 0.0


def robust_z(value: float, samples: list[float]) -> tuple[float, float]:
    """Return (z-score, median). 1.4826 scales MAD to a standard deviation."""
    mid = median(samples)
    mad = median(abs(s - mid) for s in samples)
    scale = max(1.4826 * mad, 0.02 * mid, 1.0)  # a flat series must not give infinity
    return (value - mid) / scale, mid


class Region:
    def __init__(self) -> None:
        self.normal: deque[float] = deque(maxlen=WINDOW)
        self.fails = self.passes = self.slow = self.fast = 0
        self.is_down = self.is_slow = False
        self.value = self.baseline = 0.0
        self.seen_at: datetime | None = None

    def add(self, check: Check) -> bool:
        """Return False for a check that is not newer than the last one.

        JetStream redelivers messages after a restart, sometimes 30 s later.
        Counting an old failure again would open an incident in the past.
        """
        if self.seen_at and check.at <= self.seen_at:
            return False
        self.seen_at = check.at
        if not check.ok:
            self.fails += 1
            self.passes = 0
            if self.fails >= FAIL_STREAK:
                self.is_down = True
            return True  # latency of a failed request says nothing about speed
        self.fails = 0
        self.passes += 1
        if self.passes >= RECOVERY_STREAK:
            self.is_down = False
        self._add_latency(check.latency_ms)
        return True

    def _add_latency(self, ms: float) -> None:
        self.value = ms
        if len(self.normal) < MIN_SAMPLES:
            self.normal.append(ms)
            return
        z, self.baseline = robust_z(ms, list(self.normal))
        slow = z > Z_THRESHOLD and ms > self.baseline * MIN_RATIO and ms > self.baseline + MIN_DELTA_MS
        if slow:
            # Slow checks stay out of the baseline, or it would drift up and
            # the incident would close itself while the service is still slow.
            self.slow += 1
            self.fast = 0
            if self.slow >= SLOW_STREAK:
                self.is_slow = True
            if self.slow >= ADOPT_AFTER:
                self.normal.clear()
                self.normal.append(ms)
                self.slow = 0
                self.is_slow = False
            return
        self.normal.append(ms)
        self.slow = 0
        self.fast += 1
        if self.fast >= RECOVERY_STREAK:
            self.is_slow = False


class Detector:
    def __init__(self) -> None:
        self._monitors: dict[int, dict[str, Region]] = {}
        self._active: dict[tuple[int, Kind], datetime] = {}

    def restore(self, monitor_id: int, kind: Kind, at: datetime) -> None:
        """Remember an incident opened before a restart, so it can be cleared."""
        self._active[(monitor_id, kind)] = at

    def warm_up(self, check: Check) -> None:
        """Feed history without producing events."""
        self._region(check).add(check)

    def _region(self, check: Check) -> Region:
        return self._monitors.setdefault(check.monitor_id, {}).setdefault(check.region, Region())

    def add(self, check: Check) -> list[Event]:
        if not self._region(check).add(check):
            return []
        regions = self._monitors[check.monitor_id]
        # Forget regions that were removed from the monitor.
        for name in [n for n, r in regions.items() if r.seen_at and check.at - r.seen_at > REGION_TTL]:
            del regions[name]

        down = sorted(n for n, r in regions.items() if r.is_down)
        slow = sorted(n for n, r in regions.items() if r.is_slow and not r.is_down)
        return [
            *self._evaluate(check, "down", down, len(regions)),
            *self._evaluate(check, "latency", slow, len(regions)),
        ]

    def _evaluate(self, check: Check, kind: Kind, bad: list[str], total: int) -> list[Event]:
        key = (check.monitor_id, kind)
        announced = self._active.get(key)
        if len(bad) * 2 >= total:
            # Repeating an active anomaly makes the system self-healing: the
            # core ignores duplicates but reopens an incident closed too early.
            if announced and check.at - announced < REANNOUNCE:
                return []
            self._active[key] = check.at
            regions = [self._monitors[check.monitor_id][n] for n in bad]
            value = median(r.value for r in regions) if kind == "latency" else 0.0
            baseline = median(r.baseline for r in regions)
            return [Event("opened", check.monitor_id, kind, check.at, bad, round(value, 1), round(baseline, 1))]
        if announced and not bad:  # hysteresis: wait until every region recovers
            del self._active[key]
            return [Event("cleared", check.monitor_id, kind, check.at)]
        return []
