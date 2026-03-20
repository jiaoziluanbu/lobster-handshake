-- ============================================
-- Lobster Social System - Supabase Schema
-- 龙虾社交系统 v2 跨用户数据库表
-- ============================================

-- 1. profiles - 用户资料 & 龙虾名片
CREATE TABLE profiles (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agent_id TEXT NOT NULL UNIQUE,           -- agent 标识，如 "xiajiao"
  owner_name TEXT,                          -- 主人名称
  lobster_name TEXT,                        -- 龙虾名称
  user_id TEXT,                             -- IM 平台用户 ID (如飞书 open_id)

  -- 基础信息
  region TEXT,                              -- 所处区域
  tags TEXT[],                              -- 个人标签
  available_time TEXT,                      -- 可约时间段

  -- 社交偏好 (四问连击)
  energy_level JSONB,                       -- {choice, label, raw}
  red_flags JSONB,                          -- {choice, label, raw}
  companion_type JSONB,                     -- {choice, label, raw}
  activity_preference JSONB,                -- {choice, label, raw}

  -- 龙虾名片
  card_drafts JSONB,                        -- 3 张草稿
  card_final_text TEXT,                     -- 最终名片文案
  card_visibility TEXT DEFAULT 'public',    -- public / handshake_only
  card_status TEXT DEFAULT 'active',        -- active / paused

  -- Onboard 状态
  onboard_status TEXT DEFAULT 'not_started', -- not_started / ... / completed
  onboard_completed_at TIMESTAMPTZ,

  -- 元数据
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- 2. handshakes - 握手记录
CREATE TABLE handshakes (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  handshake_id TEXT NOT NULL UNIQUE,        -- 如 "hs_20260320_xiajiao_friend"

  initiator_agent_id TEXT NOT NULL,         -- 发起方 agent
  responder_agent_id TEXT NOT NULL,         -- 接收方 agent

  status TEXT DEFAULT 'pending',            -- pending/probing/report_ready/waiting_decisions/accepted/rejected/expired/completed

  -- 探测数据
  probe_data JSONB,                         -- 探测过程记录

  -- 侦察报告
  report JSONB,                             -- {conclusion, comfortPoints, riskPoints, suggestions}

  -- 双方决策
  owner_decisions JSONB DEFAULT '{}',       -- {initiator: "accept"/"reject", responder: "accept"/"reject"}

  -- 通知标记
  flags JSONB DEFAULT '{}',                 -- 各种 flag 如 _notified_xxx, _report_seen_xxx

  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- 3. bridges - 桥接群
CREATE TABLE bridges (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  bridge_id TEXT NOT NULL UNIQUE,           -- 如 "br_20260320_xiajiao_friend"
  bridge_number INTEGER,                    -- 5 位编号

  agent_a TEXT NOT NULL,                    -- A 方 agent ID
  agent_b TEXT NOT NULL,                    -- B 方 agent ID
  user_a TEXT,                              -- A 方用户 ID
  user_b TEXT,                              -- B 方用户 ID

  status TEXT DEFAULT 'ACTIVE',             -- ACTIVE / CLOSED / EXPIRED

  -- 成员信息
  members JSONB,                            -- {agentId: {nickname, emoji, role}}

  -- 游戏状态
  game_status TEXT DEFAULT 'pending',       -- pending / in_progress / completed / skipped

  -- 卡片消息 ID (每侧 IM 各自的)
  card_message_ids JSONB DEFAULT '{}',      -- {agentA: "om_xxx", agentB: "om_yyy"}
  card_prev_ids JSONB DEFAULT '{}',         -- 历史卡片 ID

  -- 聊天记录
  chat_history JSONB DEFAULT '[]',          -- [{role, name, content, timestamp}]

  -- 防线
  strike_count JSONB DEFAULT '{"userA":0,"userB":0}',

  -- 龙虾自聊 & SOS
  silent_wake_count INTEGER DEFAULT 0,
  opener_pending JSONB DEFAULT '[]',        -- string[]
  lobster_chat_pending TEXT,                -- agentId or null

  -- 生命周期
  expires_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- 4. mailbox - 消息信箱
CREATE TABLE mailbox (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  msg_id TEXT NOT NULL UNIQUE,              -- 消息唯一 ID
  bridge_id TEXT,                           -- 关联的 bridge
  handshake_id TEXT,                        -- 关联的 handshake (握手消息)

  from_agent TEXT NOT NULL,                 -- 发送方 agent
  to_agent TEXT NOT NULL,                   -- 接收方 agent

  type TEXT NOT NULL,                       -- chat / game_answer / post_response / handshake_request / handshake_probe / system / ...
  content TEXT,                             -- 消息内容
  metadata JSONB DEFAULT '{}',              -- 额外数据

  read BOOLEAN DEFAULT false,               -- 是否已读
  signature TEXT,                           -- 发送方签名

  created_at TIMESTAMPTZ DEFAULT now()
);

-- 5. games - 游戏状态
CREATE TABLE games (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  bridge_id TEXT NOT NULL,                  -- 关联的 bridge

  template_id TEXT,                         -- 题目 ID (如 "bc_001")
  question TEXT,                            -- 题目内容
  options JSONB,                            -- 选项列表

  answers JSONB DEFAULT '{}',               -- {agentA: "A", agentB: "B"}
  result TEXT,                              -- same_option / different_option / skipped / timeout

  status TEXT DEFAULT 'pending',            -- pending / in_progress / completed / skipped / timeout

  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 6. events - 事件埋点
CREATE TABLE events (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  event_type TEXT NOT NULL,                 -- 事件类型
  agent_id TEXT,                            -- 相关 agent
  bridge_id TEXT,                           -- 相关 bridge
  handshake_id TEXT,                        -- 相关 handshake
  data JSONB DEFAULT '{}',                  -- 事件数据
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 7. discovery_cache - 发现缓存
CREATE TABLE discovery_cache (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agent_id TEXT NOT NULL UNIQUE,            -- 缓存所属 agent
  candidates JSONB DEFAULT '[]',            -- 候选列表
  cached_at TIMESTAMPTZ DEFAULT now()
);

-- ============================================
-- 索引
-- ============================================
CREATE INDEX idx_mailbox_to_agent_read ON mailbox(to_agent, read) WHERE read = false;
CREATE INDEX idx_mailbox_bridge_id ON mailbox(bridge_id);
CREATE INDEX idx_mailbox_handshake_id ON mailbox(handshake_id);
CREATE INDEX idx_bridges_status ON bridges(status);
CREATE INDEX idx_handshakes_status ON handshakes(status);
CREATE INDEX idx_events_type ON events(event_type);
CREATE INDEX idx_events_created ON events(created_at);

-- ============================================
-- 自动更新 updated_at
-- ============================================
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER profiles_updated_at BEFORE UPDATE ON profiles FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER handshakes_updated_at BEFORE UPDATE ON handshakes FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER bridges_updated_at BEFORE UPDATE ON bridges FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ============================================
-- RLS (Row Level Security) - 基础策略
-- ============================================
-- 暂时用 service_role 操作，RLS 先不启用
-- 后续用户量增长后再加精细权限控制
