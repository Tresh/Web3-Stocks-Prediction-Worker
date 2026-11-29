import http from "node:http";
import { config } from "./config";
import { pollFeed } from "./feeds";
import { bootChecks, keeperTick, settlerTick, refreshPending, pendingCount } from "./worker";
import { log, errorLog, recentLogs } from "./log";

let lastTick = 0;

async function pollAll() {
  for (const a of config.assets) {
    try {
      await pollFeed(a);
    } catch (e) {
      errorLog(`poll ${a.ticker}`, e);
    }
  }
}

async function tick() {
  const now = Math.floor(Date.now() / 1000);
  try {
    await keeperTick(now);
  } catch (e) {
    errorLog("keeper", e);
  }
  try {
    await settlerTick(now);
  } catch (e) {
    errorLog("settler", e);
  }
  lastTick = now;
}

async function main() {
  await bootChecks();
  await refreshPending();
  await pollAll();

  setInterval(pollAll, config.pollMs);
  setInterval(() => refreshPending().catch((e) => errorLog("refresh", e)), 60_000);
  setInterval(tick, config.tickMs);

  // Health check for Render and your uptime pinger
  http
    .createServer((req, res) => {
      if (req.url !== "/health") {
        res.statusCode = 404;
        return res.end();
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true, dryRun: config.dryRun, lastTick, pending: pendingCount(), logs: recentLogs() }, null, 2));
    })
    .listen(config.port, () => log(`health endpoint on port ${config.port}`));
}

main().catch((e) => {
  errorLog("fatal", e);
  process.exit(1);
});
