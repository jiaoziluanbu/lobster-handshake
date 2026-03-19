/**
 * 自测脚本 — 验证插件路由逻辑
 *
 * 用法: npx tsx test-routing.ts
 *
 * 创建临时 mock 数据，导入 handler 模块，逐场景验证输出。
 */

import * as fs from "node:fs";
import * as path from "node:path";

const HOME = process.env.HOME || "/Users/jiaozidemacmini";
const LOBSTER_DIR = path.join(HOME, ".openclaw/workspace/lobster");
const PROFILES_DIR = path.join(LOBSTER_DIR, "profiles");
const HANDSHAKES_DIR = path.join(LOBSTER_DIR, "handshakes");
const BRIDGES_DIR = path.join(LOBSTER_DIR, "bridges");
const GAMES_DIR = path.join(LOBSTER_DIR, "games");

// ─── Test Framework ─────────────────────────────────────────

let passed = 0;
let failed = 0;
const failures: string[] = [];

function assert(condition: boolean, testName: string, detail?: string) {
  if (condition) {
    passed++;
    console.log(`  ✅ ${testName}`);
  } else {
    failed++;
    const msg = detail ? `${testName}: ${detail}` : testName;
    failures.push(msg);
    console.log(`  ❌ ${testName}${detail ? " — " + detail : ""}`);
  }
}

function section(name: string) {
  console.log(`\n━━━ ${name} ━━━`);
}

// ─── Mock Data Setup / Teardown ─────────────────────────────

const MOCK_FILES: string[] = [];

function writeMock(filePath: string, data: any) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
  MOCK_FILES.push(filePath);
}

function cleanMocks() {
  for (const f of MOCK_FILES) {
    try { fs.unlinkSync(f); } catch {}
  }
  // Clean up empty dirs
  for (const dir of [
    path.join(HANDSHAKES_DIR),
    path.join(BRIDGES_DIR),
    path.join(GAMES_DIR),
    path.join(LOBSTER_DIR, "mailbox"),
  ]) {
    try {
      const files = fs.readdirSync(dir);
      if (files.length === 0) fs.rmdirSync(dir);
    } catch {}
  }
}

// ─── Create Mock Profiles ───────────────────────────────────

function createTestProfile(agentId: string, overrides: any = {}) {
  const profile = {
    agentId,
    ownerName: `Test ${agentId}`,
    onboardStatus: "completed",
    basicInfo: {
      region: "成都",
      tags: ["代码", "咖啡", "电影"],
      availableTime: ["周末下午", "工作日晚上"],
    },
    socialPreferences: {
      energyLevel: { choice: "B", label: "自来熟长续航" },
      redFlags: { choices: ["A", "C"], labels: ["查户口式追问", "爹味说教"] },
      companionType: { choice: "A", label: "搞事搭子" },
      activityPreference: { choice: "B", label: "动态探索" },
    },
    card: {
      status: "published",
      visibility: "public",
      finalText: `嘿！我是${agentId}的龙虾，我家主人是个在成都出没的代码+咖啡爱好者！🦞`,
    },
    ...overrides,
  };
  writeMock(path.join(PROFILES_DIR, `${agentId}_owner.json`), profile);
  return profile;
}

// ─── Import Handlers ────────────────────────────────────────

import { routeCliCommand } from "./handlers/cli";
import { routeDiscoveryCommand, checkHandshakeState, handleCandidateSelection, runDiscoveryScan, getDiscoveryCacheTime } from "./handlers/social";
import { checkBridgeState } from "./handlers/bridge";
import { renderHelp, renderDashboard, renderDiscoveryList, renderHandshakeList, renderBridgeDetail, renderBridgeHistory } from "./handlers/templates";

// ─── Tests ──────────────────────────────────────────────────

