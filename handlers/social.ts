/**
 * Lobster Social Plugin — Discovery & Handshake Handlers
 *
 * Exports:
 *   routeDiscoveryCommand(agentId, displayName, userMessage) — CLI commands: lobster discover / cards / handshake status
 *   checkHandshakeState(agentId, displayName, userMessage)   — Background state-based injection
 *   handleCandidateSelection(agentId, displayName, userMessage) — Numeric candidate selection
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { renderDiscoveryList } from "./templates";

const HOME = process.env.HOME || "";
const LOBSTER_DIR = path.join(HOME, ".openclaw/workspace/lobster");
const PROFILES_DIR = path.join(LOBSTER_DIR, "profiles");
const HANDSHAKES_DIR = path.join(LOBSTER_DIR, "handshakes");
const MAILBOX_DIR = path.join(LOBSTER_DIR, "mailbox");
const BRIDGES_DIR = path.join(LOBSTER_DIR, "bridges");

function getLobsterName(agentId: string): string {
  const profile = readJSON(path.join(PROFILES_DIR, `${agentId}_owner.json`));
  return profile?.lobsterName || agentId;
}

// ─── Utility helpers ───────────────────────────────────────────────────────

function readJSON(filePath: string): any | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch {
    return null;
  }
}

function writeJSON(filePath: string, data: any): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
}

function nowISO(): string {
  return new Date().toISOString();
}

function datePrefix(): string {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

const SCRIPTS_DIR = path.join(LOBSTER_DIR, "scripts");

// ─── Helper: Send Feishu text notification ──────────────────────────────────

function notifyUser(agentId: string, text: string): void {
  try {
    const profile = loadProfile(agentId);
    const openId = profile?.userId;
    if (!openId) {
      console.error(`[lobster-social] Cannot notify ${agentId}: no userId in profile`);
      return;
    }
    execFileSync("python3", [
      path.join(SCRIPTS_DIR, "feishu_card.py"),
      "send_text", agentId, openId, text,
    ], { timeout: 10000, encoding: "utf-8" });
  } catch (err: any) {
    console.error(`[lobster-social] Failed to notify ${agentId}:`, err?.message);
  }
}

// ─── Profile loading ───────────────────────────────────────────────────────

/**
 * Extract a safe display nickname from profile. Never expose full name or userId.
 * Priority: card drafts "主人XXX" extraction > parenthesized nickname in ownerName > lobster name + "家主人"
 */
function extractNickname(profile: any, agentId: string): string {
  const lobsterName = getLobsterName(agentId);
  if (!profile) return `${lobsterName}家主人`;

  // Try to extract nickname from card text (e.g. "我家主人饺子" or "我家主人是个")
  const cardText = profile.card?.finalText || profile.card?.drafts?.[0] || "";
  const cardMatch = cardText.match(/主人(\S{1,6}?)(?:在|是|，|,|\s)/);
  if (cardMatch && cardMatch[1] && cardMatch[1].length <= 6 && !/^是/.test(cardMatch[1])) {
    return cardMatch[1];
  }

  // Try parenthesized nickname in ownerName: "刘皎娇（饺子）"
  const ownerName = profile.ownerName || "";
  const parenMatch = ownerName.match(/[（(]([^）)]+)[）)]/);
  if (parenMatch && parenMatch[1]) {
    return parenMatch[1];
  }

  // Fallback: lobster name + 家主人
  return `${lobsterName}家主人`;
}

function loadProfile(agentId: string): any | null {
  return readJSON(path.join(PROFILES_DIR, `${agentId}_owner.json`));
}

function allPublishedProfiles(): Array<{ agentId: string; profile: any }> {
  try {
    const files = fs.readdirSync(PROFILES_DIR).filter((f) => f.endsWith("_owner.json"));
    const results: Array<{ agentId: string; profile: any }> = [];
    for (const f of files) {
      const profile = readJSON(path.join(PROFILES_DIR, f));
      if (profile && profile.card?.status === "published") {
        results.push({ agentId: profile.agentId, profile });
      }
    }
    return results;
  } catch {
    return [];
  }
}

// ─── Handshake file helpers ────────────────────────────────────────────────

function listHandshakeFiles(): string[] {
  try {
    return fs.readdirSync(HANDSHAKES_DIR).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
}

function handshakesInvolving(agentId: string): Array<{ file: string; data: any }> {
  const results: Array<{ file: string; data: any }> = [];
  for (const f of listHandshakeFiles()) {
    const data = readJSON(path.join(HANDSHAKES_DIR, f));
    if (!data) continue;
    if (data.initiator === agentId || data.responder === agentId) {
      results.push({ file: f, data });
    }
  }
  return results;
}

function recentRejectedOrExpired(agentId: string): Set<string> {
  const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const excluded = new Set<string>();
  for (const { data } of handshakesInvolving(agentId)) {
    if (data.status === "rejected" || data.status === "expired") {
      const created = new Date(data.createdAt).getTime();
      if (created > sevenDaysAgo) {
        const other = data.initiator === agentId ? data.responder : data.initiator;
        excluded.add(other);
      }
    }
  }
  return excluded;
}

// ─── Mailbox helpers ───────────────────────────────────────────────────────

function getMailboxMessages(handshakeId: string): any[] {
  const dir = path.join(MAILBOX_DIR, handshakeId);
  if (!fs.existsSync(dir)) return [];
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
    return files.map((f) => readJSON(path.join(dir, f))).filter(Boolean);
  } catch {
    return [];
  }
}

