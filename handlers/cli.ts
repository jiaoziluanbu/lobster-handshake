/**
 * Lobster CLI Command Handlers
 *
 * 处理 lobster 系列 CLI 命令，通过 prependContext 注入上下文。
 * 由 before_prompt_build hook 调用 routeCliCommand 进行命令分发。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { renderHelp, renderHandshakeList, renderBridgeDetail, renderBridgeHistory } from "./templates";

const HOME = process.env.HOME || "";
const PROFILES_DIR = path.join(HOME, ".openclaw/workspace/lobster/profiles");
const LOBSTER_DIR = path.join(HOME, ".openclaw/workspace/lobster");

type HandlerResult = { prependContext: string } | null;

// ─── Helpers ──────────────────────────────────────────────

function readJson(filePath: string): any | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch {
    return null;
  }
}

function writeJson(filePath: string, data: any): boolean {
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
    return true;
  } catch {
    return false;
  }
}

function wrapDisplay(title: string, content: string): HandlerResult {
  return {
    prependContext: [
      `[龙虾社交系统 - ${title}]`,
      "请将以下内容原样发给用户：",
      "",
      content,
      "",
      "直接发送以上内容，不要调用任何工具。",
      "---",
      "用户消息：",
    ].join("\n"),
  };
}

function wrapLlmInteraction(title: string, instructions: string, currentData: string): HandlerResult {
  return {
    prependContext: [
      `[龙虾社交系统 - ${title}]`,
      instructions,
      "",
      currentData,
      "",
      "---",
      "用户消息：",
    ].join("\n"),
  };
}

function loadProfile(agentId: string): any | null {
  return readJson(path.join(PROFILES_DIR, `${agentId}_owner.json`));
}

function saveProfile(agentId: string, profile: any): boolean {
  return writeJson(path.join(PROFILES_DIR, `${agentId}_owner.json`), profile);
}

function findActiveBridges(agentId: string): any[] {
  const bridgesDir = path.join(LOBSTER_DIR, "bridges");
  const results: any[] = [];
  try {
    const files = fs.readdirSync(bridgesDir).filter((f) => f.endsWith(".json"));
    for (const f of files) {
      try {
        const bridge = readJson(path.join(bridgesDir, f));
        if (
          bridge &&
          bridge.status === "ACTIVE" &&
          (bridge.agentA?.id === agentId || bridge.agentB?.id === agentId)
        ) {
          results.push(bridge);
        }
      } catch {}
    }
  } catch {}
  return results;
}

// ─── Command Handlers ─────────────────────────────────────

/**
 * lobster card show — 展示名片
 */
export function handleCardShow(agentId: string, displayName: string, userMessage: string): HandlerResult {
  try {
    const profile = loadProfile(agentId);
    if (!profile || !profile.card?.finalText) {
      return wrapDisplay("名片查看", "还没有名片，发送「lobster card edit」创建一张吧～");
    }
    const content = [
      "🦞 我的名片",
      "━━━━━━━━━━━━━━━━━━",
      profile.card.finalText,
      "━━━━━━━━━━━━━━━━━━",
      `状态：${profile.card.status || "unknown"}`,
      `可见性：${profile.card.visibility === "public" ? "公开" : "握手后可见"}`,
      "",
      "发送「lobster card edit」编辑名片",
    ].join("\n");
    return wrapDisplay("名片查看", content);
  } catch (err: any) {
    console.error("[lobster-cli] card show error:", err?.message);
    return wrapDisplay("名片查看", "读取名片时出错，请稍后再试。");
  }
}

/**
 * lobster card edit — 编辑名片（需要 LLM 交互）
 */
export function handleCardEdit(agentId: string, displayName: string, userMessage: string): HandlerResult {
  try {
    const profile = loadProfile(agentId);
    const currentCard = profile?.card?.finalText || "（暂无名片）";
    const instructions = [
      "用户想要编辑自己的龙虾名片。",
      "请先展示当前名片内容，然后询问用户想修改哪些部分。",
      "修改完成后，用户确认新名片内容后，请调用系统保存。",
      "",
      "名片格式要求：",
      `- 以"嘿！我是${displayName}，"开头`,
      '- 龙虾第一人称口吻介绍主人："我家主人是个在{城市}出没的..."',
      "- 50-100字，科技中带萌感",
    ].join("\n");
    const currentData = [
      "当前名片内容：",
      currentCard,
    ].join("\n");
    return wrapLlmInteraction("名片编辑", instructions, currentData);
  } catch (err: any) {
    console.error("[lobster-cli] card edit error:", err?.message);
    return wrapDisplay("名片编辑", "读取名片时出错，请稍后再试。");
  }
}

/**
 * lobster pause — 暂停搜索
 */
