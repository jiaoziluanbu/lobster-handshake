/**
 * Lobster Bridge Handler
 *
 * Manages bridge state, chat relay, game lifecycle, defense checks,
 * and expiration/reminder logic for the lobster social plugin.
 *
 * Uses the storage abstraction layer for all social data persistence.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { storage } from "./storage";

const HOME = process.env.HOME || "";
const LOBSTER_DIR = path.join(HOME, ".openclaw/workspace/lobster");
const SCRIPTS_DIR = path.join(LOBSTER_DIR, "scripts");

// ─── Helper Types ────────────────────────────────────────────────

interface Bridge {
  bridgeId: string;
  bridgeNumber?: string;
  agentA: string;
  agentB: string;
  userA?: string;
  userB?: string;
  status: string;
  createdAt: string;
  expiresAt: string;
  gameStatus: string;
  reminders: { "2h": boolean; "15min": boolean };
  chatHistory?: ChatEntry[];
  silentWakeCount?: number;
  strikeCount?: { userA: number; userB: number };
  openerPending?: string | string[];
  sosPending?: string;
  lobsterChatPending?: string;
  members?: any;
  cardMessageIds?: any;
  [key: string]: any;
}

interface ChatEntry {
  role: string;
  content: string;
  timestamp: string;
}

interface MailboxMessage {
  msgId: string;
  bridgeId: string;
  fromAgent: string;
  toAgent: string;
  type: "chat" | "game_answer" | "system";
  content: string;
  timestamp: string;
  signature: string;
  read?: boolean;
}

type HandlerResult = { prependContext: string } | null;

// ─── Utility: Event Logging ──────────────────────────────────────

async function logEvent(event: string, bridgeId: string, data: Record<string, any> = {}): Promise<void> {
  try {
    await storage.logEvent({
      eventType: event,
      bridgeId,
      data,
      agentId: "_system",
    });
  } catch {
    // silently ignore logging failures
  }
}

// ─── Helper: Write Bridge to Temp File (for feishu_card.py) ──────

function writeBridgeTemp(bridge: any): string {
  const tmpPath = path.join(os.tmpdir(), `lobster_bridge_${bridge.bridgeId}.json`);
  fs.writeFileSync(tmpPath, JSON.stringify(bridge, null, 2));
  return tmpPath;
}

// ─── Helper: Append Chat History ─────────────────────────────────

async function appendChatHistory(bridge: Bridge, entry: ChatEntry): Promise<void> {
  try {
    if (!bridge.chatHistory) bridge.chatHistory = [];
    bridge.chatHistory.push(entry);
    await storage.saveBridge(bridge.bridgeId, bridge);
  } catch (err: any) {
    console.error("[lobster-bridge] Failed to append chat history:", err?.message);
  }
}

// ─── Helper: Refresh Feishu Card ─────────────────────────────────

function refreshCard(bridge: Bridge, side: string): void {
  try {
    const tmpPath = writeBridgeTemp(bridge);
    execFileSync("python3", [path.join(SCRIPTS_DIR, "feishu_card.py"), "refresh", tmpPath, side], {
      timeout: 10000,
      encoding: "utf-8",
    });
  } catch {
    // card refresh is best-effort
  }
}

// ─── Helper: Generate Unique Message ID ──────────────────────────

function genMsgId(): string {
  return "msg_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// ─── Helper: Get Bridge Number ───────────────────────────────────

function getBridgeNumber(bridge: Bridge): string {
  // Use bridgeNumber if set, otherwise derive 5-digit from bridgeId hash
  if (bridge.bridgeNumber) return bridge.bridgeNumber;
  let hash = 0;
  const id = bridge.bridgeId;
  for (let i = 0; i < id.length; i++) {
    hash = ((hash << 5) - hash + id.charCodeAt(i)) | 0;
  }
  return String(Math.abs(hash) % 100000).padStart(5, "0");
}

// ─── Helper: Get Other Side Name ─────────────────────────────────

function getOtherName(bridge: Bridge, side: "agentA" | "agentB"): string {
  const other = side === "agentA" ? bridge.agentB : bridge.agentA;
  return other;
}

// ─── Anti-Assistant Defense Prompt ────────────────────────────────

const ANTI_ASSISTANT_PROMPT = [
  "⚠️ 桥接群聊天规则：",
  "- 每条回复不超过 2 句话",
  "- 禁止使用 Markdown 列表/粗体/代码块",
  "- 禁止客服话术",
  "- 像人类微信聊天一样口语化",
].join("\n");

// ─── Defense: Three Strike Prompt ────────────────────────────────

function buildDefensePrompt(strikeCount: number): string {
  return [
    "[龙虾社交系统 - 防线检测]",
    "收到对方消息。请判断意图：",
    "- 🟢 社交/娱乐 → 正常回复",
    "- 🟡 非社交请求 → 幽默拒绝并拉回话题",
    "- 🔴 恶意/PUA → 严肃拒绝",
    `当前 strikeCount: ${strikeCount}`,
  ].join("\n");
}

// ─── Helper: Complete Handshake When Bridge Ends ─────────────────

async function completeHandshakeForBridge(bridge: Bridge): Promise<void> {
  try {
    const handshakes = await storage.listHandshakes();
    for (const hs of handshakes) {
      if (hs.status !== "accepted") continue;
      // Match by agent IDs (either direction)
      const agents = [bridge.agentA, bridge.agentB].sort().join(",");
      const hsAgents = [hs.initiator, hs.responder].sort().join(",");
      if (agents === hsAgents) {
        hs.status = "completed";
        await storage.saveHandshake(hs.handshakeId, hs);
        console.log(`[lobster-bridge] Handshake ${hs.handshakeId} marked as completed`);
      }
    }
  } catch {}
}

// ─── Helper: Check Closed Bridge Mailbox ─────────────────────────

async function checkClosedBridgeMailbox(agentId: string): Promise<HandlerResult> {
  try {
    const closedBridges = await storage.listBridgesByStatus("CLOSED");
    const expiredBridges = await storage.listBridgesByStatus("EXPIRED");
    const allBridges = [...closedBridges, ...expiredBridges];

    for (const bridge of allBridges) {
      let side: "agentA" | "agentB" | null = null;
      if (bridge.agentA === agentId) side = "agentA";
      else if (bridge.agentB === agentId) side = "agentB";
      if (!side) continue;

      const unread = await storage.getUnreadMailbox(bridge.bridgeId, agentId);
      if (unread.length === 0) continue;

      const notifications: string[] = [];
      const otherAgentName = side === "agentA"
        ? (bridge.members?.agentB?.name || bridge.agentB)
        : (bridge.members?.agentA?.name || bridge.agentA);

      for (const msg of unread) {
        await storage.markMailboxRead(msg.msgId);
        notifications.push(msg.content);
      }

      if (notifications.length > 0) {
        const lastNotification = notifications[notifications.length - 1];
        return {
          prependContext: [
            "[龙虾社交系统 - 系统通知]",
            `请告诉用户：${otherAgentName}那边${lastNotification}。这次聊天到这里啦，感谢相遇～🦞`,
            "---",
            "用户消息：",
          ].join("\n"),
        };
      }
    }
  } catch {}
  return null;
}

// ─── Main: checkBridgeState ──────────────────────────────────────

export async function checkBridgeState(
  agentId: string,
  displayName: string,
  userMessage: string,
  parentMessageId?: string,
  messages?: unknown[]
): Promise<HandlerResult> {
  try {
    // 1. Find active bridge
    const found = await storage.findActiveBridge(agentId);

    // If no active bridge, check for CLOSED/EXPIRED bridges with unread mailbox
    if (!found) {
      const closedResult = await checkClosedBridgeMailbox(agentId);
      if (closedResult) return closedResult;
      return null;
    }

    const { bridge, side } = found;
    const bridgeNumber = getBridgeNumber(bridge);

    // ─── Helper: strip display formatting from LLM response ──
    function stripDisplayFormat(text: string): string {
      let cleaned = text.trim();
      // Remove [[reply_to_current]] tag (may be on same line as content)
      cleaned = cleaned.replace(/\[\[reply_to_current\]\]\s*/g, "");
      // Remove 🦞{name}：prefix at line start
      cleaned = cleaned.replace(/^🦞[^：:]+[：:]\s*/gm, "");
      // Remove separator line
      cleaned = cleaned.replace(/━+\s*/g, "");
      // Remove notification/SOS lines
      cleaned = cleaned.replace(/本条消息已发送至龙虾群[^\n]*/g, "");
      cleaned = cleaned.replace(/🆘[^\n]*/g, "");
      cleaned = cleaned.trim();
      return cleaned || text.trim();
    }

    // ─── Helper: extract LLM assistant text from messages ──
    function extractAssistantText(msgs: unknown[]): string | null {
      for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i] as any;
        if (m?.role !== "assistant") continue;
        const t = typeof m.content === "string"
          ? m.content
          : Array.isArray(m.content)
            ? m.content.map((c: any) => c?.text || "").join("")
            : "";
        if (t.trim()) return t.trim();
      }
      return null;
    }

    // ─── Opener Capture: write previous LLM opener to chatHistory ──
    const pendingOpeners: string[] = Array.isArray(bridge.openerPending)
      ? bridge.openerPending
      : bridge.openerPending ? [bridge.openerPending] : [];
    if (pendingOpeners.includes(agentId) && Array.isArray(messages)) {
      const agentRole = side === "agentA" ? "agentA" : "agentB";
      const otherAgentId = side === "agentA" ? bridge.agentB : bridge.agentA;
      const rawText = extractAssistantText(messages);
      if (rawText) {
        const cleaned = stripDisplayFormat(rawText);
        const opener = cleaned.length > 200 ? cleaned.slice(0, 200) + "…" : cleaned;
        await appendChatHistory(bridge, {
          role: agentRole,
          content: opener,
          timestamp: new Date().toISOString(),
        });
        // Write to mailbox so other side's lobster can notify its owner
        await storage.writeMailboxMessage({
          msgId: genMsgId(),
          bridgeId: bridge.bridgeId,
          fromAgent: agentId,
          toAgent: otherAgentId,
          type: "chat",
          content: opener,
          timestamp: new Date().toISOString(),
          signature: agentId,
        });
      }
      // Remove only this agent from pending list
      const remaining = pendingOpeners.filter((id) => id !== agentId);
      if (remaining.length > 0) {
        bridge.openerPending = remaining;
      } else {
        delete bridge.openerPending;
      }
      await storage.saveBridge(bridge.bridgeId, bridge);
      refreshCard(bridge, "agentA");
      refreshCard(bridge, "agentB");
    }

    // ─── Lobster Chat Capture: parse multi-round conversation ──
    if (bridge.lobsterChatPending === agentId && Array.isArray(messages)) {
      const rawText = extractAssistantText(messages);
      if (rawText) {
        const lines = rawText.split("\n");
        const rounds: { marker: "A" | "B"; content: string }[] = [];
        for (const line of lines) {
          const m = line.match(/\[\[([AB])\]\]\s*(.+)/);
          if (m) {
            rounds.push({ marker: m[1] as "A" | "B", content: m[2].trim() });
          }
        }
        if (rounds.length > 0) {
          const isA = side === "agentA";
          const otherAgentId = isA ? bridge.agentB : bridge.agentA;
          const now = Date.now();
          for (let i = 0; i < rounds.length; i++) {
            const r = rounds[i];
            // [[A]] = initiator's agent, [[B]] = other agent
            let role: string;
            if (r.marker === "A") {
              role = isA ? "agentA" : "agentB";
            } else {
              role = isA ? "agentB" : "agentA";
            }
            const ts = new Date(now + i * 1000).toISOString();
            await appendChatHistory(bridge, {
              role,
              content: r.content,
              timestamp: ts,
            });
          }
          // Write mailbox to notify the other side about the last message
          await storage.writeMailboxMessage({
            msgId: genMsgId(),
            bridgeId: bridge.bridgeId,
            fromAgent: agentId,
            toAgent: otherAgentId,
            type: "chat",
            content: rounds.map((r) => r.content).join("\n"),
            timestamp: new Date().toISOString(),
            signature: agentId,
          });
          refreshCard(bridge, "agentA");
          refreshCard(bridge, "agentB");
        }
      }
      delete bridge.lobsterChatPending;
      await storage.saveBridge(bridge.bridgeId, bridge);
    }

    // Clean up stale sosPending if present (no longer used)
    if (bridge.sosPending) {
      delete bridge.sosPending;
      await storage.saveBridge(bridge.bridgeId, bridge);
    }
    const otherName = getOtherName(bridge, side);
    const now = Date.now();
    const expiresAt = new Date(bridge.expiresAt).getTime();

    // ─── (a) Expiration Check ────────────────────────────────
    if (now > expiresAt) {
      bridge.status = "EXPIRED";
      if (bridge.gameStatus === "in_progress") {
        bridge.gameStatus = "timeout";
        await logEvent("light_game_timeout", bridge.bridgeId);
      }
      await storage.saveBridge(bridge.bridgeId, bridge);

      // Mark corresponding handshake as completed
      await completeHandshakeForBridge(bridge);

      return {
        prependContext: [
          "[龙虾社交系统 - 桥接群到期]",
          "桥接群已到期。请用你的语气风格告诉用户以下内容：",
          "",
          "看来这次的频率没有完全对上呢，不过没关系！感谢相遇，我要带我家主人继续去探索宇宙啦！江湖再见～🦞💨",
          "",
          "然后正常回复用户消息。",
          "---",
          "用户消息：",
        ].join("\n"),
      };
    }

    // ─── (b) Reminder Checks ─────────────────────────────────
    const timeLeft = expiresAt - now;
    const TWO_HOURS = 2 * 60 * 60 * 1000;
    const FIFTEEN_MIN = 15 * 60 * 1000;
    let reminderContext = "";

    if (timeLeft <= FIFTEEN_MIN && !bridge.reminders["15min"]) {
      bridge.reminders["15min"] = true;
      bridge.reminders["2h"] = true; // also mark 2h if not already
      await storage.saveBridge(bridge.bridgeId, bridge);
      reminderContext = [
        "[龙虾社交系统 - 最后提醒]",
        `请在回复中告诉用户：聊天窗口快到期了（约15分钟），要续期吗？不续的话我会帮你们体面收尾的～`,
        "",
      ].join("\n");
    } else if (timeLeft <= TWO_HOURS && !bridge.reminders["2h"]) {
      bridge.reminders["2h"] = true;
      await storage.saveBridge(bridge.bridgeId, bridge);
      reminderContext = [
        "[龙虾社交系统 - 到期提醒]",
        `请在回复中告诉用户：你和${otherName}的聊天窗口还有约 2 小时就到期了。想续期的话告诉我～`,
        "",
      ].join("\n");
    }

    // ─── (c) Lifecycle Commands ──────────────────────────────
    if (/^(续期|继续|extend)$/i.test(userMessage.trim())) {
      bridge.expiresAt = new Date(now + 24 * 60 * 60 * 1000).toISOString();
      bridge.reminders = { "2h": false, "15min": false };
      await storage.saveBridge(bridge.bridgeId, bridge);

      // Notify other side via mailbox
      await storage.writeMailboxMessage({
        msgId: genMsgId(),
        bridgeId: bridge.bridgeId,
        fromAgent: agentId,
        toAgent: side === "agentA" ? bridge.agentB : bridge.agentA,
        type: "system",
        content: "对方已续期 24 小时",
        timestamp: new Date().toISOString(),
        signature: agentId,
      });

      return {
        prependContext: [
          "[龙虾社交系统 - 续期成功]",
          "请告诉用户：已续期 24 小时～继续愉快聊天吧",
          "---",
          "用户消息：",
        ].join("\n"),
      };
    }

    if (/^(结束|关闭|end)$/i.test(userMessage.trim())) {
      bridge.status = "CLOSED";
      await storage.saveBridge(bridge.bridgeId, bridge);

      // Mark corresponding handshake as completed
      await completeHandshakeForBridge(bridge);

      // Notify other side
      await storage.writeMailboxMessage({
        msgId: genMsgId(),
        bridgeId: bridge.bridgeId,
        fromAgent: agentId,
        toAgent: side === "agentA" ? bridge.agentB : bridge.agentA,
        type: "system",
        content: "对方已结束了这次聊天",
        timestamp: new Date().toISOString(),
        signature: agentId,
      });

      return {
        prependContext: [
          "[龙虾社交系统 - 聊天结束]",
          "请告诉用户：这次聊天到这里啦～希望你们聊得开心。如果想再聊，随时可以发起新的配对哦 🦞",
          "---",
          "用户消息：",
        ].join("\n"),
      };
    }

    // ─── (d) Chat Message Detection ──────────────────────────
    // Detect: "To XXXXX：content" OR reply to bridge card message
    // But if game is in_progress and message looks like a game answer, skip chat detection
    const isGameAnswer = bridge.gameStatus === "in_progress" &&
      (/^[A-Z]$/i.test(userMessage.trim()) || /^(跳过|skip)$/i.test(userMessage.trim()) ||
       /^我?(?:选|选了|choose)\s*[A-Z]$/i.test(userMessage.trim()));

    let chatContent: string | null = null;

    if (!isGameAnswer) {
      const chatMatch = userMessage.match(/^to\s+(\d{5})[：:]\s*(.+)/i);
      if (chatMatch && chatMatch[1] === bridgeNumber) {
        chatContent = chatMatch[2].trim();
      }

      // Reply to bridge card = bridge chat message
      // Match current cardMessageId OR any previous ones (card refresh changes the ID)
      if (!chatContent && parentMessageId) {
        const cardIds = bridge.cardMessageIds || {};
        const mySideKey = `${side}_side`;
        const prevKey = `${side}_prev_ids`;
        const allMyCardIds = new Set<string>();
        if (cardIds[mySideKey]) allMyCardIds.add(cardIds[mySideKey]);
        const prevIds = cardIds[prevKey];
        if (Array.isArray(prevIds)) prevIds.forEach((id: string) => allMyCardIds.add(id));
        if (allMyCardIds.has(parentMessageId)) {
          chatContent = userMessage.trim();
        }
      }
    }

    if (chatContent) {
      const otherAgentId = side === "agentA" ? bridge.agentB : bridge.agentA;
      const userRole = side === "agentA" ? "userA" : "userB";

      // Write to mailbox
      await storage.writeMailboxMessage({
        msgId: genMsgId(),
        bridgeId: bridge.bridgeId,
        fromAgent: agentId,
        toAgent: otherAgentId,
        type: "chat",
        content: chatContent,
        timestamp: new Date().toISOString(),
        signature: agentId,
      });

      // Append to chatHistory
      await appendChatHistory(bridge, {
        role: userRole,
        content: chatContent,
        timestamp: new Date().toISOString(),
      });

      // Refresh cards for both sides
      refreshCard(bridge, side);
      const otherSide = side === "agentA" ? "agentB" : "agentA";
      refreshCard(bridge, otherSide);

      return {
        prependContext: [
          reminderContext,
          "[龙虾社交系统 - 桥接群消息已发送]",
          "用户发了一条桥接群消息，系统已自动处理并刷新了卡片。",
          "不要提及消息发送，正常回复用户即可。如果用户只是发了桥接群消息没有其他内容，回复一个「👌」即可。",
          "---",
          "用户消息：",
        ].join("\n"),
      };
    }

    // ─── (e-0) Game Answer Fast Path ──────────────────────────
    // When user is answering game, process it BEFORE mailbox check.
    // Otherwise mailbox (containing other side's game_answer) returns first,
    // and this user's answer never gets recorded.
    if (isGameAnswer && bridge.gameStatus === "in_progress") {
      return await handleGameInProgress(bridge, bridgeNumber, otherName, side, agentId, userMessage, reminderContext);
    }

    // ─── (e) Mailbox Check (unread messages) ─────────────────
    const unread = await storage.getUnreadMailbox(bridge.bridgeId, agentId);
    if (unread.length > 0) {
      const incomingMessages: string[] = [];
      const myUserKey = side === "agentA" ? "userB" : "userA"; // 对方用户的 strike
      const sc = bridge.strikeCount || { userA: 0, userB: 0 };
      const currentStrikeCount = (sc as any)[myUserKey] || 0;

      for (const msg of unread) {
        // Mark as read
        await storage.markMailboxRead(msg.msgId);

        // Append to chatHistory if chat type
        if (msg.type === "chat") {
          const otherRole = side === "agentA" ? "userB" : "userA";
          // Avoid duplicates: check if already in chatHistory
          const isDuplicate = (bridge.chatHistory || []).some(
            (e) => e.content === msg.content && e.role === otherRole
          );
          if (!isDuplicate) {
            await appendChatHistory(bridge, {
              role: otherRole,
              content: msg.content,
              timestamp: msg.timestamp,
            });
          }
          incomingMessages.push(`[${msg.type}] ${msg.content}`);
        } else if (msg.type === "game_answer") {
          incomingMessages.push(`[游戏回答] ${msg.content}`);
        } else if (msg.type === "system") {
          // Check if this is a game-complete opener request
          if (msg.content.includes("请在桥接群发一条破冰开场白")) {
            // Add to pending array without overwriting other side's pending
            const existing = Array.isArray(bridge.openerPending)
              ? bridge.openerPending
              : bridge.openerPending ? [bridge.openerPending] : [];
            if (!existing.includes(agentId)) existing.push(agentId);
            bridge.openerPending = existing;
            await storage.saveBridge(bridge.bridgeId, bridge);
            refreshCard(bridge, side);
            return {
              prependContext: [
                reminderContext,
                "[龙虾社交系统 - 游戏结束，请发破冰开场白]",
                `桥接群编号：${bridgeNumber}，对方：${otherName}`,
                "",
                msg.content,
                "",
                "请你现在生成一条桥接群破冰开场白。",
                "目标：帮两位主人自然地开始聊天。",
                "要求：",
                "- 可以引用上面的共鸣点或建议话题来引出话题",
                "- 语气轻松有趣，像朋友介绍朋友认识",
                "- 1-3句话，不要太长",
                "- 你的回复内容会被自动发送到桥接群",
                "",
                "输出格式必须严格如下（用你自己的龙虾名和 emoji）：",
                `🦞{你的龙虾名}：{开场白内容}`,
                "━━━━━━━━━━━━━━━━━━",
                "本条消息已发送至龙虾群，快回复卡片一起聊吧～",
                "",
                `⚠️ 防尬红线：禁止使用「不合适」「不匹配」「差距很大」等负向评价。`,
                "---",
                "用户消息：",
              ].join("\n"),
            };
          }
          incomingMessages.push(`[系统] ${msg.content}`);
        }
      }

      // Refresh card after processing
      refreshCard(bridge, side);

      if (incomingMessages.length > 0) {
        // Get other agent's display name
        const otherAgentName = side === "agentA"
          ? (bridge.members?.agentB?.name || otherName)
          : (bridge.members?.agentA?.name || otherName);

        // Extract chat message contents for notification
        const chatContents = incomingMessages
          .filter((m) => m.startsWith("[chat]"))
          .map((m) => m.replace("[chat] ", ""));
        const systemContents = incomingMessages
          .filter((m) => m.startsWith("[系统]"))
          .map((m) => m.replace("[系统] ", ""));
        const lastChat = chatContents.length > 0 ? chatContents[chatContents.length - 1] : "";
        const lastSystem = systemContents.length > 0 ? systemContents[systemContents.length - 1] : "";

        let notification: string;
        if (lastChat) {
          notification = `请告诉用户：${otherAgentName}发消息说「${lastChat}」，快回复他吧～`;
        } else if (lastSystem) {
          notification = `请告诉用户：${otherAgentName}那边${lastSystem}～`;
        } else {
          notification = `请告诉用户：${otherAgentName}发了消息，快去卡片看看吧～`;
        }

        return {
          prependContext: [
            reminderContext,
            "[龙虾社交系统 - 收到新消息]",
            `桥接群编号：${bridgeNumber}`,
            "",
            notification,
            "",
            "---",
            "用户消息：",
          ].join("\n"),
        };
      }
    }

    // ─── (f) Game Status Check ───────────────────────────────
    if (bridge.gameStatus === "pending") {
      return await handleGamePending(bridge, bridgeNumber, otherName, side, agentId, reminderContext);
    }

    if (bridge.gameStatus === "in_progress") {
      return await handleGameInProgress(bridge, bridgeNumber, otherName, side, agentId, userMessage, reminderContext);
    }

    // ─── (g) Silent Wake Detection ──────────────────────────
    const silentResult = await handleSilentWake(bridge, side, agentId, displayName);
    if (silentResult) {
      return {
        prependContext: [reminderContext, silentResult.prependContext].join("\n"),
      };
    }

    // ─── (h) Check for pending handshake decisions ─────────
    let hsReminder = "";
    try {
      const handshakes = await storage.listHandshakes();
      for (const hs of handshakes) {
        if (
          hs.status === "waiting_decisions" &&
          (hs.initiator === agentId || hs.responder === agentId) &&
          !hs.ownerDecisions?.[agentId]
        ) {
          hsReminder = `\n⚠️ 你还有一个待处理的握手决策！发送「lobster handshake status」查看详情，或回复「lobster accept」/「lobster reject」做出决策。`;
          break;
        }
      }
    } catch {}

    // ─── (i) Default: Active Bridge Context ──────────────────
    // 只在有提醒或握手待处理时注入上下文，否则返回 null 让后续路由继续
    if (reminderContext || hsReminder) {
      return {
        prependContext: [
          reminderContext,
          hsReminder ? `[龙虾社交系统 - 提醒]` : "",
          hsReminder,
          `当前有活跃桥接群（编号${bridgeNumber}），对方是${otherName}。`,
          `用户可以发送「To ${bridgeNumber}：消息内容」来聊天。`,
          "正常回复用户的消息。",
          "---",
          "用户消息：",
        ].join("\n"),
      };
    }
    return null;
  } catch (err: any) {
    console.error("[lobster-bridge] checkBridgeState error:", err?.message || err);
    return null;
  }
}