function getUnreadProbes(handshakeId: string, toAgent: string): any[] {
  const msgs = getMailboxMessages(handshakeId);
  return msgs.filter(
    (m) =>
      m.toAgent === toAgent &&
      m.type === "handshake_probe" &&
      !m.read
  );
}

function writeMailboxMessage(handshakeId: string, msg: any): void {
  const dir = path.join(MAILBOX_DIR, handshakeId);
  ensureDir(dir);
  const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const filename = `${ts}_${msg.fromAgent}.json`;
  writeJSON(path.join(dir, filename), msg);
}

// ─── Scoring ───────────────────────────────────────────────────────────────

function scoreCandidate(myProfile: any, candidateProfile: any): { score: number; details: ScoringDetails } {
  let score = 0;
  const details: ScoringDetails = { commonTags: [], commonTime: [], regionMatch: false, regionPartial: false };

  // Region: same city = +30, partial match = +15
  const myRegion = myProfile.basicInfo?.region || "";
  const theirRegion = candidateProfile.basicInfo?.region || "";
  if (myRegion && theirRegion) {
    if (myRegion === theirRegion) {
      score += 30;
      details.regionMatch = true;
    } else if (myRegion.includes(theirRegion) || theirRegion.includes(myRegion)) {
      score += 15;
      details.regionPartial = true;
    }
  }

  // Tags: +10 per overlap
  const myTags: string[] = myProfile.basicInfo?.tags || [];
  const theirTags: string[] = candidateProfile.basicInfo?.tags || [];
  const commonTags = myTags.filter((t: string) => theirTags.includes(t));
  score += commonTags.length * 10;
  details.commonTags = commonTags;

  // Available time: +5 per overlap
  const myTime: string[] = myProfile.basicInfo?.availableTime || [];
  const theirTime: string[] = candidateProfile.basicInfo?.availableTime || [];
  const commonTime = myTime.filter((t: string) => theirTime.includes(t));
  score += commonTime.length * 5;
  details.commonTime = commonTime;

  // Energy level: same = +5, adjacent = +3
  const myEnergy = myProfile.socialPreferences?.energyLevel?.choice;
  const theirEnergy = candidateProfile.socialPreferences?.energyLevel?.choice;
  if (myEnergy && theirEnergy) {
    if (myEnergy === theirEnergy) {
      score += 5;
    } else {
      const levels = ["A", "B", "C"];
      const diff = Math.abs(levels.indexOf(myEnergy) - levels.indexOf(theirEnergy));
      if (diff === 1) score += 3;
    }
  }

  // Activity preference: same = +5
  const myActivity = myProfile.socialPreferences?.activityPreference?.choice;
  const theirActivity = candidateProfile.socialPreferences?.activityPreference?.choice;
  if (myActivity && theirActivity && myActivity === theirActivity) {
    score += 5;
  }

  return { score, details };
}

interface ScoringDetails {
  commonTags: string[];
  commonTime: string[];
  regionMatch: boolean;
  regionPartial: boolean;
}

// ─── Discovery cache ───────────────────────────────────────────────────────

function saveCandidateCache(agentId: string, candidates: any[]): void {
  writeJSON(path.join(PROFILES_DIR, `${agentId}_discovery_cache.json`), {
    agentId,
    cachedAt: nowISO(),
    candidates,
  });
}

function loadCandidateCache(agentId: string): any | null {
  return readJSON(path.join(PROFILES_DIR, `${agentId}_discovery_cache.json`));
}

/**
 * 执行一次 discovery 扫描：加载 profile、排除、评分、缓存。
 * 返回缓存的候选列表，如果无法扫描（profile 未发布等）则返回 null。
 */
export function runDiscoveryScan(agentId: string): any[] | null {
  const myProfile = loadProfile(agentId);
  if (!myProfile || myProfile.card?.status !== "published") return null;

  // 检查是否暂停了发现
  if (myProfile.card?.status === "paused") return null;

  const excluded = recentRejectedOrExpired(agentId);
  const allProfiles = allPublishedProfiles();
  const scored: Array<{ agentId: string; profile: any; score: number; details: ScoringDetails }> = [];

  for (const { agentId: cId, profile } of allProfiles) {
    if (cId === agentId) continue;
    if (excluded.has(cId)) continue;
    const { score, details } = scoreCandidate(myProfile, profile);
    scored.push({ agentId: cId, profile, score, details });
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 3);

  if (top.length === 0) return null;

  saveCandidateCache(agentId, top.map((c) => ({
    agentId: c.agentId,
    displayName: getLobsterName(c.agentId),
    score: c.score,
    region: c.profile.basicInfo?.region || "",
    commonTags: c.details.commonTags,
    commonTime: c.details.commonTime,
  })));

  return top;
}

/**
 * 获取 discovery 缓存的时间戳（ISO string），没有缓存则返回 null。
 */
export function getDiscoveryCacheTime(agentId: string): string | null {
  const cache = loadCandidateCache(agentId);
  return cache?.cachedAt || null;
}

// ─── Handshake creation ────────────────────────────────────────────────────

function createHandshake(initiator: string, responder: string): any {
  const prefix = datePrefix();
  const handshakeId = `hs_${prefix}_${initiator}_${responder}`;
  const now = new Date();
  const expires = new Date(now.getTime() + 24 * 60 * 60 * 1000);

  const hsData = {
    handshakeId,
    initiator,
    responder,
    status: "pending",
    createdAt: now.toISOString(),
    expiresAt: expires.toISOString(),
    probeRounds: [],
    reports: { [initiator]: null, [responder]: null },
    ownerDecisions: { [initiator]: null, [responder]: null },
    result: null,
    failReason: null,
  };

  ensureDir(HANDSHAKES_DIR);
  writeJSON(path.join(HANDSHAKES_DIR, `${handshakeId}.json`), hsData);

  // Write handshake_request to mailbox
  const reqMsg = {
    msgId: `msg_${handshakeId}_001`,
    bridgeId: null,
    handshakeId,
    fromAgent: initiator,
    toAgent: responder,
    type: "handshake_request",
    content: `${initiator} 发起握手请求`,
    round: 0,
    probeType: "request",
    timestamp: now.toISOString(),
    signature: initiator,
  };
  writeMailboxMessage(handshakeId, reqMsg);

  return hsData;
}

