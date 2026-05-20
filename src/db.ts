import fs from "fs";
import path from "path";

const DATA_DIR = process.env.DATA_DIR ?? "/data";
fs.mkdirSync(DATA_DIR, { recursive: true });

const MESSAGES_FILE   = path.join(DATA_DIR, "messages.json");
const COMPACTIONS_FILE = path.join(DATA_DIR, "compactions.json");
const SESSIONS_FILE   = path.join(DATA_DIR, "sessions.json");
const PROCESSED_FILE  = path.join(DATA_DIR, "processed.json");

export const CONTEXT_LIMIT = 200_000; // all current Claude models

// ── Types ──────────────────────────────────────────────────────────────────

export interface MessageRow {
  id: string;
  session_id: string;
  project: string;
  model: string;
  timestamp: string;
  input_tokens: number;
  output_tokens: number;
  cache_write_tokens: number;
  cache_read_tokens: number;
  context_size: number;   // input + cache_read + cache_write = full context used
  cost_usd: number;
  web_searches: number;
  web_fetches: number;
}

export interface CompactionRow {
  id: string;
  session_id: string;
  project: string;
  timestamp: string;
  pre_tokens: number;
  post_tokens: number;
  trigger: string;
  duration_ms: number;
  fill_pct: number;       // pre_tokens / CONTEXT_LIMIT * 100
}

export interface SessionRow {
  id: string;
  project: string;
  first_seen: string;
  last_seen: string;
  ai_title: string;
  agent_name: string;
  git_branch: string;
  entrypoint: string;
  compaction_count: number;
  max_context_size: number;
  last_context_size: number;
  total_messages: number;
  total_cost: number;
}

// ── In-memory store ────────────────────────────────────────────────────────

let messages:    MessageRow[]   = [];
let compactions: CompactionRow[] = [];
let sessions:    Map<string, SessionRow> = new Map();
let processedSizes: Record<string, number> = {};
let messageIds  = new Set<string>();
let compactIds  = new Set<string>();

function load<T>(file: string, fallback: T): T {
  try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { /* ignore */ }
  return fallback;
}

function init() {
  messages    = load<MessageRow[]>(MESSAGES_FILE, []);
  compactions = load<CompactionRow[]>(COMPACTIONS_FILE, []);
  const sessArr = load<SessionRow[]>(SESSIONS_FILE, []);
  sessions = new Map(sessArr.map((s) => [s.id, s]));
  processedSizes = load<Record<string, number>>(PROCESSED_FILE, {});
  messageIds  = new Set(messages.map((m) => m.id));
  compactIds  = new Set(compactions.map((c) => c.id));
}

init();

function persist() {
  fs.writeFileSync(MESSAGES_FILE,    JSON.stringify(messages),    "utf8");
  fs.writeFileSync(COMPACTIONS_FILE, JSON.stringify(compactions), "utf8");
  fs.writeFileSync(SESSIONS_FILE,    JSON.stringify([...sessions.values()]), "utf8");
}

// ── Writers ────────────────────────────────────────────────────────────────

export function saveMessage(row: MessageRow) {
  if (messageIds.has(row.id)) return;
  messageIds.add(row.id);
  messages.push(row);

  // Update session
  let s = sessions.get(row.session_id);
  if (!s) {
    s = {
      id: row.session_id, project: row.project,
      first_seen: row.timestamp, last_seen: row.timestamp,
      ai_title: "", agent_name: "", git_branch: "", entrypoint: "",
      compaction_count: 0, max_context_size: 0, last_context_size: 0,
      total_messages: 0, total_cost: 0,
    };
  }
  s.last_seen        = row.timestamp > s.last_seen ? row.timestamp : s.last_seen;
  s.last_context_size = row.context_size;
  s.max_context_size  = Math.max(s.max_context_size, row.context_size);
  s.total_messages   += 1;
  s.total_cost       += row.cost_usd;
  sessions.set(row.session_id, s);

  persist();
}

export function saveCompaction(row: CompactionRow) {
  if (compactIds.has(row.id)) return;
  compactIds.add(row.id);
  compactions.push(row);

  const s = sessions.get(row.session_id);
  if (s) { s.compaction_count += 1; sessions.set(row.session_id, s); }
  persist();
}

export function updateSessionMeta(
  sessionId: string,
  project: string,
  patch: Partial<Pick<SessionRow, "ai_title" | "agent_name" | "git_branch" | "entrypoint">>
) {
  let s = sessions.get(sessionId);
  if (!s) {
    s = {
      id: sessionId, project,
      first_seen: new Date().toISOString(), last_seen: new Date().toISOString(),
      ai_title: "", agent_name: "", git_branch: "", entrypoint: "",
      compaction_count: 0, max_context_size: 0, last_context_size: 0,
      total_messages: 0, total_cost: 0,
    };
  }
  if (patch.ai_title   !== undefined) s.ai_title   = patch.ai_title;
  if (patch.agent_name !== undefined) s.agent_name = patch.agent_name;
  if (patch.git_branch !== undefined) s.git_branch = patch.git_branch;
  if (patch.entrypoint !== undefined) s.entrypoint = patch.entrypoint;
  sessions.set(sessionId, s);
  fs.writeFileSync(SESSIONS_FILE, JSON.stringify([...sessions.values()]), "utf8");
}

export function getProcessedSize(filePath: string): number {
  return processedSizes[filePath] ?? 0;
}

export function setProcessedSize(filePath: string, size: number) {
  processedSizes[filePath] = size;
  fs.writeFileSync(PROCESSED_FILE, JSON.stringify(processedSizes), "utf8");
}

