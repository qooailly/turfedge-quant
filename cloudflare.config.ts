/**
 * TurfEdge Quant — Cloudflare Workers configuration (cf CLI style).
 * Deployed with Workers Static Assets + D1 SQLite database.
 */
export default {
  name: "turfedge-quant",
  main: "worker/dist/worker.js",
  compatibilityDate: "2026-12-19",
  observability: {
    enabled: true,
    head_sampling_rate: 1,
    traces: {
      enabled: true,
      head_sampling_rate: 1,
    },
  },
  assets: {
    directory: "frontend/dist",
    binding: "ASSETS",
    not_found_handling: "single-page-application",
    run_worker_first: ["/api/*"],
  },
  d1_databases: [
    {
      binding: "DB",
      database_name: "turfedge-quant-db",
      database_id: "3ea18105-6eb6-4cc5-b098-e3eae9aeb3a4",
    },
  ],
  triggers: {
    crons: ["*/15 * * * *"],
  },
};
