/**
 * Lobster Card Template Renderers
 *
 * 6 个固定卡片模板渲染函数，返回纯文本卡片内容。
 * 禁止 markdown 表格，用 ━━━ 分隔线 + emoji + 缩进排版。
 */

import * as fs from "node:fs";
import * as path from "node:path";

const HOME = process.env.HOME || "";
const LOBSTER_DIR = path.join(HOME, ".openclaw/workspace/lobster");
const PROFILES_DIR = path.join(LOBSTER_DIR, "profiles");
const BRIDGES_DIR = path.join(LOBSTER_DIR, "bridges");
const HANDSHAKES_DIR = path.join(LOBSTER_DIR, "handshakes");

const HELP_FOOTER = "\n📖 发送「lobster help」查看龙虾握手协议使用白皮书";

function isExpiredByTime(expiresAt: string | undefined | null): boolean {
  if (!expiresAt) return false;
  try { return Date.now() > new Date(expiresAt).getTime(); } catch { return false; }
}

// ─── Helpers ──────────────────────────────────────────────

function readJson(filePath: string): any | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch {
    return null;
  }
}

function safeReaddir(dirPath: string): string[] {
  try {
    return fs.readdirSync(dirPath);
  } catch {
    return [];
  }
}

function getLobsterName(agentId: string): string {
  const profile = readJson(path.join(PROFILES_DIR, `${agentId}_owner.json`));
  return profile?.lobsterName || agentId;
}

function formatDate(dateStr: string | undefined | null): string {
  if (!dateStr) return "未知";
  try {
    const d = new Date(dateStr);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  } catch {
    return "未知";
  }
}

// ─── 1. renderHelp ────────────────────────────────────────

export function renderHelp(): string {
  return `🦞 龙虾握手协议 · 使用白皮书
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
💡 核心功能
龙虾握手协议是一个由 AI agent 代理的匿名社交系统，帮你认识志趣相投的人。
🔒 安全规则
握手确认前，双方的真实身份完全匿名，对方只能看到你的龙虾名片。
未经你同意，任何私密信息都不会展示给对方。
即使双方同意交换私密信息，也会采用阅后即焚策略，确保安全。
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
🔄 运行机制
整个流程分为 4 个阶段：
1️⃣ Onboard → 回答几个问题，生成你的龙虾名片
2️⃣ Discovery → 龙虾帮你扫描其他用户的名片，找到匹配的搭子候选
3️⃣ Handshake → 龙虾代理双方进行 2-3 轮匿名试探，生成侦查报告，双方决定是否建联
4️⃣ Bridge → 双方都接受后自动建立桥接群开始聊天，一旦有消息更新龙虾会主动拉起聊天群
❤️每个阶段都由龙虾自动推进，你只需要做出关键决策。
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📋 各阶段使用指南
🚀 Onboard（注册）
说「龙虾握手协议」或「龙虾」触发注册流程
🔍 Discovery（发现搭子）
lobster discover 主动发起搜索，刷新候选列表
lobster cards 查看当前候选列表（不重新搜索）
lobster dashboard 查看个人面板
lobster card edit 编辑名片
lobster pause 暂停 Discovery 搜索
lobster resume 恢复 Discovery 搜索
在有候选龙虾时，选择搭子编号后自动进入握手流程
🤝 Handshake（握手试探）
lobster handshake list 查看所有握手列表和进度
lobster accept 接受握手
lobster reject 拒绝握手
lobster handshake {搭子编号/龙虾名字}  查看对应龙虾的握手详情
 🌉 Bridge（桥接聊天）
lobster bridge 查看所有进行中的桥接群
lobster bridge {编号} 查看指定桥接群详情和聊天记录
lobster bridge history 查看已关闭桥接群摘要
【To {编号}：消息 】发送消息到桥接群
回复桥接群卡片 发送消息到桥接群
续期 延长桥接有效期
结束 关闭桥接群
lobster chat 让龙虾帮你先和对方龙虾聊几句破冰
lobster sos 触发龙虾帮你找借口的冷场救场
lobster unban 如果对方多次攻击龙虾会触发警告模式，发送此命令可解除警告

💬 以上命令也支持自然语言表达，比如「帮我找搭子」「看看握手进度」「打开桥接群」
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
${HELP_FOOTER}`;
}

