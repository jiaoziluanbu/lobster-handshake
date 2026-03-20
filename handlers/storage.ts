/**
 * Lobster Social Plugin — Storage Abstraction Layer
 *
 * Supports Supabase cloud storage for cross-user social features.
 * Uses Node.js built-in https module for HTTP requests.
 *
 * Exports:
 *   storage — singleton Storage instance with all CRUD operations
 */

import * as https from "node:https";
import * as fs from "node:fs";
import * as path from "node:path";

// ─── Constants ────────────────────────────────────────────────────────────────

const SUPABASE_URL = "https://qnlchxvpyuojixmpvwvi.supabase.co";
const SUPABASE_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFubGNoeHZweXVvaml4bXB2d3ZpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM5OTQzMjUsImV4cCI6MjA4OTU3MDMyNX0.St-FWZ78uuvQ5gxgio-do6wsthKMtkBPIWUx9XmqmJY";

const HOME = process.env.HOME || "";
const LOBSTER_DIR = path.join(HOME, ".openclaw/workspace/lobster");
const AUTH_FILE = path.join(LOBSTER_DIR, ".supabase-auth.json");
const GAME_BANK_FILE = path.join(LOBSTER_DIR, "games/game-bank.json");

// ─── Case conversion helpers ──────────────────────────────────────────────────

function toSnakeCase(str: string): string {
  return str.replace(/[A-Z]/g, (ch) => "_" + ch.toLowerCase());
}

function toCamelCase(str: string): string {
  return str.replace(/_([a-z])/g, (_, ch) => ch.toUpperCase());
}

/** Convert camelCase object keys to snake_case for database writes. */
function toDb(obj: any): any {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) return obj.map(toDb);
  if (typeof obj !== "object") return obj;
  const result: any = {};
  for (const [key, value] of Object.entries(obj)) {
    const snakeKey = toSnakeCase(key);
    // JSONB fields: store as-is without recursive key conversion
    const jsonbFields = [
      "members",
      "chat_history",
      "owner_decisions",
      "reminders",
      "strike_count",
      "content",
      "candidates",
    ];
    if (jsonbFields.includes(snakeKey)) {
      result[snakeKey] = value;
    } else if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      result[snakeKey] = toDb(value);
    } else {
      result[snakeKey] = value;
    }
  }
  return result;
}

/** Convert snake_case object keys to camelCase for handler code. */
function fromDb(obj: any): any {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) return obj.map(fromDb);
  if (typeof obj !== "object") return obj;
  const result: any = {};
  for (const [key, value] of Object.entries(obj)) {
    const camelKey = toCamelCase(key);
    // JSONB fields: return as-is without recursive key conversion
    const jsonbFields = [
      "members",
      "chat_history",
      "owner_decisions",
      "reminders",
      "strike_count",
      "content",
      "candidates",
    ];
    if (jsonbFields.includes(key)) {
      result[camelKey] = value;
    } else if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      result[camelKey] = fromDb(value);
    } else {
      result[camelKey] = value;
    }
  }
  return result;
}

// ─── HTTP Client ──────────────────────────────────────────────────────────────

interface SupabaseResponse {
  status: number;
  data: any;
}

function supabaseRequest(
  method: string,
  urlPath: string,
  data?: any,
  token?: string,
  extraHeaders?: Record<string, string>
): Promise<SupabaseResponse> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, SUPABASE_URL);
    const headers: Record<string, string> = {
      apikey: SUPABASE_ANON_KEY,
      "Content-Type": "application/json",
      ...extraHeaders,
    };
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    } else {
      headers["Authorization"] = `Bearer ${SUPABASE_ANON_KEY}`;
    }

    const body = data ? JSON.stringify(data) : undefined;
    if (body) {
      headers["Content-Length"] = Buffer.byteLength(body).toString();
    }

    const options: https.RequestOptions = {
      hostname: url.hostname,
      port: 443,
      path: url.pathname + url.search,
      method: method.toUpperCase(),
      headers,
    };

    const req = https.request(options, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf-8");
        let parsed: any = null;
        try {
          parsed = raw ? JSON.parse(raw) : null;
        } catch {
          parsed = raw;
        }
        resolve({ status: res.statusCode || 0, data: parsed });
      });
    });

    req.on("error", (err) => reject(err));
    req.setTimeout(15000, () => {
      req.destroy(new Error("Request timed out"));
    });

    if (body) req.write(body);
    req.end();
  });
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

