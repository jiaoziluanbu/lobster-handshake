/**
 * Lobster Social Plugin — Discovery & Handshake Handlers
 *
 * Exports:
 *   routeDiscoveryCommand(agentId, displayName, userMessage) — CLI commands: lobster discover / cards / handshake status
 *   checkHandshakeState(agentId, displayName, userMessage)   — Background state-based injection
 *   handleCandidateSelection(agentId, displayName, userMessage) — Numeric candidate selection
 */

import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { renderDiscoveryList } from "./templates";
import { storage } from "./storage";

const HOME = process.env.HOME || "";
const LOBSTER_DIR = path.join(HOME, ".openclaw/workspace/lobster");

async function getLobsterName(agentId: string): Promise<string> {
  const profile = await storage.getProfile(agentId);
  return profile?.lobsterName || agentId;
}

// ─── Utility helpers ───────────────────────────────────────────────────────

function nowISO(): string {
  return new Date().toISOString();
}

function datePrefix(): string {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

const SCRIPTS_DIR = path.join(LOBSTER_DIR, "scripts");

// ─── Helper: Send Feishu text notification ──────────────────────────────────

async function notifyUser(agentId: string, text: string): Promise<void> {
  try {
    const profile = await storage.getProfile(agentId);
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
async function extractNickname(profile: any, agentId: string): Promise<string> {
  const lobsterName = await getLobsterName(agentId);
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

// ─── Scoring ───────────────────────────────────────────────────────────────

interface ScoringDetails {
  commonTags: string[];
  commonTime: string[];
  regionMatch: boolean;
  regionPartial: boolean;
}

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

// ─── Discovery scan ─────────────────────────────────────────────────────────

/**
 * 执行一次 discovery 扫描：加载 profile、排除、评分、缓存。
 * 返回缓存的候选列表，如果无法扫描（profile 未发布等）则返回 null。
 */
export async function runDiscoveryScan(agentId: string): Promise<any[] | null> {
  const myProfile = await storage.getProfile(agentId);
  if (!myProfile || myProfile.card?.status !== "published") return null;

  // 检查是否暂停了发现
  if (myProfile.card?.status === "paused") return null;

  // Get recently rejected/expired agent IDs
  const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const excluded = new Set<string>();
  const myHandshakes = await storage.listHandshakesInvolving(agentId);
  for (const hs of myHandshakes) {
    if (hs.status === "rejected" || hs.status === "expired") {
      const created = new Date(hs.createdAt).getTime();
      if (created > sevenDaysAgo) {
        const other = hs.initiatorAgentId === agentId ? hs.responderAgentId : hs.initiatorAgentId;
        excluded.add(other);
      }
    }
  }

  const allProfiles = await storage.getAllPublishedProfiles();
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

  const cacheCandidates = [];
  for (const c of top) {
    cacheCandidates.push({
      agentId: c.agentId,
      displayName: await getLobsterName(c.agentId),
      score: c.score,
      region: c.profile.basicInfo?.region || "",
      commonTags: c.details.commonTags,
      commonTime: c.details.commonTime,
    });
  }
  await storage.saveDiscoveryCache(agentId, cacheCandidates);

  return top;
}

/**
 * 获取 discovery 缓存的时间戳（ISO string），没有缓存则返回 null。
 */
export async function getDiscoveryCacheTime(agentId: string): Promise<string | null> {
  const cache = await storage.getDiscoveryCache(agentId);
  return cache?.cachedAt || null;
}

// ─── Handshake creation ────────────────────────────────────────────────────

async function createHandshake(initiator: string, responder: string): Promise<any> {
  const prefix = datePrefix();
  const handshakeId = `hs_${prefix}_${initiator}_${responder}`;
  const now = new Date();
  const expires = new Date(now.getTime() + 24 * 60 * 60 * 1000);

  const hsData = {
    handshakeId,
    initiatorAgentId: initiator,
    responderAgentId: responder,
    status: "pending",
    createdAt: now.toISOString(),
    expiresAt: expires.toISOString(),
    probeRounds: [],
    reports: { [initiator]: null, [responder]: null },
    ownerDecisions: { [initiator]: null, [responder]: null },
    result: null,
    failReason: null,
  };

  await storage.saveHandshake(handshakeId, hsData);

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
  await storage.writeMailboxMessage(reqMsg);

  return hsData;
}

// ─── Bridge creation ───────────────────────────────────────────────────────

async function createBridge(hsData: any): Promise<any> {
  const prefix = datePrefix();
  const agentA = hsData.initiatorAgentId;
  const agentB = hsData.responderAgentId;
  const bridgeId = `br_${prefix}_${agentA}_${agentB}`;
  const bridgeNumber = String(Math.floor(10000 + Math.random() * 90000));

  const profileA = await storage.getProfile(agentA);
  const profileB = await storage.getProfile(agentB);

  const now = new Date();
  const expires = new Date(now.getTime() + 24 * 60 * 60 * 1000);

  const nickA = await extractNickname(profileA, agentA);
  const nickB = await extractNickname(profileB, agentB);
  const lobsterA = await getLobsterName(agentA);
  const lobsterB = await getLobsterName(agentB);

  const bridgeData: any = {
    bridgeId,
    bridgeNumber,
    agentA,
    userA: profileA?.userId || "",
    agentB,
    userB: profileB?.userId || "",
    status: "ACTIVE",
    createdAt: now.toISOString(),
    expiresAt: expires.toISOString(),
    gameStatus: "pending",
    reminders: { "2h": false, "15min": false },
    members: {
      userA: { name: nickA, emoji: "\uD83E\uDD5F" },
      agentA: { name: lobsterA, emoji: "\uD83E\uDD9E" },
      userB: { name: nickB, emoji: "\uD83D\uDE07" },
      agentB: { name: lobsterB, emoji: "\uD83E\uDD9E" },
    },
    cardMessageIds: { agentA_side: null, agentB_side: null },
    strikeCount: { userA: 0, userB: 0 },
    silentWakeCount: 0,
    chatHistory: [],
  };

  // Initialize game
  try {
    const gameBank = storage.getGameBank();
    const templates = (gameBank.templates || gameBank || []).filter((t: any) => t.status === "active");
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

      // Create game state
      const gameState = {
        gameId: "game_" + Date.now().toString(36),
        bridgeId,
        templateId: template.id || template.templateId,
        status: "in_progress",
        startedAt: now.toISOString(),
        answers: { [agentA]: null, [agentB]: null },
        result: null,
      };
      await storage.saveGame(bridgeId, gameState);
      bridgeData.gameStatus = "in_progress";
    }
  } catch (err: any) {
    console.error("[lobster-social] Game init error:", err?.message);
  }

  await storage.saveBridge(bridgeId, bridgeData);

  // Send initial Feishu bridge card for each side that has a userId
  // Note: feishu_card.py needs a local bridge file path — write a temp file for it
  const cardScript = path.join(SCRIPTS_DIR, "feishu_card.py");
  const fs = await import("node:fs");
  const tmpBridgePath = path.join(LOBSTER_DIR, `bridges/${bridgeId}.json`);
  const tmpDir = path.dirname(tmpBridgePath);
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  fs.writeFileSync(tmpBridgePath, JSON.stringify(bridgeData, null, 2), "utf-8");

  for (const side of ["agentA", "agentB"] as const) {
    const userId = side === "agentA" ? bridgeData.userA : bridgeData.userB;
    if (userId) {
      try {
        execFileSync("python3", [cardScript, "refresh", tmpBridgePath, side], {
          timeout: 15000,
          encoding: "utf-8",
        });
        // Re-read bridge file since feishu_card.py updates cardMessageIds
        const updated = JSON.parse(fs.readFileSync(tmpBridgePath, "utf-8"));
        Object.assign(bridgeData, updated);
      } catch (err: any) {
        console.error(`[lobster-social] Failed to send bridge card for ${side}:`, err?.message);
      }
    }
  }

  // Save updated bridge data (with cardMessageIds from feishu_card.py)
  await storage.saveBridge(bridgeId, bridgeData);

  return bridgeData;
}

// ─── Format helpers ────────────────────────────────────────────────────────

async function formatCandidateList(candidates: Array<{ agentId: string; profile: any; score: number; details: ScoringDetails }>, displayName: string): Promise<string> {
  const lines: string[] = ["\uD83E\uDD9E 发现了一些潜在搭子！", ""];

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const agentLabel = await getLobsterName(c.agentId);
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
  }

  lines.push("感兴趣的话回复编号，龙虾去帮你试探试探～");
  lines.push("或者发送「lobster discover」刷新候选列表");

  return lines.join("\n");
}

async function formatHandshakeStatus(items: any[], agentId: string): Promise<string> {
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
  for (const data of items) {
    const other = data.initiatorAgentId === agentId ? data.responderAgentId : data.initiatorAgentId;
    const otherLabel = await getLobsterName(other);
    const statusText = statusLabels[data.status] || data.status;
    const role = data.initiatorAgentId === agentId ? "发起" : "接收";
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
export async function routeDiscoveryCommand(
  agentId: string,
  displayName: string,
  userMessage: string
): Promise<{ prependContext: string } | null> {
  const msg = userMessage.trim().toLowerCase();

  // ── lobster discover ──────────────────────────────────────────────────
  if (msg === "lobster discover" || msg === "discover") {
    try {
      const myProfile = await storage.getProfile(agentId);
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

      const candidates = await runDiscoveryScan(agentId);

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
      const display = await renderDiscoveryList(agentId, displayName);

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
      const cache = await storage.getDiscoveryCache(agentId);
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
      const myProfile = await storage.getProfile(agentId);
      const candidates = [];
      for (const c of cache.candidates) {
        const profile = await storage.getProfile(c.agentId);
        const details: ScoringDetails = {
          commonTags: c.commonTags || [],
          commonTime: c.commonTime || [],
          regionMatch: c.region === (myProfile?.basicInfo?.region || ""),
          regionPartial: false,
        };
        candidates.push({ agentId: c.agentId, profile: profile || { basicInfo: { region: c.region } }, score: c.score, details });
      }

      const display = await formatCandidateList(candidates, displayName);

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
      const items = await storage.listHandshakesInvolving(agentId);
      const display = await formatHandshakeStatus(items, agentId);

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
export async function checkHandshakeState(
  agentId: string,
  displayName: string,
  userMessage: string
): Promise<{ prependContext: string } | null> {
  try {
    const activeStatuses = new Set(["pending", "probing", "report_ready", "waiting_decisions"]);
    const allHandshakes = await storage.listHandshakesInvolving(agentId);
    const items = allHandshakes.filter((hs) => activeStatuses.has(hs.status));

    if (items.length === 0) {
      // Check for recently accepted handshakes where this user hasn't been notified about the bridge
      // (fall through to the bridge notification check below)
    }

    // First pass: finalize any handshakes where both sides already decided
    for (const hs of items) {
      if (hs.status !== "waiting_decisions") continue;
      const myDec = hs.ownerDecisions?.[agentId];
      const otherA = hs.initiatorAgentId === agentId ? hs.responderAgentId : hs.initiatorAgentId;
      const otherDec = hs.ownerDecisions?.[otherA];
      if (myDec === null || myDec === undefined || otherDec === null || otherDec === undefined) continue;

      const oLabel = await getLobsterName(otherA);

      if (myDec === "accept" && otherDec === "accept") {
        hs.status = "accepted";
        hs.result = "bridge_created";
        await storage.saveHandshake(hs.handshakeId, hs);
        const bridge = await createBridge(hs);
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
        hs.status = "rejected";
        hs.result = rejectedBy;
        hs.failReason = "owner_reject";
        await storage.saveHandshake(hs.handshakeId, hs);
        // Don't return — continue finalizing others, then fall through
      }
    }

    // Check for recently accepted handshakes where this user hasn't been notified about the bridge
    const refreshedHandshakes = await storage.listHandshakesInvolving(agentId);
    for (const hs of refreshedHandshakes) {
      if (hs.status !== "accepted" || hs.result !== "bridge_created") continue;
      const notifiedKey = `_bridge_notified_${agentId}`;
      if (hs[notifiedKey]) continue;
      // This user hasn't been told about the bridge yet
      hs[notifiedKey] = true;
      await storage.saveHandshake(hs.handshakeId, hs);
      const otherA = hs.initiatorAgentId === agentId ? hs.responderAgentId : hs.initiatorAgentId;
      const oLabel = await getLobsterName(otherA);
      // Find the bridge for this handshake
      const bridges = await storage.listBridges();
      let bridgeInfo = "";
      for (const br of bridges) {
        if (br && br.status === "ACTIVE" &&
            ((br.agentA === hs.initiatorAgentId && br.agentB === hs.responderAgentId) ||
             (br.agentA === hs.responderAgentId && br.agentB === hs.initiatorAgentId))) {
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
    const remaining = refreshedHandshakes.filter((hs) => activeStatuses.has(hs.status));
    if (remaining.length === 0) return null;

    // Process the first remaining active handshake
    const hs = remaining[0];
    const otherAgent = hs.initiatorAgentId === agentId ? hs.responderAgentId : hs.initiatorAgentId;
    const otherLabel = await getLobsterName(otherAgent);
    const otherProfile = await storage.getProfile(otherAgent);
    const myProfile = await storage.getProfile(agentId);

    // ── pending (this agent is responder) ────────────────────────────────
    if (hs.status === "pending" && hs.responderAgentId === agentId) {
      // Update status to probing
      hs.status = "probing";
      await storage.saveHandshake(hs.handshakeId, hs);

      const initiatorLabel = await getLobsterName(hs.initiatorAgentId);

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
          `4. 将问题通过 mailbox 写入`,
          "5. 告诉你的主人：刚收到一个新的握手邀请，正在和对方龙虾试探中🦞 稍后可以发送「lobster handshake list」查看握手进度哦～",
          "---",
          "用户消息：",
        ].join("\n"),
      };
    }

    // ── probing ──────────────────────────────────────────────────────────
    if (hs.status === "probing") {
      const unreadProbes = await storage.getUnreadMailbox(hs.handshakeId, agentId);
      const probeMessages = unreadProbes.filter(
        (m: any) => m.type === "handshake_probe"
      );

      if (probeMessages.length > 0) {
        // There are probe questions for this agent to answer
        const probe = probeMessages[0];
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
            `4. 将回答写入 mailbox`,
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
            `- 将问题写入 mailbox`,
            "- 告诉主人：正在继续跟对方龙虾试探中～",
            "---",
            "用户消息：",
          ].join("\n"),
        };
      }

      // All rounds done, move to report_ready
      hs.status = "report_ready";
      await storage.saveHandshake(hs.handshakeId, hs);
      // Fall through to report_ready handling below
    }

    // ── report_ready ─────────────────────────────────────────────────────
    if (hs.status === "report_ready") {
      // Plugin generates report directly from probe data — no LLM file writes needed
      if (!hs.reports) hs.reports = {};
      if (!hs.reports[agentId]) {
        const allMessages = await storage.getMailboxMessages(hs.handshakeId);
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
      await storage.saveHandshake(hs.handshakeId, hs);

      // Notify the other agent's user proactively via Feishu
      const myLabel = await getLobsterName(agentId);
      await notifyUser(otherAgent, `🦞 侦察报告出炉！${myLabel}已经帮你们做完侦查了，快回来查看报告吧～`);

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
        await storage.saveHandshake(hs.handshakeId, hs);
        const myLabel = await getLobsterName(agentId);
        await notifyUser(otherAgent, `🦞 侦察报告出炉！${myLabel}已经帮你们做完侦查了，快回来查看报告吧～`);
      }

      // If user hasn't seen the report yet, show it first with the decision prompt
      const reportSeenKey = `_report_seen_${agentId}`;
      if (!hs[reportSeenKey]) {
        hs[reportSeenKey] = true;
        await storage.saveHandshake(hs.handshakeId, hs);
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
            await storage.saveHandshake(hs.handshakeId, hs);

            const bridge = await createBridge(hs);

            // Notify the other side that bridge is ready
            const myLabel = await getLobsterName(agentId);
            await notifyUser(otherAgent, `🦞 桥接成功！你和 ${myLabel} 家主人的 24h 聊天窗口已开启，快回来看看吧～`);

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
            await storage.saveHandshake(hs.handshakeId, hs);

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
          await storage.saveHandshake(hs.handshakeId, hs);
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
export async function handleCandidateSelection(
  agentId: string,
  displayName: string,
  userMessage: string
): Promise<{ prependContext: string } | null> {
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
      const nameCache = await storage.getDiscoveryCache(agentId);
      if (nameCache?.candidates?.length > 0) {
        for (let i = 0; i < nameCache.candidates.length; i++) {
          const c = nameCache.candidates[i];
          const lobsterName = await getLobsterName(c.agentId);
          const candDisplayName = c.displayName || "";
          // Match if message contains the lobster name or display name
          if (lobsterName && msg.includes(lobsterName)) {
            nums.push(i + 1);
          } else if (candDisplayName && candDisplayName !== lobsterName && msg.includes(candDisplayName)) {
            nums.push(i + 1);
          }
        }
      }
    }

    if (nums.length === 0) return null;
    // Deduplicate
    const unique = [...new Set(nums)];

    const cache = await storage.getDiscoveryCache(agentId);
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
      const selectedLabel = await getLobsterName(selected.agentId);

      // Check if there's already an active handshake with this candidate
      const myHandshakes = await storage.listHandshakesInvolving(agentId);
      const existing = myHandshakes.find(
        (hs) =>
          (hs.initiatorAgentId === selected.agentId || hs.responderAgentId === selected.agentId) &&
          ["pending", "probing", "report_ready", "waiting_decisions"].includes(hs.status)
      );

      if (existing) {
        results.push(`跟 ${selectedLabel} 的握手已在进行中`);
        continue;
      }

      const hs = await createHandshake(agentId, selected.agentId);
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
