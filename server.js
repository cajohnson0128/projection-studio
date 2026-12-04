// IAM Projection Studio website: sign-in, per-user saved work, and the Studio page.
// Prototype, not for client use. No third-party packages: Node 22+ built-ins only.
//
// The Studio page itself is NOT copied into this code. The server reads the same
// projection-studio-standalone.html file the rest of the project uses (STUDIO_FILE)
// and adds a small sign-in bar plus a sync script when it serves it. Updating that
// one file updates the website.
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const { DatabaseSync } = require("node:sqlite");

// ---------- settings ----------
const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const STUDIO_FILE = process.env.STUDIO_FILE || path.join(__dirname, "studio", "projection-studio-standalone.html");
const SECURE_COOKIE = process.env.INSECURE_COOKIE !== "1"; // set INSECURE_COOKIE=1 only for local http testing
const TRUST_PROXY = process.env.TRUST_PROXY === "1";       // hosts like Render sit behind a proxy
const IDLE_MIN = Number(process.env.SESSION_IDLE_MINUTES || 30);
const MAX_HOURS = Number(process.env.SESSION_MAX_HOURS || 10);
const SITE_NAME = process.env.SITE_NAME || "Institutional Enterprise Risk & Financial Consulting";
const MIN_PW = 12;
const STATE_KEYS = ["iamps", "iamps-intake", "iamps-prop"]; // the Studio's own save slots
const MAX_STATE = 2 * 1024 * 1024;

if (!process.env.DATA_KEY || process.env.DATA_KEY.length < 32) {
  console.error("DATA_KEY is missing or shorter than 32 characters. Set a long random value; it encrypts saved client work.");
  process.exit(1);
}
const KEY = crypto.createHash("sha256").update(process.env.DATA_KEY).digest();

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, "studio.db"));
db.exec(`
PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE, display TEXT NOT NULL,
  pw TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0,
  must_change INTEGER NOT NULL DEFAULT 1, failed INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL, last_login INTEGER);
CREATE TABLE IF NOT EXISTS sessions(
  hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL, ip TEXT);
CREATE TABLE IF NOT EXISTS state(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, k TEXT NOT NULL,
  v BLOB NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(user_id,k));
CREATE TABLE IF NOT EXISTS audit(
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, user_id INTEGER, who TEXT, event TEXT NOT NULL, detail TEXT, ip TEXT);
`);

const now = () => Date.now();
function audit(event, { user, who, detail, ip } = {}) {
  db.prepare("INSERT INTO audit(at,user_id,who,event,detail,ip) VALUES(?,?,?,?,?,?)")
    .run(now(), user ? user.id : null, who || (user && user.username) || null, event, detail || null, ip || null);
}