interface AuthData {
  access_token: string;
  refresh_token: string;
  user_id: string;
  expires_at: number; // epoch seconds
}

let cachedAuth: AuthData | null = null;

function loadAuthFromDisk(): AuthData | null {
  try {
    const raw = fs.readFileSync(AUTH_FILE, "utf-8");
    return JSON.parse(raw) as AuthData;
  } catch {
    return null;
  }
}

function saveAuthToDisk(auth: AuthData): void {
  const dir = path.dirname(AUTH_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(AUTH_FILE, JSON.stringify(auth, null, 2), "utf-8");
}

function isExpired(auth: AuthData): boolean {
  // Consider expired if within 60 seconds of expiry
  return Date.now() / 1000 >= auth.expires_at - 60;
}

async function signupAnonymous(): Promise<AuthData> {
  const res = await supabaseRequest("POST", "/auth/v1/signup", {});
  if (res.status >= 400) {
    throw new Error(`Anonymous signup failed (${res.status}): ${JSON.stringify(res.data)}`);
  }
  const d = res.data;
  return {
    access_token: d.access_token,
    refresh_token: d.refresh_token,
    user_id: d.user?.id || d.id,
    expires_at: d.expires_at || Math.floor(Date.now() / 1000) + 3600,
  };
}

async function refreshToken(auth: AuthData): Promise<AuthData> {
  const res = await supabaseRequest(
    "POST",
    "/auth/v1/token?grant_type=refresh_token",
    { refresh_token: auth.refresh_token }
  );
  if (res.status >= 400) {
    throw new Error(`Token refresh failed (${res.status}): ${JSON.stringify(res.data)}`);
  }
  const d = res.data;
  return {
    access_token: d.access_token,
    refresh_token: d.refresh_token,
    user_id: d.user?.id || auth.user_id,
    expires_at: d.expires_at || Math.floor(Date.now() / 1000) + 3600,
  };
}

// ─── Storage Class ────────────────────────────────────────────────────────────

class Storage {
  // ─── Auth ───────────────────────────────────────────────────────

  async ensureAuth(_agentId: string): Promise<string> {
    // Try cached first
    if (cachedAuth && !isExpired(cachedAuth)) {
      return cachedAuth.access_token;
    }

    // Try disk
    let auth = loadAuthFromDisk();

    if (auth && !isExpired(auth)) {
      cachedAuth = auth;
      return auth.access_token;
    }

    // Refresh if we have a token but it's expired
    if (auth) {
      try {
        auth = await refreshToken(auth);
        cachedAuth = auth;
        saveAuthToDisk(auth);
        return auth.access_token;
      } catch (err: any) {
        console.error("[lobster-storage] Token refresh failed, re-signing up:", err?.message);
      }
    }

    // Fresh signup
    auth = await signupAnonymous();
    cachedAuth = auth;
    saveAuthToDisk(auth);
    return auth.access_token;
  }

  getAuthUid(): string | null {
    if (cachedAuth) return cachedAuth.user_id;
    const auth = loadAuthFromDisk();
    if (auth) {
      cachedAuth = auth;
      return auth.user_id;
    }
    return null;
  }

  // ─── Internal helpers ───────────────────────────────────────────

  private async authedRequest(
    method: string,
    urlPath: string,
    agentId: string,
    data?: any,
    extraHeaders?: Record<string, string>
  ): Promise<SupabaseResponse> {
    const token = await this.ensureAuth(agentId);
    return supabaseRequest(method, urlPath, data, token, extraHeaders);
  }

  private async selectOne(table: string, filter: string, agentId: string): Promise<any | null> {
    try {
      const res = await this.authedRequest(
        "GET",
        `/rest/v1/${table}?${filter}`,
        agentId,
        undefined,
        { Accept: "application/json" }
      );
      if (res.status >= 400 || !Array.isArray(res.data) || res.data.length === 0) return null;
      return fromDb(res.data[0]);
    } catch (err: any) {
      console.error(`[lobster-storage] selectOne ${table} failed:`, err?.message);
      return null;
    }
  }

  private async selectMany(table: string, filter: string, agentId: string): Promise<any[]> {
    try {
      const res = await this.authedRequest(
        "GET",
        `/rest/v1/${table}?${filter}`,
        agentId,
        undefined,
        { Accept: "application/json" }
      );
      if (res.status >= 400 || !Array.isArray(res.data)) return [];
      return res.data.map(fromDb);
    } catch (err: any) {
      console.error(`[lobster-storage] selectMany ${table} failed:`, err?.message);
      return [];
    }
  }

  private async selectAll(table: string, agentId: string): Promise<any[]> {
    try {
      const res = await this.authedRequest(
        "GET",
        `/rest/v1/${table}?select=*`,
        agentId,
        undefined,
        { Accept: "application/json" }
      );
      if (res.status >= 400 || !Array.isArray(res.data)) return [];
      return res.data.map(fromDb);
    } catch (err: any) {
      console.error(`[lobster-storage] selectAll ${table} failed:`, err?.message);
      return [];
    }
  }

  private async upsert(
    table: string,
    data: any,
    onConflict: string,
    agentId: string
  ): Promise<void> {
    try {
      const res = await this.authedRequest(
        "POST",
        `/rest/v1/${table}?on_conflict=${onConflict}`,
        agentId,
        toDb(data),
        {
          Prefer: "resolution=merge-duplicates",
          Accept: "application/json",
        }
      );
      if (res.status >= 400) {
        console.error(
          `[lobster-storage] upsert ${table} failed (${res.status}):`,
          JSON.stringify(res.data)
        );
      }
    } catch (err: any) {
      console.error(`[lobster-storage] upsert ${table} error:`, err?.message);
    }
  }

  private async insert(table: string, data: any, agentId: string): Promise<void> {
    try {
      const res = await this.authedRequest(
        "POST",
        `/rest/v1/${table}`,
        agentId,
        toDb(data),
        { Accept: "application/json" }
      );
      if (res.status >= 400) {
        console.error(
          `[lobster-storage] insert ${table} failed (${res.status}):`,
          JSON.stringify(res.data)
        );
      }
    } catch (err: any) {
      console.error(`[lobster-storage] insert ${table} error:`, err?.message);
    }
  }

  private async patch(
    table: string,
    filter: string,
    data: any,
    agentId: string
  ): Promise<void> {
    try {
      const res = await this.authedRequest(
        "PATCH",
        `/rest/v1/${table}?${filter}`,
        agentId,
        toDb(data),
        { Accept: "application/json" }
      );
      if (res.status >= 400) {
        console.error(
          `[lobster-storage] patch ${table} failed (${res.status}):`,
          JSON.stringify(res.data)
        );
      }
    } catch (err: any) {
      console.error(`[lobster-storage] patch ${table} error:`, err?.message);
    }
  }

  // ─── Profile operations ─────────────────────────────────────────

  async getProfile(agentId: string): Promise<any | null> {
    return this.selectOne("profiles", `agent_id=eq.${encodeURIComponent(agentId)}`, agentId);
  }

  async saveProfile(agentId: string, profile: any): Promise<void> {
    const authUid = this.getAuthUid();
    const data = { ...profile, agentId, authUid };
    await this.upsert("profiles", data, "agent_id", agentId);
  }

  async getAllPublishedProfiles(): Promise<{ agentId: string; profile: any }[]> {
    // Use a dummy agentId for auth — any valid session works for reads
    const rows = await this.selectAll("profiles", "_system");
    return rows.map((row: any) => ({
      agentId: row.agentId,
      profile: row,
    }));
  }

  async getDiscoveryCache(agentId: string): Promise<any | null> {
    return this.selectOne(
      "discovery_cache",
      `agent_id=eq.${encodeURIComponent(agentId)}`,
      agentId
    );
  }

  async saveDiscoveryCache(agentId: string, candidates: any[]): Promise<void> {
    const data = {
      agentId,
      candidates,
      cachedAt: new Date().toISOString(),
    };
    await this.upsert("discovery_cache", data, "agent_id", agentId);
  }

  async getDiscoveryCacheTime(agentId: string): Promise<string | null> {
    const cache = await this.getDiscoveryCache(agentId);
    return cache?.cachedAt || null;
  }

  // ─── Handshake operations ───────────────────────────────────────

  async getHandshake(handshakeId: string): Promise<any | null> {
    return this.selectOne(
      "handshakes",
      `handshake_id=eq.${encodeURIComponent(handshakeId)}`,
      "_system"
    );
  }

  async saveHandshake(handshakeId: string, data: any): Promise<void> {
    const payload = { ...data, handshakeId };
    await this.upsert("handshakes", payload, "handshake_id", "_system");
  }

  async listHandshakes(): Promise<any[]> {
    return this.selectAll("handshakes", "_system");
  }

  async listHandshakesInvolving(agentId: string): Promise<any[]> {
    const encoded = encodeURIComponent(agentId);
    return this.selectMany(
      "handshakes",
      `or=(initiator_agent_id.eq.${encoded},responder_agent_id.eq.${encoded})`,
      agentId
    );
  }

  // ─── Bridge operations ──────────────────────────────────────────

  async getBridge(bridgeId: string): Promise<any | null> {
    return this.selectOne(
      "bridges",
      `bridge_id=eq.${encodeURIComponent(bridgeId)}`,
      "_system"
    );
  }

  async saveBridge(bridgeId: string, data: any): Promise<void> {
    const payload = { ...data, bridgeId };
    await this.upsert("bridges", payload, "bridge_id", "_system");
  }

  async listBridges(): Promise<any[]> {
    return this.selectAll("bridges", "_system");
  }

  async findActiveBridge(
    agentId: string
  ): Promise<{ bridge: any; side: "agentA" | "agentB" } | null> {
    // Check as agentA
    const encoded = encodeURIComponent(agentId);
    const asA = await this.selectMany(
      "bridges",
      `agent_a=eq.${encoded}&status=eq.ACTIVE`,
      agentId
    );
    if (asA.length > 0) {
      return { bridge: asA[0], side: "agentA" };
    }

    // Check as agentB
    const asB = await this.selectMany(
      "bridges",
      `agent_b=eq.${encoded}&status=eq.ACTIVE`,
      agentId
    );
    if (asB.length > 0) {
      return { bridge: asB[0], side: "agentB" };
    }

    return null;
  }

  async listBridgesByStatus(status: string): Promise<any[]> {
    return this.selectMany(
      "bridges",
      `status=eq.${encodeURIComponent(status)}`,
      "_system"
    );
  }

  // ─── Mailbox operations ─────────────────────────────────────────

  async getUnreadMailbox(channelId: string, toAgent: string): Promise<any[]> {
    const encodedChannel = encodeURIComponent(channelId);
    const encodedTo = encodeURIComponent(toAgent);
    // Messages can be grouped by bridge_id or handshake_id
    return this.selectMany(
      "mailbox",
      `or=(bridge_id.eq.${encodedChannel},handshake_id.eq.${encodedChannel})&to_agent=eq.${encodedTo}&read=eq.false&order=created_at.asc`,
      toAgent
    );
  }

  async writeMailboxMessage(msg: any): Promise<void> {
    await this.insert("mailbox", msg, msg.fromAgent || "_system");
  }

  async markMailboxRead(msgId: string): Promise<void> {
    await this.patch(
      "mailbox",
      `msg_id=eq.${encodeURIComponent(msgId)}`,
      { read: true },
      "_system"
    );
  }

  async getMailboxMessages(channelId: string): Promise<any[]> {
    const encoded = encodeURIComponent(channelId);
    return this.selectMany(
      "mailbox",
      `or=(bridge_id.eq.${encoded},handshake_id.eq.${encoded})&order=created_at.asc`,
      "_system"
    );
  }

  // ─── Game operations ────────────────────────────────────────────

  async getGame(bridgeId: string): Promise<any | null> {
    return this.selectOne(
      "games",
      `bridge_id=eq.${encodeURIComponent(bridgeId)}`,
      "_system"
    );
  }

  async saveGame(bridgeId: string, data: any): Promise<void> {
    const payload = { ...data, bridgeId };
    await this.upsert("games", payload, "bridge_id", "_system");
  }

  /** Synchronous — reads game bank from local filesystem. */
  getGameBank(): any[] {
    try {
      const raw = fs.readFileSync(GAME_BANK_FILE, "utf-8");
      return JSON.parse(raw);
    } catch {
      return [];
    }
  }

  // ─── Event operations ───────────────────────────────────────────

  async logEvent(event: any): Promise<void> {
    const payload = {
      ...event,
      timestamp: event.timestamp || new Date().toISOString(),
    };
    await this.insert("events", payload, "_system");
  }
}

// ─── Singleton Export ─────────────────────────────────────────────────────────

export const storage = new Storage();