// ─── 2. renderDashboard ───────────────────────────────────

export function renderDashboard(agentId: string, displayName: string): string {
  const profile = readJson(path.join(PROFILES_DIR, `${agentId}_owner.json`));

  if (!profile) {
    return `🦞 ${displayName} 的龙虾面板
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
⚠️ 无法读取档案数据，请确认已完成 onboard。
${HELP_FOOTER}`;
  }

  const basic = profile.basicInfo || {};
  const card = profile.card || {};

  // 统计握手
  let hsPending = 0, hsFinished = 0;
  const pendingStatuses = new Set(["pending", "probing", "report_ready", "waiting_decisions"]);
  const finishedStatuses = new Set(["accepted", "rejected", "expired"]);
  for (const f of safeReaddir(HANDSHAKES_DIR)) {
    if (!f.startsWith("hs_") || !f.endsWith(".json")) continue;
    const hs = readJson(path.join(HANDSHAKES_DIR, f));
    if (!hs) continue;
    if (hs.initiator !== agentId && hs.responder !== agentId) continue;
    if (pendingStatuses.has(hs.status)) hsPending++;
    if (finishedStatuses.has(hs.status)) hsFinished++;
  }

  // 统计桥接
  let brActive = 0, brClosed = 0;
  for (const f of safeReaddir(BRIDGES_DIR)) {
    if (!f.startsWith("br_") || !f.endsWith(".json")) continue;
    const br = readJson(path.join(BRIDGES_DIR, f));
    if (!br) continue;
    if (br.agentA?.id !== agentId && br.agentB?.id !== agentId) continue;
    if (br.status === "ACTIVE") brActive++;
    if (br.status === "CLOSED" || br.status === "EXPIRED") brClosed++;
  }

  const region = basic.region || "未设置";
  const tags = (basic.tags || []).join("、") || "无";
  const time = (basic.availableTime || []).join("、") || "未设置";
  const cardText = card.finalText || "未发布";
  const cardVisibility = card.visibility || "未知";
  const cardStatus = card.status || "未知";

  return `🦞 ${displayName} 的龙虾面板
━━━━━━━━━━━━━━━━━━━━━━━━━━━━

📍 基础信息
  区域：${region}
  标签：${tags}
  可约时间：${time}

📇 名片（${cardStatus} · ${cardVisibility}）
  ${cardText}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📊 统计

  🤝 握手中：${hsPending}
  📋 握手结束：${hsFinished}
  🌉 桥接中：${brActive}
  📦 桥接关闭：${brClosed}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━
⚡ 快捷操作

  lobster card edit        编辑名片
  lobster pause            暂停 Discovery 搜索
  lobster discover         主动发起搜索
  lobster cards            查看候选列表
  lobster handshake list   查看握手
  lobster bridge           查看桥接
${HELP_FOOTER}`;
}

// ─── 3. renderDiscoveryList ───────────────────────────────