// ---------- passwords (scrypt) ----------
function hashPw(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `s1$${salt.toString("base64")}$${h.toString("base64")}`;
}
function checkPw(pw, stored) {
  const [v, s, h] = String(stored).split("$");
  if (v !== "s1") return false;
  const got = crypto.scryptSync(pw, Buffer.from(s, "base64"), 64, { N: 16384, r: 8, p: 1 });
  const want = Buffer.from(h, "base64");
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
// Async versions for web requests: scryptSync would stall every other visitor while it runs.
const SCRYPT = { N: 16384, r: 8, p: 1 };
const scryptAsync = (pw, salt) => new Promise((ok, no) => crypto.scrypt(pw, salt, 64, SCRYPT, (e, k) => (e ? no(e) : ok(k))));
async function hashPwAsync(pw) {
  const salt = crypto.randomBytes(16);
  return `s1$${salt.toString("base64")}$${(await scryptAsync(pw, salt)).toString("base64")}`;
}
async function checkPwAsync(pw, stored) {
  const [v, s, h] = String(stored).split("$");
  if (v !== "s1" || !s || !h) return false;
  const got = await scryptAsync(pw, Buffer.from(s, "base64"));
  const want = Buffer.from(h, "base64");
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
const DUMMY = hashPw(crypto.randomBytes(12).toString("hex")); // equal timing for unknown usernames
function pwProblem(pw, username) {
  if (typeof pw !== "string" || pw.length < MIN_PW) return `Use at least ${MIN_PW} characters.`;
  if (pw.length > 200) return "That password is too long.";
  if (username && pw.toLowerCase().includes(String(username).toLowerCase())) return "Don't include your username in the password.";
  return null;
}

// ---------- saved work, encrypted at rest (AES-256-GCM) ----------
function seal(text, aad) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", KEY, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}
function open(buf, aad) {
  buf = Buffer.from(buf);
  const d = crypto.createDecipheriv("aes-256-gcm", KEY, buf.subarray(0, 12));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8");
}

// ---------- first admin from environment ----------
(function bootstrap() {
  const n = db.prepare("SELECT COUNT(*) n FROM users").get().n;
  const u = (process.env.ADMIN_USERNAME || "").trim(), p = process.env.ADMIN_PASSWORD || "";
  const resetRaw = Object.keys(process.env).find(k => k.trim().toUpperCase() === "ADMIN_RESET");
  const wantReset = resetRaw !== undefined && /^\s*(1|true|yes|on)\s*$/i.test(process.env[resetRaw]);
  if (resetRaw !== undefined && !wantReset) console.warn("ADMIN_RESET is set, but not to 1, so no reset ran. Set its value to 1.");
  let resetState = "off";
  if (wantReset && (!u || !p)) console.warn("ADMIN_RESET is on, but ADMIN_USERNAME or ADMIN_PASSWORD is empty, so nothing was reset.");
  if (n === 0) {
    if (!u || !p) { console.warn("No users yet. Set ADMIN_USERNAME and ADMIN_PASSWORD to create the first admin."); return; }
    const prob = pwProblem(p, u);
    if (prob) { console.error("ADMIN_PASSWORD rejected: " + prob); process.exit(1); }
    db.prepare("INSERT INTO users(username,display,pw,is_admin,must_change,created) VALUES(?,?,?,1,1,?)")
      .run(u, process.env.ADMIN_DISPLAY || u, hashPw(p), now());
    audit("admin_bootstrap", { who: u });
    console.log(`Created first admin "${u}". They will be asked to choose a new password at first sign-in.`);
  } else if (wantReset && u && p) {
    // Recovery: reset (or recreate) the admin from ADMIN_USERNAME/ADMIN_PASSWORD.
    // One-shot: each username+password pair is applied once, so leaving ADMIN_RESET set is harmless.
    // To reset again later, put a NEW value in ADMIN_PASSWORD.
    db.exec("CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    const fp = crypto.createHmac("sha256", KEY).update(`admin-reset\0${u.toLowerCase()}\0${p}`).digest("hex");
    const done = db.prepare("SELECT v FROM settings WHERE k='admin_reset_fp'").get();
    const lastReset = db.prepare("SELECT MAX(at) t FROM audit WHERE event='admin_reset' AND who=? COLLATE NOCASE").get(u).t;
    const lastChange = db.prepare("SELECT MAX(at) t FROM audit WHERE event='password_changed' AND who=? COLLATE NOCASE").get(u).t;
    const remember = () => db.prepare("INSERT INTO settings(k,v) VALUES('admin_reset_fp',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(fp);
    if (done && done.v === fp) {
      resetState = "already applied, skipped";
    } else if (!done && lastReset && lastChange && lastChange > lastReset) {
      // Reset from before this safeguard existed, and the admin has since chosen a new password.
      remember(); resetState = "already applied, skipped";
    } else {
      const prob = pwProblem(p, u);
      if (prob) { console.error("ADMIN_PASSWORD rejected: " + prob); process.exit(1); }
      const row = db.prepare("SELECT id FROM users WHERE username=?").get(u);
      if (row) {
        db.prepare("UPDATE users SET pw=?, is_admin=1, disabled=0, must_change=1, failed=0, locked_until=0 WHERE id=?").run(hashPw(p), row.id);
        db.prepare("DELETE FROM sessions WHERE user_id=?").run(row.id);
      } else {
        db.prepare("INSERT INTO users(username,display,pw,is_admin,must_change,created) VALUES(?,?,?,1,1,?)")
          .run(u, process.env.ADMIN_DISPLAY || u, hashPw(p), now());
      }
      remember();
      audit("admin_reset", { who: u, detail: "ADMIN_RESET at startup" });
      resetState = "ran";
      console.warn(`ADMIN_RESET: "${u}" can now sign in with ADMIN_PASSWORD and must choose a new password. Saved work is untouched. This runs once; later deploys leave the password alone.`);
    }
  }
  // One line in the Render log that shows whether data survived the last deploy.
  const first = db.prepare("SELECT MIN(at) t FROM audit").get().t;
  console.log(`Database ${path.join(DATA_DIR, "studio.db")}: ${db.prepare("SELECT COUNT(*) n FROM users").get().n} user(s), first activity ${first ? new Date(first).toISOString() : "none"}. Admin reset ${resetState}.`);
})();

// ---------- sessions ----------
const sha = s => crypto.createHash("sha256").update(s).digest("hex");
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore a malformed cookie */ } }
  }
  return out;
}
const CK = SECURE_COOKIE ? "__Host-iamps" : "iamps_sid";
function cookie(val, maxAgeSec) {
  return `${CK}=${val}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${SECURE_COOKIE ? "; Secure" : ""}`;
}
function newSession(res, user, ip) {
  const tok = crypto.randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO sessions(hash,user_id,csrf,created,seen,ip) VALUES(?,?,?,?,?,?)")
    .run(sha(tok), user.id, crypto.randomBytes(24).toString("base64url"), now(), now(), ip);
  res.setHeader("Set-Cookie", cookie(tok, MAX_HOURS * 3600));
}
function getSession(req) {
  const tok = parseCookies(req)[CK];
  if (!tok) return null;
  const s = db.prepare(`SELECT u.*, s.hash AS hash, s.csrf AS csrf, s.created AS s_created, s.seen AS s_seen FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=?`).get(sha(tok));
  if (!s) return null;
  const t = now();
  // Session times are aliased: users also has a "created" column, which once overwrote the session's.
  if (s.disabled || t - s.s_seen > IDLE_MIN * 60e3 || t - s.s_created > MAX_HOURS * 3600e3) {
    db.prepare("DELETE FROM sessions WHERE hash=?").run(s.hash);
    return null;
  }
  db.prepare("UPDATE sessions SET seen=? WHERE hash=?").run(t, s.hash);
  return s;
}
setInterval(() => {
  db.prepare("DELETE FROM sessions WHERE seen<? OR created<?").run(now() - IDLE_MIN * 60e3, now() - MAX_HOURS * 3600e3);
}, 10 * 60e3).unref();