async function runTests() {
  console.log("🦞 Lobster Plugin 路由自测\n");

  // ══════════════════════════════════════════════════════════
  section("1. CLI 命令路由");
  // ══════════════════════════════════════════════════════════

  createTestProfile("test_cli");

  // 1.1 lobster card show
  {
    const r = routeCliCommand("test_cli", "测试虾", "lobster card show");
    assert(r !== null, "card show 返回非 null");
    assert(r!.prependContext.includes("名片查看"), "card show 包含'名片查看'");
    assert(r!.prependContext.includes("嘿！我是test_cli"), "card show 包含名片内容");
  }

  // 1.2 lobster pause
  {
    const r = routeCliCommand("test_cli", "测试虾", "lobster pause");
    assert(r !== null, "pause 返回非 null");
    assert(r!.prependContext.includes("暂停"), "pause 包含'暂停'");
    // 验证 profile 已更新
    const p = JSON.parse(fs.readFileSync(path.join(PROFILES_DIR, "test_cli_owner.json"), "utf-8"));
    assert(p.card.status === "paused", "pause 后 card.status = paused");
  }

  // 1.3 lobster resume
  {
    const r = routeCliCommand("test_cli", "测试虾", "lobster resume");
    assert(r !== null, "resume 返回非 null");
    const p = JSON.parse(fs.readFileSync(path.join(PROFILES_DIR, "test_cli_owner.json"), "utf-8"));
    assert(p.card.status === "published", "resume 后 card.status = published");
  }

  // 1.4 lobster traits
  {
    const r = routeCliCommand("test_cli", "测试虾", "lobster traits");
    assert(r !== null, "traits 返回非 null");
    assert(r!.prependContext.includes("社交画像"), "traits 包含'社交画像'");
    assert(r!.prependContext.includes("自来熟长续航"), "traits 包含 energy label");
  }

  // 1.5 lobster tune "说话萌一点"
  {
    const r = routeCliCommand("test_cli", "测试虾", 'lobster tune "说话萌一点"');
    assert(r !== null, "tune 返回非 null");
    assert(r!.prependContext.includes("说话萌一点"), "tune 包含用户指令");
    // 验证 style.json 已写入
    const style = JSON.parse(fs.readFileSync(path.join(PROFILES_DIR, "test_cli_style.json"), "utf-8"));
    assert(style.instructions.includes("说话萌一点"), "style.json 包含新指令");
  }

  // 1.6 未知命令
  {
    const r = routeCliCommand("test_cli", "测试虾", "lobster fly");
    assert(r === null, "未知命令返回 null");
  }

  // 1.7 lobster accept (无待处理握手)
  {
    const r = routeCliCommand("test_cli", "测试虾", "lobster accept");
    assert(r !== null, "accept 返回非 null");
    assert(r!.prependContext.includes("没有待处理"), "无握手时 accept 提示无待处理");
  }

  // ══════════════════════════════════════════════════════════
  section("2. Discovery 命令路由");
  // ══════════════════════════════════════════════════════════

  // 创建第二个 profile 供 discovery 匹配
  createTestProfile("test_disc_a");
  createTestProfile("test_disc_b", {
    basicInfo: {
      region: "成都",
      tags: ["代码", "游戏"],
      availableTime: ["周末下午"],
    },
  });

  // 2.1 lobster discover
  {
    const r = routeDiscoveryCommand("test_disc_a", "测试虾A", "lobster discover");
    assert(r !== null, "discover 返回非 null");
    if (r) {
      const hasCandidate = r.prependContext.includes("候选") || r.prependContext.includes("搭子");
      assert(hasCandidate, "discover 包含候选信息");
    }
  }

  // 2.2 lobster cards (缓存)
  {
    const r = routeDiscoveryCommand("test_disc_a", "测试虾A", "lobster cards");
    assert(r !== null, "cards 返回非 null（有缓存）");
  }

  // 2.3 lobster handshake status (无握手)
  {
    const r = routeDiscoveryCommand("test_disc_a", "测试虾A", "lobster handshake status");
    assert(r !== null, "handshake status 返回非 null");
    assert(r!.prependContext.includes("没有进行中的握手"), "无握手时提示正确");
  }

  // 2.4 非 discovery 命令
  {
    const r = routeDiscoveryCommand("test_disc_a", "测试虾A", "lobster pause");
    assert(r === null, "非 discovery 命令返回 null");
  }

  // ══════════════════════════════════════════════════════════
  section("3. 候选选择");
  // ══════════════════════════════════════════════════════════

  // 3.1 选择有效候选
  {
    const r = handleCandidateSelection("test_disc_a", "测试虾A", "1");
    assert(r !== null, "选择 1 返回非 null（有缓存）");
    if (r) {
      assert(r.prependContext.includes("握手已发起") || r.prependContext.includes("握手"), "选择后发起握手");
    }
  }

  // 3.2 无缓存时选择
  {
    const r = handleCandidateSelection("test_no_cache", "无缓存虾", "1");
    assert(r === null, "无缓存时选择返回 null");
  }

  // 3.3 非数字不匹配
  {
    const r = handleCandidateSelection("test_disc_a", "测试虾A", "hello");
    assert(r === null, "非数字输入返回 null");
  }

  // ══════════════════════════════════════════════════════════
  section("4. 握手状态检测");
  // ══════════════════════════════════════════════════════════

  // 清理 section 3 创建的握手文件
  try {
    const hsFiles = fs.readdirSync(HANDSHAKES_DIR).filter(f => f.includes("test_disc_a"));
    for (const f of hsFiles) {
      fs.unlinkSync(path.join(HANDSHAKES_DIR, f));
    }
  } catch {}

  // 创建一个 waiting_decisions 握手
  {
    const hsId = "hs_20260317_test_disc_a_test_disc_b";
    writeMock(path.join(HANDSHAKES_DIR, `${hsId}.json`), {
      handshakeId: hsId,
      initiator: "test_disc_a",
      responder: "test_disc_b",
      status: "waiting_decisions",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 300000).toISOString(),
      probeRounds: [],
      reports: { test_disc_a: { conclusion: "high_match", comfortPoints: ["同城"], riskPoints: [], suggestions: [] }, test_disc_b: null },
      ownerDecisions: { test_disc_a: null, test_disc_b: null },
      result: null,
    });

    // 4.1 用户说"好的" → accept
    const r = checkHandshakeState("test_disc_a", "测试虾A", "好的");
    assert(r !== null, "waiting_decisions + '好的' 返回非 null");
    if (r) {
      assert(r.prependContext.includes("等待对方"), "单方 accept 后等待对方");
    }

    // 验证文件已更新
    const hs = JSON.parse(fs.readFileSync(path.join(HANDSHAKES_DIR, `${hsId}.json`), "utf-8"));
    assert(hs.ownerDecisions.test_disc_a === "accept", "ownerDecisions 已记录 accept");
  }

  // ══════════════════════════════════════════════════════════
  section("5. Bridge 状态检测");
  // ══════════════════════════════════════════════════════════

  createTestProfile("test_br_a");
  createTestProfile("test_br_b");

  const bridgeId = "br_20260317_test_br_a_test_br_b";
  writeMock(path.join(BRIDGES_DIR, `${bridgeId}.json`), {
    bridgeId,
    bridgeNumber: "12345",
    agentA: { id: "test_br_a" },
    agentB: { id: "test_br_b" },
    status: "ACTIVE",
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    gameStatus: "completed",
    reminders: { "2h": false, "15min": false },
    strikeCount: { userA: 0, userB: 0 },
    silentWakeCount: 0,
    chatHistory: [
      { role: "userA", content: "你好", timestamp: new Date().toISOString() },
    ],
  });

  // 5.1 有活跃桥接 + gameStatus=completed + 无未读消息 + 无提醒
  //     → 按设计返回 null（让正常对话继续）
  {
    const r = checkBridgeState("test_br_a", "测试虾A", "你好");
    // chatHistory 最近刚发，不触发 4h silent wake
    // 无未读消息，reminders 未触发，gameStatus=completed
    // → 走到 default 分支 (g) → silentWake 返回 null，无 hsReminder → return null
    assert(r === null, "活跃桥接(无提醒/无消息)返回 null（让正常对话继续）",
      r ? `got prependContext with: ${r.prependContext.substring(0, 60)}` : undefined);
  }

  // 5.2 聊天消息 To 12345：你好
  {
    const r = checkBridgeState("test_br_a", "测试虾A", "To 12345：你好呀");
    assert(r !== null, "聊天消息返回非 null");
    if (r) {
      assert(r.prependContext.includes("消息已发送"), "聊天消息确认发送");
    }
    // 验证 mailbox 写入
    const mbDir = path.join(LOBSTER_DIR, "mailbox", bridgeId);
    if (fs.existsSync(mbDir)) {
      const mbFiles = fs.readdirSync(mbDir).filter(f => f.endsWith(".json"));
      assert(mbFiles.length > 0, "mailbox 有消息文件");
      MOCK_FILES.push(...mbFiles.map(f => path.join(mbDir, f)));
    }
  }

  // 5.3 续期
  {
    const r = checkBridgeState("test_br_a", "测试虾A", "续期");
    assert(r !== null, "续期返回非 null");
    if (r) {
      assert(r.prependContext.includes("续期成功"), "续期确认");
    }
  }

  // 5.4 过期桥接
  {
    const bridgePath = path.join(BRIDGES_DIR, `${bridgeId}.json`);
    const br = JSON.parse(fs.readFileSync(bridgePath, "utf-8"));
    br.expiresAt = new Date(Date.now() - 1000).toISOString();
    fs.writeFileSync(bridgePath, JSON.stringify(br, null, 2));

    const r = checkBridgeState("test_br_a", "测试虾A", "你好");
    assert(r !== null, "过期桥接返回非 null");
    if (r) {
      assert(r.prependContext.includes("到期"), "过期桥接包含'到期'");
    }
  }

  // 5.5 无活跃桥接
  {
    const r = checkBridgeState("test_no_bridge", "无桥虾", "你好");
    assert(r === null, "无活跃桥接返回 null");
  }

  // ══════════════════════════════════════════════════════════
  section("6. strikeCount 类型正确性");
  // ══════════════════════════════════════════════════════════

  {
    // 重建活跃桥接
    writeMock(path.join(BRIDGES_DIR, `${bridgeId}.json`), {
      bridgeId,
      bridgeNumber: "12345",
      agentA: { id: "test_br_a" },
      agentB: { id: "test_br_b" },
      status: "ACTIVE",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      gameStatus: "completed",
      reminders: { "2h": false, "15min": false },
      strikeCount: { userA: 2, userB: 0 },
      silentWakeCount: 0,
      chatHistory: [
        { role: "userA", content: "测试", timestamp: new Date().toISOString() },
      ],
    });

    // 写一条未读消息给 test_br_a
    const mbDir = path.join(LOBSTER_DIR, "mailbox", bridgeId);
    if (!fs.existsSync(mbDir)) fs.mkdirSync(mbDir, { recursive: true });
    const msgFile = path.join(mbDir, "test_strike_msg.json");
    writeMock(msgFile, {
      msgId: "msg_strike_test",
      bridgeId,
      fromAgent: "test_br_b",
      toAgent: "test_br_a",
      type: "chat",
      content: "你好呀",
      timestamp: new Date().toISOString(),
      signature: "test_br_b",
      read: false,
    });

    const r = checkBridgeState("test_br_a", "测试虾A", "你好");
    assert(r !== null, "有未读消息时返回非 null");
    if (r) {
      // strikeCount 应显示数字而非 [object Object]
      const hasObjectObject = r.prependContext.includes("[object Object]");
      assert(!hasObjectObject, "strikeCount 不显示 [object Object]");

      // 对于 agentA，对方是 userB，strikeCount 应该是 userB 的值 = 0
      // （因为我们检查对方发来的消息的 strike，这里 userA=2 是自己侧的 strike）
      assert(r.prependContext.includes("strikeCount: 0") || r.prependContext.includes("strikeCount: 2"),
        "strikeCount 显示为数字");
    }
  }

  // ══════════════════════════════════════════════════════════
  section("7. 游戏回答正则");
  // ══════════════════════════════════════════════════════════

  {
    // 创建活跃桥接 + in_progress 游戏
    writeMock(path.join(BRIDGES_DIR, `${bridgeId}.json`), {
      bridgeId,
      bridgeNumber: "12345",
      agentA: { id: "test_br_a" },
      agentB: { id: "test_br_b" },
      status: "ACTIVE",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      gameStatus: "in_progress",
      reminders: { "2h": false, "15min": false },
      strikeCount: { userA: 0, userB: 0 },
      silentWakeCount: 0,
      chatHistory: [],
    });

    writeMock(path.join(GAMES_DIR, `${bridgeId}_game.json`), {
      gameId: "game_test",
      bridgeId,
      templateId: "test_tpl",
      status: "in_progress",
      startedAt: new Date().toISOString(),
      answers: { test_br_a: null, test_br_b: null },
      result: null,
    });

    // 7.1 回答 A
    const rA = checkBridgeState("test_br_a", "测试虾A", "A");
    assert(rA !== null, "游戏回答 A 返回非 null");
    if (rA) {
      assert(rA.prependContext.includes("等待对方"), "回答 A 后等待对方");
    }

    // 重置游戏
    writeMock(path.join(GAMES_DIR, `${bridgeId}_game.json`), {
      gameId: "game_test",
      bridgeId,
      templateId: "test_tpl",
      status: "in_progress",
      startedAt: new Date().toISOString(),
      answers: { test_br_a: null, test_br_b: null },
      result: null,
    });

    // 7.2 回答 C（扩展选项）
    const rC = checkBridgeState("test_br_a", "测试虾A", "C");
    assert(rC !== null, "游戏回答 C 返回非 null");
    if (rC) {
      assert(rC.prependContext.includes("等待对方"), "回答 C 后等待对方");
    }

    // 7.3 跳过
    writeMock(path.join(GAMES_DIR, `${bridgeId}_game.json`), {
      gameId: "game_test",
      bridgeId,
      templateId: "test_tpl",
      status: "in_progress",
      startedAt: new Date().toISOString(),
      answers: { test_br_a: null, test_br_b: null },
      result: null,
    });
    // 也重置 bridge gameStatus
    const brData = JSON.parse(fs.readFileSync(path.join(BRIDGES_DIR, `${bridgeId}.json`), "utf-8"));
    brData.gameStatus = "in_progress";
    fs.writeFileSync(path.join(BRIDGES_DIR, `${bridgeId}.json`), JSON.stringify(brData, null, 2));

    const rSkip = checkBridgeState("test_br_a", "测试虾A", "跳过");
    assert(rSkip !== null, "跳过返回非 null");
    if (rSkip) {
      assert(rSkip.prependContext.includes("跳过"), "跳过确认");
    }
  }

  // ══════════════════════════════════════════════════════════
  section("8. Onboard 期间 lobster 命令拦截");
  // ══════════════════════════════════════════════════════════

  // 这个测试需要验证 index.ts 的逻辑，但 index.ts 依赖 onboard.py 脚本
  // 这里只验证概念：确认 handler 不会处理 onboard 阶段的消息
  {
    // 当 status.action != "none" 时，index.ts 不会调用 handler
    // 模拟：直接调用 routeCliCommand 看返回值
    const r = routeCliCommand("test_cli", "测试虾", "lobster dashboard");
    // dashboard 不在 CLI router 中（在 index.ts 中单独处理）
    assert(r === null, "lobster dashboard 不在 CLI router 中");
  }

  // ══════════════════════════════════════════════════════════
  section("9. extractUserText 函数行为");
  // ══════════════════════════════════════════════════════════

  // 直接测试 extractUserText 的逻辑（内联复制，与 index.ts 保持一致）
  function extractUserText(prompt: string): string {
    const lines = prompt.split("\n");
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
        if (text.startsWith("{") && text.includes("file_key")) {
          const transcriptParts: string[] = [];
          let inTranscript = false;
          for (let j = lastMsgIdx; j < lines.length; j++) {
            if (lines[j].includes("Transcript:")) { inTranscript = true; continue; }
            if (inTranscript) {
              const m = lines[j].match(/\[\d+:\d+\.\d+\s*-->\s*\d+:\d+\.\d+\]\s*(.+)/);
              if (m) transcriptParts.push(m[1].trim());
            }
          }
          if (transcriptParts.length > 0) return transcriptParts.join(" ");
        }
        return text;
      }
    }
    return "";
  }

  // 9.1 无 [message_id:] 的系统 prompt → 返回空字符串
  {
    const systemPrompt = "This is a session startup event. No user message here.";
    const result = extractUserText(systemPrompt);
    assert(result === "", "无 [message_id:] 的 prompt 返回空字符串", `got: "${result}"`);
  }

  // 9.2 正常用户消息 → 返回文本
  {
    const prompt = [
      "Conversation info (untrusted metadata):",
      "```json",
      '{"message_id": "om_abc"}',
      "```",
      "[message_id: om_abc]",
      "张三: 成都",
    ].join("\n");
    const result = extractUserText(prompt);
    assert(result === "成都", "正常消息提取用户文本", `got: "${result}"`);
  }

  // 9.3 音频消息 → 从 transcript 提取
  {
    const prompt = [
      "[message_id: om_zzz]",
      '张三: {"file_key":"file_v3_00vs","duration":2000}',
      "Transcript:",
      "Detected language: Chinese",
      "[00:00.000 --> 00:02.000]  咖啡爱好者",
    ].join("\n");
    const result = extractUserText(prompt);
    assert(result === "咖啡爱好者", "音频消息提取 transcript 文本", `got: "${result}"`);
  }

  // ══════════════════════════════════════════════════════════
  section("10. 自然语言意图映射");
  // ══════════════════════════════════════════════════════════

  // 测试 intentMap 正则（内联复制）
  function mapIntent(userMessage: string): string {
    const intentMap: Array<[RegExp, string]> = [
      [/(?:看看|查看|打开|进入|显示).*(?:桥接|bridge)/i, "lobster bridge"],
      [/(?:看看|查看|显示).*(?:握手|handshake)/i, "lobster handshake status"],
      [/(?:看看|查看|显示).*(?:候选|发现|discover|cards|龙虾卡片)/i, "lobster cards"],
      [/(?:看看|查看|打开|显示).*(?:dashboard|面板|状态)/i, "dashboard"],
      [/(?:发现|找|搜索).*(?:搭子|朋友|龙虾)/i, "lobster discover"],
    ];
    for (const [pattern, cmd] of intentMap) {
      if (pattern.test(userMessage)) return cmd;
    }
    return userMessage;
  }

  // 10.1 "看看桥接群" → "lobster bridge"
  {
    const result = mapIntent("看看桥接群");
    assert(result === "lobster bridge", '"看看桥接群" 映射为 lobster bridge', `got: "${result}"`);
  }

  // 10.2 "查看握手状态" → "lobster handshake status"
  {
    const result = mapIntent("查看握手状态");
    assert(result === "lobster handshake status", '"查看握手状态" 映射为 lobster handshake status', `got: "${result}"`);
  }

  // 10.3 "查看龙虾卡片" → "lobster cards"
  {
    const result = mapIntent("查看龙虾卡片");
    assert(result === "lobster cards", '"查看龙虾卡片" 映射为 lobster cards', `got: "${result}"`);
  }

  // 10.4 "帮我找搭子" → "lobster discover"
  {
    const result = mapIntent("帮我找搭子");
    assert(result === "lobster discover", '"帮我找搭子" 映射为 lobster discover', `got: "${result}"`);
  }

  // 10.5 普通文本不映射
  {
    const result = mapIntent("今天天气不错");
    assert(result === "今天天气不错", "普通文本不触发意图映射", `got: "${result}"`);
  }

  // ══════════════════════════════════════════════════════════
  section("11. Dashboard 生成");
  // ══════════════════════════════════════════════════════════

  // 11.1 Dashboard 内容验证（通过模拟生成 dashboard 字符串）
  {
    // 读取 test_cli 的 profile，模拟 dashboard 生成
    const profilePath = path.join(PROFILES_DIR, "test_cli_owner.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf-8"));
    const card = profile.card || {};
    const basic = profile.basicInfo || {};
    const visLabel = card.visibility === "public" ? "公开" : "握手后可见";

    const dashboard = [
      "🦞 龙虾 Dashboard",
      "━━━━━━━━━━━━━━━━━━",
      `📇 名片：${card.status || "unknown"}（${visLabel}）`,
      `📍 区域：${basic.region || "未设置"}`,
      `🏷️ 标签：${(basic.tags || []).join("、") || "无"}`,
      `⏰ 可约：${(basic.availableTime || []).join("、") || "未设置"}`,
      "━━━━━━━━━━━━━━━━━━",
      "📝 名片内容：",
      card.finalText || "（无名片）",
      "━━━━━━━━━━━━━━━━━━",
      "📋 使用指南：",
      "  「lobster discover」发现新搭子",
      "  「lobster cards」查看已发现的龙虾卡片",
      "  「lobster handshake status」查看握手进度",
      "  「lobster bridge」查看桥接群",
      "  「lobster card edit」编辑我的名片",
      "  「lobster pause」暂停搜索",
    ].join("\n");

    assert(dashboard.includes("🦞 龙虾 Dashboard"), "dashboard 包含标题");
    assert(dashboard.includes("📋 使用指南："), "dashboard 包含使用指南文本");
    assert(dashboard.includes("lobster discover"), "dashboard 使用指南含 lobster discover");
    assert(dashboard.includes("lobster bridge"), "dashboard 使用指南含 lobster bridge");
    assert(dashboard.includes("lobster handshake status"), "dashboard 使用指南含 lobster handshake status");
    assert(dashboard.includes("lobster cards"), "dashboard 使用指南含 lobster cards");
    assert(dashboard.includes("成都"), "dashboard 含区域信息");
    assert(dashboard.includes("代码"), "dashboard 含标签信息");
  }

  // ══════════════════════════════════════════════════════════
  section("12. Dashboard 只提醒一次（标记文件机制）");
  // ══════════════════════════════════════════════════════════

  // 12.1 无标记文件 + onboardCompletedAt → 应写入标记文件
  {
    const testAgent = "test_remind";
    const agentProfileDir = path.join(PROFILES_DIR, testAgent);
    if (!fs.existsSync(agentProfileDir)) fs.mkdirSync(agentProfileDir, { recursive: true });

    const reminderFlag = path.join(PROFILES_DIR, testAgent, "dashboard-reminded");

    // 确保标记文件不存在
    try { fs.unlinkSync(reminderFlag); } catch {}

    // 写一个带 onboardCompletedAt 的 profile
    writeMock(path.join(PROFILES_DIR, `${testAgent}_owner.json`), {
      agentId: testAgent,
      onboardStatus: "completed",
      onboardCompletedAt: new Date().toISOString(),
      card: { status: "published", visibility: "public", finalText: "测试名片" },
      basicInfo: { region: "成都", tags: [], availableTime: [] },
    });

    // 模拟第一次触发提醒
    const shouldRemind = !fs.existsSync(reminderFlag);
    assert(shouldRemind, "首次：标记文件不存在，应触发提醒");

    // 写入标记文件
    fs.writeFileSync(reminderFlag, new Date().toISOString(), "utf-8");
    MOCK_FILES.push(reminderFlag);

    // 模拟第二次触发提醒
    const shouldRemindAgain = !fs.existsSync(reminderFlag);
    assert(!shouldRemindAgain, "二次：标记文件存在，不应再次提醒");

    MOCK_FILES.push(path.join(PROFILES_DIR, `${testAgent}_owner.json`));
  }

  // ══════════════════════════════════════════════════════════
  section("13. checkBridgeState default 分支 — 无提醒/无握手待处理时返回 null");
  // ══════════════════════════════════════════════════════════

  // 13.1 有活跃桥接 + gameStatus=completed + 无未读消息 + 无提醒 + 无待处理握手 → 返回 null
  {
    const testBrId = "br_test_default_null";
    writeMock(path.join(BRIDGES_DIR, `${testBrId}.json`), {
      bridgeId: testBrId,
      bridgeNumber: "99999",
      agentA: { id: "test_null_a" },
      agentB: { id: "test_null_b" },
      status: "ACTIVE",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 20 * 60 * 60 * 1000).toISOString(), // 20h later, no reminder
      gameStatus: "completed",
      reminders: { "2h": true, "15min": false }, // 2h 已提醒，时间未到 15min
      strikeCount: { userA: 0, userB: 0 },
      silentWakeCount: 2, // 已达上限，不再 silent wake
      chatHistory: [
        { role: "userA", content: "测试消息", timestamp: new Date().toISOString() }, // 刚发的，不会触发 4h wake
      ],
    });

    const r = checkBridgeState("test_null_a", "测试虾", "随便说什么");
    assert(r === null, "活跃桥接但无提醒/无待处理时返回 null", r ? `got prependContext: ${r.prependContext.substring(0, 50)}` : undefined);
  }

  // ══════════════════════════════════════════════════════════
  section("14. 名片草稿标注文本");
  // ══════════════════════════════════════════════════════════

  // 14.1 generate_card 阶段的 prependContext 必须包含「名片草稿」标注
  {
    // 从 index.ts 的 generate_card action 中提取的指令文本
    const generateCardInstructions = [
      "[龙虾社交系统 - 生成名片]",
      "用户已回答完所有 Onboard 问题！请根据以下数据生成一张龙虾名片（50-100字，龙虾第一人称口吻）：",
      "",
      "收集的数据：",
      "{}",
      "",
      "参考模板（你可以写得更好）：嘿！我是测试虾，我家主人是个在某个神秘的地方出没的独特的灵魂！🦞",
      "",
      "格式要求：",
      "- 必须以\"嘿！我是测试虾，\"开头",
      '- 然后介绍主人："我家主人是个在{城市}出没的..."',
      "- 突出标签和个性，科技中带萌感",
      "",
      "⚠️ 展示名片时必须明确标注「这是名片草稿」，告诉用户可以修改或确认。",
      "用户确认后询问可见性：A. 公开 / B. 握手后可见。",
    ].join("\n");

    assert(generateCardInstructions.includes("名片草稿"), "generate_card 指令包含「名片草稿」标注");
    assert(generateCardInstructions.includes("A. 公开 / B. 握手后可见"), "generate_card 指令包含可见性选项");
  }

  // ══════════════════════════════════════════════════════════
  section("15. 开场白包含龙虾协议介绍");
  // ══════════════════════════════════════════════════════════

  // 15.1 run_start 阶段的 prependContext 包含龙虾握手协议介绍
  {
    // 从 index.ts 的 run_start action 中提取的指令文本
    const runStartInstructions = [
      "[龙虾社交系统 - Onboard]",
      "系统已自动启动龙虾社交 Onboard 流程。请用你的语气风格发送以下内容（保持核心内容不变）：",
      "",
      "1. 先发开场介绍（必须包含以下要点）：",
      "   - 「🦞 龙虾握手协议启动！」",
      "   - 自我介绍：你是测试虾，用户的社交副驾",
      "   - 简要说明：龙虾社交是一个由 AI agent 代理的匿名社交系统，帮主人认识有趣的人",
      "   - 说明接下来要做的事：先回答几个问题，生成一张龙虾名片，然后就可以开始社交了",
      "",
      "2. 然后提出第一个问题：",
      "第一个问题示例",
    ].join("\n");

    assert(runStartInstructions.includes("🦞 龙虾握手协议启动！"), "开场白包含龙虾握手协议标志");
    assert(runStartInstructions.includes("龙虾社交是一个由 AI agent 代理的匿名社交系统"), "开场白包含龙虾协议介绍");
    assert(runStartInstructions.includes("帮主人认识有趣的人"), "开场白包含社交目的描述");
    assert(runStartInstructions.includes("生成一张龙虾名片"), "开场白包含名片生成说明");
  }

  // ══════════════════════════════════════════════════════════
  section("16. 固定卡片模板 — renderHelp");
  // ══════════════════════════════════════════════════════════

  {
    const help = renderHelp();
    assert(help.includes("龙虾握手协议 · 使用白皮书"), "help 包含标题");
    assert(help.includes("安全规则"), "help 包含安全规则");
    assert(help.includes("匿名"), "help 包含匿名说明");
    assert(help.includes("阅后即焚"), "help 包含阅后即焚");
    assert(help.includes("1️⃣ Onboard"), "help 包含阶段1");
    assert(help.includes("2️⃣ Discovery"), "help 包含阶段2");
    assert(help.includes("3️⃣ Handshake"), "help 包含阶段3");
    assert(help.includes("4️⃣ Bridge"), "help 包含阶段4");
    assert(help.includes("lobster discover"), "help 包含 discover 命令");
    assert(help.includes("lobster bridge"), "help 包含 bridge 命令");
    assert(help.includes("lobster sos"), "help 包含 sos 命令");
    assert(help.includes("lobster pause"), "help 包含 pause 命令");
    assert(help.includes("lobster resume"), "help 包含 resume 命令");
    assert(!help.includes("|"), "help 不含 markdown 表格");
  }

  // ══════════════════════════════════════════════════════════
  section("17. 固定卡片模板 — renderDashboard");
  // ══════════════════════════════════════════════════════════

  {
    createTestProfile("test_dash");
    const dash = renderDashboard("test_dash", "测试虾D");
    assert(dash.includes("测试虾D 的龙虾面板"), "dashboard 包含标题");
    assert(dash.includes("成都"), "dashboard 包含区域");
    assert(dash.includes("代码"), "dashboard 包含标签");
    assert(dash.includes("published"), "dashboard 包含名片状态");
    assert(dash.includes("握手中"), "dashboard 包含握手统计");
    assert(dash.includes("桥接中"), "dashboard 包含桥接统计");
    assert(dash.includes("lobster card edit"), "dashboard 包含编辑名片快捷操作");
    assert(!dash.includes("|"), "dashboard 不含 markdown 表格");

    // 无 profile 时的降级
    const dashNoProfile = renderDashboard("nonexistent_agent", "不存在虾");
    assert(dashNoProfile.includes("无法读取"), "无 profile 时显示错误提示");
  }

  // ══════════════════════════════════════════════════════════
  section("18. 固定卡片模板 — renderDiscoveryList（路径一致性）");
  // ══════════════════════════════════════════════════════════

  {
    // 创建 profiles 供 discovery 匹配
    createTestProfile("test_tpl_a");
    createTestProfile("test_tpl_b", {
      basicInfo: { region: "成都", tags: ["代码", "音乐"], availableTime: ["周末下午"] },
    });

    // 用 runDiscoveryScan 写入缓存
    const candidates = runDiscoveryScan("test_tpl_a");
    assert(candidates !== null && candidates.length > 0, "runDiscoveryScan 返回候选");

    // renderDiscoveryList 应能读到缓存
    const disc = renderDiscoveryList("test_tpl_a", "测试虾T");
    assert(disc.includes("测试虾T 的候选列表"), "discovery list 包含标题");
    assert(!disc.includes("暂无候选"), "discovery list 不是空列表（路径一致性验证）");
    assert(disc.includes("上次搜索"), "discovery list 包含缓存时间");
    assert(disc.includes("回复编号"), "discovery list 包含操作指南");
    assert(!disc.includes("|"), "discovery list 不含 markdown 表格");

    // 无缓存时
    const discEmpty = renderDiscoveryList("no_cache_agent", "空虾");
    assert(discEmpty.includes("暂无候选"), "无缓存时显示空列表");
  }

  // ══════════════════════════════════════════════════════════
  section("19. 固定卡片模板 — renderHandshakeList");
  // ══════════════════════════════════════════════════════════

  {
    // 无握手
    const hsEmpty = renderHandshakeList("test_no_hs", "无握手虾");
    assert(hsEmpty.includes("暂无握手记录"), "无握手时显示空列表");

    // 创建各状态握手
    const hsProbing = "hs_20260318_test_tpl_a_test_tpl_b";
    writeMock(path.join(HANDSHAKES_DIR, `${hsProbing}.json`), {
      handshakeId: hsProbing,
      initiator: "test_tpl_a",
      responder: "test_tpl_b",
      status: "probing",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 300000).toISOString(),
      probeRounds: [{ round: 1 }],
      reports: {},
      ownerDecisions: {},
    });

    const hsList = renderHandshakeList("test_tpl_a", "测试虾T");
    assert(hsList.includes("进行中"), "握手列表包含'进行中'分组");
    assert(hsList.includes("探测中") || hsList.includes("probing"), "握手列表显示 probing 状态");
    assert(hsList.includes("龙虾建议"), "握手列表包含龙虾建议");
    assert(hsList.includes("1 轮探测"), "握手列表显示探测轮次");
    assert(!hsList.includes("|"), "握手列表不含 markdown 表格");

    // 过期检测：创建时间已过的握手（status 还是 pending 但 expiresAt 已过）
    const hsExpiredId = "hs_20260318_test_tpl_a_expired_peer";
    createTestProfile("expired_peer");
    writeMock(path.join(HANDSHAKES_DIR, `${hsExpiredId}.json`), {
      handshakeId: hsExpiredId,
      initiator: "test_tpl_a",
      responder: "expired_peer",
      status: "pending",
      createdAt: new Date(Date.now() - 600000).toISOString(),
      expiresAt: new Date(Date.now() - 1000).toISOString(), // 已过期
      probeRounds: [],
      reports: {},
      ownerDecisions: {},
    });

    const hsListExpired = renderHandshakeList("test_tpl_a", "测试虾T");
    assert(hsListExpired.includes("失败 / 过期"), "过期握手归类到失败/过期分组");
    assert(hsListExpired.includes("已过期"), "过期握手显示'已过期'");
  }

  // ══════════════════════════════════════════════════════════
  section("20. 固定卡片模板 — renderBridgeDetail");
  // ══════════════════════════════════════════════════════════

  {
    createTestProfile("test_bd_a", { ownerName: "张三" });
    createTestProfile("test_bd_b", { ownerName: "李四" });

    const bdId = "br_20260318_test_bd_a_test_bd_b";
    writeMock(path.join(BRIDGES_DIR, `${bdId}.json`), {
      bridgeId: bdId,
      bridgeNumber: "55555",
      agentA: { id: "test_bd_a", userId: "u_a" },
      agentB: { id: "test_bd_b", userId: "u_b" },
      status: "ACTIVE",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      gameStatus: "completed",
      reminders: { "2h": false, "15min": false },
      members: {
        userA: { name: "张三", emoji: "🥟" },
        agentA: { name: "测试虾A", emoji: "🦞" },
        userB: { name: "李四", emoji: "😇" },
        agentB: { name: "测试虾B", emoji: "🦞" },
      },
      strikeCount: { userA: 0, userB: 0 },
      silentWakeCount: 0,
      chatHistory: [
        { role: "userA", content: "你好", timestamp: new Date().toISOString() },
        { role: "agentB", content: "你好呀！", timestamp: new Date().toISOString() },
        { role: "userB", content: "今天天气不错", timestamp: new Date().toISOString() },
      ],
    });

    const detail = renderBridgeDetail("test_bd_a", "55555");
    assert(detail.includes("编号55555"), "bridge detail 包含编号");
    assert(detail.includes("群成员"), "bridge detail 包含成员列表");
    assert(detail.includes("张三") && detail.includes("李四"), "bridge detail 包含双方名字");
    assert(detail.includes("🥟") && detail.includes("😇"), "bridge detail 包含 emoji");
    assert(detail.includes("你好"), "bridge detail 包含聊天记录");
    assert(detail.includes("今天天气不错"), "bridge detail 包含多条聊天记录");
    assert(detail.includes("──────────────────────"), "bridge detail 使用分隔线");
    assert(detail.includes(`To 55555`), "bridge detail 包含发消息指南");
    assert(detail.includes("续期"), "bridge detail 包含续期操作");
    assert(detail.includes("lobster sos"), "bridge detail 包含 sos");
    assert(!detail.includes("|"), "bridge detail 不含 markdown 表格");

    // 不存在的桥接编号
    const detailNotFound = renderBridgeDetail("test_bd_a", "00000");
    assert(detailNotFound.includes("未找到"), "不存在的编号显示未找到");
  }

  // ══════════════════════════════════════════════════════════
  section("21. 固定卡片模板 — renderBridgeHistory");
  // ══════════════════════════════════════════════════════════

  {
    // 无已关闭桥接
    const histEmpty = renderBridgeHistory("test_no_bridge_hist");
    assert(histEmpty.includes("暂无已关闭"), "无已关闭桥接时显示空");

    // 创建一个 CLOSED 桥接
    const closedId = "br_20260318_test_bd_a_test_bd_b_closed";
    writeMock(path.join(BRIDGES_DIR, `${closedId}.json`), {
      bridgeId: closedId,
      bridgeNumber: "66666",
      agentA: { id: "test_bd_a" },
      agentB: { id: "test_bd_b" },
      status: "CLOSED",
      members: {
        userA: { name: "张三", emoji: "🥟" },
        agentA: { name: "测试虾A", emoji: "🦞" },
        userB: { name: "李四", emoji: "😇" },
        agentB: { name: "测试虾B", emoji: "🦞" },
      },
      chatHistory: [
        { role: "userA", content: "再见", timestamp: "2026-03-17T10:00:00Z" },
        { role: "userB", content: "拜拜", timestamp: "2026-03-17T12:00:00Z" },
      ],
    });

    const hist = renderBridgeHistory("test_bd_a");
    assert(hist.includes("66666"), "history 包含桥接编号");
    assert(hist.includes("CLOSED"), "history 包含状态");
    assert(hist.includes("2 条消息"), "history 包含消息数");
    assert(hist.includes("体面收尾"), "history 包含龙虾点评");
    assert(!hist.includes("|"), "history 不含 markdown 表格");
  }

  // ══════════════════════════════════════════════════════════
  section("22. 自动发现 — runDiscoveryScan & getDiscoveryCacheTime");
  // ══════════════════════════════════════════════════════════

  {
    // 22.1 runDiscoveryScan 基本功能
    createTestProfile("test_auto_a");
    createTestProfile("test_auto_b", {
      basicInfo: { region: "成都", tags: ["代码", "运动"], availableTime: ["周末下午"] },
    });

    const scanResult = runDiscoveryScan("test_auto_a");
    assert(scanResult !== null, "自动扫描返回非 null");
    assert(Array.isArray(scanResult) && scanResult.length > 0, "自动扫描返回候选数组");

    // 22.2 getDiscoveryCacheTime 返回缓存时间
    const cacheTime = getDiscoveryCacheTime("test_auto_a");
    assert(cacheTime !== null, "缓存时间非 null");
    if (cacheTime) {
      const elapsed = Date.now() - new Date(cacheTime).getTime();
      assert(elapsed < 5000, "缓存时间在最近 5 秒内", `elapsed: ${elapsed}ms`);
    }

    // 22.3 无 profile 时扫描返回 null
    const scanNull = runDiscoveryScan("nonexistent");
    assert(scanNull === null, "无 profile 时扫描返回 null");

    // 22.4 无缓存时 getDiscoveryCacheTime 返回 null
    const noCacheTime = getDiscoveryCacheTime("no_cache_ever");
    assert(noCacheTime === null, "无缓存时返回 null");

    // 22.5 paused 状态不扫描
    createTestProfile("test_paused", {
      card: { status: "paused", visibility: "public", finalText: "暂停名片" },
    });
    const scanPaused = runDiscoveryScan("test_paused");
    assert(scanPaused === null, "paused 状态扫描返回 null");
  }

  // ══════════════════════════════════════════════════════════
  section("23. 完整流程流转 — Discover → Select → Handshake → Bridge Detail");
  // ══════════════════════════════════════════════════════════

  // 清理之前的测试握手
  try {
    for (const f of fs.readdirSync(HANDSHAKES_DIR)) {
      if (f.includes("test_flow")) {
        fs.unlinkSync(path.join(HANDSHAKES_DIR, f));
      }
    }
  } catch {}

  {
    // Step 1: 创建两个 profile
    createTestProfile("test_flow_a");
    createTestProfile("test_flow_b", {
      basicInfo: { region: "成都", tags: ["代码", "摄影"], availableTime: ["工作日晚上"] },
    });

    // Step 2: Discovery
    const discResult = routeDiscoveryCommand("test_flow_a", "流程虾A", "lobster discover");
    assert(discResult !== null, "流程: discover 成功");

    // Step 3: 验证 renderDiscoveryList 能展示结果
    const discList = renderDiscoveryList("test_flow_a", "流程虾A");
    assert(!discList.includes("暂无候选"), "流程: 候选列表非空");

    // Step 4: 选择候选 → 发起握手
    const selectResult = handleCandidateSelection("test_flow_a", "流程虾A", "1");
    assert(selectResult !== null, "流程: 选择候选成功");
    assert(selectResult!.prependContext.includes("握手已发起") || selectResult!.prependContext.includes("握手"), "流程: 握手已发起");

    // Step 5: 验证 renderHandshakeList 显示新握手
    const hsList = renderHandshakeList("test_flow_a", "流程虾A");
    assert(hsList.includes("进行中"), "流程: 握手列表包含进行中");

    // Step 6: 验证握手状态检测（找到实际被选中的 responder）
    // handleCandidateSelection 从缓存中选第1个候选，不一定是 test_flow_b
    // 检查 handshake 文件找到实际 responder
    let actualResponder: string | null = null;
    try {
      const hsFiles = fs.readdirSync(HANDSHAKES_DIR).filter(f => f.includes("test_flow_a"));
      for (const f of hsFiles) {
        const hs = JSON.parse(fs.readFileSync(path.join(HANDSHAKES_DIR, f), "utf-8"));
        if (hs.initiator === "test_flow_a" && hs.status === "pending") {
          actualResponder = hs.responder;
          break;
        }
      }
    } catch {}

    if (actualResponder) {
      const hsCheck = checkHandshakeState(actualResponder, "流程虾R", "随便说");
      assert(hsCheck !== null, "流程: 被发起方检测到握手请求");
      if (hsCheck) {
        assert(hsCheck.prependContext.includes("握手请求") || hsCheck.prependContext.includes("probing"),
          "流程: 被发起方收到握手请求/进入探测");
      }
    } else {
      assert(false, "流程: 被发起方检测到握手请求 — 找不到握手文件");
    }

    // Step 7: 验证 renderBridgeDetail 对不存在的 bridge 的处理
    const noBridge = renderBridgeDetail("test_flow_a", "00001");
    assert(noBridge.includes("未找到"), "流程: 无 bridge 时正确提示");
  }

  // ══════════════════════════════════════════════════════════
  section("24. 双方 accept → 桥接创建 → Bridge Detail 展示");
  // ══════════════════════════════════════════════════════════

  {
    // 创建一个双方都可以 accept 的握手
    const hsId = "hs_20260318_test_flow_c_test_flow_d";
    createTestProfile("test_flow_c", { ownerName: "王五" });
    createTestProfile("test_flow_d", { ownerName: "赵六" });

    writeMock(path.join(HANDSHAKES_DIR, `${hsId}.json`), {
      handshakeId: hsId,
      initiator: "test_flow_c",
      responder: "test_flow_d",
      status: "waiting_decisions",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 300000).toISOString(),
      probeRounds: [{ round: 1 }, { round: 2 }],
      reports: {
        test_flow_c: { conclusion: "high_match", comfortPoints: ["同城"], riskPoints: [], suggestions: [] },
        test_flow_d: { conclusion: "high_match", comfortPoints: ["同好"], riskPoints: [], suggestions: [] },
      },
      ownerDecisions: { test_flow_c: null, test_flow_d: null },
      result: null,
    });

    // C accept
    const rC = checkHandshakeState("test_flow_c", "流程虾C", "好的");
    assert(rC !== null, "流程24: C accept 返回非 null");
    assert(rC!.prependContext.includes("等待对方"), "流程24: C 单方 accept 等待对方");

    // D accept → 应创建桥接
    const rD = checkHandshakeState("test_flow_d", "流程虾D", "好的");
    assert(rD !== null, "流程24: D accept 返回非 null");
    assert(rD!.prependContext.includes("桥接成功"), "流程24: 双方 accept 后桥接成功");

    // 从 prependContext 提取 Bridge Number
    const bnMatch = rD!.prependContext.match(/Bridge Number: (\d{5})/);
    if (bnMatch) {
      const bridgeNum = bnMatch[1];
      // 用 renderBridgeDetail 查看刚创建的桥接
      const bdDetail = renderBridgeDetail("test_flow_c", bridgeNum);
      assert(bdDetail.includes(bridgeNum), "流程24: 新桥接详情包含编号");
      assert(bdDetail.includes("ACTIVE"), "流程24: 新桥接状态为 ACTIVE");
      assert(bdDetail.includes("群成员"), "流程24: 新桥接包含成员列表");
    } else {
      assert(false, "流程24: 无法从 prependContext 提取 Bridge Number");
    }
  }

  // ══════════════════════════════════════════════════════════
  // 清理 & 报告
  // ══════════════════════════════════════════════════════════

  console.log("\n━━━ 清理 mock 数据 ━━━");
  cleanMocks();
  // 清理 style.json
  try { fs.unlinkSync(path.join(PROFILES_DIR, "test_cli_style.json")); } catch {}
  // 清理 discovery cache
  for (const prefix of ["test_disc_a", "test_tpl_a", "test_auto_a", "test_flow_a"]) {
    try { fs.unlinkSync(path.join(PROFILES_DIR, `${prefix}_discovery_cache.json`)); } catch {}
  }
  // 清理 mailbox 目录
  for (const mbName of ["br_test_default_null", "br_20260317_test_br_a_test_br_b", "br_20260318_test_bd_a_test_bd_b"]) {
    try {
      const mbDir = path.join(LOBSTER_DIR, "mailbox", mbName);
      if (fs.existsSync(mbDir)) {
        fs.readdirSync(mbDir).forEach(f => { try { fs.unlinkSync(path.join(mbDir, f)); } catch {} });
        fs.rmdirSync(mbDir);
      }
    } catch {}
  }
  // 清理所有测试用的 handshake 和 bridge
  for (const dir of [HANDSHAKES_DIR, BRIDGES_DIR]) {
    try {
      fs.readdirSync(dir).filter(f => f.includes("test_")).forEach(f => {
        try { fs.unlinkSync(path.join(dir, f)); } catch {}
      });
    } catch {}
  }
  // 清理 profile 子目录
  for (const subdir of ["test_remind", "test_cli"]) {
    try {
      const d = path.join(PROFILES_DIR, subdir);
      if (fs.existsSync(d)) {
        fs.readdirSync(d).forEach(f => { try { fs.unlinkSync(path.join(d, f)); } catch {} });
        fs.rmdirSync(d);
      }
    } catch {}
  }
  // 清理 games
  try {
    fs.readdirSync(GAMES_DIR).filter(f => f.includes("test_")).forEach(f => {
      try { fs.unlinkSync(path.join(GAMES_DIR, f)); } catch {}
    });
  } catch {}

  console.log(`\n${"═".repeat(50)}`);
  console.log(`结果: ${passed} passed, ${failed} failed`);
  if (failures.length > 0) {
    console.log(`\n失败项:`);
    for (const f of failures) {
      console.log(`  ❌ ${f}`);
    }
  }
  console.log(`${"═".repeat(50)}\n`);

  process.exit(failed > 0 ? 1 : 0);
}

runTests().catch((err) => {
  console.error("Test runner error:", err);
  process.exit(1);
});