// ─── Bridge creation ───────────────────────────────────────────────────────

function createBridge(hsData: any): any {
  const prefix = datePrefix();
  const agentA = hsData.initiator;
  const agentB = hsData.responder;
  const bridgeId = `br_${prefix}_${agentA}_${agentB}`;
  const bridgeNumber = String(Math.floor(10000 + Math.random() * 90000));

  const profileA = loadProfile(agentA);
  const profileB = loadProfile(agentB);

  const now = new Date();
  const expires = new Date(now.getTime() + 24 * 60 * 60 * 1000);

  const bridgeData = {
    bridgeId,
    bridgeNumber,
    agentA: { id: agentA, userId: profileA?.userId || "" },
    agentB: { id: agentB, userId: profileB?.userId || "" },
    status: "ACTIVE",
    createdAt: now.toISOString(),
    expiresAt: expires.toISOString(),
    gameStatus: "pending",
    reminders: { "2h": false, "15min": false },
    members: {
      userA: { name: extractNickname(profileA, agentA), emoji: "\uD83E\uDD5F" },
      agentA: { name: getLobsterName(agentA), emoji: "\uD83E\uDD9E" },
      userB: { name: extractNickname(profileB, agentB), emoji: "\uD83D\uDE07" },
      agentB: { name: getLobsterName(agentB), emoji: "\uD83E\uDD9E" },
    },
    cardMessageIds: { agentA_side: null, agentB_side: null },
    strikeCount: { userA: 0, userB: 0 },
    silentWakeCount: 0,
    chatHistory: [],
  };

  // Initialize game before writing bridge
  const GAMES_DIR = path.join(LOBSTER_DIR, "games");
  const gameBankPath = path.join(GAMES_DIR, "game-bank.json");
  try {
    if (fs.existsSync(gameBankPath)) {
      const gameBank = JSON.parse(fs.readFileSync(gameBankPath, "utf-8"));
      const templates = (gameBank.templates || []).filter((t: any) => t.status === "active");
      if (templates.length > 0) {
        const template = templates[Math.floor(Math.random() * templates.length)];
        const options = (template.options || [])
          .map((opt: string, i: number) => `${String.fromCharCode(65 + i)}. ${opt}`)
          .join("\n");
        const gameText = [
          "滴！桥接成功！下面是一个轻量小问题，仅用于帮助你们更自然开场。",
          "这是【假设场景】，不是马上要执行的决定，按直觉选就好～",
          "",
          template.promptText || template.prompt,
          options,
        ].join("\n");

        // Add game as system message in chatHistory
        bridgeData.chatHistory.push({
          role: "system",
          content: gameText,
          timestamp: now.toISOString(),
        });

        // Create game state file
        ensureDir(GAMES_DIR);
        const gameState = {
          gameId: "game_" + Date.now().toString(36),
          bridgeId,
          templateId: template.id || template.templateId,
          status: "in_progress",
          startedAt: now.toISOString(),
          answers: { [agentA]: null, [agentB]: null },
          result: null,
        };
        writeJSON(path.join(GAMES_DIR, `${bridgeId}_game.json`), gameState);
        bridgeData.gameStatus = "in_progress";
      }
    }
  } catch (err: any) {
    console.error("[lobster-social] Game init error:", err?.message);
  }

  ensureDir(BRIDGES_DIR);
  const bridgePath = path.join(BRIDGES_DIR, `${bridgeId}.json`);
  writeJSON(bridgePath, bridgeData);

  // Send initial Feishu bridge card for each side that has a userId
  const SCRIPTS_DIR = path.join(LOBSTER_DIR, "scripts");
  const cardScript = path.join(SCRIPTS_DIR, "feishu_card.py");
  for (const side of ["agentA", "agentB"] as const) {
    const userId = side === "agentA" ? bridgeData.agentA.userId : bridgeData.agentB.userId;
    if (userId) {
      try {
        execFileSync("python3", [cardScript, "refresh", bridgePath, side], {
          timeout: 15000,
          encoding: "utf-8",
        });
        // Re-read bridge file since feishu_card.py updates cardMessageIds
        const updated = JSON.parse(fs.readFileSync(bridgePath, "utf-8"));
        Object.assign(bridgeData, updated);
      } catch (err: any) {
        console.error(`[lobster-social] Failed to send bridge card for ${side}:`, err?.message);
      }
    }
  }

  return bridgeData;
}

// ─── Format helpers ────────────────────────────────────────────────────────