// ---------- sign-in throttling ----------
const ipFails = new Map(); // ip -> [timestamps]
setInterval(() => {
  for (const [ip, list] of ipFails) {
    const keep = list.filter(t => now() - t < 15 * 60e3);
    if (keep.length) ipFails.set(ip, keep); else ipFails.delete(ip);
  }
}, 5 * 60e3).unref();
function ipBlocked(ip) {
  const list = (ipFails.get(ip) || []).filter(t => now() - t < 15 * 60e3);
  ipFails.set(ip, list);
  return list.length >= 20;
}

// ---------- helpers ----------
function clientIp(req) {
  // The FIRST X-Forwarded-For entry is whatever the visitor sent, so it can't be trusted for
  // the sign-in limit or the activity log. Render's edge (Cloudflare) sets CF-Connecting-IP
  // itself and appends the real address to the END of X-Forwarded-For, so use those.
  if (TRUST_PROXY) {
    const cf = String(req.headers["cf-connecting-ip"] || "").trim();
    if (cf && cf.length <= 45) return cf;
    const xff = String(req.headers["x-forwarded-for"] || "").split(",").map(x => x.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1].slice(0, 45);
  }
  return req.socket.remoteAddress;
}
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function baseHeaders(res, nonce) {
  res.setHeader("Content-Security-Policy",
    `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self' data: blob:; font-src data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (SECURE_COOKIE) res.setHeader("Strict-Transport-Security", "max-age=31536000");
}
function send(res, code, body, type = "text/html; charset=utf-8") {
  if (!res.hasHeader("Content-Security-Policy")) {
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
  }
  res.setHeader("X-Robots-Tag", "noindex, nofollow"); // private tool: keep it out of search engines
  res.statusCode = code; res.setHeader("Content-Type", type);
  // Compress larger pages (the Studio is about 1.2 MB, about 0.25 MB compressed) when the browser allows it.
  const ae = String(res.req?.headers["accept-encoding"] || "");
  if (body && Buffer.byteLength(body) > 4096 && /\bgzip\b/.test(ae)) {
    res.setHeader("Content-Encoding", "gzip"); res.setHeader("Vary", "Accept-Encoding");
    return res.end(zlib.gzipSync(body, { level: 6 }));
  }
  res.end(body);
}
function redirect(res, to) { res.statusCode = 303; res.setHeader("Location", to); res.end(); }
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > limit) { reject(new Error("too_large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
const form = s => Object.fromEntries(new URLSearchParams(s));
function sameOrigin(req) {
  // Browsers send Origin on POSTs; reject anything from another site.
  const o = req.headers.origin;
  if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}

// ---------- pages ----------
const CSS = `body{font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif;background:#f4f6f8;color:#1d2733;margin:0}
.wrap{max-width:420px;margin:8vh auto;padding:0 16px}.card{background:#fff;border:1px solid #d9dee4;border-radius:10px;padding:24px}
.wide{max-width:960px}h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:22px 0 8px}.sub{color:#5b6773;font-size:13px;margin:0 0 18px}
label{display:block;font-size:13px;font-weight:600;margin:12px 0 4px}input,select{width:100%;box-sizing:border-box;padding:10px;font-size:16px;border:1px solid #b8c1cb;border-radius:6px}
button{margin-top:16px;padding:10px 16px;font-size:15px;border:0;border-radius:6px;background:#0b5a3a;color:#fff;cursor:pointer}
button.s{background:#e6eaee;color:#1d2733;margin-top:0;padding:6px 10px;font-size:13px}.err{background:#fdecea;color:#8a1c12;padding:10px;border-radius:6px;font-size:14px}
.ok{background:#e7f4ec;color:#0b5a3a;padding:10px;border-radius:6px;font-size:14px}.proto{display:inline-block;background:#fff4d6;color:#6b4e00;border:1px solid #e9c96b;border-radius:4px;font-size:12px;padding:2px 8px;margin-bottom:12px}
table{width:100%;border-collapse:collapse;font-size:13px}td,th{border-bottom:1px solid #e3e7eb;padding:6px;text-align:left;vertical-align:top}
.row{display:flex;gap:8px;flex-wrap:wrap}.row>*{flex:1;min-width:140px}.inline{display:inline}a{color:#0b5a3a}`;
function page(res, title, inner, wide) {
  const nonce = crypto.randomBytes(16).toString("base64");
  baseHeaders(res, nonce);
  send(res, 200, `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(SITE_NAME)}</title><style>${CSS}</style></head><body><div class="wrap${wide ? " wide" : ""}"><div class="card">
<span class="proto">Prototype, not for client use</span>${inner}</div></div></body></html>`);
}
function loginPage(res, msg, username) {
  page(res, "Sign in", `<h1>${esc(SITE_NAME)}</h1><p class="sub">First Citizens Institutional Asset Management</p>
${msg ? `<p class="err">${esc(msg)}</p>` : ""}
<form method="post" action="/login"><label for="u">Username</label><input id="u" name="username" autocomplete="username" autocapitalize="none" required value="${esc(username)}">
<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Sign in</button></form><p class="sub" style="margin-top:16px">Accounts are set up by your Studio administrator.</p>`);
}
function pwPage(res, s, msg, forced) {
  page(res, "Change password", `<h1>${forced ? "Choose a new password" : "Change password"}</h1>
<p class="sub">${forced ? "Your administrator set a temporary password. Choose your own to continue." : `Signed in as ${esc(s.display)}.`} At least ${MIN_PW} characters.</p>
${msg ? `<p class="err">${esc(msg)}</p>` : ""}
<form method="post" action="/password"><input type="hidden" name="csrf" value="${esc(s.csrf)}">
<label for="c">Current password</label><input id="c" name="current" type="password" autocomplete="current-password" required>
<label for="n">New password</label><input id="n" name="next" type="password" autocomplete="new-password" required minlength="${MIN_PW}">
<label for="n2">New password again</label><input id="n2" name="next2" type="password" autocomplete="new-password" required minlength="${MIN_PW}">
<button type="submit">Save password</button></form>${forced ? "" : `<p><a href="/">Back to the Studio</a></p>`}`);
}
const fmt = t => (t ? new Date(t).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "never");
function adminPage(res, s, msg, err) {
  const users = db.prepare("SELECT id,username,display,is_admin,disabled,must_change,last_login,locked_until FROM users ORDER BY username").all();
  const log = db.prepare("SELECT * FROM audit ORDER BY id DESC LIMIT 100").all();
  const c = `<input type="hidden" name="csrf" value="${esc(s.csrf)}">`;
  page(res, "Admin", `<h1>Studio users</h1><p class="sub"><a href="/">Back to the Studio</a></p>
${msg ? `<p class="ok">${esc(msg)}</p>` : ""}${err ? `<p class="err">${esc(err)}</p>` : ""}
<table><tr><th>User</th><th>Role</th><th>Status</th><th>Last sign-in</th><th></th></tr>
${users.map(u => `<tr><td>${esc(u.display)}<br><small>${esc(u.username)}</small></td><td>${u.is_admin ? "Admin" : "Consultant"}</td>
<td>${u.disabled ? "Disabled" : u.locked_until > now() ? "Locked (too many tries)" : u.must_change ? "Temporary password" : "Active"}</td><td>${fmt(u.last_login)}</td>
<td><form method="post" action="/admin/toggle" class="inline">${c}<input type="hidden" name="id" value="${u.id}"><button class="s">${u.disabled ? "Enable" : "Disable"}</button></form>
<form method="post" action="/admin/reset" class="inline">${c}<input type="hidden" name="id" value="${u.id}"><input name="password" type="password" placeholder="New temporary password" style="margin-top:6px;font-size:13px;padding:6px" autocomplete="new-password"><button class="s" style="margin-top:4px">Reset password</button></form></td></tr>`).join("")}
</table>
<h2>Add a user</h2><form method="post" action="/admin/add">${c}<div class="row">
<div><label>Username</label><input name="username" required autocapitalize="none" pattern="[A-Za-z0-9._@\-]{3,64}"></div>
<div><label>Full name</label><input name="display" required maxlength="80"></div>
<div><label>Temporary password</label><input name="password" type="password" required minlength="${MIN_PW}" autocomplete="new-password"></div>
<div><label>Role</label><select name="role"><option value="user">Consultant</option><option value="admin">Admin</option></select></div></div>
<button type="submit">Add user</button><p class="sub">Give the temporary password to the person directly. They must change it at first sign-in.</p></form>
<h2>Activity (last 100)</h2><table><tr><th>When</th><th>Who</th><th>Event</th><th>Detail</th><th>IP</th></tr>
${log.map(a => `<tr><td>${fmt(a.at)}</td><td>${esc(a.who)}</td><td>${esc(a.event)}</td><td>${esc(a.detail)}</td><td>${esc(a.ip)}</td></tr>`).join("")}</table>`, true);
}

// ---------- the Studio page, served from the shared file ----------
let cache = { mtime: 0, html: "" };
function studioSource() {
  const st = fs.statSync(STUDIO_FILE);
  if (st.mtimeMs !== cache.mtime) cache = { mtime: st.mtimeMs, html: fs.readFileSync(STUDIO_FILE, "utf8") };
  return cache.html;
}
const SHIM = fs.readFileSync(path.join(__dirname, "studio-sync.js"), "utf8");
// Test organizations built from public filings (Andy approved 2026-12-03 for the website).
// They are offered to signed-in users through a "Load test organizations" button; they are
// not part of the Studio build. Each file is a saved-client file in the Studio's own format.
const TESTORG_DIR = path.join(__dirname, "testorgs");
function loadTestOrgs() {
  let files = [];
  try { files = fs.readdirSync(TESTORG_DIR).filter(f => f.endsWith(".json")).sort(); } catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(TESTORG_DIR, f), "utf8"));
      if (j.kind === "iam-projection-studio-client" && j.data && /TEST/.test(String(j.data.name || ""))) out.push(j);
      else console.log(`Test organization file skipped (not a TEST saved-client file): ${f}`);
    } catch { console.log(`Test organization file skipped (unreadable): ${f}`); }
  }
  return out;
}
const TESTORGS = loadTestOrgs();
const TESTORGS_JSON = JSON.stringify(TESTORGS);
function serveStudio(res, s) {
  let html;
  try { html = studioSource(); } catch { return send(res, 500, "Studio file not found on the server (STUDIO_FILE)."); }
  const rows = db.prepare("SELECT k,v FROM state WHERE user_id=?").all(s.id);
  const saved = {};
  for (const r of rows) { try { saved[r.k] = open(r.v, `${s.id}:${r.k}`); } catch { /* unreadable row: leave Studio on defaults */ } }
  const boot = JSON.stringify({ site: SITE_NAME, user: s.display, admin: !!s.is_admin, csrf: s.csrf, keys: STATE_KEYS, saved, idleMin: IDLE_MIN, testOrgs: TESTORGS.length })
    .replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  const nonce = crypto.randomBytes(16).toString("base64");
  const inject = `<script nonce="${nonce}">window.__STUDIO_BOOT__=${boot};\n${SHIM}</script>`;
  // Give the Studio's own script the nonce, and put the sync script ahead of it.
  html = html.replace(/<script>/g, `<script nonce="${nonce}">`);
  html = html.replace(/<head>/i, m => m + inject);
  // Browser tab shows the site name; the Studio's own header is left as is.
  html = html.replace(/<title>[^<]*<\/title>/i, `<title>${esc(SITE_NAME)}</title>`);
  baseHeaders(res, nonce);
  send(res, 200, html);
}

// ---------- router ----------
async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  const ip = clientIp(req);

  if (p === "/healthz") return send(res, 200, "ok", "text/plain");
  if (p === "/robots.txt") return send(res, 200, "User-agent: *\nDisallow: /\n", "text/plain; charset=utf-8");
  if (p === "/favicon.ico") { res.setHeader("Cache-Control", "public, max-age=86400"); res.statusCode = 204; return res.end(); }
  if (req.method === "POST" && !sameOrigin(req)) return send(res, 403, "Forbidden", "text/plain");

  if (p === "/login" && req.method === "GET") return getSession(req) ? redirect(res, "/") : loginPage(res);
  if (p === "/login" && req.method === "POST") {
    const f = form(await readBody(req, 8192));
    const username = String(f.username || "").trim().slice(0, 64);
    if (ipBlocked(ip)) { audit("login_blocked_ip", { who: username, ip }); return loginPage(res, "Too many attempts from this network. Try again in 15 minutes.", username); }
    const u = db.prepare("SELECT * FROM users WHERE username=?").get(username);
    const good = await checkPwAsync(String(f.password || ""), u ? u.pw : DUMMY);
    if (u && u.locked_until > now()) { audit("login_locked", { user: u, ip }); return loginPage(res, "This account is locked for 15 minutes after too many tries. An admin can reset it.", username); }
    if (!u || !good || u.disabled) {
      ipFails.get(ip).push(now());
      if (u) {
        const n = u.failed + 1;
        db.prepare("UPDATE users SET failed=?, locked_until=? WHERE id=?").run(n >= 5 ? 0 : n, n >= 5 ? now() + 15 * 60e3 : 0, u.id);
      }
      audit("login_failed", { user: u, who: username, ip, detail: u && u.disabled ? "disabled" : null });
      return loginPage(res, "That username and password don't match.", username);
    }
    db.prepare("UPDATE users SET failed=0, locked_until=0, last_login=? WHERE id=?").run(now(), u.id);
    newSession(res, u, ip);
    audit("login", { user: u, ip });
    return redirect(res, u.must_change ? "/password" : "/");
  }

  const s = getSession(req);
  if (!s) {
    if (p.startsWith("/api/")) return send(res, 401, '{"error":"signed_out"}', "application/json");
    return redirect(res, "/login");
  }
  const csrfOk = v => typeof v === "string" && v.length === s.csrf.length && crypto.timingSafeEqual(Buffer.from(v), Buffer.from(s.csrf));

  if (p === "/logout" && req.method === "POST") {
    const f = form(await readBody(req, 4096));
    if (!csrfOk(f.csrf)) return send(res, 403, "Forbidden", "text/plain");
    db.prepare("DELETE FROM sessions WHERE hash=?").run(s.hash);
    audit("logout", { user: s, ip });
    res.setHeader("Set-Cookie", cookie("", 0));
    return redirect(res, "/login");
  }
  if (p === "/password" && req.method === "GET") return pwPage(res, s, null, !!s.must_change);
  if (p === "/password" && req.method === "POST") {
    const f = form(await readBody(req, 8192));
    if (!csrfOk(f.csrf)) return send(res, 403, "Forbidden", "text/plain");
    if (!(await checkPwAsync(String(f.current || ""), s.pw))) return pwPage(res, s, "Your current password isn't right.", !!s.must_change);
    if (f.next !== f.next2) return pwPage(res, s, "The two new passwords don't match.", !!s.must_change);
    if (f.next === f.current) return pwPage(res, s, "Choose a password different from the current one.", !!s.must_change);
    const prob = pwProblem(f.next, s.username);
    if (prob) return pwPage(res, s, prob, !!s.must_change);
    db.prepare("UPDATE users SET pw=?, must_change=0 WHERE id=?").run(await hashPwAsync(f.next), s.id);
    db.prepare("DELETE FROM sessions WHERE user_id=? AND hash<>?").run(s.id, s.hash); // sign out other devices
    audit("password_changed", { user: s, ip });
    return redirect(res, "/");
  }
  if (s.must_change) return p.startsWith("/api/") ? send(res, 403, '{"error":"password_change_required"}', "application/json") : redirect(res, "/password");

  if (p === "/" && req.method === "GET") return serveStudio(res, s);

  if (p === "/api/testorgs" && req.method === "GET") {
    audit("testorgs_loaded", { user: s, ip });
    return send(res, 200, TESTORGS_JSON, "application/json");
  }
  if (p === "/api/state" && req.method === "PUT") {
    if (!csrfOk(req.headers["x-csrf"])) return send(res, 403, '{"error":"csrf"}', "application/json");
    let body;
    try { body = JSON.parse(await readBody(req, MAX_STATE + 1024)); } catch (e) { return send(res, 413, '{"error":"too_large_or_bad"}', "application/json"); }
    const { key, value } = body || {};
    if (!STATE_KEYS.includes(key)) return send(res, 400, '{"error":"bad_key"}', "application/json");
    if (value === null) {
      db.prepare("DELETE FROM state WHERE user_id=? AND k=?").run(s.id, key);
    } else {
      if (typeof value !== "string" || value.length > MAX_STATE) return send(res, 400, '{"error":"bad_value"}', "application/json");
      try { JSON.parse(value); } catch { return send(res, 400, '{"error":"not_json"}', "application/json"); }
      db.prepare("INSERT INTO state(user_id,k,v,updated) VALUES(?,?,?,?) ON CONFLICT(user_id,k) DO UPDATE SET v=excluded.v, updated=excluded.updated")
        .run(s.id, key, seal(value, `${s.id}:${key}`), now());
    }
    return send(res, 200, `{"ok":true,"at":${now()}}`, "application/json");
  }

  if (p.startsWith("/admin")) {
    if (!s.is_admin) return send(res, 403, "Admins only.", "text/plain");
    if (req.method === "GET" && p === "/admin") return adminPage(res, s);
    if (req.method !== "POST") return notFound(res);
    const f = form(await readBody(req, 8192));
    if (!csrfOk(f.csrf)) return send(res, 403, "Forbidden", "text/plain");
    const target = f.id ? db.prepare("SELECT * FROM users WHERE id=?").get(Number(f.id)) : null;
    if (p === "/admin/add") {
      const username = String(f.username || "").trim();
      if (!/^[A-Za-z0-9._@-]{3,64}$/.test(username)) return adminPage(res, s, null, "Usernames are 3 to 64 letters, numbers, or . _ @ -");
      const prob = pwProblem(f.password, username);
      if (prob) return adminPage(res, s, null, prob);
      if (db.prepare("SELECT 1 FROM users WHERE username=?").get(username)) return adminPage(res, s, null, "That username is taken.");
      db.prepare("INSERT INTO users(username,display,pw,is_admin,must_change,created) VALUES(?,?,?,?,1,?)")
        .run(username, String(f.display || username).slice(0, 80), await hashPwAsync(f.password), f.role === "admin" ? 1 : 0, now());
      audit("user_added", { user: s, ip, detail: `${username}${f.role === "admin" ? " (admin)" : ""}` });
      return adminPage(res, s, `Added ${username}. They'll choose their own password at first sign-in.`);
    }
    if (!target) return adminPage(res, s, null, "User not found.");
    if (p === "/admin/toggle") {
      if (target.id === s.id) return adminPage(res, s, null, "You can't disable your own account.");
      db.prepare("UPDATE users SET disabled=? WHERE id=?").run(target.disabled ? 0 : 1, target.id);
      if (!target.disabled) db.prepare("DELETE FROM sessions WHERE user_id=?").run(target.id);
      audit(target.disabled ? "user_enabled" : "user_disabled", { user: s, ip, detail: target.username });
      return adminPage(res, s, `${target.username} is now ${target.disabled ? "enabled" : "disabled"}.`);
    }
    if (p === "/admin/reset") {
      const prob = pwProblem(f.password, target.username);
      if (prob) return adminPage(res, s, null, prob);
      db.prepare("UPDATE users SET pw=?, must_change=1, failed=0, locked_until=0 WHERE id=?").run(await hashPwAsync(f.password), target.id);
      db.prepare("DELETE FROM sessions WHERE user_id=?").run(target.id);
      audit("password_reset", { user: s, ip, detail: target.username });
      return adminPage(res, s, `Reset ${target.username}. They'll choose a new password at next sign-in.`);
    }
  }
  return notFound(res);
}
function notFound(res) {
  const nonce = crypto.randomBytes(16).toString("base64");
  baseHeaders(res, nonce);
  send(res, 404, `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Page not found · ${esc(SITE_NAME)}</title><style>${CSS}</style></head><body><div class="wrap"><div class="card">
<h1>Page not found</h1><p class="sub">That address isn't part of ${esc(SITE_NAME)}.</p><p><a href="/">Go to the Studio</a> (you'll be asked to sign in if you aren't already).</p></div></div></body></html>`);
}

http.createServer((req, res) => {
  handle(req, res).catch(err => {
    console.error(err);
    if (!res.headersSent) send(res, err && err.message === "too_large" ? 413 : 500, "Something went wrong.", "text/plain");
    else res.end();
  });
}).listen(PORT, () => console.log(`${SITE_NAME} website on port ${PORT}. Studio file: ${STUDIO_FILE}`));
