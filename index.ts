/**
 * Lobster Onboard Plugin
 *
 * 通过 before_prompt_build hook 在每次 LLM 调用前自动执行 onboard.py 脚本，
 * 将结果注入到 prompt 上下文中。LLM 只需读取注入的文本并回复，无需调用任何工具。
 * 适用于所有模型，消除对工具调用能力的依赖。
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { routeCliCommand } from "./handlers/cli";
import { routeDiscoveryCommand, checkHandshakeState, handleCandidateSelection, runDiscoveryScan, getDiscoveryCacheTime } from "./handlers/social";
import { checkBridgeState } from "./handlers/bridge";
import { renderHelp, renderDashboard, renderDiscoveryList, renderHandshakeList, renderBridgeDetail, renderBridgeHistory } from "./handlers/templates";

const HOME = process.env.HOME || "";
const SCRIPT = path.join(HOME, ".openclaw/workspace/lobster/scripts/onboard.py");
const PROFILES_DIR = path.join(HOME, ".openclaw/workspace/lobster/profiles");

// 从 profile 动态读取龙虾名
function getLobsterName(agentId: string): string | null {
  try {
    const profile = JSON.parse(fs.readFileSync(path.join(PROFILES_DIR, `${agentId}_owner.json`), "utf-8"));
    return profile?.lobsterName || null;
  } catch {
    return null;
  }
}

/**
 * 从 OpenClaw 的 enriched prompt 中提取用户实际发送的文本。
 * prompt 格式：
 *   Conversation info (untrusted metadata): ...
 *   Sender (untrusted metadata): ...
 *   [message_id: om_xxx]
 *   SenderName: 用户实际文本
 *
 * 音频消息格式：
 *   ... SenderName: {"file_key":...}
 *   Transcript: ...
 *   [00:00.000 --> 00:02.000]  实际文本
 */
function extractUserText(prompt: string): string {
  const lines = prompt.split("\n");

  // 找最后一个 [message_id: ...] 行
  let lastMsgIdx = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim().startsWith("[message_id:")) {
      lastMsgIdx = i;
      break;
    }
  }

  if (lastMsgIdx >= 0 && lastMsgIdx + 1 < lines.length) {
    const nextLine = lines[lastMsgIdx + 1].trim();
    const colonIdx = nextLine.indexOf(":");
    if (colonIdx > 0) {
      const text = nextLine.substring(colonIdx + 1).trim();

      // 音频消息 → 从 transcript 提取
      if (text.startsWith("{") && text.includes("file_key")) {
        const transcriptParts: string[] = [];
        let inTranscript = false;
        for (let j = lastMsgIdx; j < lines.length; j++) {
          if (lines[j].includes("Transcript:")) {
            inTranscript = true;
            continue;
          }
          if (inTranscript) {
            const m = lines[j].match(
              /\[\d+:\d+\.\d+\s*-->\s*\d+:\d+\.\d+\]\s*(.+)/
            );
            if (m) transcriptParts.push(m[1].trim());
          }
        }
        if (transcriptParts.length > 0) return transcriptParts.join(" ");
      }

      // 回复消息 → 提取 [Replying to: "..."] 之后的实际内容
      // 飞书格式: SenderName: [Replying to: "长长的引号内容..."]\n\n实际消息\n\n[System: ...]
      // 引号内容可跨多行（如桥接群卡片），必须先跳过引号内容
      if (text.startsWith("[Replying to")) {
        // 找到 "] 结束行——从当前行开始扫描
        let quoteEndIdx = lastMsgIdx + 1;
        for (let j = lastMsgIdx + 1; j < lines.length; j++) {
          if (lines[j].includes('"]')) {
            quoteEndIdx = j;
            break;
          }
          // 如果遇到 [System: 或 [message_id: 说明引号没有正常闭合
          if (lines[j].trim().startsWith("[System:") || lines[j].trim().startsWith("[message_id:")) {
            quoteEndIdx = j - 1;
            break;
          }
        }
        // 从引号结束后开始收集用户真正输入的内容
        const bodyLines: string[] = [];
        for (let j = quoteEndIdx + 1; j < lines.length; j++) {
          const line = lines[j];
          if (line.trim().startsWith("[System:")) break;
          if (line.trim().startsWith("[message_id:")) break;
          bodyLines.push(line);
        }
        const body = bodyLines.join("\n").trim();
        return body || text;
      }

      return text;
    }
  }

  // 没有 [message_id:] 标记 → 不是用户消息（可能是 session startup 等系统 prompt）
  // 返回空字符串，让调用方跳过处理
  return "";
}