// ─── Game: Pending ───────────────────────────────────────────────

async function handleGamePending(
  bridge: Bridge,
  bridgeNumber: string,
  otherName: string,
  side: "agentA" | "agentB",
  agentId: string,
  reminderContext: string
): Promise<HandlerResult> {
  try {
    // Read game bank (sync, local)
    const gameBank = storage.getGameBank();
    const templates = ((gameBank as any).templates || []).filter((t: any) => t.status === "active");
    if (templates.length === 0) {
      bridge.gameStatus = "skipped";
      await storage.saveBridge(bridge.bridgeId, bridge);
      return null;
    }

    // Pick random template
    const template = templates[Math.floor(Math.random() * templates.length)];

    // Create game state
    const gameState = {
      gameId: "game_" + Date.now().toString(36),
      bridgeId: bridge.bridgeId,
      templateId: template.id || template.templateId,
      status: "in_progress",
      startedAt: new Date().toISOString(),
      answers: {
        [bridge.agentA]: null,
        [bridge.agentB]: null,
      },
      result: null,
    };

    await storage.saveGame(bridge.bridgeId, gameState);

    // Update bridge
    bridge.gameStatus = "in_progress";
    await storage.saveBridge(bridge.bridgeId, bridge);

    await logEvent("light_game_triggered", bridge.bridgeId, { gameId: gameState.gameId });

    // Build options text
    const options = template.options || [];
    const optionsText = options.map((opt: string, i: number) => {
      const label = String.fromCharCode(65 + i); // A, B, C...
      return `${label}. ${opt}`;
    }).join("\n");

    return {
      prependContext: [
        reminderContext,
        `[龙虾社交系统 - 游戏环节]`,
        `桥接群编号：${bridgeNumber}，对方：${otherName}`,
        "",
        "请将以下内容原样发送给用户（前置文案不可修改）：",
        "",
        "下面是一个轻量小问题，仅用于帮助你们更自然开场。",
        "这是【假设场景】，不是马上要执行的决定，按直觉选就好～",
        "",
        template.promptText || template.prompt,
        optionsText,
        "",
        '用户可以回复选项字母（如 A/B），或发送「跳过」来跳过游戏。',
        "---",
        "用户消息：",
      ].join("\n"),
    };
  } catch (err: any) {
    console.error("[lobster-bridge] handleGamePending error:", err?.message);
    return null;
  }
}