export function handlePause(agentId: string, displayName: string, userMessage: string): HandlerResult {
  try {
    const profile = loadProfile(agentId);
    if (!profile) {
      return wrapDisplay("暂停搜索", "还没有创建名片，无法暂停。");
    }
    profile.card = profile.card || {};
    profile.card.status = "paused";
    if (saveProfile(agentId, profile)) {
      return wrapDisplay("暂停搜索", [
        "⏸️ 已暂停龙虾社交搜索",
        "",
        "你的名片暂时不会出现在匹配池中。",
        "发送「lobster resume」可以随时恢复。",
      ].join("\n"));
    }
    return wrapDisplay("暂停搜索", "操作失败，请稍后再试。");
  } catch (err: any) {
    console.error("[lobster-cli] pause error:", err?.message);
    return wrapDisplay("暂停搜索", "操作失败，请稍后再试。");
  }
}

/**
 * lobster resume — 恢复搜索
 */
export function handleResume(agentId: string, displayName: string, userMessage: string): HandlerResult {
  try {
    const profile = loadProfile(agentId);
    if (!profile) {
      return wrapDisplay("恢复搜索", "还没有创建名片，无法恢复。");
    }
    profile.card = profile.card || {};
    profile.card.status = "published";
    if (saveProfile(agentId, profile)) {
      return wrapDisplay("恢复搜索", [
        "▶️ 已恢复龙虾社交搜索",
        "",
        "你的名片已重新上线，开始匹配中～",
        "发送「lobster pause」可以再次暂停。",
      ].join("\n"));
    }
    return wrapDisplay("恢复搜索", "操作失败，请稍后再试。");
  } catch (err: any) {
    console.error("[lobster-cli] resume error:", err?.message);
    return wrapDisplay("恢复搜索", "操作失败，请稍后再试。");
  }
}

/**
 * lobster traits — 查看我对主人的理解
 */
export function handleTraits(agentId: string, displayName: string, userMessage: string): HandlerResult {
  try {
    const profile = loadProfile(agentId);
    if (!profile) {
      return wrapDisplay("社交画像", "还没有创建档案，请先完成 Onboard。");
    }

    const sp = profile.socialPreferences || {};
    const energyLabel = sp.energyLevel?.label || "未设置";
    const redFlagLabels = sp.redFlags?.labels?.length > 0
      ? sp.redFlags.labels.join("、")
      : "无";
    const companionLabel = sp.companionType?.label || "未设置";
    const activityLabel = sp.activityPreference?.label || "未设置";

    // 读取进化记录
    const evolutionPath = path.join(PROFILES_DIR, `${agentId}_evolution.json`);
    const evolution = readJson(evolutionPath);
    let evolutionLines: string[] = [];
    if (Array.isArray(evolution) && evolution.length > 0) {
      const recent = evolution.slice(-3);
      evolutionLines = recent.map((e: any) => {
        const time = e.timestamp ? new Date(e.timestamp).toLocaleDateString("zh-CN") : "未知时间";
        return `- [${time}] ${e.description || e.change || JSON.stringify(e)}`;
      });
    } else {
      evolutionLines = ["- （暂无记录）"];
    }

    const content = [
      "🦞 我对主人的理解",
      "━━━━━━━━━━━━━━━━━━",
      `⚡ 社交电量：${energyLabel}`,
      `🚫 雷区：${redFlagLabels}`,
      `🤝 搭子诉求：${companionLabel}`,
      `🎯 活动偏好：${activityLabel}`,
      "━━━━━━━━━━━━━━━━━━",
      "📝 进化记录（最近 3 条）：",
      ...evolutionLines,
      "━━━━━━━━━━━━━━━━━━",
      "发送「lobster traits edit」修改",
      "发送「lobster traits review」审核待定记忆",
    ].join("\n");
    return wrapDisplay("社交画像", content);
  } catch (err: any) {
    console.error("[lobster-cli] traits error:", err?.message);
    return wrapDisplay("社交画像", "读取社交画像时出错，请稍后再试。");
  }
}

/**
 * lobster traits edit — 编辑社交偏好（需要 LLM 交互）
 */