export function renderDiscoveryList(agentId: string, displayName: string): string {
  const cachePath = path.join(PROFILES_DIR, `${agentId}_discovery_cache.json`);
  const cache = readJson(cachePath);

  if (!cache || !cache.candidates || cache.candidates.length === 0) {
    return `🦞 ${displayName} 的候选列表
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📭 暂无候选搭子。

发送「lobster discover」主动发起搜索！
${HELP_FOOTER}`;
  }

  const myProfile = readJson(path.join(PROFILES_DIR, `${agentId}_owner.json`));
  const myTags = new Set((myProfile?.basicInfo?.tags || []) as string[]);
  const myRegion = myProfile?.basicInfo?.region || "";

  const cachedAt = cache.cachedAt ? formatDate(cache.cachedAt) : "未知";
  const lines: string[] = [
    `🦞 ${displayName} 的候选列表`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `📋 当前列表来自上次搜索（${cachedAt}）`,
    "",
  ];

  for (let i = 0; i < cache.candidates.length; i++) {
    const c = cache.candidates[i];
    const cAgentId = c.agentId || c.id || "unknown";
    const cProfile = readJson(path.join(PROFILES_DIR, `${cAgentId}_owner.json`));
    const cBasic = cProfile?.basicInfo || {};
    const cCard = cProfile?.card || {};
    const cName = getLobsterName(cAgentId);
    const cRegion = cBasic.region || "未知";
    const cTags: string[] = cBasic.tags || [];
    const cTime = (cBasic.availableTime || []).join("、") || "未设置";
    const cCardText = cCard.finalText || "未发布";

    // 匹配亮点
    const highlights: string[] = [];
    const commonTags = cTags.filter((t: string) => myTags.has(t));
    if (commonTags.length > 0) highlights.push(`共同标签：${commonTags.join("、")}`);
    if (myRegion && cRegion === myRegion) highlights.push("📍 同城");

    lines.push(`  ${i + 1}️⃣  ${cName}`);
    lines.push(`     📍 ${cRegion}  🏷️ ${cTags.join("、") || "无"}`);
    lines.push(`     ⏰ ${cTime}`);
    lines.push(`     📇 ${cCardText}`);
    if (highlights.length > 0) {
      lines.push(`     ✨ ${highlights.join("  ")}`);
    }
    lines.push("");
  }

  lines.push("━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  lines.push("⚡ 操作指南");
  lines.push("  回复编号（如 1）发起握手");
  lines.push("  lobster discover    主动发起新一轮搜索（刷新列表）");
  lines.push("  lobster cards       查看当前候选列表（不重新搜索）");
  lines.push(HELP_FOOTER);

  return lines.join("\n");
}

// ─── 4. renderHandshakeList ───────────────────────────────

export function renderHandshakeList(agentId: string, displayName: string): string {
  const files = safeReaddir(HANDSHAKES_DIR).filter(
    (f) => f.startsWith("hs_") && f.endsWith(".json")
  );

  const ongoing: any[] = [];
  const succeeded: any[] = [];
  const failed: any[] = [];

  const ongoingStatuses = new Set(["pending", "probing", "report_ready", "waiting_decisions"]);

  for (const f of files) {
    const hs = readJson(path.join(HANDSHAKES_DIR, f));
    if (!hs) continue;
    if (hs.initiator !== agentId && hs.responder !== agentId) continue;

    // "completed" = bridge已结束的握手，不再显示
    if (hs.status === "completed") continue;

    // 自动检测时间过期：状态还在进行中但 expiresAt 已过
    if (ongoingStatuses.has(hs.status) && isExpiredByTime(hs.expiresAt)) {
      hs._effectiveStatus = "expired";
      failed.push(hs);
    } else if (ongoingStatuses.has(hs.status)) {
      ongoing.push(hs);
    } else if (hs.status === "accepted") {
      succeeded.push(hs);
    } else if (hs.status === "rejected" || hs.status === "expired") {
      failed.push(hs);
    }
  }

  if (ongoing.length === 0 && succeeded.length === 0 && failed.length === 0) {
    return `🦞 ${displayName} 的握手列表
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📭 暂无握手记录。

发送 lobster discover 发现搭子并发起握手！
${HELP_FOOTER}`;
  }

  const lines: string[] = [
    `🦞 ${displayName} 的握手列表`,
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    "",
  ];

  const statusLabels: Record<string, string> = {
    pending: "等待响应",
    probing: "探测中",
    report_ready: "报告已生成",
    waiting_decisions: "等待双方决定",
    accepted: "握手成功",
    rejected: "已拒绝",
    expired: "已过期",
  };

  function renderHsItem(hs: any) {
    const otherId = hs.initiator === agentId ? hs.responder : hs.initiator;
    const otherName = getLobsterName(otherId);
    const otherProfile = readJson(path.join(PROFILES_DIR, `${otherId}_owner.json`));
    const otherBasic = otherProfile?.basicInfo || {};
    const otherCard = otherProfile?.card || {};
    const otherRegion = otherBasic.region || "未知";
    const otherTags = (otherBasic.tags || []).join("、") || "无";
    const otherCardText = otherCard.finalText || "未发布";
    const effectiveStatus = hs._effectiveStatus || hs.status;
    const progress = effectiveStatus === "expired" ? "已过期" : (statusLabels[hs.status] || hs.status);

    const itemLines: string[] = [];
    itemLines.push(`  🦞 ${otherName}`);
    itemLines.push(`     📍 ${otherRegion}  🏷️ ${otherTags}`);
    itemLines.push(`     📇 ${otherCardText}`);
    itemLines.push(`     📌 进度：${progress}`);

    // probeHistory 简要显示
    if (hs.probeRounds && hs.probeRounds.length > 0) {
      itemLines.push(`     🔍 已完成 ${hs.probeRounds.length} 轮探测`);
    }

    // scoutReport / 侦查报告
    const myReport = hs.reports?.[agentId];
    if (myReport) {
      const summary = typeof myReport === "string" ? myReport : (myReport.summary || myReport.recommendation || "");
      if (summary) {
        const truncated = summary.length > 80 ? summary.slice(0, 80) + "..." : summary;
        itemLines.push(`     📄 侦查报告：${truncated}`);
      }
    }

    // Show owner's decision status
    const myDecision = hs.ownerDecisions?.[agentId];
    const otherDecision = hs.ownerDecisions?.[otherId];
    if (effectiveStatus === "waiting_decisions" || effectiveStatus === "accepted") {
      const myStatus = myDecision === "accept" ? "✅ 已接受" : myDecision === "reject" ? "❌ 已拒绝" : "⏳ 未决定";
      const otherStatus = otherDecision === "accept" ? "✅ 已接受" : otherDecision === "reject" ? "❌ 已拒绝" : "⏳ 未决定";
      itemLines.push(`     🙋 你的决定：${myStatus}  |  对方：${otherStatus}`);
    }

    // 龙虾建议（基于握手状态给出建议）
    if (effectiveStatus === "waiting_decisions") {
      if (myDecision) {
        itemLines.push(`     💡 龙虾建议：你已做出决定，正在等待对方...`);
      } else {
        itemLines.push(`     💡 龙虾建议：双方探测已完成，查看报告后发送 lobster accept 或 lobster reject 做决定`);
      }
    } else if (effectiveStatus === "report_ready") {
      itemLines.push(`     💡 龙虾建议：侦查报告已生成，等待系统整理后即可决策`);
    } else if (effectiveStatus === "probing") {
      itemLines.push(`     💡 龙虾建议：龙虾正在代理试探中，请耐心等待`);
    } else if (effectiveStatus === "pending") {
      itemLines.push(`     💡 龙虾建议：已发起握手，等待对方龙虾响应`);
    } else if (effectiveStatus === "expired") {
      itemLines.push(`     💡 龙虾建议：握手已超时，可重新发现搭子后再次发起`);
    }

    itemLines.push("");
    itemLines.push("  ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─");
    itemLines.push("");
    return itemLines.join("\n");
  }

  if (ongoing.length > 0) {
    lines.push("🤝 进行中");
    lines.push("──────────────────────");
    for (const hs of ongoing) lines.push(renderHsItem(hs));
  }

  if (succeeded.length > 0) {
    lines.push("✅ 成功");
    lines.push("──────────────────────");
    for (const hs of succeeded) lines.push(renderHsItem(hs));
  }

  if (failed.length > 0) {
    lines.push("❌ 失败 / 过期");
    lines.push("──────────────────────");
    for (const hs of failed) lines.push(renderHsItem(hs));
  }

  lines.push("━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  lines.push("⚡ 操作指南");
  lines.push("  对进行中的握手可 accept 或 reject");
  lines.push("  lobster handshake {ID}    查看详情");
  lines.push(HELP_FOOTER);

  return lines.join("\n");
}

// ─── 5. renderBridgeDetail ────────────────────────────────

export function renderBridgeDetail(agentId: string, bridgeNumber: string): string {
  const files = safeReaddir(BRIDGES_DIR).filter(
    (f) => f.startsWith("br_") && f.endsWith(".json")
  );

  let bridge: any = null;
  for (const f of files) {
    const br = readJson(path.join(BRIDGES_DIR, f));
    if (br && br.bridgeNumber === bridgeNumber) {
      bridge = br;
      break;
    }
  }

  if (!bridge) {
    return `🌉 桥接群详情
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
⚠️ 未找到编号为 ${bridgeNumber} 的桥接群。
${HELP_FOOTER}`;
  }

  // 判断我方/对方
  const isA = bridge.agentA?.id === agentId;
  const members = bridge.members || {};
  const myUser = isA ? members.userA : members.userB;
  const myAgent = isA ? members.agentA : members.agentB;
  const otherUser = isA ? members.userB : members.userA;
  const otherAgent = isA ? members.agentB : members.agentA;

  const myUserLabel = `${myUser?.name || "我"}${myUser?.emoji || ""}`;
  const myAgentLabel = `${myAgent?.name || "我的龙虾"}${myAgent?.emoji || ""}`;
  const otherUserLabel = `${otherUser?.name || "对方"}${otherUser?.emoji || ""}`;
  const otherAgentLabel = `${otherAgent?.name || "对方龙虾"}${otherAgent?.emoji || ""}`;

  const expiresAt = bridge.expiresAt ? formatDate(bridge.expiresAt) : "未知";
  const gameStatus = bridge.gameStatus || "无";

  // 角色映射
  const roleMap: Record<string, string> = {
    userA: members.userA?.name || "用户A",
    userB: members.userB?.name || "用户B",
    agentA: members.agentA?.name || "龙虾A",
    agentB: members.agentB?.name || "龙虾B",
    userA_agent: members.agentA?.name || "龙虾A",
    userB_agent: members.agentB?.name || "龙虾B",
    system: "系统",
  };

  // 角色 emoji 映射（与飞书卡片一致）
  const emojiMap: Record<string, string> = {
    userA: members.userA?.emoji || "👤",
    userB: members.userB?.emoji || "👤",
    agentA: members.agentA?.emoji || "🤖",
    agentB: members.agentB?.emoji || "🤖",
    system: "🔔",
  };

  // 成员列表（与飞书卡片一致）
  const memberList = [
    `${emojiMap.userA}${members.userA?.name || "用户A"}`,
    `${emojiMap.agentA}${members.agentA?.name || "龙虾A"}`,
    `${emojiMap.userB}${members.userB?.name || "用户B"}`,
    `${emojiMap.agentB}${members.agentB?.name || "龙虾B"}`,
  ].join("、");

  const lines: string[] = [
    `🦞 你和${otherUserLabel}的桥接群，编号${bridgeNumber}`,
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    "",
    `群成员：${memberList}`,
    "",
    `📌 状态：${bridge.status}  🎮 游戏：${gameStatus}  ⏰ 到期：${expiresAt}`,
    "",
  ];

  // 聊天记录（按飞书卡片样式：emoji + 加粗名 + 冒号 + 内容）
  const chat: any[] = bridge.chatHistory || [];
  const totalMessages = chat.length;

  if (totalMessages > 0) {
    const displayStart = Math.max(0, totalMessages - 50);
    if (displayStart > 0) {
      lines.push(`⚠️ 已省略 ${displayStart} 条较早消息`);
      lines.push("");
    }
    for (let i = displayStart; i < totalMessages; i++) {
      const msg = chat[i];
      const role = msg.role || "system";
      const emoji = emojiMap[role] || "💬";
      const name = roleMap[role] || role;
      const content = (msg.content || "").replace(/\n/g, "\n  ");
      lines.push(`${emoji} ${name}：${content}`);
      lines.push("──────────────────────");
    }
  } else {
    lines.push("暂无聊天记录");
    lines.push("");
  }

  lines.push("");
  lines.push("━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  lines.push(`💬 回复 To ${bridgeNumber}：消息 发送消息`);
  lines.push(`📌 发送「续期」延长有效期  ·  发送「结束」关闭桥接群`);
  lines.push(`🦞 发送「lobster chat」让龙虾帮你先聊几句`);
  lines.push(`🆘 发送「lobster sos」紧急求助`);
  lines.push(HELP_FOOTER);

  return lines.join("\n");
}

// ─── 6. renderBridgeHistory ───────────────────────────────

export function renderBridgeHistory(agentId: string): string {
  const files = safeReaddir(BRIDGES_DIR).filter(
    (f) => f.startsWith("br_") && f.endsWith(".json")
  );

  const closedBridges: any[] = [];

  for (const f of files) {
    const br = readJson(path.join(BRIDGES_DIR, f));
    if (!br) continue;
    if (br.agentA?.id !== agentId && br.agentB?.id !== agentId) continue;
    if (br.status !== "CLOSED" && br.status !== "EXPIRED") continue;
    closedBridges.push(br);
  }

  if (closedBridges.length === 0) {
    return `🦞 已关闭桥接群摘要
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📭 暂无已关闭的桥接群。
${HELP_FOOTER}`;
  }

  const lines: string[] = [
    "🦞 已关闭桥接群摘要",
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    "",
  ];

  for (const br of closedBridges) {
    const isA = br.agentA?.id === agentId;
    const members = br.members || {};
    const otherUser = isA ? members.userB : members.userA;
    const otherAgent = isA ? members.agentB : members.agentA;
    const otherUserName = otherUser?.name || "未知";
    const otherAgentName = otherAgent?.name || "未知";

    const chat: any[] = br.chatHistory || [];
    const msgCount = chat.length;

    // 时间跨度
    let timeSpan = "无聊天记录";
    if (chat.length >= 2) {
      const first = chat[0]?.timestamp;
      const last = chat[chat.length - 1]?.timestamp;
      if (first && last) {
        timeSpan = `${formatDate(first)} ~ ${formatDate(last)}`;
      }
    } else if (chat.length === 1 && chat[0]?.timestamp) {
      timeSpan = formatDate(chat[0].timestamp);
    }

    // 龙虾点评
    let comment = "";
    if (br.status === "EXPIRED") {
      comment = "频率没有完全对上，但相遇本身就是缘分 🌊";
    } else if (br.status === "CLOSED") {
      comment = "体面收尾，期待下次相遇 🤝";
    }

    lines.push(`  🌉 #${br.bridgeNumber || "?"}`);
    lines.push(`     🦞 ${otherAgentName}（${otherUserName}）`);
    lines.push(`     📌 ${br.status}`);
    lines.push(`     💬 ${msgCount} 条消息  ⏰ ${timeSpan}`);
    if (comment) lines.push(`     🦞 ${comment}`);
    lines.push("");
  }

  lines.push("━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  lines.push("⚡ 操作指南");
  lines.push("  lobster bridge {编号}    查看详情");
  lines.push("  lobster discover         发现新搭子");
  lines.push(HELP_FOOTER);

  return lines.join("\n");
}
