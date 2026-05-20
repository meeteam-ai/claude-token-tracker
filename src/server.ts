import express, { Request, Response } from "express";
import path from "path";
import chokidar from "chokidar";
import { scanAll, parseNewLines } from "./parser";
import { getOverviewStats, getCompactionHistory, getSessionList, getActiveSession } from "./db";

const PORT = process.env.PORT ? parseInt(process.env.PORT) : 3000;
const CLAUDE_DIR = process.env.CLAUDE_DIR ?? "/claude-data";

const app = express();
app.use(express.static(path.join(__dirname, "../public")));

const clients = new Set<Response>();

function broadcast(type: string, data: unknown) {
  const payload = `data: ${JSON.stringify({ type, data })}\n\n`;
  clients.forEach((res) => res.write(payload));
}

function pushAll() {
  broadcast("overview",    getOverviewStats());
  broadcast("active",      getActiveSession());
  broadcast("compactions", getCompactionHistory());
  broadcast("sessions",    getSessionList());
}

app.get("/events", (req: Request, res: Response) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  clients.add(res);
  req.on("close", () => clients.delete(res));

  // send all data on connect
  res.write(`data: ${JSON.stringify({ type: "overview",    data: getOverviewStats() })}\n\n`);
  res.write(`data: ${JSON.stringify({ type: "active",      data: getActiveSession() })}\n\n`);
  res.write(`data: ${JSON.stringify({ type: "compactions", data: getCompactionHistory() })}\n\n`);
  res.write(`data: ${JSON.stringify({ type: "sessions",    data: getSessionList() })}\n\n`);
});

app.get("/api/overview",    (_req, res) => res.json(getOverviewStats()));
app.get("/api/active",      (_req, res) => res.json(getActiveSession()));
app.get("/api/compactions", (_req, res) => res.json(getCompactionHistory()));
app.get("/api/sessions",    (_req, res) => res.json(getSessionList()));

console.log("Scanning existing logs...");
const found = scanAll();
console.log(`Processed ${found} new messages on startup.`);

const watcher = chokidar.watch(`${CLAUDE_DIR}/projects/**/*.jsonl`, {
  persistent: true, ignoreInitial: true,
  awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 },
});

watcher.on("add",    (fp) => { parseNewLines(fp); pushAll(); });
watcher.on("change", (fp) => { const n = parseNewLines(fp); if (n > 0) pushAll(); });

app.listen(PORT, () => console.log(`Claude Token Tracker → http://localhost:${PORT}`));
