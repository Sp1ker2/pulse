FROM python:3.15-slim
COPY --from=ghcr.io/astral-sh/uv:0.9.5 /uv /bin/
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 PATH="/app/.venv/bin:$PATH"
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev
COPY pulse_analytics pulse_analytics
RUN useradd -u 10001 pulse
USER pulse
CMD ["uvicorn", "pulse_analytics.app:app", "--host", "0.0.0.0", "--port", "8001", "--no-access-log"]