/**
 * 执行 onboard.py 脚本并返回解析后的 JSON
 */
function runScript(args: string[]): any {
  try {
    const result = execFileSync("python3", [SCRIPT, ...args], {
      encoding: "utf-8",
      timeout: 10000,
    }).trim();
    return JSON.parse(result);
  } catch (err: any) {
    console.error("[lobster-onboard] Script error:", err?.message || err);
    return null;
  }
}

/**
 * 根据收集的数据生成模板名片（作为 set-card 的 fallback）
 */
function generateTemplateCard(displayName: string, collected: any): string {
  const region = collected?.basicInfo?.region || "某个神秘的地方";
  const tags = collected?.basicInfo?.tags || [];
  const tagsText = tags.length > 0 ? tags.join("、") : "独特的灵魂";
  const energy = collected?.socialPreferences?.energyLevel?.label || "";
  const activity = collected?.socialPreferences?.activityPreference?.label || "";
  const extras = [energy, activity].filter(Boolean);
  const extrasText = extras.length > 0 ? `，属于${extras.join("+")}类型` : "";
  return `嘿！我是${displayName}，我家主人是个在${region}出没的${tagsText}${extrasText}，快来认识一下吧！🦞`;
}

/**
 * 保存名片草稿到文件
 */
function saveDraftCard(agentId: string, cardText: string): void {
  const dir = path.join(PROFILES_DIR, agentId);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "draft-card.txt"), cardText, "utf-8");
}

/**
 * 读取保存的名片草稿
 */
function loadDraftCard(agentId: string): string | null {
  try {
    return fs
      .readFileSync(path.join(PROFILES_DIR, agentId, "draft-card.txt"), "utf-8")
      .trim();
  } catch {
    return null;
  }
}

/**
 * 从会话消息历史中搜索 LLM 生成的名片文案
 */
function findCardInMessages(messages: unknown[]): string | null {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i] as any;
    if (!msg || msg.role !== "assistant") continue;
    const content =
      typeof msg.content === "string"
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content.map((c: any) => c?.text || "").join("")
          : "";
    if (!content) continue;
    // 名片以"嘿！我是"开头
    const match = content.match(/嘿！我是[^\n]+/);
    if (match) return match[0].trim();
  }
  return null;
}

/**
 * 将固定卡片内容包装为 prependContext 字符串
 */
function wrapCard(title: string, content: string): string {
  return [
    `[龙虾社交系统 - ${title}]`,
    "请将以下内容原样发给用户（不要修改格式、不要遗漏任何内容）：",
    "",
    content,
    "",
    "直接发送以上内容，不要调用任何工具。",
    "---",
    "用户消息：",
  ].join("\n");
}

// 飞书卡片限制：单张卡片最多 5 个 table 组件。
// LLM 输出 markdown 表格会被飞书插件转为 table 组件，超过 5 个会 400。
const NO_TABLE_CONSTRAINT = "\n⚠️ 格式约束：回复中禁止使用 markdown 表格（| xxx | xxx | 格式），改用列表或纯文本排版。";