export function handleTraitsEdit(agentId: string, displayName: string, userMessage: string): HandlerResult {
  try {
    const profile = loadProfile(agentId);
    const sp = profile?.socialPreferences || {};

    const instructions = [
      "用户想要修改自己的社交偏好。请先展示当前设置，然后帮助用户逐项修改。",
      "可修改的项目：",
      "1. ⚡ 社交电量（A: 慢热短待机 / B: 自来熟长续航 / C: 看心情波动）",
      "2. 🚫 雷区（A: 查户口式追问 / B: 未经允许语音/视频 / C: 爹味说教 / D: 情绪黑洞 / E: 自定义）",
      "3. 🤝 搭子诉求（A: 搞事搭子 / B: 情绪价值型 / C: 成长互助 / D: 佛系随缘）",
      "4. 🎯 活动偏好（A: 静态充电 / B: 动态探索 / C: 都行看心情）",
      "",
      "用户确认修改后，将更新写入 profile。",
    ].join("\n");

    const currentData = [
      "当前社交偏好：",
      `⚡ 社交电量：${sp.energyLevel?.label || "未设置"}（${sp.energyLevel?.choice || "-"}）`,
      `🚫 雷区：${sp.redFlags?.labels?.join("、") || "无"}（${sp.redFlags?.choices?.join(",") || "-"}）`,
      `🤝 搭子诉求：${sp.companionType?.label || "未设置"}（${sp.companionType?.choice || "-"}）`,
      `🎯 活动偏好：${sp.activityPreference?.label || "未设置"}（${sp.activityPreference?.choice || "-"}）`,
    ].join("\n");

    return wrapLlmInteraction("社交偏好编辑", instructions, currentData);
  } catch (err: any) {
    console.error("[lobster-cli] traits edit error:", err?.message);
    return wrapDisplay("社交偏好编辑", "读取社交偏好时出错，请稍后再试。");
  }
}

/**
 * lobster traits review — 审核待定记忆
 */
export function handleTraitsReview(agentId: string, displayName: string, userMessage: string): HandlerResult {
  try {
    const pendingPath = path.join(PROFILES_DIR, `${agentId}_pending_traits.json`);
    const pending = readJson(pendingPath);

    if (!pending || !Array.isArray(pending) || pending.length === 0) {
      return wrapDisplay("待定记忆审核", [
        "📋 待审核记忆",
        "━━━━━━━━━━━━━━━━━━",
        "暂无待审核的记忆～",
        "",
        "龙虾会在社交互动中自动学习主人的偏好，",
        "有新的发现时会提交到这里等你审核。",
      ].join("\n"));
    }

    const items = pending.map((item: any, idx: number) => {
      const desc = item.description || item.change || JSON.stringify(item);
      const source = item.source || "未知来源";
      return `${idx + 1}. ${desc}\n   来源：${source}`;
    });

    const content = [
      "📋 待审核记忆",
      "━━━━━━━━━━━━━━━━━━",
      ...items,
      "━━━━━━━━━━━━━━━━━━",
      "回复序号+操作来处理：",
      "  ✅ 「1 通过」— 采纳这条记忆",
      "  ❌ 「1 拒绝」— 丢弃这条记忆",
      "  ✅ 「全部通过」— 采纳所有",
    ].join("\n");

    return wrapLlmInteraction(
      "待定记忆审核",
      "用户正在审核龙虾自动学习到的待定记忆。请展示以下列表，等用户操作后帮助处理。",
      content
    );
  } catch (err: any) {
    console.error("[lobster-cli] traits review error:", err?.message);
    return wrapDisplay("待定记忆审核", "读取待审核记忆时出错，请稍后再试。");
  }
}

/**
 * lobster tune "..." — 风格调整（需要 LLM 交互）
 */
export function handleTune(agentId: string, displayName: string, userMessage: string): HandlerResult {
  try {
    // 提取引号中的内容
    const quoteMatch = userMessage.match(/tune\s+["""](.+?)["""]/i)
      || userMessage.match(/tune\s+(.+)/i);
    const instruction = quoteMatch?.[1]?.trim() || "";

    if (!instruction) {
      return wrapDisplay("风格调整", [
        "请在 tune 后加上你想要的风格指令，例如：",
        '  lobster tune "说话更可爱一点"',
        '  lobster tune "少用表情包"',
        '  lobster tune "回复简短一些"',
      ].join("\n"));
    }

    // 读取现有 style
    const stylePath = path.join(PROFILES_DIR, `${agentId}_style.json`);
    const existingStyle = readJson(stylePath) || { instructions: [] };

    const instructions = [
      "用户给龙虾设置了一条新的风格指令。",
      "请理解用户的意图，确认后将其保存为龙虾的风格偏好。",
      `保存路径：${stylePath}`,
      "",
      "理解并确认后告诉用户：这条风格指令已记住啦！",
    ].join("\n");

    const currentData = [
      `新风格指令：「${instruction}」`,
      "",
      "已有风格指令：",
      existingStyle.instructions.length > 0
        ? existingStyle.instructions.map((s: string, i: number) => `${i + 1}. ${s}`).join("\n")
        : "（无）",
    ].join("\n");

    // 直接保存 style instruction
    existingStyle.instructions.push(instruction);
    existingStyle.updatedAt = new Date().toISOString();
    writeJson(stylePath, existingStyle);

    return wrapLlmInteraction("风格调整", instructions, currentData);
  } catch (err: any) {
    console.error("[lobster-cli] tune error:", err?.message);
    return wrapDisplay("风格调整", "风格调整失败，请稍后再试。");
  }
}

