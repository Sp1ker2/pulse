import random
from datetime import UTC, datetime, timedelta

import pytest

from pulse_analytics.detector import Check, Detector, robust_z

REGIONS = ["fra", "nyc", "sgp", "syd"]
START = datetime(2026, 1, 1, tzinfo=UTC)


class Sim:
    """Feeds a detector with rounds of checks, one per region, 3 s apart."""

    def __init__(self, seed: int = 1) -> None:
        self.detector = Detector()
        self.rng = random.Random(seed)
        self.now = START

    def run(self, rounds: int, ms: float = 100, ok: bool = True, broken: list[str] | None = None):
        events = []
        for _ in range(rounds):
            self.now += timedelta(seconds=3)
            for region in REGIONS:
                hit = broken is None or region in broken
                latency = (ms if hit else 100) * self.rng.lognormvariate(0, 0.15)
                events += self.detector.add(Check(1, region, self.now, ok or not hit, latency))
        return [(e.type, e.kind) for e in events], events


@pytest.mark.parametrize("seed", range(10))
def test_no_false_alarms_on_normal_noise(seed):
    assert Sim(seed).run(2000)[0] == []


def test_slowdown_opens_and_clears_one_incident():
    sim = Sim()
    sim.run(40)
    kinds, events = sim.run(5, ms=900)
    assert kinds == [("opened", "latency")]
    assert events[0].at - START <= timedelta(seconds=3 * 43)  # found on the third slow check
    assert events[0].value > 5 * events[0].baseline
    assert sim.run(10)[0] == [("cleared", "latency")]


def test_outage_is_down_not_latency():
    sim = Sim()
    sim.run(40)
    assert sim.run(4, ok=False)[0] == [("opened", "down")]
    assert sim.run(5)[0] == [("cleared", "down")]


def test_single_region_does_not_open_incident():
    sim = Sim()
    sim.run(40)
    assert sim.run(20, ok=False, broken=["syd"])[0] == []


def test_active_anomaly_is_reannounced():
    sim = Sim()
    sim.run(40)
    kinds, _ = sim.run(25, ok=False)  # 75 seconds
    assert kinds == [("opened", "down")] * 3


def test_incident_restored_after_restart_can_be_cleared():
    sim = Sim()
    sim.detector.restore(1, "down", START)
    assert ("cleared", "down") in sim.run(5)[0]


def test_flat_series_does_not_divide_by_zero():
    z, mid = robust_z(101, [100.0] * 20)
    assert mid == 100 and z < 1


def test_redelivered_check_is_ignored():
    sim = Sim()
    sim.run(40)
    old = [Check(1, r, sim.now, False, 5) for r in REGIONS]
    sim.run(1)
    sim.run(1, ok=False)  # one real failure is not enough for an incident
    assert [e for c in old for e in sim.detector.add(c)] == []


def test_same_check_from_history_and_queue_counts_once():
    detector = Detector()
    check = Check(1, "fra", START, False, 5)
    detector.warm_up(check)
    assert detector.add(check) == []