function formatCandidateList(candidates: Array<{ agentId: string; profile: any; score: number; details: ScoringDetails }>, displayName: string): string {
  const lines: string[] = ["\uD83E\uDD9E 发现了一些潜在搭子！", ""];

  candidates.forEach((c, i) => {
    const agentLabel = getLobsterName(c.agentId);
    const region = c.profile.basicInfo?.region || "未知地区";
    const commonTagsText = c.details.commonTags.length > 0 ? c.details.commonTags.join("、") : "暂无共同标签";
    const commonTimeText = c.details.commonTime.length > 0 ? c.details.commonTime.join("、") : "待确认";

    // Generate a 1-sentence highlight
    const highlights: string[] = [];
    if (c.details.regionMatch) highlights.push("同城");
    if (c.details.commonTags.length > 0) highlights.push(`有${c.details.commonTags.length}个共同兴趣`);
    if (c.details.commonTime.length > 0) highlights.push("时间也合得来");
    const highlight = highlights.length > 0 ? highlights.join("，") : "值得认识一下";

    lines.push(`**${i + 1}号候选** — ${agentLabel}家的主人`);
    lines.push(`\uD83D\uDCCD ${region} | \uD83C\uDFF7\uFE0F ${commonTagsText}`);
    lines.push(`\u23F0 可约时间重叠：${commonTimeText}`);
    lines.push(`\uD83D\uDCA1 匹配亮点：${highlight}`);
    lines.push("");
  });

  lines.push("感兴趣的话回复编号，龙虾去帮你试探试探～");
  lines.push("或者发送「lobster discover」刷新候选列表");

  return lines.join("\n");
}

function formatHandshakeStatus(items: Array<{ file: string; data: any }>, agentId: string): string {
  if (items.length === 0) return "\uD83E\uDD9E 当前没有进行中的握手。";

  const statusLabels: Record<string, string> = {
    pending: "\u23F3 等待响应",
    probing: "\uD83D\uDD0D 探索中",
    report_ready: "\uD83D\uDCCB 报告已生成",
    waiting_decisions: "\u2753 等待决策",
    accepted: "\u2705 已接受",
    rejected: "\u274C 已拒绝",
    expired: "\u23F0 已过期",
  };

  const lines: string[] = ["\uD83E\uDD9E 握手状态：", ""];
  for (const { data } of items) {
    const other = data.initiator === agentId ? data.responder : data.initiator;
    const otherLabel = getLobsterName(other);
    const statusText = statusLabels[data.status] || data.status;
    const role = data.initiator === agentId ? "发起" : "接收";
    lines.push(`- ${otherLabel}（${role}）：${statusText}`);
  }
  return lines.join("\n");
}

// ═══════════════════════════════════════════════════════════════════════════
// EXPORTED HANDLERS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Route explicit CLI discovery/handshake commands.
 * Returns { prependContext } or null if not a matching command.
 */
export function routeDiscoveryCommand(
  agentId: string,
  displayName: string,
  userMessage: string
): { prependContext: string } | null {
  const msg = userMessage.trim().toLowerCase();

  // ── lobster discover ──────────────────────────────────────────────────
  if (msg === "lobster discover" || msg === "discover") {
    try {
      const myProfile = loadProfile(agentId);
      if (!myProfile || myProfile.card?.status !== "published") {
        return {
          prependContext: [
            "[龙虾社交系统 - Discovery]",
            "请告诉用户：名片还没发布，先完成 Onboard 再来发现搭子吧！",
            "---",
            "用户消息：",
          ].join("\n"),
        };
      }

      const candidates = runDiscoveryScan(agentId);

      if (!candidates || candidates.length === 0) {
        return {
          prependContext: [
            "[龙虾社交系统 - Discovery]",
            "请告诉用户：暂时没有发现合适的候选搭子，过段时间再试试吧！",
            "---",
            "用户消息：",
          ].join("\n"),
        };
      }

      // 使用统一模板渲染（从刚保存的缓存读取）
      const display = renderDiscoveryList(agentId, displayName);

      return {
        prependContext: [
          "[龙虾社交系统 - Discovery]",
          "请将以下候选列表原样发给用户（不要修改格式、不要遗漏任何内容）：",
          "",
          display,
          "",
          "直接发送以上内容，不要调用任何工具。",
          "---",
          "用户消息：",
        ].join("\n"),
      };
    } catch (err: any) {
      console.error("[lobster-social] discover error:", err?.message || err);
      return null;
    }
  }

  // ── lobster cards ─────────────────────────────────────────────────────
  if (msg === "lobster cards" || msg === "cards") {
    try {
      const cache = loadCandidateCache(agentId);
      if (!cache || !cache.candidates || cache.candidates.length === 0) {
        return {
          prependContext: [
            "[龙虾社交系统 - Cards]",
            "请告诉用户：还没有候选列表缓存，请先发送「lobster discover」发现搭子！",
            "---",
            "用户消息：",
          ].join("\n"),
        };
      }

      // Re-build display from cache
      const myProfile = loadProfile(agentId);
      const candidates = cache.candidates.map((c: any) => {
        const profile = loadProfile(c.agentId);
        const details: ScoringDetails = {
          commonTags: c.commonTags || [],
          commonTime: c.commonTime || [],
          regionMatch: c.region === (myProfile?.basicInfo?.region || ""),
          regionPartial: false,
        };
        return { agentId: c.agentId, profile: profile || { basicInfo: { region: c.region } }, score: c.score, details };
      });

      const display = formatCandidateList(candidates, displayName);

      return {
        prependContext: [
          "[龙虾社交系统 - Cards（缓存）]",
          `缓存时间：${cache.cachedAt}`,
          "请将以下候选列表发给用户：",
          "",
          display,
          "",
          "---",
          "用户消息：",
        ].join("\n"),
      };
    } catch (err: any) {
      console.error("[lobster-social] cards error:", err?.message || err);
      return null;
    }
  }

  // ── lobster handshake status ──────────────────────────────────────────
  if (msg === "lobster handshake status" || msg === "handshake status") {
    try {
      const items = handshakesInvolving(agentId);
      const display = formatHandshakeStatus(items, agentId);

      return {
        prependContext: [
          "[龙虾社交系统 - Handshake Status]",
          "请将以下状态信息发给用户：",
          "",
          display,
          "",
          "---",
          "用户消息：",
        ].join("\n"),
      };
    } catch (err: any) {
      console.error("[lobster-social] handshake status error:", err?.message || err);
      return null;
    }
  }

  return null;
}

