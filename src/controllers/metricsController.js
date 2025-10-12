export async function metrics(req, res) {
  // Paso 8: métricas reales. Por ahora, stub.
  res.json({
    queue_depth: 0,
    latency_ms_p50: null,
    latency_ms_p95: null,
    backlog_p50_min: null,
    success_rate_24h: null,
    webhooks_429_24h: null,
    webhooks_5xx_24h: null,
    tokens_available_by_user: {},
    pending_outside_hours: 0
  });
}