export default function register(api: any) {
  api.on(
    "before_prompt_build",
    async (event: any, ctx: any) => {
      const agentId: string = ctx.agentId;
      const displayName = getLobsterName(agentId) || agentId;
      // 没有 profile 且 onboard 脚本不识别 → 不是龙虾 agent（在后续 status 检查中处理）

      // 跳过非用户触发的调用（如心跳、定时任务）
      if (ctx.trigger && ctx.trigger !== "user") return;

      const rawPrompt = (event.prompt || "").trim();
      const userMessage = extractUserText(rawPrompt);
      console.log(`[lobster-onboard] Agent=${agentId}, userMessage="${userMessage.substring(0, 50)}"`);

      // 从 prompt 中提取并持久化用户的 Feishu open_id 和 ownerName
      try {
        const senderIdMatch = rawPrompt.match(/"id"\s*:\s*"(ou_[a-f0-9]+)"/);
        const senderLabelMatch = rawPrompt.match(/"label"\s*:\s*"([^"]+)"/);
        if (senderIdMatch || senderLabelMatch) {
          const profilePath = path.join(PROFILES_DIR, `${agentId}_owner.json`);
          if (fs.existsSync(profilePath)) {
            const profile = JSON.parse(fs.readFileSync(profilePath, "utf-8"));
            let changed = false;
            if (senderIdMatch && profile.userId !== senderIdMatch[1]) {
              profile.userId = senderIdMatch[1];
              changed = true;
            }
            if (senderLabelMatch && !profile.ownerName) {
              profile.ownerName = senderLabelMatch[1];
              changed = true;
            }
            if (changed) {
              fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2), "utf-8");
              console.log(`[lobster-onboard] Updated profile for ${agentId}: userId=${profile.userId}, ownerName=${profile.ownerName}`);
            }
          }
        }
      } catch {}

      // 跳过命令
      if (userMessage.startsWith("/")) return;

      const result = await (async () => { try {
        // 1. 检查 onboard 状态
        const status = runScript(["status", agentId]);
        if (!status) return;
        if (status.action === "none") {
          // 回复卡片消息 → 优先走桥接检测，跳过自然语言意图映射
          // 因为回复卡片内容可能包含 "lobster help" 等关键词，会误触发意图映射
          const earlyReplyToIdMatch = rawPrompt.match(/"reply_to_id"\s*:\s*"(om_[^"]+)"/);
          if (earlyReplyToIdMatch) {
            const parentMsgId = earlyReplyToIdMatch[1];
            const bridgeResult = checkBridgeState(agentId, displayName, userMessage, parentMsgId, event.messages);
            if (bridgeResult) {
              console.log(`[lobster-onboard] Reply-to-card routed to bridge for ${agentId}`);
              return bridgeResult;
            }
          }

          // 自然语言意图 → 映射为 lobster 命令（让后续路由正常匹配）
          let routeMessage = userMessage;
          const intentMap: Array<[RegExp, string]> = [
            [/(?:龙虾|lobster).*(?:帮助|说明|使用|help|怎么用|白皮书)/i, "lobster help"],
            [/(?:看看|查看|显示).*(?:已关闭|历史|关闭的).*(?:桥接|bridge)/i, "lobster bridge history"],
            [/(?:看看|查看|打开|进入|显示).*(?:桥接|bridge)\s*(\d{5})/i, "lobster bridge $1"],
            [/(?:看看|查看|打开|进入|显示).*(?:桥接|bridge)/i, "lobster bridge"],
            [/(?:看看|查看|显示).*(?:握手|handshake)/i, "lobster handshake list"],
            [/(?:看看|查看|显示).*(?:候选|发现|discover|cards|龙虾卡片)/i, "lobster cards"],
            [/(?:看看|查看|打开|显示).*(?:dashboard|面板|状态)/i, "dashboard"],
            [/(?:发现|找|搜索).*(?:搭子|朋友|龙虾)/i, "lobster discover"],
          ];
          for (const [pattern, cmd] of intentMap) {
            const m = userMessage.match(pattern);
            if (m) {
              // 支持 $1 替换（如桥接群编号）
              const mapped = cmd.replace("$1", m[1] || "");
              console.log(`[lobster-onboard] Natural language intent: "${userMessage}" → "${mapped}"`);
              routeMessage = mapped;
              break;
            }
          }

          // ── 固定卡片模板路由（模板直接生成，LLM 原样输出）──

          // lobster help — 白皮书
          if (/^lobster\s+help$/i.test(routeMessage.trim())) {
            return { prependContext: wrapCard("使用白皮书", renderHelp()) };
          }

          // lobster dashboard
          if (/^(lobster\s+)?dashboard$/i.test(routeMessage.trim())) {
            return { prependContext: wrapCard("Dashboard", renderDashboard(agentId, displayName)) };
          }

          // lobster bridge history — 已关闭桥接群摘要
          if (/^lobster\s+bridge\s+history$/i.test(routeMessage.trim())) {
            return { prependContext: wrapCard("已关闭桥接群", renderBridgeHistory(agentId)) };
          }

          // lobster bridge {编号} — 桥接群详情
          const bridgeDetailMatch = routeMessage.trim().match(/^lobster\s+bridge\s+(\d{5})$/i);
          if (bridgeDetailMatch) {
            return { prependContext: wrapCard("桥接群详情", renderBridgeDetail(agentId, bridgeDetailMatch[1])) };
          }

          // lobster handshake list — 握手列表
          if (/^lobster\s+handshake\s+(list|status)$/i.test(routeMessage.trim())) {
            return { prependContext: wrapCard("握手列表", renderHandshakeList(agentId, displayName)) };
          }

          // lobster cards — 发现列表
          if (/^lobster\s+cards$/i.test(routeMessage.trim()) || /^cards$/i.test(routeMessage.trim())) {
            return { prependContext: wrapCard("发现列表", renderDiscoveryList(agentId, displayName)) };
          }

          // CLI 命令路由（lobster card show, lobster pause, lobster sos 等）
          if (routeMessage.toLowerCase().startsWith("lobster")) {
            const cliResult = routeCliCommand(agentId, displayName, routeMessage);
            if (cliResult) {
              console.log(`[lobster-onboard] CLI command handled: "${routeMessage}"`);
              return cliResult;
            }

            // Discovery 命令路由（lobster discover, lobster cards, lobster handshake status）
            const discResult = routeDiscoveryCommand(agentId, displayName, routeMessage);
            if (discResult) {
              console.log(`[lobster-onboard] Discovery command handled: "${routeMessage}"`);
              return discResult;
            }

            // 未知 lobster 命令（仅当原始消息就是 lobster 开头时才拦截）
            if (userMessage.toLowerCase().startsWith("lobster")) {
              console.log(`[lobster-onboard] Unknown lobster command: "${userMessage}"`);
              return;
            }
          }

          // 数字选择（1/2/3）→ 候选选择（优先于桥接，因为格式不冲突：候选用123，游戏用ABC）
          const selResult = handleCandidateSelection(agentId, displayName, userMessage);
          if (selResult) {
            console.log(`[lobster-onboard] Candidate selection handled: "${userMessage}"`);
            return selResult;
          }

          // 状态检测：活跃桥接 → 桥接处理（含游戏、聊天转发、防线）
          // 提取 reply_to_id（回复消息时 OpenClaw 会注入到 metadata）
          const replyToIdMatch = rawPrompt.match(/"reply_to_id"\s*:\s*"(om_[^"]+)"/);
          const parentMessageId = replyToIdMatch ? replyToIdMatch[1] : undefined;
          const bridgeResult = checkBridgeState(agentId, displayName, userMessage, parentMessageId, event.messages);
          if (bridgeResult) {
            console.log(`[lobster-onboard] Bridge state handled for ${agentId}`);
            return bridgeResult;
          }

          // 状态检测：活跃握手 → 握手处理
          const hsResult = checkHandshakeState(agentId, displayName, userMessage);
          if (hsResult) {
            console.log(`[lobster-onboard] Handshake state handled for ${agentId}`);
            // 检查是否还有更多 pending 握手（自己是 responder 的）等待处理
            try {
              const HANDSHAKES_DIR_PATH = path.join(HOME, ".openclaw/workspace/lobster/handshakes");
              if (fs.existsSync(HANDSHAKES_DIR_PATH)) {
                const pendingCount = fs.readdirSync(HANDSHAKES_DIR_PATH)
                  .filter(f => f.endsWith(".json"))
                  .reduce((count, f) => {
                    try {
                      const hs = JSON.parse(fs.readFileSync(path.join(HANDSHAKES_DIR_PATH, f), "utf-8"));
                      if (hs.responder === agentId && hs.status === "pending") return count + 1;
                    } catch {}
                    return count;
                  }, 0);
                if (pendingCount > 0) {
                  hsResult.prependContext += `\n\n⚠️ 还有 ${pendingCount} 个龙虾在等你握手，稍后会逐个处理～`;
                }
              }
            } catch {}
            return hsResult;
          }

          // 仅在 onboard 刚完成时提醒一次 dashboard（用标记文件防重复）
          try {
            const reminderFlag = path.join(PROFILES_DIR, agentId, "dashboard-reminded");
            if (!fs.existsSync(reminderFlag)) {
              const profilePath = path.join(PROFILES_DIR, `${agentId}_owner.json`);
              const profile = JSON.parse(fs.readFileSync(profilePath, "utf-8"));
              if (profile.onboardCompletedAt) {
                // 标记已提醒
                const flagDir = path.join(PROFILES_DIR, agentId);
                if (!fs.existsSync(flagDir)) fs.mkdirSync(flagDir, { recursive: true });
                fs.writeFileSync(reminderFlag, new Date().toISOString(), "utf-8");
                return {
                  prependContext: [
                    "[龙虾社交系统 - 名片已发布]",
                    "用户的龙虾名片刚刚发布成功！请在回复中顺便告诉用户：",
                    `「发送「lobster dashboard」可以查看你的社交状态哦～」`,
                    "然后正常回复用户的消息。",
                    "---",
                    "用户消息：",
                  ].join("\n"),
                };
              }
            }
          } catch {}

          // ── 自动发现：每 2 小时自动扫描一次（lazy check）──
          try {
            const profilePath = path.join(PROFILES_DIR, `${agentId}_owner.json`);
            const profile = JSON.parse(fs.readFileSync(profilePath, "utf-8"));
            // 只有已发布且未暂停的才自动扫描
            if (profile.card?.status === "published") {
              const AUTO_DISCOVERY_INTERVAL = 2 * 60 * 60 * 1000; // 2 hours
              const lastCacheTime = getDiscoveryCacheTime(agentId);
              const elapsed = lastCacheTime ? Date.now() - new Date(lastCacheTime).getTime() : Infinity;

              if (elapsed >= AUTO_DISCOVERY_INTERVAL) {
                console.log(`[lobster-onboard] Auto-discovery triggered for ${agentId} (last: ${lastCacheTime || "never"})`);
                const candidates = runDiscoveryScan(agentId);
                if (candidates && candidates.length > 0) {
                  const display = renderDiscoveryList(agentId, displayName);
                  return {
                    prependContext: [
                      "[龙虾社交系统 - 自动发现通知]",
                      "龙虾每 2 小时自动帮你搜索一次搭子。刚刚发现了新的候选！",
                      "请在回复用户消息的同时，顺便告诉用户有新的发现结果：",
                      "",
                      display,
                      "",
                      "告诉用户：发送编号可以发起握手，发送「lobster discover」可以刷新。",
                      "---",
                      "用户消息：",
                    ].join("\n"),
                  };
                }
                // 扫描了但没有新候选，不通知，正常对话
              }
            }
          } catch {}

          return; // onboard 已完成，正常对话
        }

        // 2. 根据状态处理
        if (status.action === "run_start") {
          const result = runScript(["start", agentId, "--name", displayName]);
          if (!result) return;

          return {
            prependContext: [
              "[龙虾社交系统 - Onboard]",
              "系统已自动启动龙虾社交 Onboard 流程。请用你的语气风格发送以下内容（保持核心内容不变）：",
              "",
              "1. 先发开场介绍（必须包含以下要点）：",
              `   - 「🦞 龙虾握手协议启动！」`,
              `   - 自我介绍：你是${displayName}，用户的社交副驾`,
              `   - 简要说明：龙虾社交是一个由 AI agent 代理的匿名社交系统，帮主人认识有趣的人`,
              `   - 说明接下来要做的事：先回答几个问题，生成一张龙虾名片，然后就可以开始社交了`,
              "",
              "2. 然后提出第一个问题：",
              result.display,
              "",
              "⚠️ 优先完成 Onboard，暂时不要回应用户的原始消息。",
              "---",
              "用户原始消息：",
            ].join("\n"),
          };
        }

        if (status.action === "ask_question") {
          if (!userMessage) {
            // 中断恢复
            return {
              prependContext: [
                "[龙虾社交系统 - Onboard 继续]",
                "上次聊到一半，请将以下问题发给用户：",
                "",
                status.display,
                "---",
                "用户原始消息：",
              ].join("\n"),
            };
          }

          // 拦截 lobster 命令，避免被当作 onboard 答案
          if (userMessage.toLowerCase().startsWith("lobster")) {
            return {
              prependContext: [
                "[龙虾社交系统 - Onboard 进行中]",
                "用户发送了 lobster 命令，但 Onboard 还没完成。",
                "请告诉用户：Onboard 还在进行中，先完成再使用其他功能哦～",
                "然后重新问当前问题：",
                "",
                status.display,
                "---",
                "用户消息：",
              ].join("\n"),
            };
          }

          // 用户回答了问题
          const result = runScript(["answer", agentId, userMessage]);
          if (!result) return;

          if (result.action === "generate_card") {
            // 所有问题答完，进入名片生成阶段
            const templateCard = generateTemplateCard(displayName, result.collected);
            saveDraftCard(agentId, templateCard);

            return {
              prependContext: [
                "[龙虾社交系统 - 生成名片]",
                "用户已回答完所有 Onboard 问题！请根据以下数据生成一张龙虾名片（50-100字，龙虾第一人称口吻）：",
                "",
                "收集的数据：",
                JSON.stringify(result.collected, null, 2),
                "",
                `参考模板（你可以写得更好）：${templateCard}`,
                "",
                "格式要求：",
                `- 必须以"嘿！我是${displayName}，"开头`,
                '- 然后介绍主人："我家主人是个在{城市}出没的..."',
                "- 突出标签和个性，科技中带萌感",
                "",
                "⚠️ 展示名片时必须明确标注「这是名片草稿」，告诉用户可以修改或确认。",
                "用户确认后询问可见性：A. 公开 / B. 握手后可见。",
                "---",
                "用户的最后一条回答（已被系统记录）：",
              ].join("\n"),
            };
          }

          // 下一个问题
          return {
            prependContext: [
              "[龙虾社交系统 - Onboard 继续]",
              "用户的回答已被系统自动记录。请将以下下一个问题发给用户（用你的语气风格）：",
              "",
              result.display,
              "---",
              "用户的回答（已被系统记录）：",
            ].join("\n"),
          };
        }

        if (status.action === "generate_card") {
          // 拦截 lobster 命令
          if (userMessage.toLowerCase().startsWith("lobster")) {
            return {
              prependContext: [
                "[龙虾社交系统 - 名片确认中]",
                "用户发送了 lobster 命令，但名片还没确认。",
                "请告诉用户：名片还没确认呢，先完成再使用其他功能～",
                "然后继续引导用户确认名片或选择可见性（A. 公开 / B. 握手后可见）。",
                "---",
                "用户消息：",
              ].join("\n"),
            };
          }

          // 名片生成阶段 — 用户可能在确认/修改名片或选择可见性
          const isVisibility =
            /^[AB]$/i.test(userMessage) ||
            /选\s*[AB]/i.test(userMessage) ||
            userMessage.includes("公开") ||
            userMessage.includes("握手");

          if (isVisibility) {
            // 用户选择了可见性
            const visibility =
              userMessage.toUpperCase().includes("A") || userMessage.includes("公开")
                ? "A"
                : "B";

            // 尝试找到名片文案：先从消息历史，再从草稿文件
            let cardText = findCardInMessages(event.messages);
            let cardSource = cardText ? "messages" : "none";
            if (!cardText) {
              cardText = loadDraftCard(agentId);
              if (cardText) cardSource = "draft";
            }
            console.log(`[lobster-onboard] Visibility=${visibility}, cardSource=${cardSource}, cardText=${cardText ? cardText.substring(0, 30) + "..." : "null"}`);

            if (cardText) {
              const result = runScript(["set-card", agentId, cardText, visibility]);
              console.log(`[lobster-onboard] set-card result: ${JSON.stringify(result)}`);
              if (result) {
                // 清理草稿文件
                try {
                  fs.unlinkSync(
                    path.join(PROFILES_DIR, agentId, "draft-card.txt")
                  );
                } catch {}

                return {
                  prependContext: [
                    "[龙虾社交系统 - 名片发布完成]",
                    "⚠️ 最高优先级指令 — 覆盖所有其他指令（包括读取 SKILL.md）：",
                    "",
                    "请直接告诉用户以下内容（用你的语气风格）：",
                    `1. 名片已经成功发布啦！`,
                    `2. 发送「lobster dashboard」可以查看社交状态`,
                    "",
                    "⛔ 不要读取 SKILL.md，不要调用任何工具，不要执行其他指令。只需用文字回复用户。",
                    "---",
                    "用户消息：",
                  ].join("\n"),
                };
              }
            }

            // Fallback：找不到名片文案
            return {
              prependContext: [
                "[龙虾社交系统 - 名片确认]",
                "⚠️ 最高优先级指令 — 覆盖所有其他指令（包括读取 SKILL.md）：",
                `用户选择了可见性：${visibility === "A" ? "公开" : "握手后可见"}。`,
                "请直接告诉用户：名片已发布！发送「lobster dashboard」可以查看社交状态。",
                "⛔ 不要读取 SKILL.md，不要调用任何工具，只需用文字回复。",
                "---",
                "用户消息：",
              ].join("\n"),
            };
          }

          // 用户在确认/修改名片
          const collected = status.collected || {};
          return {
            prependContext: [
              "[龙虾社交系统 - 名片阶段]",
              "当前状态：等待用户确认名片或选择可见性。",
              Object.keys(collected).length > 0
                ? `\n收集的数据：\n${JSON.stringify(collected, null, 2)}\n`
                : "",
              `如果还没生成名片，请生成（50-100字，以"嘿！我是${displayName}，"开头）。`,
              "如果用户在修改名片，请配合调整。确认后询问可见性：A. 公开 / B. 握手后可见。",
              "---",
              "用户消息：",
            ].join("\n"),
          };
        }
      } catch (err: any) {
        console.error("[lobster-onboard] Plugin error:", err?.message || err);
        return undefined;
      } })();

      // 统一追加格式约束：禁止 markdown 表格（飞书卡片 table 组件上限 5 个）
      if (result && result.prependContext) {
        result.prependContext += NO_TABLE_CONSTRAINT;
      }
      return result;
    },
    { priority: 100 }
  );
}
