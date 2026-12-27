"""Reports and forecasts over already aggregated data."""

from collections.abc import Sequence


def holt_forecast(
    values: Sequence[float], steps: int, alpha: float = 0.3, beta: float = 0.05, damping: float = 0.9
) -> list[tuple[float, float, float]]:
    """Damped Holt's linear trend. Returns (value, low, high) for each step.

    The band comes from one-step errors on the history itself and widens with
    the horizon. Damping keeps a short trend from running off to infinity.
    """
    if len(values) < 10:
        raise ValueError("at least 10 points are required")
    level, trend = values[0], 0.0
    errors = []
    for v in values[1:]:
        predicted = level + damping * trend
        errors.append(v - predicted)
        new_level = predicted + alpha * (v - predicted)
        trend = beta * (new_level - level) + (1 - beta) * damping * trend
        level = new_level
    sigma = (sum(e * e for e in errors) / len(errors)) ** 0.5

    out = []
    value = level
    for h in range(1, steps + 1):
        value += trend * damping**h
        half = 1.96 * sigma * (1 + (h - 1) * alpha**2) ** 0.5
        out.append((max(value, 0.0), max(value - half, 0.0), max(value + half, 0.0)))
    return out


def error_budget(total: int, failed: int, slo: float = 99.9) -> float:
    """Share of the error budget left, in percent. Negative means overspent."""
    allowed = total * (100 - slo) / 100
    return round((1 - failed / allowed) * 100, 1) if allowed else 100.0