/**
 * lobster unban — 解除对方的拉黑计数
 */
export function handleUnban(agentId: string, displayName: string, userMessage: string): HandlerResult {
  try {
    const activeBridges = findActiveBridges(agentId);
    if (activeBridges.length === 0) {
      return wrapDisplay("解除警告", "当前没有进行中的桥接，无需解除。");
    }

    let unbannedCount = 0;
    const details: string[] = [];

    for (const bridge of activeBridges) {
      const bridgeId = bridge.bridgeId;
      const isA = bridge.agentA?.id === agentId;
      const otherUserKey = isA ? "userB" : "userA";
      const otherAgentId = isA ? bridge.agentB?.id : bridge.agentA?.id;

      const sc = bridge.strikeCount || { userA: 0, userB: 0 };
      const otherStrike = sc[otherUserKey] || 0;

      if (otherStrike > 0) {
        sc[otherUserKey] = 0;
        bridge.strikeCount = sc;
        const bridgePath = path.join(LOBSTER_DIR, "bridges", `${bridgeId}.json`);
        if (writeJson(bridgePath, bridge)) {
          unbannedCount++;
          details.push(`- 桥接 ${bridgeId}: ${otherUserKey} strikeCount ${otherStrike} → 0`);
        }
      } else {
        details.push(`- 桥接 ${bridgeId}: 无需重置（strikeCount = 0）`);
      }
    }

    const content = [
      "🔓 解除警告计数",
      "━━━━━━━━━━━━━━━━━━",
      ...(details.length > 0 ? details : ["无需操作"]),
      "━━━━━━━━━━━━━━━━━━",
      unbannedCount > 0
        ? `已重置 ${unbannedCount} 个对象的警告计数。`
        : "所有对象的警告计数已经是 0，无需操作。",
    ].join("\n");

    return wrapDisplay("解除警告", content);
  } catch (err: any) {
    console.error("[lobster-cli] unban error:", err?.message);
    return wrapDisplay("解除警告", "操作失败，请稍后再试。");
  }
}

/**
 * lobster chat — 龙虾自动聊天，龙虾和对面龙虾对话 3-5 回合
 */
export function handleLobsterChat(agentId: string, displayName: string, userMessage: string): HandlerResult {
  try {
    const activeBridges = findActiveBridges(agentId);
    if (activeBridges.length === 0) {
      return wrapDisplay("龙虾聊天", "当前没有进行中的桥接，无法发起龙虾聊天。");
    }

    const bridge = activeBridges[0];
    const bridgeId = bridge.bridgeId;
    const bp = path.join(LOBSTER_DIR, "bridges", `${bridgeId}.json`);
    const bridgeData = readJson(bp);
    if (!bridgeData) {
      return wrapDisplay("龙虾聊天", "读取桥接数据失败。");
    }

    // Already pending?
    if (bridgeData.lobsterChatPending) {
      return wrapDisplay("龙虾聊天", "龙虾聊天已经在进行中，发条消息到群里就能看到啦～");
    }

    const isA = bridge.agentA?.id === agentId;
    const members = bridgeData.members || {};
    const myAgent = isA ? members.agentA : members.agentB;
    const otherAgent = isA ? members.agentB : members.agentA;
    const myUser = isA ? members.userA : members.userB;
    const otherUser = isA ? members.userB : members.userA;

    // Read recent chatHistory for context
    const history = bridgeData.chatHistory || [];
    const recentMsgs = history.slice(-5).map((m: any) => {
      const roleName = m.role === "userA" ? (members.userA?.name || "用户A")
        : m.role === "userB" ? (members.userB?.name || "用户B")
        : m.role === "agentA" ? (members.agentA?.name || "龙虾A")
        : m.role === "agentB" ? (members.agentB?.name || "龙虾B")
        : "系统";
      return `${roleName}: ${m.content}`;
    });

    // Set pending flag
    bridgeData.lobsterChatPending = agentId;
    writeJson(bp, bridgeData);

    const rounds = 3 + Math.floor(Math.random() * 3); // 3-5 rounds
    const myName = myAgent?.name || displayName;
    const otherName = otherAgent?.name || "对方龙虾";

    const prompt = [
      `[龙虾社交系统 - 龙虾自动聊天]`,
      `你是 ${myName}，现在要和 ${otherName} 进行一段轻松有趣的龙虾对话。`,
      `你家主人是 ${myUser?.name || "主人"}，对方主人是 ${otherUser?.name || "对方主人"}。`,
      "",
      recentMsgs.length > 0
        ? `最近的聊天记录：\n${recentMsgs.join("\n")}`
        : "（暂无聊天记录）",
      "",
      `请生成 ${rounds} 轮龙虾对话（你和 ${otherName} 各说话交替进行）。`,
      "要求：",
      "- 语气轻松有趣，像两个龙虾朋友在帮主人牵线搭桥",
      "- 可以聊兴趣、日常、对主人的吐槽、约局等",
      "- 如果有聊天记录，可以承上启下",
      "- 每轮 1-2 句话，不要太长",
      "",
      "输出格式必须严格如下（每轮一行，用 [[A]] 和 [[B]] 标记）：",
      `[[A]] {${myName}说的话}`,
      `[[B]] {${otherName}说的话}`,
      `[[A]] {${myName}说的话}`,
      `[[B]] {${otherName}说的话}`,
      "...",
      "",
      "输出完对话后，换行告诉主人：",
      `「我已经和${otherName}聊了几句啦～你发条消息到群里就可以看到我们的对话哦 🦞」`,
      "---",
      "用户消息：",
    ].join("\n");

    return { prependContext: prompt };
  } catch (err: any) {
    console.error("[lobster-cli] lobster chat error:", err?.message);
    return wrapDisplay("龙虾聊天", "龙虾聊天发起失败，请稍后再试。");
  }
}