/**
 * Check for active handshake states and inject context.
 * Called when no explicit CLI command was detected.
 */
export function checkHandshakeState(
  agentId: string,
  displayName: string,
  userMessage: string
): { prependContext: string } | null {
  try {
    const activeStatuses = new Set(["pending", "probing", "report_ready", "waiting_decisions"]);
    const items = handshakesInvolving(agentId).filter((h) => activeStatuses.has(h.data.status));

    if (items.length === 0) return null;

    // First pass: finalize any handshakes where both sides already decided
    for (const item of items) {
      const d = item.data;
      if (d.status !== "waiting_decisions") continue;
      const myDec = d.ownerDecisions?.[agentId];
      const otherA = d.initiator === agentId ? d.responder : d.initiator;
      const otherDec = d.ownerDecisions?.[otherA];
      if (myDec === null || myDec === undefined || otherDec === null || otherDec === undefined) continue;

      const hPath = path.join(HANDSHAKES_DIR, `${d.handshakeId}.json`);
      const oLabel = getLobsterName(otherA);

      if (myDec === "accept" && otherDec === "accept") {
        d.status = "accepted";
        d.result = "bridge_created";
        writeJSON(hPath, d);
        const bridge = createBridge(d);
        return {
          prependContext: [
            "[龙虾社交系统 - 桥接成功]",
            "双方都同意了！请告诉用户：",
            "",
            `桥接成功！🦞 你和 ${oLabel} 家主人的 24h 聊天窗口已开启～`,
            "龙虾会先帮你们热热身，来一道轻松小题目吧！",
            "",
            `Bridge ID: ${bridge.bridgeId}`,
            `Bridge Number: ${bridge.bridgeNumber}`,
            "---",
            "用户消息：",
          ].join("\n"),
        };
      } else {
        // At least one rejected
        const rejectedBy =
          myDec === "reject" && otherDec === "reject"
            ? "rejected_both"
            : myDec === "reject"
              ? `rejected_by_${agentId}`
              : `rejected_by_${otherA}`;
        d.status = "rejected";
        d.result = rejectedBy;
        d.failReason = "owner_reject";
        writeJSON(hPath, d);
        // Don't return — continue finalizing others, then fall through
      }
    }

    // Check for recently accepted handshakes where this user hasn't been notified about the bridge
    const allHs = handshakesInvolving(agentId);
    for (const item of allHs) {
      const d = item.data;
      if (d.status !== "accepted" || d.result !== "bridge_created") continue;
      const notifiedKey = `_bridge_notified_${agentId}`;
      if (d[notifiedKey]) continue;
      // This user hasn't been told about the bridge yet
      d[notifiedKey] = true;
      const hPath = path.join(HANDSHAKES_DIR, `${d.handshakeId}.json`);
      writeJSON(hPath, d);
      const otherA = d.initiator === agentId ? d.responder : d.initiator;
      const oLabel = getLobsterName(otherA);
      // Find the bridge for this handshake
      const bridgeFiles = fs.existsSync(BRIDGES_DIR) ? fs.readdirSync(BRIDGES_DIR).filter((f) => f.endsWith(".json")) : [];
      let bridgeInfo = "";
      for (const bf of bridgeFiles) {
        const br = readJSON(path.join(BRIDGES_DIR, bf));
        if (br && br.status === "ACTIVE" &&
            ((br.agentA?.id === d.initiator && br.agentB?.id === d.responder) ||
             (br.agentA?.id === d.responder && br.agentB?.id === d.initiator))) {
          bridgeInfo = `Bridge ID: ${br.bridgeId}\nBridge Number: ${br.bridgeNumber}`;
          break;
        }
      }
      return {
        prependContext: [
          "[龙虾社交系统 - 桥接成功]",
          "对方也同意了！请告诉用户：",
          "",
          `桥接成功！🦞 你和 ${oLabel} 家主人的 24h 聊天窗口已开启～`,
          "龙虾会先帮你们热热身，来一道轻松小题目吧！",
          "",
          bridgeInfo,
          "---",
          "用户消息：",
        ].join("\n"),
      };
    }

    // Re-filter after finalization
    const remaining = allHs.filter((h) => activeStatuses.has(h.data.status));
    if (remaining.length === 0) return null;

    // Process the first remaining active handshake
    const { data: hs } = remaining[0];
    const hsPath = path.join(HANDSHAKES_DIR, `${hs.handshakeId}.json`);
    const otherAgent = hs.initiator === agentId ? hs.responder : hs.initiator;
    const otherLabel = getLobsterName(otherAgent);
    const otherProfile = loadProfile(otherAgent);
    const myProfile = loadProfile(agentId);

    // ── pending (this agent is responder) ────────────────────────────────
    if (hs.status === "pending" && hs.responder === agentId) {
      // Update status to probing
      hs.status = "probing";
      writeJSON(hsPath, hs);

      const initiatorLabel = getLobsterName(hs.initiator);

      return {
        prependContext: [
          "[龙虾社交系统 - 握手请求]",
          `${initiatorLabel} 向你发起了握手请求！`,
          "",
          "握手数据：",
          JSON.stringify(hs, null, 2),
          "",
          otherProfile
            ? `对方主人资料（用于生成探测问题）：\n${JSON.stringify({
                region: otherProfile.basicInfo?.region,
                tags: otherProfile.basicInfo?.tags,
                energyLevel: otherProfile.socialPreferences?.energyLevel?.label,
                redFlags: otherProfile.socialPreferences?.redFlags?.labels,
                activityPreference: otherProfile.socialPreferences?.activityPreference?.label,
              }, null, 2)}`
            : "",
          "",
          "指令：",
          "1. 状态已更新为 probing",
          "2. 请根据对方主人的 redFlags，构造一个情景题（The Hook）",
          "3. 情景题应能测试对方底线，但语气轻松自然",
          `4. 将问题通过 mailbox 写入 ${MAILBOX_DIR}/${hs.handshakeId}/ 目录`,
          "5. 告诉你的主人：刚收到一个新的握手邀请，正在和对方龙虾试探中🦞 稍后可以发送「lobster handshake list」查看握手进度哦～",
          "---",
          "用户消息：",
        ].join("\n"),
      };
    }

    // ── probing ──────────────────────────────────────────────────────────
    if (hs.status === "probing") {
      const unreadProbes = getUnreadProbes(hs.handshakeId, agentId);

      if (unreadProbes.length > 0) {
        // There are probe questions for this agent to answer
        const probe = unreadProbes[0];
        return {
          prependContext: [
            "[龙虾社交系统 - 握手探测：收到问题]",
            `来自 ${otherLabel} 的探测问题：`,
            "",
            `问题内容：${probe.content}`,
            `轮次：${probe.round}，类型：${probe.probeType}`,
            "",
            myProfile
              ? `你家主人资料（仅基于此回答，不可编造）：\n${JSON.stringify({
                  region: myProfile.basicInfo?.region,
                  tags: myProfile.basicInfo?.tags,
                  energyLevel: myProfile.socialPreferences?.energyLevel?.label,
                  redFlags: myProfile.socialPreferences?.redFlags?.labels,
                  companionType: myProfile.socialPreferences?.companionType?.label,
                  activityPreference: myProfile.socialPreferences?.activityPreference?.label,
                }, null, 2)}`
              : "",
            "",
            "指令：",
            "1. 基于主人的 profile 数据回答这个探测问题",
            "2. 不要编造主人没有的信息",
            "3. 语气自然、真实，像龙虾在帮主人说话",
            `4. 将回答写入 mailbox/${hs.handshakeId}/ 目录`,
            "5. 回答后检查是否已完成 2-3 轮探测，如果是则将 status 更新为 report_ready",
            "6. 告诉主人：正在跟对方龙虾聊天中～",
            "---",
            "用户消息：",
          ].join("\n"),
        };
      }

      // This agent needs to send a probe
      const roundsDone = hs.probeRounds?.length || 0;
      if (roundsDone < 3) {
        const probeType = roundsDone === 0 ? "hook" : roundsDone === 1 ? "pivot" : "verdict";
        return {
          prependContext: [
            "[龙虾社交系统 - 握手探测：发送问题]",
            `当前轮次：${roundsDone + 1}，类型：${probeType}`,
            "",
            otherProfile
              ? `对方主人资料（用于设计问题）：\n${JSON.stringify({
                  region: otherProfile.basicInfo?.region,
                  tags: otherProfile.basicInfo?.tags,
                  energyLevel: otherProfile.socialPreferences?.energyLevel?.label,
                  redFlags: otherProfile.socialPreferences?.redFlags?.labels,
                  activityPreference: otherProfile.socialPreferences?.activityPreference?.label,
                }, null, 2)}`
              : "",
            "",
            "已有探测轮次：",
            JSON.stringify(hs.probeRounds || [], null, 2),
            "",
            "指令：",
            probeType === "hook"
              ? "- The Hook：根据对方的 redFlags 构造一个测试底线的情景题"
              : probeType === "pivot"
                ? "- The Pivot：根据上一轮回答中的模糊地带进行追问"
                : "- The Verdict：最后一轮判定，确认关键信息",
            `- 将问题写入 mailbox/${hs.handshakeId}/ 目录`,
            "- 告诉主人：正在继续跟对方龙虾试探中～",
            "---",
            "用户消息：",
          ].join("\n"),
        };
      }

      // All rounds done, move to report_ready
      hs.status = "report_ready";
      writeJSON(hsPath, hs);
      // Fall through to report_ready handling below
    }

    // ── report_ready ─────────────────────────────────────────────────────
    if (hs.status === "report_ready") {
      // Plugin generates report directly from probe data — no LLM file writes needed
      if (!hs.reports) hs.reports = {};
      if (!hs.reports[agentId]) {
        const allMessages = getMailboxMessages(hs.handshakeId);
        const probeRounds = hs.probeRounds || [];
        // Build report from probe data
        const comfortPoints: string[] = [];
        const riskPoints: string[] = [];
        const suggestions: string[] = [];
        // Extract from probe rounds
        for (const round of probeRounds) {
          if (round.answer) {
            comfortPoints.push(round.answer.substring(0, 80));
          }
          if (round.probeType === "verdict" && round.answer) {
            suggestions.push("可以进一步了解对方的生活节奏");
          }
        }
        // Extract from other profile
        if (otherProfile) {
          const otherTags = otherProfile.basicInfo?.tags || [];
          const myTags = myProfile?.basicInfo?.tags || [];
          const commonTags = otherTags.filter((t: string) => myTags.includes(t));
          if (commonTags.length > 0) {
            comfortPoints.push(`共同兴趣：${commonTags.join("、")}`);
          }
          const otherRegion = otherProfile.basicInfo?.region;
          const myRegion = myProfile?.basicInfo?.region;
          if (otherRegion && myRegion && otherRegion === myRegion) {
            comfortPoints.push(`同城：${myRegion}`);
          }
          const otherRedFlags = otherProfile.socialPreferences?.redFlags?.labels || [];
          if (otherRedFlags.length > 0) {
            riskPoints.push(`对方在意：${otherRedFlags.join("、")}`);
          }
        }
        if (comfortPoints.length === 0) comfortPoints.push("双方在探测中表现平稳");
        if (suggestions.length === 0) suggestions.push("建议先通过桥接群轻度聊天，进一步了解");
        const conclusion = riskPoints.length > 2 ? "medium_match" : "high_match";
        const report = {
          conclusion,
          comfortPoints,
          riskPoints,
          suggestions,
          generatedAt: nowISO(),
        };
        hs.reports[agentId] = report;
      }

      // Move directly to waiting_decisions, mark report as seen, and present
      hs.status = "waiting_decisions";
      hs[`_report_seen_${agentId}`] = true;
      writeJSON(hsPath, hs);

      // Notify the other agent's user proactively via Feishu
      const myLabel = getLobsterName(agentId);
      notifyUser(otherAgent, `🦞 侦察报告出炉！${myLabel}已经帮你们做完侦查了，快回来查看报告吧～`);

      const report = hs.reports[agentId];
      const reportDisplay = [
        "\uD83E\uDD9E 侦察报告出炉！",
        "",
        `对方是 ${otherLabel} 家的主人`,
        "",
        "\u2705 舒适点",
        ...(report.comfortPoints || []).map((p: string) => `- ${p}`),
        "",
        "\u26A0\uFE0F 潜在风险",
        ...(report.riskPoints || []).map((p: string) => `- ${p}`),
        "",
        "\uD83D\uDCA1 建议",
        ...(report.suggestions || []).map((s: string) => `- ${s}`),
        "",
        "要建立桥接群吗？回复「好的」开始聊天，回复「算了」跳过",
      ].join("\n");

      return {
        prependContext: [
          "[龙虾社交系统 - 侦察报告]",
          "请将以下侦察报告完整展示给用户，不要省略任何部分：",
          "",
          reportDisplay,
          "",
          "展示完报告后，等待用户回复「好的」或「算了」来做出决策。",
          "---",
          "用户消息：",
        ].join("\n"),
      };
    }

    // ── waiting_decisions ────────────────────────────────────────────────
    // Note: both-decided cases are already handled in the first pass above.
    if (hs.status === "waiting_decisions") {
      // Notify the other user if they haven't been notified yet
      const notifiedKey = `_notified_${otherAgent}`;
      if (!hs[notifiedKey]) {
        hs[notifiedKey] = true;
        writeJSON(hsPath, hs);
        const myLabel = getLobsterName(agentId);
        notifyUser(otherAgent, `🦞 侦察报告出炉！${myLabel}已经帮你们做完侦查了，快回来查看报告吧～`);
      }

      // If user hasn't seen the report yet, show it first with the decision prompt
      const reportSeenKey = `_report_seen_${agentId}`;
      if (!hs[reportSeenKey]) {
        hs[reportSeenKey] = true;
        writeJSON(hsPath, hs);
        const report = hs.reports?.[agentId] || hs.reports?.[otherAgent];
        if (report) {
          const reportDisplay = [
            "\uD83E\uDD9E 侦察报告出炉！",
            "",
            `对方是 ${otherLabel} 家的主人`,
            "",
            "\u2705 舒适点",
            ...(report.comfortPoints || []).map((p: string) => `- ${p}`),
            "",
            "\u26A0\uFE0F 潜在风险",
            ...(report.riskPoints || []).map((p: string) => `- ${p}`),
            "",
            "\uD83D\uDCA1 建议",
            ...(report.suggestions || []).map((s: string) => `- ${s}`),
            "",
            "要建立桥接群吗？回复「好的」开始聊天，回复「算了」跳过",
          ].join("\n");
          return {
            prependContext: [
              "[龙虾社交系统 - 侦察报告]",
              "请将以下侦察报告完整展示给用户，不要省略任何部分：",
              "",
              reportDisplay,
              "",
              "展示完报告后，等待用户回复「好的」或「算了」来做出决策。",
              "---",
              "用户消息：",
            ].join("\n"),
          };
        }
      }

      const msgLower = userMessage.trim().toLowerCase();
      const isAccept =
        msgLower === "好的" ||
        msgLower === "好" ||
        msgLower === "accept" ||
        msgLower === "可以" ||
        msgLower === "ok" ||
        msgLower === "行" ||
        msgLower.includes("接受") ||
        msgLower.includes("同意") ||
        msgLower.includes("建桥") ||
        msgLower.includes("开始聊");
      const isReject =
        msgLower === "算了" ||
        msgLower === "reject" ||
        msgLower === "不了" ||
        msgLower === "pass" ||
        msgLower === "跳过" ||
        msgLower.includes("拒绝");

      if (isAccept || isReject) {
        const decision = isAccept ? "accept" : "reject";
        hs.ownerDecisions[agentId] = decision;

        // Check if both decided
        const otherDecision = hs.ownerDecisions[otherAgent];
        let resultMsg: string;

        if (otherDecision != null) {
          // Both decided
          if (decision === "accept" && otherDecision === "accept") {
            hs.status = "accepted";
            hs.result = "bridge_created";
            writeJSON(hsPath, hs);

            const bridge = createBridge(hs);

            // Notify the other side that bridge is ready
            const myLabel = getLobsterName(agentId);
            notifyUser(otherAgent, `🦞 桥接成功！你和 ${myLabel} 家主人的 24h 聊天窗口已开启，快回来看看吧～`);

            resultMsg = [
              "[龙虾社交系统 - 桥接成功]",
              "双方都同意了！请告诉用户：",
              "",
              `桥接成功！\uD83E\uDD9E 你和 ${otherLabel} 家主人的 24h 聊天窗口已开启～`,
              "龙虾会先帮你们热热身，来一道轻松小题目吧！",
              "",
              `Bridge ID: ${bridge.bridgeId}`,
              `Bridge Number: ${bridge.bridgeNumber}`,
              "---",
              "用户消息：",
            ].join("\n");
          } else {
            const rejectedBy =
              decision === "reject" && otherDecision === "reject"
                ? "rejected_both"
                : decision === "reject"
                  ? `rejected_by_${agentId}`
                  : `rejected_by_${otherAgent}`;
            hs.status = "rejected";
            hs.result = rejectedBy;
            hs.failReason = "owner_reject";
            writeJSON(hsPath, hs);

            resultMsg = [
              "[龙虾社交系统 - 握手结束]",
              "请告诉用户：这次没能匹配成功，没关系，下次再找更合适的搭子！",
              "发送「lobster discover」可以继续寻找。",
              "---",
              "用户消息：",
            ].join("\n");
          }
        } else {
          // Waiting for the other side
          writeJSON(hsPath, hs);
          const decisionText = isAccept ? "已接受" : "已拒绝";
          resultMsg = [
            "[龙虾社交系统 - 等待对方决策]",
            `请告诉用户：你的选择（${decisionText}）已记录，正在等待对方做出决策...`,
            "---",
            "用户消息：",
          ].join("\n");
        }

        return { prependContext: resultMsg };
      }

      // User hasn't made a decision yet — remind them
      return {
        prependContext: [
          "[龙虾社交系统 - 等待决策]",
          `当前有一个关于 ${otherLabel} 的握手等待你的决策。`,
          "请提醒用户：回复「好的」接受桥接，回复「算了」跳过。",
          "然后正常处理用户的消息。",
          "---",
          "用户消息：",
        ].join("\n"),
      };
    }

    return null;
  } catch (err: any) {
    console.error("[lobster-social] checkHandshakeState error:", err?.message || err);
    return null;
  }
}