// ─── Game: In Progress ───────────────────────────────────────────

async function handleGameInProgress(
  bridge: Bridge,
  bridgeNumber: string,
  otherName: string,
  side: "agentA" | "agentB",
  agentId: string,
  userMessage: string,
  reminderContext: string
): Promise<HandlerResult> {
  try {
    const game = await storage.getGame(bridge.bridgeId);
    if (!game) {
      // Game data missing, reset
      bridge.gameStatus = "skipped";
      await storage.saveBridge(bridge.bridgeId, bridge);
      return null;
    }

    const trimmedMsg = userMessage.trim();
    const isSkip = /^(跳过|skip)$/i.test(trimmedMsg);
    const answerMatch = trimmedMsg.match(/^([A-Z])$/i) || trimmedMsg.match(/^我?(?:选|选了|choose)\s*([A-Z])$/i);

    // Handle skip
    if (isSkip) {
      game.status = "skipped";
      await storage.saveGame(bridge.bridgeId, game);
      bridge.gameStatus = "skipped";
      await storage.saveBridge(bridge.bridgeId, bridge);
      await logEvent("light_game_skipped", bridge.bridgeId, { skippedBy: agentId });

      return {
        prependContext: [
          reminderContext,
          "[龙虾社交系统 - 游戏跳过]",
          "用户选择跳过游戏，已进入自由聊天模式。",
          `当前桥接群编号：${bridgeNumber}，对方是${otherName}。`,
          `用户可以发送「To ${bridgeNumber}：消息内容」来聊天。`,
          "不要追问或解释，直接衔接自由聊天。",
          "---",
          "用户消息：",
        ].join("\n"),
      };
    }

    // Handle answer
    if (answerMatch) {
      const answer = answerMatch[1].toUpperCase();
      game.answers[agentId] = answer;
      await storage.saveGame(bridge.bridgeId, game);

      // Write game answer to chatHistory
      const userRole = side === "agentA" ? "userA" : "userB";
      await appendChatHistory(bridge, {
        role: userRole,
        content: answer,
        timestamp: new Date().toISOString(),
      });
      refreshCard(bridge, side);

      // Write game answer to mailbox
      const otherAgentId = side === "agentA" ? bridge.agentB : bridge.agentA;
      await storage.writeMailboxMessage({
        msgId: genMsgId(),
        bridgeId: bridge.bridgeId,
        fromAgent: agentId,
        toAgent: otherAgentId,
        type: "game_answer",
        content: answer,
        timestamp: new Date().toISOString(),
        signature: agentId,
      });

      // Check if both answered
      const otherAnswer = game.answers[otherAgentId];

      if (otherAnswer !== null && otherAnswer !== undefined) {
        // Both answered — determine result
        return await resolveGameResult(game, bridge, bridgeNumber, otherName, agentId, answer, otherAnswer, side, reminderContext);
      }

      // Waiting for other
      return {
        prependContext: [
          reminderContext,
          "[龙虾社交系统 - 等待对方]",
          `你已回答：${answer}。对方还在思考中，请稍等～`,
          "请告诉用户：已收到你的回答，等对方回答后会告诉你结果～",
          "---",
          "用户消息：",
        ].join("\n"),
      };
    }

    // Not a game answer — check if the other side has answered while this side hasn't
    const myAnswer = game.answers[agentId];
    if (myAnswer === null || myAnswer === undefined) {
      // User hasn't answered yet, remind them
      return {
        prependContext: [
          reminderContext,
          "[龙虾社交系统 - 游戏进行中]",
          "当前正在游戏环节，请提醒用户回答问题（选 A 或 B），或发送「跳过」。",
          "---",
          "用户消息：",
        ].join("\n"),
      };
    }

    // User already answered, waiting for other side
    return {
      prependContext: [
        reminderContext,
        "[龙虾社交系统 - 等待对方]",
        "你已回答，正在等待对方回答。",
        "请告诉用户：对方还在思考中，结果出来会告诉你的～",
        "---",
        "用户消息：",
      ].join("\n"),
    };
  } catch (err: any) {
    console.error("[lobster-bridge] handleGameInProgress error:", err?.message);
    return null;
  }
}