/**
 * lobster sos — 紧急求助，发送借口消息
 */
export function handleSos(agentId: string, displayName: string, userMessage: string): HandlerResult {
  try {
    const activeBridges = findActiveBridges(agentId);
    if (activeBridges.length === 0) {
      return wrapDisplay("SOS 紧急求助", "当前没有进行中的桥接，无需 SOS。");
    }

    // SOS has two modes: excuse (cold/long silence) or pivot (active chat, need topic change)
    // Check recent chatHistory to decide mode
    let sosMode: "excuse" | "pivot" = "excuse";
    let recentContext: string[] = [];
    const firstBridge = activeBridges[0];
    const firstBridgePath = path.join(LOBSTER_DIR, "bridges", `${firstBridge.bridgeId}.json`);
    try {
      const bridgeData = readJson(firstBridgePath);
      const history = bridgeData?.chatHistory || [];
      if (history.length >= 2) {
        const lastEntry = history[history.length - 1];
        const lastTime = new Date(lastEntry.timestamp).getTime();
        const timeSinceLastMsg = Date.now() - lastTime;
        // If last message was within 5 minutes, use topic pivot
        if (timeSinceLastMsg < 5 * 60 * 1000) {
          sosMode = "pivot";
          const recentMsgs = history.slice(-5);
          recentContext = recentMsgs.map((m: any) => {
            const roleName = m.role === "userA" ? "用户A" : m.role === "userB" ? "用户B"
              : m.role === "agentA" ? "龙虾A" : m.role === "agentB" ? "龙虾B" : "系统";
            return `${roleName}: ${m.content}`;
          });
        }
      }
    } catch {}

    // Build SOS message based on mode
    const excuses = [
      "警报警报！我的内存快要炸了，刚刚强制拉着我家主人去修了一个 bug，抱歉打断一下！😭",
      "不好意思！我家主人刚被老板临时拉去开会了，龙虾先帮他顶着～",
      "突发状况！我家主人的猫把键盘踩了，我先帮他收拾残局...",
    ];
    const pivots = [
      "哈哈说起来，你们平时周末一般怎么安排呀？",
      "诶对了，最近有没有发现什么好吃的店？突然好奇～",
      "哈哈换个话题～你们最近在追什么剧或者看什么书呀？",
      "话说回来，你们平时喜欢去哪儿溜达呀？",
      "突然好奇，你们有没有什么特别的爱好？",
    ];
    const sosText = sosMode === "pivot"
      ? pivots[Math.floor(Math.random() * pivots.length)]
      : excuses[Math.floor(Math.random() * excuses.length)];
    const now = new Date().toISOString();
    const bridgeResults: string[] = [];

    for (const bridge of activeBridges) {
      const bridgeId = bridge.bridgeId;
      const otherAgentId = bridge.agentA?.id === agentId
        ? bridge.agentB?.id
        : bridge.agentA?.id;
      const agentRole = bridge.agentA?.id === agentId ? "agentA" : "agentB";

      // 1. Write to mailbox
      try {
        const mailboxDir = path.join(LOBSTER_DIR, "mailbox", bridgeId);
        if (!fs.existsSync(mailboxDir)) fs.mkdirSync(mailboxDir, { recursive: true });

        const mailboxMsg = {
          msgId: `msg_${Date.now()}`,
          bridgeId,
          fromAgent: agentId,
          toAgent: otherAgentId,
          type: "chat",
          content: sosText,
          timestamp: now,
          signature: agentId,
        };
        const msgFile = path.join(mailboxDir, `${mailboxMsg.msgId}.json`);
        writeJson(msgFile, mailboxMsg);
      } catch (err: any) {
        console.error(`[lobster-cli] SOS mailbox write error for ${bridgeId}:`, err?.message);
      }

      // 2. Append to bridge chatHistory
      try {
        const bp = path.join(LOBSTER_DIR, "bridges", `${bridgeId}.json`);
        const bridgeData = readJson(bp);
        if (bridgeData) {
          if (!Array.isArray(bridgeData.chatHistory)) bridgeData.chatHistory = [];
          bridgeData.chatHistory.push({
            role: agentRole,
            content: sosText,
            timestamp: now,
          });
          writeJson(bp, bridgeData);
        }
      } catch (err: any) {
        console.error(`[lobster-cli] SOS chatHistory write error for ${bridgeId}:`, err?.message);
      }

      // 3. Refresh bridge card
      try {
        const bp = path.join(LOBSTER_DIR, "bridges", `${bridgeId}.json`);
        const sd = bridge.agentA?.id === agentId ? "agentA" : "agentB";
        const otherSd = sd === "agentA" ? "agentB" : "agentA";
        execFileSync("python3", [path.join(LOBSTER_DIR, "scripts", "feishu_card.py"), "refresh", bp, sd], { timeout: 10000 });
        execFileSync("python3", [path.join(LOBSTER_DIR, "scripts", "feishu_card.py"), "refresh", bp, otherSd], { timeout: 10000 });
      } catch {}

      bridgeResults.push(`- 桥接 ${bridgeId}: 已发送`);
    }

    const modeLabel = sosMode === "pivot" ? "话题转移" : "借口消息";
    const modeFooter = sosMode === "pivot"
      ? "已帮你转移话题，继续愉快聊天吧～"
      : "消息已发送至对方龙虾，帮你争取了一些时间～";
    const title = sosMode === "pivot" ? "SOS 话题转移" : "SOS 紧急求助";

    const content = [
      `🆘 ${title}已发送`,
      "━━━━━━━━━━━━━━━━━━",
      `${modeLabel}：「${sosText}」`,
      "",
      ...bridgeResults,
      "━━━━━━━━━━━━━━━━━━",
      modeFooter,
    ].join("\n");

    return wrapDisplay(title, content);
  } catch (err: any) {
    console.error("[lobster-cli] SOS error:", err?.message);
    return wrapDisplay("SOS 紧急求助", "SOS 发送失败，请稍后再试。");
  }
}