// ── Queries ────────────────────────────────────────────────────────────────

export function getOverviewStats() {
  const total_cost      = messages.reduce((s, m) => s + m.cost_usd, 0);
  const total_input     = messages.reduce((s, m) => s + m.input_tokens, 0);
  const total_output    = messages.reduce((s, m) => s + m.output_tokens, 0);
  const total_cache_r   = messages.reduce((s, m) => s + m.cache_read_tokens, 0);
  const total_cache_w   = messages.reduce((s, m) => s + m.cache_write_tokens, 0);
  const total_searches  = messages.reduce((s, m) => s + m.web_searches, 0);
  const total_fetches   = messages.reduce((s, m) => s + m.web_fetches, 0);

  const todayPrefix = new Date().toISOString().slice(0, 10);
  const today = messages.filter((m) => m.timestamp.startsWith(todayPrefix));
  const today_cost   = today.reduce((s, m) => s + m.cost_usd, 0);
  const today_tokens = today.reduce((s, m) => s + m.input_tokens + m.output_tokens, 0);

  const projMap: Record<string, { tokens: number; cost: number; compactions: number }> = {};
  for (const m of messages) {
    if (!projMap[m.project]) projMap[m.project] = { tokens: 0, cost: 0, compactions: 0 };
    projMap[m.project].tokens += m.input_tokens + m.output_tokens;
    projMap[m.project].cost   += m.cost_usd;
  }
  for (const c of compactions) {
    if (!projMap[c.project]) projMap[c.project] = { tokens: 0, cost: 0, compactions: 0 };
    projMap[c.project].compactions += 1;
  }
  const by_project = Object.entries(projMap)
    .map(([project, v]) => ({ project, ...v }))
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 10);

  const modelMap: Record<string, { tokens: number; cost: number }> = {};
  for (const m of messages) {
    if (!modelMap[m.model]) modelMap[m.model] = { tokens: 0, cost: 0 };
    modelMap[m.model].tokens += m.input_tokens + m.output_tokens;
    modelMap[m.model].cost   += m.cost_usd;
  }
  const by_model = Object.entries(modelMap)
    .map(([model, v]) => ({ model, ...v }))
    .sort((a, b) => b.tokens - a.tokens);

  const days7: Record<string, { input: number; output: number; cache_r: number; cost: number; compactions: number }> = {};
  const cutoff = Date.now() - 7 * 864e5;
  for (const m of messages) {
    if (new Date(m.timestamp).getTime() < cutoff) continue;
    const d = m.timestamp.slice(0, 10);
    if (!days7[d]) days7[d] = { input: 0, output: 0, cache_r: 0, cost: 0, compactions: 0 };
    days7[d].input   += m.input_tokens;
    days7[d].output  += m.output_tokens;
    days7[d].cache_r += m.cache_read_tokens;
    days7[d].cost    += m.cost_usd;
  }
  for (const c of compactions) {
    if (new Date(c.timestamp).getTime() < cutoff) continue;
    const d = c.timestamp.slice(0, 10);
    if (!days7[d]) days7[d] = { input: 0, output: 0, cache_r: 0, cost: 0, compactions: 0 };
    days7[d].compactions += 1;
  }
  const last7 = Object.entries(days7)
    .map(([day, v]) => ({ day, ...v }))
    .sort((a, b) => a.day.localeCompare(b.day));

  return {
    total_cost, total_input, total_output, total_cache_r, total_cache_w,
    total_searches, total_fetches,
    total_messages: messages.length,
    total_sessions: sessions.size,
    today_cost, today_tokens,
    by_project, by_model, last7,
    total_compactions: compactions.length,
    auto_compactions: compactions.filter((c) => c.trigger === "auto").length,
    avg_fill_pct: compactions.length
      ? compactions.reduce((s, c) => s + c.fill_pct, 0) / compactions.length
      : 0,
  };
}

export function getCompactionHistory() {
  return [...compactions].sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, 50);
}

export function getSessionList() {
  return [...sessions.values()]
    .sort((a, b) => b.last_seen.localeCompare(a.last_seen))
    .slice(0, 30);
}

export function getActiveSession() {
  // Most recently active session
  const sess = [...sessions.values()].sort((a, b) => b.last_seen.localeCompare(a.last_seen))[0];
  if (!sess) return null;

  const sessionMessages = messages
    .filter((m) => m.session_id === sess.id)
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  const sessionCompactions = compactions
    .filter((c) => c.session_id === sess.id)
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  // Context growth — one point per message
  const contextGrowth = sessionMessages.map((m) => ({
    t: m.timestamp,
    ctx: m.context_size,
    pct: Math.round((m.context_size / CONTEXT_LIMIT) * 100),
  }));

  const current_context = sess.last_context_size;
  const fill_pct = Math.round((current_context / CONTEXT_LIMIT) * 100);

  const session_messages = {
    input:   sessionMessages.reduce((s, m) => s + m.input_tokens, 0),
    output:  sessionMessages.reduce((s, m) => s + m.output_tokens, 0),
    cache_r: sessionMessages.reduce((s, m) => s + m.cache_read_tokens, 0),
    cache_w: sessionMessages.reduce((s, m) => s + m.cache_write_tokens, 0),
    cost:    sessionMessages.reduce((s, m) => s + m.cost_usd, 0),
  };

  return {
    session: sess,
    current_context,
    fill_pct,
    context_limit: CONTEXT_LIMIT,
    context_growth: contextGrowth.slice(-60),
    compactions: sessionCompactions,
    session_messages,
  };
}