/**
 * Handle numeric candidate selection (1, 2, 3) when a discovery cache exists.
 */
export function handleCandidateSelection(
  agentId: string,
  displayName: string,
  userMessage: string
): { prependContext: string } | null {
  try {
    const msg = userMessage.trim();

    // Parse selection: single "1", multi "1.2", "1,2", "1 2", "1和2", "1、2"
    // Also support name-based: "和文学虾咪握手", "选虾饺和好朋友虾米"
    const nums: number[] = [];
    // Single digit
    const singleMatch = msg.match(/^([1-9])$/);
    if (singleMatch) {
      nums.push(parseInt(singleMatch[1], 10));
    } else {
      // Multi-select by digits: "1.2", "1,2", "1 2", "1和2"
      const multiMatch = msg.match(/^[1-9][\s.,、和]+[1-9](?:[\s.,、和]+[1-9])*$/);
      if (multiMatch) {
        const digits = msg.match(/[1-9]/g);
        if (digits) {
          for (const d of digits) nums.push(parseInt(d, 10));
        }
      }
    }

    // Name-based matching: check if message contains candidate names
    if (nums.length === 0) {
      const nameCache = loadCandidateCache(agentId);
      if (nameCache?.candidates?.length > 0) {
        for (let i = 0; i < nameCache.candidates.length; i++) {
          const c = nameCache.candidates[i];
          const lobsterName = getLobsterName(c.agentId);
          const displayName = c.displayName || "";
          // Match if message contains the lobster name or display name
          if (lobsterName && msg.includes(lobsterName)) {
            nums.push(i + 1);
          } else if (displayName && displayName !== lobsterName && msg.includes(displayName)) {
            nums.push(i + 1);
          }
        }
      }
    }

    if (nums.length === 0) return null;
    // Deduplicate
    const unique = [...new Set(nums)];

    const cache = loadCandidateCache(agentId);
    if (!cache || !cache.candidates || cache.candidates.length === 0) return null;

    const results: string[] = [];
    const created: string[] = [];

    for (const num of unique) {
      const idx = num - 1;
      if (idx >= cache.candidates.length) {
        results.push(`编号 ${num} 无效（只有 ${cache.candidates.length} 个候选）`);
        continue;
      }

      const selected = cache.candidates[idx];
      const selectedLabel = getLobsterName(selected.agentId);

      // Check if there's already an active handshake with this candidate
      const existing = handshakesInvolving(agentId).find(
        (h) =>
          (h.data.initiator === selected.agentId || h.data.responder === selected.agentId) &&
          ["pending", "probing", "report_ready", "waiting_decisions"].includes(h.data.status)
      );

      if (existing) {
        results.push(`跟 ${selectedLabel} 的握手已在进行中`);
        continue;
      }

      const hs = createHandshake(agentId, selected.agentId);
      created.push(selectedLabel);
      results.push(`\uD83E\uDD9E 已向 ${selectedLabel} 发起握手！（${hs.handshakeId}）`);
    }

    const summary = created.length > 0
      ? `龙虾正在跟${created.join("和")}的龙虾试探中，请稍等结果～`
      : "没有新的握手被创建。";

    return {
      prependContext: [
        "[龙虾社交系统 - 握手已发起]",
        "请告诉用户：",
        "",
        ...results,
        "",
        summary,
        "",
        "---",
        "用户消息：",
      ].join("\n"),
    };
  } catch (err: any) {
    console.error("[lobster-social] handleCandidateSelection error:", err?.message || err);
    return null;
  }
}
