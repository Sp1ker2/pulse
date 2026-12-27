import pytest

from pulse_analytics.stats import error_budget, holt_forecast


def test_forecast_of_constant_is_constant():
    for value, low, high in holt_forecast([50.0] * 30, 5):
        assert value == low == high == pytest.approx(50)


def test_forecast_follows_trend_and_band_widens():
    out = holt_forecast([float(i) + (i % 2) for i in range(60)], 10)
    assert out[-1][0] > out[0][0] > 50
    assert out[-1][2] - out[-1][1] > out[0][2] - out[0][1]


def test_forecast_needs_history():
    with pytest.raises(ValueError):
        holt_forecast([1.0] * 3, 5)


def test_error_budget():
    assert error_budget(10_000, 0) == 100
    assert error_budget(10_000, 5) == 50
    assert error_budget(10_000, 20) == -100