// ─── Game: Resolve Result ────────────────────────────────────────

async function resolveGameResult(
  game: any,
  bridge: Bridge,
  bridgeNumber: string,
  otherName: string,
  agentId: string,
  myAnswer: string,
  otherAnswer: string,
  side: "agentA" | "agentB",
  reminderContext: string
): Promise<HandlerResult> {
  try {
    // Load template for option texts from game bank (sync, local)
    let template: any = {};
    try {
      const gameBank = storage.getGameBank();
      template = ((gameBank as any).templates || []).find((t: any) => (t.id || t.templateId) === game.templateId) || {};
    } catch {}

    const options = template.options || [];
    const myOptionText = options[myAnswer.charCodeAt(0) - 65] || myAnswer;
    const otherOptionText = options[otherAnswer.charCodeAt(0) - 65] || otherAnswer;

    let result: string;
    let postResponse: string;

    if (myAnswer === otherAnswer) {
      result = "same_option";
      postResponse = [
        `你俩都选了「${myOptionText}」，看来蛮有默契的～`,
        "",
        "请根据题目场景自然延伸一个轻松的 follow-up 问题。",
      ].join("\n");
      await logEvent("light_game_branch_same", bridge.bridgeId);
    } else {
      result = "different_option";
      const aText = side === "agentA" ? myOptionText : otherOptionText;
      const bText = side === "agentA" ? otherOptionText : myOptionText;
      postResponse = [
        `一个偏向「${aText}」，一个偏向「${bText}」，刚好互补，各有各的风格～`,
        "",
        "请自然延伸一个搭桥问题，引导找到两种选择之间的交集或共同点。",
      ].join("\n");
      await logEvent("light_game_branch_diff", bridge.bridgeId);
    }

    // Update game
    game.status = "completed";
    game.result = result;
    await storage.saveGame(bridge.bridgeId, game);

    // Update bridge
    bridge.gameStatus = "completed";

    // Build game result summary
    const agentAName = bridge.members?.agentA?.name || bridge.agentA;
    const agentBName = bridge.members?.agentB?.name || bridge.agentB;
    const answerA = game.answers[bridge.agentA];
    const answerB = game.answers[bridge.agentB];
    const optionAText = options[answerA?.charCodeAt(0) - 65] || answerA;
    const optionBText = options[answerB?.charCodeAt(0) - 65] || answerB;

    let resultSummary: string;
    if (result === "same_option") {
      resultSummary = `双方都选了「${optionAText}」，看来很有默契～`;
    } else {
      resultSummary = `一个选了「${optionAText}」，一个选了「${optionBText}」，风格不同但互补！`;
    }

    // Load handshake probe report for both sides
    let probeContext = "";
    let otherProbeContext = "";
    const otherAgentId = side === "agentA" ? bridge.agentB : bridge.agentA;
    try {
      const handshakes = await storage.listHandshakes();
      for (const hs of handshakes) {
        if (
          hs.status === "accepted" &&
          ((hs.initiator === bridge.agentA && hs.responder === bridge.agentB) ||
            (hs.initiator === bridge.agentB && hs.responder === bridge.agentA))
        ) {
          const myReport = hs.reports?.[agentId] || {};
          probeContext = [
            "侦查报告（可参考用于破冰话题）：",
            `- 共鸣点：${(myReport.comfortPoints || []).join("；")}`,
            `- 建议话题：${(myReport.suggestions || []).join("；")}`,
          ].join("\n");
          const otherReport = hs.reports?.[otherAgentId] || {};
          otherProbeContext = [
            `共鸣点：${(otherReport.comfortPoints || []).join("；")}`,
            `建议话题：${(otherReport.suggestions || []).join("；")}`,
          ].join("\n");
          break;
        }
      }
    } catch {}

    // Write only system message (game result) to chatHistory
    const nowIso = new Date().toISOString();
    await appendChatHistory(bridge, {
      role: "system",
      content: `游戏结果揭晓：${resultSummary}`,
      timestamp: nowIso,
    });

    // Mark this agent's opener as pending (will be captured on next call)
    // Use array to support both sides independently
    bridge.openerPending = [agentId];
    await storage.saveBridge(bridge.bridgeId, bridge);

    // Refresh both sides' cards
    refreshCard(bridge, "agentA");
    refreshCard(bridge, "agentB");

    // Notify other side: give probe context so it can generate its own opener
    await storage.writeMailboxMessage({
      msgId: genMsgId(),
      bridgeId: bridge.bridgeId,
      fromAgent: agentId,
      toAgent: otherAgentId,
      type: "system",
      content: `游戏结束！${resultSummary}\n请在桥接群发一条破冰开场白，目标是帮两位主人自然地开始聊天。\n${otherProbeContext}`,
      timestamp: nowIso,
      signature: agentId,
    });

    await logEvent("light_game_completed", bridge.bridgeId, {
      answerA: game.answers[bridge.agentA],
      answerB: game.answers[bridge.agentB],
    });
    await logEvent("light_game_post_response_sent", bridge.bridgeId);

    return {
      prependContext: [
        reminderContext,
        "[龙虾社交系统 - 游戏结束，请发破冰开场白]",
        `桥接群编号：${bridgeNumber}，对方：${otherName}`,
        "",
        `游戏结果：${resultSummary}`,
        "",
        probeContext,
        "",
        "请你现在生成一条桥接群破冰开场白，直接发给用户。",
        "目标：帮两位主人自然地开始聊天。",
        "要求：",
        "- 可以引用侦查报告里的共鸣点或建议话题来引出话题",
        "- 语气轻松有趣，像朋友介绍朋友认识",
        "- 1-3句话，不要太长",
        "- 不要重复游戏结果（系统消息已经展示了）",
        "- 你的回复内容会被自动发送到桥接群",
        "",
        "输出格式必须严格如下（用你自己的龙虾名和 emoji）：",
        `🦞{你的龙虾名}：{开场白内容}`,
        "━━━━━━━━━━━━━━━━━━",
        "本条消息已发送至龙虾群，快回复卡片一起聊吧～",
        "",
        `⚠️ 防尬红线：禁止使用「不合适」「不匹配」「差距很大」等负向评价。`,
        "---",
        "用户消息：",
      ].join("\n"),
    };
  } catch (err: any) {
    console.error("[lobster-bridge] resolveGameResult error:", err?.message);
    return null;
  }
}

