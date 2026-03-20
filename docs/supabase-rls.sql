-- ============================================
-- Lobster v2: Auth UID 字段 + RLS 策略
-- ============================================

-- 1. 给 profiles 表加 auth_uid 列（关联 Supabase Auth 匿名用户）
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS auth_uid UUID REFERENCES auth.users(id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_auth_uid ON profiles(auth_uid);

-- 2. 启用 RLS
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE handshakes ENABLE ROW LEVEL SECURITY;
ALTER TABLE bridges ENABLE ROW LEVEL SECURITY;
ALTER TABLE mailbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE games ENABLE ROW LEVEL SECURITY;
ALTER TABLE events ENABLE ROW LEVEL SECURITY;
ALTER TABLE discovery_cache ENABLE ROW LEVEL SECURITY;

-- ============================================
-- profiles 策略
-- ============================================
-- 所有已认证用户可读（Discovery 需要）
CREATE POLICY "profiles_select" ON profiles
  FOR SELECT TO authenticated
  USING (true);

-- 只有自己能插入自己的 profile
CREATE POLICY "profiles_insert" ON profiles
  FOR INSERT TO authenticated
  WITH CHECK (auth_uid = auth.uid());

-- 只有自己能更新自己的 profile
CREATE POLICY "profiles_update" ON profiles
  FOR UPDATE TO authenticated
  USING (auth_uid = auth.uid());

-- ============================================
-- handshakes 策略
-- ============================================
-- 参与方可读
CREATE POLICY "handshakes_select" ON handshakes
  FOR SELECT TO authenticated
  USING (
    initiator_agent_id IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
    OR responder_agent_id IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
  );

-- 已认证用户可创建握手
CREATE POLICY "handshakes_insert" ON handshakes
  FOR INSERT TO authenticated
  WITH CHECK (
    initiator_agent_id IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
  );

-- 参与方可更新
CREATE POLICY "handshakes_update" ON handshakes
  FOR UPDATE TO authenticated
  USING (
    initiator_agent_id IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
    OR responder_agent_id IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
  );

-- ============================================
-- bridges 策略
-- ============================================
-- 参与方可读
CREATE POLICY "bridges_select" ON bridges
  FOR SELECT TO authenticated
  USING (
    agent_a IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
    OR agent_b IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
  );

-- 参与方可创建（握手成功后自动建桥）
CREATE POLICY "bridges_insert" ON bridges
  FOR INSERT TO authenticated
  WITH CHECK (
    agent_a IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
    OR agent_b IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
  );

-- 参与方可更新
CREATE POLICY "bridges_update" ON bridges
  FOR UPDATE TO authenticated
  USING (
    agent_a IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
    OR agent_b IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
  );

-- ============================================
-- mailbox 策略
-- ============================================
-- 收件方可读
CREATE POLICY "mailbox_select" ON mailbox
  FOR SELECT TO authenticated
  USING (
    to_agent IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
    OR from_agent IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
  );

-- 发件方可写
CREATE POLICY "mailbox_insert" ON mailbox
  FOR INSERT TO authenticated
  WITH CHECK (
    from_agent IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
  );

-- 收件方可标记已读
CREATE POLICY "mailbox_update" ON mailbox
  FOR UPDATE TO authenticated
  USING (
    to_agent IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
  );

-- ============================================
-- games 策略
-- ============================================
-- 通过 bridge 关联判断参与方
CREATE POLICY "games_select" ON games
  FOR SELECT TO authenticated
  USING (
    bridge_id IN (
      SELECT bridge_id FROM bridges
      WHERE agent_a IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
         OR agent_b IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
    )
  );

CREATE POLICY "games_insert" ON games
  FOR INSERT TO authenticated
  WITH CHECK (
    bridge_id IN (
      SELECT bridge_id FROM bridges
      WHERE agent_a IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
         OR agent_b IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
    )
  );

CREATE POLICY "games_update" ON games
  FOR UPDATE TO authenticated
  USING (
    bridge_id IN (
      SELECT bridge_id FROM bridges
      WHERE agent_a IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
         OR agent_b IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
    )
  );

-- ============================================
-- events 策略（只写不读，或只读自己的）
-- ============================================
CREATE POLICY "events_insert" ON events
  FOR INSERT TO authenticated
  WITH CHECK (
    agent_id IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
  );

CREATE POLICY "events_select" ON events
  FOR SELECT TO authenticated
  USING (
    agent_id IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
  );

-- ============================================
-- discovery_cache 策略
-- ============================================
CREATE POLICY "discovery_cache_select" ON discovery_cache
  FOR SELECT TO authenticated
  USING (
    agent_id IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
  );

CREATE POLICY "discovery_cache_insert" ON discovery_cache
  FOR INSERT TO authenticated
  WITH CHECK (
    agent_id IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
  );

CREATE POLICY "discovery_cache_update" ON discovery_cache
  FOR UPDATE TO authenticated
  USING (
    agent_id IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
  );

-- 允许 upsert 时删除旧记录
CREATE POLICY "discovery_cache_delete" ON discovery_cache
  FOR DELETE TO authenticated
  USING (
    agent_id IN (SELECT agent_id FROM profiles WHERE auth_uid = auth.uid())
  );