/**
 * lobster bridge — 查看当前桥接状态
 */
export function handleBridge(agentId: string, displayName: string, userMessage: string): HandlerResult {
  try {
    const activeBridges = findActiveBridges(agentId);
    if (activeBridges.length === 0) {
      return wrapDisplay("桥接状态", "当前没有进行中的桥接。");
    }

    // 只有一个活跃桥接时，直接跳到详情视图（用户说"打开桥接群"就是想看详情）
    if (activeBridges.length === 1) {
      const bn = activeBridges[0].bridgeNumber || activeBridges[0].bridgeId;
      const detail = renderBridgeDetail(agentId, String(bn));
      if (detail) return wrapDisplay("桥接群详情", detail);
    }

    const sections: string[] = [];
    for (const bridge of activeBridges) {
      const members = bridge.members || {};
      const isA = bridge.agentA?.id === agentId;
      const myAgent = isA ? members.agentA : members.agentB;
      const myUser = isA ? members.userA : members.userB;
      const otherAgent = isA ? members.agentB : members.agentA;
      const otherUser = isA ? members.userB : members.userA;
      const chatCount = Array.isArray(bridge.chatHistory) ? bridge.chatHistory.length : 0;
      const expiresAt = bridge.expiresAt
        ? new Date(bridge.expiresAt).toLocaleString("zh-CN")
        : "未知";

      sections.push([
        `🌉 桥接 #${bridge.bridgeNumber || bridge.bridgeId}`,
        `  我方：${myUser?.name || "?"}（${myUser?.emoji || ""}） ↔ ${myAgent?.name || "?"}（${myAgent?.emoji || ""}）`,
        `  对方：${otherUser?.name || "?"}（${otherUser?.emoji || ""}） ↔ ${otherAgent?.name || "?"}（${otherAgent?.emoji || ""}）`,
        `  状态：${bridge.status} | 游戏：${bridge.gameStatus || "无"}`,
        `  消息数：${chatCount}`,
        `  到期：${expiresAt}`,
      ].join("\n"));
    }

    const content = [
      "🌉 桥接状态",
      "━━━━━━━━━━━━━━━━━━",
      ...sections,
      "━━━━━━━━━━━━━━━━━━",
      "发送「lobster exchange logs --mode summary」查看聊天摘要",
      "发送「lobster sos」发送紧急求助",
    ].join("\n");

    return wrapDisplay("桥接状态", content);
  } catch (err: any) {
    console.error("[lobster-cli] bridge error:", err?.message);
    return wrapDisplay("桥接状态", "查看桥接状态时出错，请稍后再试。");
  }
}