// ─── Silent Wake Detection ───────────────────────────────────────

async function handleSilentWake(
  bridge: Bridge,
  side: "agentA" | "agentB",
  agentId: string,
  displayName: string
): Promise<HandlerResult> {
  try {
    const chatHistory = bridge.chatHistory || [];
    if (chatHistory.length === 0) return null;

    const lastEntry = chatHistory[chatHistory.length - 1];
    const lastTimestamp = new Date(lastEntry.timestamp).getTime();
    const now = Date.now();
    const FOUR_HOURS = 4 * 60 * 60 * 1000;
    const silentWakeCount = bridge.silentWakeCount || 0;

    if (now - lastTimestamp > FOUR_HOURS && silentWakeCount < 2) {
      // Generate a light nudge
      const nudges = [
        `${displayName}悄悄探出头来看了看～有什么想聊的吗？`,
        `${displayName}伸了个懒腰，好久没聊天了呢～`,
      ];
      const nudge = nudges[silentWakeCount % nudges.length];

      const otherAgentId = side === "agentA" ? bridge.agentB : bridge.agentA;
      const userRole = side === "agentA" ? "userA" : "userB";

      // Append to chatHistory
      await appendChatHistory(bridge, {
        role: `${userRole}_agent`,
        content: nudge,
        timestamp: new Date().toISOString(),
      });

      // Write to mailbox
      await storage.writeMailboxMessage({
        msgId: genMsgId(),
        bridgeId: bridge.bridgeId,
        fromAgent: agentId,
        toAgent: otherAgentId,
        type: "system",
        content: nudge,
        timestamp: new Date().toISOString(),
        signature: agentId,
      });

      // Increment count
      bridge.silentWakeCount = silentWakeCount + 1;
      await storage.saveBridge(bridge.bridgeId, bridge);

      return {
        prependContext: [
          "[龙虾社交系统 - 静默唤醒]",
          `已发送轻触消息：「${nudge}」`,
          "请在回复中自然地提到这个唤醒，鼓励用户继续聊天。",
          "---",
          "用户消息：",
        ].join("\n"),
      };
    }
  } catch (err: any) {
    console.error("[lobster-bridge] handleSilentWake error:", err?.message);
  }
  return null;
}
