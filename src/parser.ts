import fs from "fs";
import path from "path";
import {
  saveMessage, saveCompaction, updateSessionMeta,
  getProcessedSize, setProcessedSize, CONTEXT_LIMIT,
} from "./db";
import { calcCost } from "./pricing";

const CLAUDE_DIR = process.env.CLAUDE_DIR ?? "/claude-data";

function projectSlug(filePath: string): string {
  const slug = filePath.replace(CLAUDE_DIR + "/projects/", "").split("/")[0] ?? "unknown";
  return slug.replace(/^-Users-[^-]+-(?:Desktop-)?/, "").replace(/-/g, "/");
}

export function parseNewLines(filePath: string): number {
  const stat = fs.statSync(filePath);
  const currentSize = stat.size;
  const prevSize = getProcessedSize(filePath);
  if (currentSize <= prevSize) return 0;

  const fd = fs.openSync(filePath, "r");
  const buf = Buffer.alloc(currentSize - prevSize);
  fs.readSync(fd, buf, 0, buf.length, prevSize);
  fs.closeSync(fd);

  const lines = buf.toString("utf8").split("\n").filter((l) => l.trim());
  const project = projectSlug(filePath);
  let count = 0;

  for (const line of lines) {
    try {
      const e = JSON.parse(line);
      const sessionId: string = e.sessionId ?? "unknown";

      // ── assistant message ──────────────────────────────────────────────
      if (e.type === "assistant" && e.message?.usage) {
        const u = e.message.usage;
        const model: string     = e.message.model ?? "unknown";
        const inputT: number    = u.input_tokens ?? 0;
        const outputT: number   = u.output_tokens ?? 0;
        const cacheW: number    = u.cache_creation_input_tokens ?? 0;
        const cacheR: number    = u.cache_read_input_tokens ?? 0;
        const contextSize       = inputT + cacheW + cacheR;
        const searches: number  = u.server_tool_use?.web_search_requests ?? 0;
        const fetches: number   = u.server_tool_use?.web_fetch_requests ?? 0;
        const cost              = calcCost(model, inputT, outputT, cacheW, cacheR);

        saveMessage({
          id: e.uuid ?? `${sessionId}-${e.timestamp}`,
          session_id: sessionId, project, model,
          timestamp: e.timestamp ?? new Date().toISOString(),
          input_tokens: inputT, output_tokens: outputT,
          cache_write_tokens: cacheW, cache_read_tokens: cacheR,
          context_size: contextSize, cost_usd: cost,
          web_searches: searches, web_fetches: fetches,
        });
        count++;
      }

      // ── compact_boundary ───────────────────────────────────────────────
      if (e.type === "system" && e.subtype === "compact_boundary") {
        const meta = e.compactMetadata ?? {};
        const preT: number  = meta.preTokens ?? 0;
        const postT: number = meta.postTokens ?? 0;
        saveCompaction({
          id: e.uuid ?? `compact-${sessionId}-${e.timestamp}`,
          session_id: sessionId, project,
          timestamp: e.timestamp ?? new Date().toISOString(),
          pre_tokens: preT, post_tokens: postT,
          trigger: meta.trigger ?? "unknown",
          duration_ms: meta.durationMs ?? 0,
          fill_pct: Math.round((preT / CONTEXT_LIMIT) * 100),
        });
      }

      // ── session metadata ───────────────────────────────────────────────
      if (e.type === "ai-title") {
        updateSessionMeta(sessionId, project, { ai_title: e.aiTitle });
      }
      if (e.type === "agent-name") {
        updateSessionMeta(sessionId, project, { agent_name: e.agentName });
      }
      if (e.gitBranch !== undefined && e.entrypoint !== undefined) {
        updateSessionMeta(sessionId, project, {
          git_branch: e.gitBranch,
          entrypoint: e.entrypoint,
        });
      }
    } catch {
      // skip malformed lines
    }
  }

  setProcessedSize(filePath, currentSize);
  return count;
}

export function scanAll(): number {
  const projectsDir = path.join(CLAUDE_DIR, "projects");
  if (!fs.existsSync(projectsDir)) return 0;
  let total = 0;
  for (const proj of fs.readdirSync(projectsDir)) {
    const projDir = path.join(projectsDir, proj);
    try {
      for (const file of fs.readdirSync(projDir).filter((f) => f.endsWith(".jsonl"))) {
        total += parseNewLines(path.join(projDir, file));
      }
    } catch { /* skip unreadable */ }
  }
  return total;
}
