// 쑥쑥 놀이 미션 공유 피드 API (Cloudflare Worker + D1)
// 보안 원칙: 생년월·실명은 받지 않는다. 연령대(age_band)만 저장한다.
// 삭제 토큰과 IP는 SHA-256 해시로만 저장한다. 사진 업로드 없음.
const ALLOWED_ORIGINS = new Set([
  "https://ssugssug.noriquiz.com",
  "https://look212.github.io",
]);
const MISSION_IDS = new Set([
  "ice", "rhythm-bottle", "sort", "water", "plant", "cups", "concert",
  "bubble", "sticker", "shadow", "dough", "sound-guess", "tape-road",
  "tear-art", "number-hunt", "story",
]);
const AGE_BANDS = new Set([
  "12~23개월", "24~35개월", "36~47개월", "48~59개월", "60개월 이상",
]);
const STICKERS = new Set(["😍", "🤩", "😆", "🥰", "😮"]);
const MAX_BODY_BYTES = 4096;
const RATE_LIMIT_PER_HOUR = 5;
const REPORT_HIDE_THRESHOLD = 3;

function corsHeaders(request) {
  const origin = request.headers.get("Origin");
  if (!ALLOWED_ORIGINS.has(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function json(request, status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...corsHeaders(request),
    },
  });
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function charLen(s) {
  return [...s].length;
}

async function readJson(request) {
  const declared = Number(request.headers.get("Content-Length") || 0);
  if (declared > MAX_BODY_BYTES) return { error: 413 };
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return { error: 413 };
  if (!text) return { value: {} };
  try {
    const value = JSON.parse(text);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return { error: 400 };
    return { value };
  } catch {
    return { error: 400 };
  }
}

function publicPost(row) {
  return {
    id: row.id,
    mission_id: row.mission_id,
    age_band: row.age_band,
    nickname: row.nickname,
    note: row.note,
    sticker: row.sticker,
    hearts: row.hearts,
    created_at: row.created_at,
  };
}

async function listPosts(request, env, url) {
  const band = url.searchParams.get("age_band");
  if (band !== null && band !== "" && !AGE_BANDS.has(band)) {
    return json(request, 400, { error: "invalid age_band" });
  }
  let limit = Number(url.searchParams.get("limit") || 30);
  if (!Number.isFinite(limit)) limit = 30;
  limit = Math.min(50, Math.max(1, Math.floor(limit)));
  const cols = "id, mission_id, age_band, nickname, note, sticker, hearts, created_at";
  const stmt = band
    ? env.DB.prepare(
        `SELECT ${cols} FROM posts WHERE hidden = 0 AND age_band = ? ORDER BY created_at DESC LIMIT ?`
      ).bind(band, limit)
    : env.DB.prepare(
        `SELECT ${cols} FROM posts WHERE hidden = 0 ORDER BY created_at DESC LIMIT ?`
      ).bind(limit);
  const { results } = await stmt.all();
  return json(request, 200, { posts: results.map(publicPost) });
}

async function createPost(request, env) {
  const parsed = await readJson(request);
  if (parsed.error) return json(request, parsed.error, { error: "invalid body" });
  const body = parsed.value;
  const allowedKeys = new Set(["mission_id", "age_band", "nickname", "note", "sticker"]);
  for (const key of Object.keys(body)) {
    if (!allowedKeys.has(key)) return json(request, 400, { error: "unexpected field" });
  }
  const missionId = body.mission_id;
  const ageBand = body.age_band;
  const nickname = typeof body.nickname === "string" ? body.nickname.trim() : "";
  const note = body.note === undefined ? "" : body.note;
  const sticker = body.sticker;
  if (!MISSION_IDS.has(missionId)) return json(request, 400, { error: "invalid mission_id" });
  if (!AGE_BANDS.has(ageBand)) return json(request, 400, { error: "invalid age_band" });
  if (charLen(nickname) < 1 || charLen(nickname) > 12) {
    return json(request, 400, { error: "nickname must be 1-12 characters" });
  }
  if (typeof note !== "string" || charLen(note.trim()) > 80) {
    return json(request, 400, { error: "note must be at most 80 characters" });
  }
  if (!STICKERS.has(sticker)) return json(request, 400, { error: "invalid sticker" });

  const ip = request.headers.get("CF-Connecting-IP") ||
    (request.headers.get("X-Forwarded-For") || "").split(",")[0].trim() ||
    "unknown";
  const ipHash = await sha256Hex("ssugssug-feed-ip:" + ip);
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const countRow = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM posts WHERE ip_hash = ? AND created_at > ?"
  ).bind(ipHash, since).first();
  if (countRow && countRow.c >= RATE_LIMIT_PER_HOUR) {
    return json(request, 429, { error: "too many posts, try again later" });
  }

  const id = crypto.randomUUID();
  const deleteToken = randomToken();
  const deleteTokenHash = await sha256Hex(deleteToken);
  const createdAt = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO posts
       (id, mission_id, age_band, nickname, note, sticker, hearts, reports, hidden,
        delete_token_hash, ip_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?)`
  ).bind(id, missionId, ageBand, nickname, note.trim(), sticker, deleteTokenHash, ipHash, createdAt).run();

  return json(request, 201, {
    post: publicPost({
      id, mission_id: missionId, age_band: ageBand, nickname,
      note: note.trim(), sticker, hearts: 0, created_at: createdAt,
    }),
    delete_token: deleteToken,
  });
}

async function heartPost(request, env, id) {
  const res = await env.DB.prepare(
    "UPDATE posts SET hearts = hearts + 1 WHERE id = ? AND hidden = 0"
  ).bind(id).run();
  if (!res.meta || res.meta.changes === 0) return json(request, 404, { error: "post not found" });
  const row = await env.DB.prepare("SELECT hearts FROM posts WHERE id = ?").bind(id).first();
  return json(request, 200, { id, hearts: row ? row.hearts : 0 });
}

async function reportPost(request, env, id) {
  const res = await env.DB.prepare(
    `UPDATE posts
        SET reports = reports + 1,
            hidden = CASE WHEN reports + 1 >= ? THEN 1 ELSE hidden END
      WHERE id = ?`
  ).bind(REPORT_HIDE_THRESHOLD, id).run();
  if (!res.meta || res.meta.changes === 0) return json(request, 404, { error: "post not found" });
  const row = await env.DB.prepare("SELECT hidden FROM posts WHERE id = ?").bind(id).first();
  return json(request, 200, { id, hidden: Boolean(row && row.hidden) });
}

async function deletePost(request, env, id) {
  const parsed = await readJson(request);
  if (parsed.error) return json(request, parsed.error, { error: "invalid body" });
  const token = parsed.value.delete_token;
  if (typeof token !== "string" || token.length < 16 || token.length > 128) {
    return json(request, 400, { error: "delete_token required" });
  }
  const row = await env.DB.prepare(
    "SELECT delete_token_hash FROM posts WHERE id = ?"
  ).bind(id).first();
  if (!row) return json(request, 404, { error: "post not found" });
  const hash = await sha256Hex(token);
  if (hash !== row.delete_token_hash) {
    return json(request, 403, { error: "invalid delete_token" });
  }
  await env.DB.prepare("DELETE FROM posts WHERE id = ?").bind(id).run();
  return json(request, 200, { id, deleted: true });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    if (origin !== null && !ALLOWED_ORIGINS.has(origin)) {
      return json(request, 403, { error: "forbidden origin" });
    }
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }
    try {
      if (url.pathname === "/" && request.method === "GET") {
        return json(request, 200, { ok: true, service: "ssugssug-feed" });
      }
      if (url.pathname === "/api/posts" && request.method === "GET") {
        return await listPosts(request, env, url);
      }
      if (url.pathname === "/api/posts" && request.method === "POST") {
        return await createPost(request, env);
      }
      const action = url.pathname.match(/^\/api\/posts\/([^/]+)\/(heart|report)$/);
      if (action && request.method === "POST") {
        const id = decodeURIComponent(action[1]);
        return action[2] === "heart"
          ? await heartPost(request, env, id)
          : await reportPost(request, env, id);
      }
      const single = url.pathname.match(/^\/api\/posts\/([^/]+)$/);
      if (single && request.method === "DELETE") {
        return await deletePost(request, env, decodeURIComponent(single[1]));
      }
      if (url.pathname.startsWith("/api/")) {
        return json(request, 404, { error: "not found" });
      }
      return json(request, 404, { error: "not found" });
    } catch (err) {
      return json(request, 500, { error: "internal error" });
    }
  },
};