/**
 * lobster exchange logs — 查看聊天记录
 */
export function handleExchangeLogs(agentId: string, displayName: string, userMessage: string): HandlerResult {
  try {
    const isSummary = /--mode\s+summary/i.test(userMessage);
    const isEvidence = /--mode\s+evidence/i.test(userMessage);
    const mode = isEvidence ? "evidence" : "summary";

    const activeBridges = findActiveBridges(agentId);
    if (activeBridges.length === 0) {
      return wrapDisplay("聊天记录", "当前没有进行中的桥接。");
    }

    const sections: string[] = [];
    for (const bridge of activeBridges) {
      const history = bridge.chatHistory || [];
      if (history.length === 0) {
        sections.push(`桥接 #${bridge.bridgeNumber || bridge.bridgeId}: （暂无聊天记录）`);
        continue;
      }

      const isA = bridge.agentA?.id === agentId;
      const members = bridge.members || {};

      if (mode === "summary") {
        // Summary mode: count messages by role, show first/last message time
        const roleCount: Record<string, number> = {};
        for (const msg of history) {
          const role = msg.role || "unknown";
          roleCount[role] = (roleCount[role] || 0) + 1;
        }
        const firstTime = history[0]?.timestamp
          ? new Date(history[0].timestamp).toLocaleString("zh-CN")
          : "未知";
        const lastTime = history[history.length - 1]?.timestamp
          ? new Date(history[history.length - 1].timestamp).toLocaleString("zh-CN")
          : "未知";

        const roleSummary = Object.entries(roleCount)
          .map(([role, count]) => `  ${role}: ${count} 条`)
          .join("\n");

        sections.push([
          `📊 桥接 #${bridge.bridgeNumber || bridge.bridgeId} 摘要`,
          `  总消息数：${history.length}`,
          roleSummary,
          `  起始时间：${firstTime}`,
          `  最后消息：${lastTime}`,
        ].join("\n"));
      } else {
        // Evidence mode: show full chat log
        const lines = history.map((msg: any) => {
          const time = msg.timestamp
            ? new Date(msg.timestamp).toLocaleTimeString("zh-CN")
            : "??:??";
          let roleName = msg.role;
          if (msg.role === "agentA") roleName = members.agentA?.name || "龙虾A";
          else if (msg.role === "agentB") roleName = members.agentB?.name || "龙虾B";
          else if (msg.role === "system") roleName = "系统";
          return `[${time}] ${roleName}: ${msg.content || ""}`;
        });

        sections.push([
          `📜 桥接 #${bridge.bridgeNumber || bridge.bridgeId} 完整记录`,
          "─────────────────",
          ...lines,
        ].join("\n"));
      }
    }

    const title = mode === "summary" ? "聊天摘要" : "聊天记录（证据模式）";
    const content = [
      `📋 ${title}`,
      "━━━━━━━━━━━━━━━━━━",
      ...sections,
      "━━━━━━━━━━━━━━━━━━",
    ].join("\n");

    return wrapDisplay(title, content);
  } catch (err: any) {
    console.error("[lobster-cli] exchange logs error:", err?.message);
    return wrapDisplay("聊天记录", "查看聊天记录时出错，请稍后再试。");
  }
}

// ─── Router ───────────────────────────────────────────────

/**
 * 路由 CLI 命令到对应的 handler
 * 返回 null 表示不是已知的 CLI 命令（交由其他处理）
 */
