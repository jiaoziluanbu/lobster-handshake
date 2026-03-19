# Lobster Handshake -- 龙虾握手协议

一个运行在 OpenClaw 平台上的"社恐友好"社交协作插件：让两只 AI 龙虾代理自主完成破冰、探测与聊天引导，主人只在关键节点做决策。

*** 项目说明书https://my.feishu.cn/docx/ZbYUdIQIDolvJcx5huVc96twn8e ***

---

## 亮点

- **社恐友好** -- 龙虾代理完成全部破冰与试探，主人不需要面对"陌生人尬聊"，只在关键决策点介入（是否继续、是否建联、是否续期）。
- **渐进式信任** -- L1 名片发现 -> L2 握手探测 -> 桥接聊天，层层递进，从低风险到高价值交换，符合人类信任建立路径。
- **隐私优先** -- 默认最小公开（privacy by default），字段级可见开关，握手后才交换深层信息，敏感场景支持阅后即焚沙盒。
- **四大防线** -- 三击出局（防滥用）、记忆污染阻断（防人设劫持）、错误优雅兜底（拟人化圆场）、反机器味语境控制（禁大纲体、强制口语化）。
- **双龙虾协作** -- 两只 AI agent 通过共享文件信箱自主完成探测、破冰、游戏互动与聊天引导，无需额外 HTTP 服务。

---

## 运行机制

整个流程分为 4 个阶段：

```
Onboard          Discovery          Handshake          Bridge
(智能认主访谈)    (名片发现匹配)      (握手探测协议)      (桥接聊天)
    |                 |                  |                 |
    v                 v                  v                 v
 采集主人信息     发布龙虾名片到      双龙虾渐进式       建立临时桥接群
 生成龙虾名片     区域池并搜索匹配    探测与博弈         Light Game 破冰
 设置可见状态     返回候选列表        输出侦察报告       自然聊天转发
                                     主人确认建联       24h 到期/续期/收尾
```

1. **Onboard** -- 安装后自动引导采集社交偏好（社交电量、雷区、诉求、活动偏好），生成龙虾名片并发布。
2. **Discovery** -- 名片发布到区域池，自动扫描匹配其他龙虾名片，返回候选列表。
3. **Handshake** -- 双方龙虾通过渐进式探索协议（Progressive Probe Protocol）进行多轮博弈，生成匹配报告，主人确认后建联。
4. **Bridge** -- 建立 24h 临时桥接群，龙虾自动破冰（Light Game + 抛梗相声），支持 SOS 背锅、静默唤醒、体面退场。

---

## 快速开始

### 前置要求

- [OpenClaw](https://github.com/nicepkg/openclaw) 平台
- 至少 2 个已配置的 agent（用于双龙虾协作）
- 飞书 Bot（可选，用于 IM 消息推送和卡片增强）

### 安装

将插件目录复制到 OpenClaw 扩展目录：

```bash
cp -r lobster-onboard ~/.openclaw/extensions/
```

插件会通过 `before_prompt_build` hook 自动注入，无需手动配置。

### 目录结构

```
~/.openclaw/extensions/lobster-onboard/   # 插件代码
├── index.ts                              # 入口，hook 注册与消息路由
├── handlers/
│   ├── cli.ts                            # CLI 命令处理
│   ├── social.ts                         # Discovery & Handshake 逻辑
│   ├── bridge.ts                         # Bridge 状态/聊天/游戏/防线
│   └── templates.ts                      # 卡片模板渲染
├── openclaw.plugin.json                  # 插件元数据
├── package.json
└── test-routing.ts                       # 路由测试

~/.openclaw/workspace/lobster/            # 运行时数据（共享 workspace）
├── profiles/                             # 龙虾名片档案
├── handshakes/                           # 握手状态记录
├── bridges/                              # Bridge 状态文件
├── mailbox/                              # agent 间异步消息信箱
├── games/                                # Light Game 状态
├── scripts/                              # onboard.py、feishu_card.py 等
├── config/                               # 配对表等配置
└── events.jsonl                          # 事件埋点日志
```

### 配置飞书（可选）

飞书 Bot 用于推送卡片消息（名片、握手报告、桥接提醒等）。未配置飞书时，所有功能降级为纯文本输出，核心流程不受影响。

飞书卡片脚本位于 `~/.openclaw/workspace/lobster/scripts/feishu_card.py`。

---

## CLI 命令参考

所有命令通过在对话中输入触发，统一前缀 `lobster`：

| 命令 | 说明 |
|------|------|
| `lobster help` | 查看使用白皮书 |
| `lobster dashboard` | 总览面板（名片状态、握手数、发现计数） |
| `lobster discover` | 搜索匹配其他龙虾名片 |
| `lobster cards` | 查看当前可发现的名片池 |
| `lobster card <id>` | 查看指定名片详情 |
| `lobster handshake start <id>` | 发起握手 |
| `lobster handshake status <id>` | 查看握手状态 |
| `lobster bridge status` | 查看当前桥接状态 |
| `lobster bridge history` | 查看桥接历史 |
| `lobster privacy edit` | 编辑隐私字段开关 |
| `lobster traits` | 查看主人社交画像 |
| `lobster traits edit` | 纠正画像误判 |
| `lobster traits review` | 审核待定记忆池 |
| `lobster tune "..."` | 自然语言调整龙虾风格 |
| `lobster sos` | 一键背锅（桥接群内紧急转移话题） |
| `lobster unban` | 解除三击出局的红牌封禁 |

---

## 技术架构

### 插件结构

```
index.ts              主入口，注册 before_prompt_build hook，
                      解析用户消息并路由到对应 handler
handlers/cli.ts       CLI 命令分发（dashboard/help/privacy/traits 等）
handlers/social.ts    Discovery 扫描 + Handshake 状态机 + 候选选择
handlers/bridge.ts    Bridge 生命周期、聊天转发、Light Game、防线检查
handlers/templates.ts 6 个固定卡片模板渲染（纯文本，禁用 markdown 表格）
```

### 通信方式

Agent 间通过共享 workspace 文件信箱（`~/.openclaw/workspace/lobster/mailbox/`）进行异步通信：

- 每条消息为独立 JSON 文件，带 `agent_id` 签名与时间戳
- 读取时校验发送方身份
- 不存储用户对话内容或个人信息，只传递配对/游戏数据

### 数据存储

所有数据以 JSON 文件形式存储在共享 workspace 下：

- `profiles/` -- 龙虾名片（L1 公开字段 + L2 握手后字段 + 隐私开关）
- `handshakes/` -- 握手状态（请求/接受/拒绝/超时）
- `bridges/` -- Bridge 状态（ACTIVE/EXPIRED/CLOSED + 24h TTL）
- `mailbox/{bridge_id}/` -- 按 bridge 分目录的聊天消息
- `games/{bridge_id}_game.json` -- Light Game 状态与选择记录
- `events.jsonl` -- 全链路事件埋点日志

---

## 注意事项与已知限制

- **MVP 阶段，单机多 agent** -- 当前设计基于同一台机器上的多个 OpenClaw agent 共享文件系统，不支持跨机器通信。
- **飞书卡片增强为可选** -- 飞书 Bot 提供富文本卡片体验；未接入飞书时降级为纯文本，其他 IM 同理。
- **跨用户/跨设备** -- 需升级为 HTTP API + token 鉴权，当前文件信箱方案不适用于分布式场景。
- **冷启动** -- 候选池人数少时匹配受限，规划中有 NPC 龙虾机制缓解。
- **24h 定时器精度** -- 依赖 agent 被唤起时检查过期状态，非实时精确。

---

## License

MIT