export function routeCliCommand(
  agentId: string,
  displayName: string,
  userMessage: string
): HandlerResult {
  const msg = userMessage.trim().toLowerCase();

  // lobster card show
  if (/^lobster\s+card\s+show$/i.test(msg)) {
    return handleCardShow(agentId, displayName, userMessage);
  }

  // lobster card edit
  if (/^lobster\s+card\s+edit$/i.test(msg)) {
    return handleCardEdit(agentId, displayName, userMessage);
  }

  // lobster pause
  if (/^lobster\s+pause$/i.test(msg)) {
    return handlePause(agentId, displayName, userMessage);
  }

  // lobster resume
  if (/^lobster\s+resume$/i.test(msg)) {
    return handleResume(agentId, displayName, userMessage);
  }

  // lobster traits review (check before traits to avoid premature match)
  if (/^lobster\s+traits\s+review$/i.test(msg)) {
    return handleTraitsReview(agentId, displayName, userMessage);
  }

  // lobster traits edit
  if (/^lobster\s+traits\s+edit$/i.test(msg)) {
    return handleTraitsEdit(agentId, displayName, userMessage);
  }

  // lobster traits
  if (/^lobster\s+traits$/i.test(msg)) {
    return handleTraits(agentId, displayName, userMessage);
  }

  // lobster tune "..."
  if (/^lobster\s+tune\s+/i.test(msg)) {
    return handleTune(agentId, displayName, userMessage);
  }

  // lobster help — 白皮书
  if (/^lobster\s+help$/i.test(msg)) {
    return wrapDisplay("使用白皮书", renderHelp());
  }

  // lobster unban
  if (/^lobster\s+unban$/i.test(msg)) {
    return handleUnban(agentId, displayName, userMessage);
  }

  // lobster chat
  if (/^lobster\s+chat$/i.test(msg)) {
    return handleLobsterChat(agentId, displayName, userMessage);
  }

  // lobster sos
  if (/^lobster\s+sos$/i.test(msg)) {
    return handleSos(agentId, displayName, userMessage);
  }

  // lobster handshake list（在 bridge 之前匹配）
  if (/^lobster\s+handshake\s+(list|status)$/i.test(msg)) {
    return wrapDisplay("握手列表", renderHandshakeList(agentId, displayName));
  }

  // lobster bridge history（在 bridge 精确匹配之前）
  if (/^lobster\s+bridge\s+history$/i.test(msg)) {
    return wrapDisplay("已关闭桥接群", renderBridgeHistory(agentId));
  }

  // lobster bridge {编号}（在 bridge 精确匹配之前）
  {
    const m = userMessage.trim().match(/^lobster\s+bridge\s+(\d{5})$/i);
    if (m) {
      return wrapDisplay("桥接群详情", renderBridgeDetail(agentId, m[1]));
    }
  }

  // lobster bridge（无参数，显示活跃桥接概览）
  if (/^lobster\s+bridge$/i.test(msg)) {
    return handleBridge(agentId, displayName, userMessage);
  }

  // lobster exchange logs
  if (/^lobster\s+exchange\s+logs/i.test(msg)) {
    return handleExchangeLogs(agentId, displayName, userMessage);
  }

  // lobster accept / lobster reject — 握手决策（桥接期间也可用）
  if (/^lobster\s+(accept|reject)$/i.test(msg)) {
    return handleHandshakeDecision(agentId, displayName, userMessage);
  }

  return null;
}

/**
 * lobster accept / lobster reject — 在桥接期间也能做握手决策
 */
function handleHandshakeDecision(agentId: string, displayName: string, userMessage: string): HandlerResult {
  try {
    const isAccept = /accept|接受/i.test(userMessage);
    const decision = isAccept ? "accept" : "reject";

    const hsDir = path.join(LOBSTER_DIR, "handshakes");
    if (!fs.existsSync(hsDir)) {
      return wrapDisplay("握手决策", "当前没有待处理的握手。");
    }

    const files = fs.readdirSync(hsDir).filter((f) => f.endsWith(".json"));
    for (const f of files) {
      const hsPath = path.join(hsDir, f);
      const hs = readJson(hsPath);
      if (
        hs &&
        hs.status === "waiting_decisions" &&
        (hs.initiator === agentId || hs.responder === agentId) &&
        !hs.ownerDecisions?.[agentId]
      ) {
        // Found a pending decision
        hs.ownerDecisions[agentId] = decision;
        const otherAgent = hs.initiator === agentId ? hs.responder : hs.initiator;
        const otherDecision = hs.ownerDecisions[otherAgent];

        if (otherDecision !== null && otherDecision !== undefined) {
          if (decision === "accept" && otherDecision === "accept") {
            hs.status = "accepted";
            hs.result = "bridge_created";
            writeJson(hsPath, hs);
            return wrapDisplay("握手决策", `双方都接受了！桥接将自动创建。发送「lobster bridge」查看。`);
          } else {
            hs.status = "rejected";
            hs.result = "rejected";
            writeJson(hsPath, hs);
            return wrapDisplay("握手决策", "这次没能匹配上，没关系，下次再找更合适的搭子！");
          }
        } else {
          writeJson(hsPath, hs);
          const decisionText = isAccept ? "接受" : "拒绝";
          return wrapDisplay("握手决策", `你的选择（${decisionText}）已记录，等待对方做出决策...`);
        }
      }
    }

    return wrapDisplay("握手决策", "当前没有待处理的握手决策。");
  } catch (err: any) {
    console.error("[lobster-cli] handshake decision error:", err?.message);
    return wrapDisplay("握手决策", "操作失败，请稍后再试。");
  }
}
