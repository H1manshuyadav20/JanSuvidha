import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { createReadStream, existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  eligibilityOptions,
  familyCategoryOptions,
  genderOptions,
  occupationOptions,
} from "../shared/eligibility.js";
import { indianRegions } from "../shared/regions.js";
import { schemes as seedSchemes } from "../shared/schemes.js";

const scryptAsync = promisify(scrypt);
const rootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const regionCodes = new Set(indianRegions.map((region) => region.code));
const databasePath =
  process.env.JANSUVIDHA_DB_PATH ||
  path.join(rootDirectory, "data", "jansuvidha.sqlite");
const buildDirectory = path.join(rootDirectory, "dist");
const sessionCookieName = "janSuvidhaSession";
const sessionLifetimeMs = 7 * 24 * 60 * 60 * 1000;
const maximumRequestBytes = 16 * 1024;
const sqliteUniqueConstraint = 2067;
const requestRateLimits = new Map();
let rateLimitChecks = 0;
const maximumRateLimitEntries = 10000;
const dummySalt = "jansuvidha-dummy-password-salt";
const applicationStatuses = new Set([
  "planned",
  "submitted",
  "in_review",
  "approved",
  "rejected",
]);

if (process.platform !== "win32") {
  process.umask(0o077);
}

function normalizeIndianPhone(phone) {
  const value = typeof phone === "string" ? phone.trim() : "";
  if (!/^\+?[0-9\s().-]+$/.test(value)) return "";
  const digits = value.replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15 ? digits : "";
}

mkdirSync(path.dirname(databasePath), { recursive: true });

const database = new DatabaseSync(databasePath);
database.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS profiles (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    phone TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT '',
    district TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS sessions_expires_at ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS schemes (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    audience TEXT NOT NULL DEFAULT '',
    keywords TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL,
    url TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT '',
    scope TEXT NOT NULL DEFAULT 'central' CHECK (scope IN ('central', 'state')),
    state_code TEXT NOT NULL DEFAULT '',
    eligibility_source_url TEXT NOT NULL DEFAULT '',
    last_verified_at TEXT NOT NULL DEFAULT '',
    valid_until TEXT NOT NULL DEFAULT '',
    eligibility_criteria TEXT NOT NULL DEFAULT '{}',
    lifecycle_status TEXT NOT NULL DEFAULT 'unverified'
      CHECK (lifecycle_status IN ('active', 'unverified', 'expired', 'discontinued')),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE INDEX IF NOT EXISTS schemes_category ON schemes(category, is_active);

  CREATE TABLE IF NOT EXISTS saved_schemes (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scheme_id TEXT NOT NULL REFERENCES schemes(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (user_id, scheme_id)
  );

  CREATE TABLE IF NOT EXISTS applications (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scheme_id TEXT NOT NULL REFERENCES schemes(id) ON DELETE RESTRICT,
    reference TEXT NOT NULL DEFAULT '',
    application_date TEXT NOT NULL DEFAULT '',
    document_checklist TEXT NOT NULL DEFAULT '[]',
    status_timeline TEXT NOT NULL DEFAULT '[]',
    reminder_date TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'planned'
      CHECK (status IN ('planned', 'submitted', 'in_review', 'approved', 'rejected')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE INDEX IF NOT EXISTS applications_user_updated
    ON applications(user_id, updated_at DESC);

  CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    name TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'other',
    message TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
`);

const applicationColumns = new Set(
  database.prepare("PRAGMA table_info(applications)").all().map((column) => column.name),
);
const applicationColumnMigrations = [
  ["application_date", "TEXT NOT NULL DEFAULT ''"],
  ["document_checklist", "TEXT NOT NULL DEFAULT '[]'"],
  ["status_timeline", "TEXT NOT NULL DEFAULT '[]'"],
  ["reminder_date", "TEXT NOT NULL DEFAULT ''"],
];
for (const [column, definition] of applicationColumnMigrations) {
  if (!applicationColumns.has(column)) {
    database.exec(`ALTER TABLE applications ADD COLUMN ${column} ${definition}`);
  }
}
const legacyApplications = database
  .prepare("SELECT id, status, updated_at FROM applications WHERE status_timeline = '[]'")
  .all();
const initializeApplicationTimeline = database.prepare(
  "UPDATE applications SET status_timeline = ? WHERE id = ?",
);
for (const application of legacyApplications) {
  initializeApplicationTimeline.run(
    JSON.stringify([{ status: application.status, changedAt: application.updated_at }]),
    application.id,
  );
}

const schemeColumns = new Set(
  database.prepare("PRAGMA table_info(schemes)").all().map((column) => column.name),
);
const schemeColumnMigrations = [
  ["scope", "TEXT NOT NULL DEFAULT 'central' CHECK (scope IN ('central', 'state'))"],
  ["state_code", "TEXT NOT NULL DEFAULT ''"],
  ["eligibility_source_url", "TEXT NOT NULL DEFAULT ''"],
  ["last_verified_at", "TEXT NOT NULL DEFAULT ''"],
  ["valid_until", "TEXT NOT NULL DEFAULT ''"],
  ["eligibility_criteria", "TEXT NOT NULL DEFAULT '{}'"],
  [
    "lifecycle_status",
    "TEXT NOT NULL DEFAULT 'unverified' CHECK (lifecycle_status IN ('active', 'unverified', 'expired', 'discontinued'))",
  ],
];
for (const [column, definition] of schemeColumnMigrations) {
  if (!schemeColumns.has(column)) {
    database.exec(`ALTER TABLE schemes ADD COLUMN ${column} ${definition}`);
  }
}
database.exec(`
  UPDATE schemes
  SET eligibility_source_url = url
  WHERE eligibility_source_url = '' AND url != '';
  CREATE INDEX IF NOT EXISTS schemes_region ON schemes(scope, state_code, is_active);
`);

const userColumns = new Set(
  database.prepare("PRAGMA table_info(users)").all().map((column) => column.name),
);
if (!userColumns.has("role")) {
  database.exec(
    "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin'))",
  );
}
if (!userColumns.has("phone")) {
  database.exec("ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT ''");
  database.exec(`
    UPDATE users
    SET phone = (
      SELECT profiles.phone
      FROM profiles
      WHERE profiles.user_id = users.id
    )
    WHERE EXISTS (
      SELECT 1 FROM profiles
      WHERE profiles.user_id = users.id
        AND profiles.phone != ''
    )
  `);
}
for (const row of database.prepare("SELECT id, phone FROM users WHERE phone != ''").all()) {
  const normalizedPhone = normalizeIndianPhone(row.phone);
  if (normalizedPhone && normalizedPhone !== row.phone) {
    database.prepare("UPDATE users SET phone = ? WHERE id = ?").run(normalizedPhone, row.id);
  }
}
database.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS users_phone_unique
  ON users(phone)
  WHERE phone != '';
`);

function schemeIdFromTitle(title) {
  return title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

const seededSchemeIds = new Set();
const insertSeedScheme = database.prepare(`
  INSERT OR IGNORE INTO schemes
    (id, title, category, audience, keywords, description, url, icon)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);
for (const scheme of seedSchemes) {
  const id = schemeIdFromTitle(scheme.title);
  if (!id || seededSchemeIds.has(id)) {
    throw new Error(`Scheme titles must produce unique IDs: ${scheme.title}`);
  }
  seededSchemeIds.add(id);
  insertSeedScheme.run(
    id,
    scheme.title,
    scheme.category,
    scheme.audience || "",
    scheme.keywords,
    scheme.description,
    scheme.url,
    scheme.icon,
  );
}

function formatEligibilityLabel(value) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^./, (character) => character.toUpperCase());
}

function listEligibilityOptions() {
  const knownOptions = new Map(eligibilityOptions.map((option) => [option.value, option]));
  const audiences = database
    .prepare(`
      SELECT DISTINCT audience
      FROM schemes
      WHERE is_active = 1 AND audience != ''
      ORDER BY audience COLLATE NOCASE
    `)
    .all()
    .map((row) => row.audience);

  for (const audience of audiences) {
    if (!knownOptions.has(audience)) {
      knownOptions.set(audience, {
        value: audience,
        label: formatEligibilityLabel(audience),
      });
    }
  }
  return [...knownOptions.values()];
}

function sendJson(response, status, value, headers = {}) {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    ...headers,
  });
  response.end(value === null ? "" : JSON.stringify(value));
}

function readCookie(request, name) {
  const cookieHeader = request.headers.cookie;
  if (!cookieHeader) return null;

  for (const cookie of cookieHeader.split(";")) {
    const separator = cookie.indexOf("=");
    if (separator < 0 || cookie.slice(0, separator).trim() !== name) continue;

    const value = cookie.slice(separator + 1).trim();
    return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
  }

  return null;
}

function cookieHeader(value, maxAge) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${sessionCookieName}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function createSession(userId) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + sessionLifetimeMs;

  database.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Date.now());
  database
    .prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(hashToken(token), userId, expiresAt);

  return token;
}

function getUser(userId) {
  const row = database
    .prepare(`
      SELECT users.id, users.name, users.email,
             users.phone AS account_phone, users.role, users.created_at,
             profiles.phone AS profile_phone, profiles.state, profiles.district, profiles.updated_at
      FROM users
      JOIN profiles ON profiles.user_id = users.id
      WHERE users.id = ?
    `)
    .get(userId);

  if (!row) return null;

  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.account_phone,
    role: row.role,
    createdAt: row.created_at,
    profile: {
      phone: row.profile_phone,
      state: row.state,
      district: row.district,
      updatedAt: row.updated_at,
    },
  };
}

function authenticatedUser(request, response) {
  const token = readCookie(request, sessionCookieName);
  if (!token) return null;

  const tokenHash = hashToken(token);
  const session = database
    .prepare("SELECT user_id, expires_at FROM sessions WHERE token_hash = ?")
    .get(tokenHash);

  if (!session) return null;
  if (session.expires_at <= Date.now()) {
    database.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
    response.setHeader("Set-Cookie", cookieHeader("", 0));
    return null;
  }

  return getUser(session.user_id);
}

async function readJson(request) {
  const contentType = request.headers["content-type"] || "";
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    const error = new Error("Send this request as JSON.");
    error.status = 415;
    throw error;
  }

  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    totalBytes += chunk.length;
    if (totalBytes > maximumRequestBytes) {
      request.resume();
      const error = new Error("Request body is too large.");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }

  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || Array.isArray(value) || typeof value !== "object") {
      throw new Error("Expected a JSON object.");
    }
    return value;
  } catch {
    const error = new Error("Request body must be valid JSON.");
    error.status = 400;
    throw error;
  }
}

function checkRateLimit(request, response, scope, limit, windowMs) {
  const key = `${scope}:${request.socket.remoteAddress || "unknown"}`;
  const now = Date.now();
  const attempt = requestRateLimits.get(key);
  rateLimitChecks += 1;

  if (rateLimitChecks % 256 === 0) {
    for (const [entryKey, entry] of requestRateLimits) {
      if (entry.expiresAt <= now) requestRateLimits.delete(entryKey);
    }
  }

  if (attempt && attempt.expiresAt > now && attempt.count >= limit) {
    sendJson(response, 429, { error: "Too many requests. Please wait and try again." });
    return false;
  }

  if (!attempt || attempt.expiresAt <= now) {
    if (requestRateLimits.size >= maximumRateLimitEntries) {
      for (const [entryKey, entry] of requestRateLimits) {
        if (entry.expiresAt <= now) requestRateLimits.delete(entryKey);
      }
      if (requestRateLimits.size >= maximumRateLimitEntries) {
        sendJson(response, 503, { error: "Service is temporarily busy. Please try again later." });
        return false;
      }
    }
    requestRateLimits.set(key, { count: 1, expiresAt: now + windowMs });
  } else {
    attempt.count += 1;
  }

  return true;
}

function checkAuthRateLimit(request, response) {
  return checkRateLimit(request, response, "auth", 10, 15 * 60 * 1000);
}

async function register(request, response) {
  if (!checkAuthRateLimit(request, response)) return;
  const body = await readJson(request);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const phone = normalizeIndianPhone(body.phone);
  const password = typeof body.password === "string" ? body.password : "";

  if (name.length < 2 || name.length > 100) {
    sendJson(response, 400, { error: "Name must be between 2 and 100 characters." });
    return;
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    sendJson(response, 400, { error: "Enter a valid email address." });
    return;
  }
  if (typeof body.phone === "string" && body.phone.trim() && !phone) {
    sendJson(response, 400, { error: "Enter a valid phone number." });
    return;
  }
  if (password.length < 8 || password.length > 128) {
    sendJson(response, 400, { error: "Password must be between 8 and 128 characters." });
    return;
  }
  if (database.prepare("SELECT 1 FROM users WHERE email = ? COLLATE NOCASE").get(email)) {
    sendJson(response, 409, { error: "An account with this email already exists." });
    return;
  }
  if (phone && database.prepare("SELECT 1 FROM users WHERE phone = ?").get(phone)) {
    sendJson(response, 409, { error: "An account with this phone number already exists." });
    return;
  }

  const salt = randomBytes(16).toString("hex");
  const passwordHash = (await scryptAsync(password, salt, 64)).toString("hex");
  const sessionToken = randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + sessionLifetimeMs;
  let userId;

  database.exec("BEGIN IMMEDIATE");
  try {
    const result = database
      .prepare("INSERT INTO users (name, email, phone, password_salt, password_hash) VALUES (?, ?, ?, ?, ?)")
      .run(name, email, phone, salt, passwordHash);
    userId = Number(result.lastInsertRowid);
    database.prepare("INSERT INTO profiles (user_id, phone) VALUES (?, ?)").run(userId, phone);
    database
      .prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
      .run(hashToken(sessionToken), userId, expiresAt);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    if (error.errcode === sqliteUniqueConstraint) {
      sendJson(response, 409, { error: "An account with this email or phone already exists." });
      return;
    }
    throw error;
  }

  sendJson(
    response,
    201,
    { user: getUser(userId) },
    { "Set-Cookie": cookieHeader(sessionToken, sessionLifetimeMs / 1000) },
  );
}

async function login(request, response) {
  if (!checkAuthRateLimit(request, response)) return;
  const body = await readJson(request);
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const phone = normalizeIndianPhone(body.phone || body.identifier);
  const password = typeof body.password === "string" ? body.password : "";
  if ((!email && !phone) || email.length > 254 || !password || password.length > 128) {
    sendJson(response, 401, { error: "Invalid login details or password." });
    return;
  }

  const row = phone
    ? database
        .prepare("SELECT id, password_salt, password_hash FROM users WHERE phone = ?")
        .get(phone)
    : database
        .prepare("SELECT id, password_salt, password_hash FROM users WHERE email = ? COLLATE NOCASE")
        .get(email);

  const salt = row ? row.password_salt : dummySalt;
  const candidateHash = await scryptAsync(password, salt, 64);
  const expectedHash = row ? Buffer.from(row.password_hash, "hex") : Buffer.alloc(64);
  const passwordMatches =
    expectedHash.length === candidateHash.length &&
    timingSafeEqual(candidateHash, expectedHash);

  if (!row || !passwordMatches) {
    sendJson(response, 401, { error: "Invalid login details or password." });
    return;
  }

  const sessionToken = createSession(row.id);
  sendJson(
    response,
    200,
    { user: getUser(row.id) },
    { "Set-Cookie": cookieHeader(sessionToken, sessionLifetimeMs / 1000) },
  );
}

function schemeFromRow(row) {
  const lifecycleStatus =
    row.lifecycle_status === "discontinued" || row.lifecycle_status === "expired"
      ? row.lifecycle_status
      : row.valid_until && row.valid_until < new Date().toISOString().slice(0, 10)
        ? "expired"
        : row.lifecycle_status || "unverified";
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    audience: row.audience,
    keywords: row.keywords,
    description: row.description,
    url: row.url,
    icon: row.icon,
    scope: row.scope || "central",
    stateCode: row.state_code || "",
    eligibilitySourceUrl: row.eligibility_source_url || row.url,
    lastVerifiedAt: row.last_verified_at || "",
    validUntil: row.valid_until || "",
    eligibilityCriteria: JSON.parse(row.eligibility_criteria || "{}"),
    lifecycleStatus,
    ...(row.is_active === undefined ? {} : { active: Boolean(row.is_active) }),
  };
}

function listSchemes(searchParams, includeInactive = false) {
  const search = (searchParams.get("q") || "").trim();
  const category = (searchParams.get("category") || "").trim();
  const audience = (searchParams.get("audience") || "").trim();
  const region = (searchParams.get("region") || "").trim().toUpperCase();
  if (
    search.length > 100 ||
    category.length > 100 ||
    audience.length > 100 ||
    region.length > 2
  ) {
    const error = new Error("Search filters must be 100 characters or fewer.");
    error.status = 400;
    throw error;
  }
  if (region && !regionCodes.has(region)) {
    const error = new Error("Choose a valid state or union territory.");
    error.status = 400;
    throw error;
  }

  const conditions = [];
  const values = [];
  if (!includeInactive) conditions.push("is_active = 1");
  if (search) {
    conditions.push("instr(lower(title || ' ' || category || ' central ' || keywords || ' ' || description), lower(?)) > 0");
    values.push(search);
  }
  if (category && category !== "all") {
    conditions.push("category = ? COLLATE NOCASE");
    values.push(category);
  }
  if (audience) {
    conditions.push("audience = ?");
    values.push(audience);
  }
  if (region) {
    conditions.push("(scope = 'central' OR (scope = 'state' AND state_code = ?))");
    values.push(region);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const count = database
    .prepare(`SELECT COUNT(*) AS total FROM schemes ${whereClause}`)
    .get(...values).total;
  const requestedLimit = Number(searchParams.get("limit") || 100);
  const requestedOffset = Number(searchParams.get("offset") || 0);
  const limit = Number.isInteger(requestedLimit)
    ? Math.max(1, Math.min(requestedLimit, 200))
    : 100;
  const offset = Number.isInteger(requestedOffset) ? Math.max(0, requestedOffset) : 0;
  const rows = database
    .prepare(`
      SELECT id, title, category, audience, keywords, description, url, icon,
             scope, state_code, eligibility_source_url, last_verified_at,
             valid_until, eligibility_criteria, lifecycle_status
      FROM schemes ${whereClause}
      ORDER BY title COLLATE NOCASE
      LIMIT ? OFFSET ?
    `)
    .all(...values, limit, offset);
  const categories = database
    .prepare(`
      SELECT DISTINCT category
      FROM schemes
      WHERE is_active = 1
        AND (? = '' OR scope = 'central' OR (scope = 'state' AND state_code = ?))
      ORDER BY category COLLATE NOCASE
    `)
    .all(region, region)
    .map((row) => row.category);

  return {
    schemes: rows.map(schemeFromRow),
    total: count,
    limit,
    offset,
    categories,
  };
}

function validateEligibilityProfile(value) {
  const profile = value === undefined ? {} : value;
  const allowedFields = new Set([
    "age",
    "annualFamilyIncome",
    "stateCode",
    "district",
    "occupation",
    "gender",
    "familyCategory",
  ]);
  if (
    !profile ||
    typeof profile !== "object" ||
    Array.isArray(profile) ||
    Object.keys(profile).some((field) => !allowedFields.has(field))
  ) {
    const error = new Error("Eligibility details are invalid.");
    error.status = 400;
    throw error;
  }

  const age = profile.age === undefined || profile.age === null || profile.age === ""
    ? null
    : profile.age;
  const annualFamilyIncome =
    profile.annualFamilyIncome === undefined ||
    profile.annualFamilyIncome === null ||
    profile.annualFamilyIncome === ""
      ? null
      : profile.annualFamilyIncome;
  if (age !== null && (!Number.isInteger(age) || age < 0 || age > 120)) {
    const error = new Error("Age must be a whole number from 0 to 120.");
    error.status = 400;
    throw error;
  }
  if (
    annualFamilyIncome !== null &&
    (typeof annualFamilyIncome !== "number" ||
      !Number.isFinite(annualFamilyIncome) ||
      annualFamilyIncome < 0 ||
      annualFamilyIncome > 1_000_000_000)
  ) {
    const error = new Error("Annual family income must be between 0 and 1,000,000,000.");
    error.status = 400;
    throw error;
  }

  const readText = (field, maximum) => {
    const fieldValue = profile[field] === undefined || profile[field] === null
      ? ""
      : profile[field];
    if (typeof fieldValue !== "string" || fieldValue.trim().length > maximum) {
      const error = new Error(`${field} must be text with at most ${maximum} characters.`);
      error.status = 400;
      throw error;
    }
    return fieldValue.trim();
  };
  const stateCode = readText("stateCode", 2).toUpperCase();
  const district = readText("district", 100);
  const occupation = readText("occupation", 40);
  const gender = readText("gender", 40);
  const familyCategory = readText("familyCategory", 40);

  if (stateCode && !regionCodes.has(stateCode)) {
    const error = new Error("Choose a valid state or union territory.");
    error.status = 400;
    throw error;
  }
  if (
    (occupation && !occupationOptions.some((option) => option.value === occupation)) ||
    (gender && !genderOptions.some((option) => option.value === gender)) ||
    (familyCategory && !familyCategoryOptions.some((option) => option.value === familyCategory))
  ) {
    const error = new Error("Choose a valid occupation, gender, or family category.");
    error.status = 400;
    throw error;
  }

  return {
    age,
    annualFamilyIncome,
    stateCode,
    district,
    occupation,
    gender,
    familyCategory,
  };
}

function evaluateEligibilityCriteria(scheme, profile) {
  const criteria = scheme.eligibilityCriteria || {};
  const mismatches = [];
  const missingDetails = [];
  let hasRecordedCriteria = false;

  const checkRange = (minimum, maximum, value, label) => {
    if (minimum === undefined && maximum === undefined) return;
    hasRecordedCriteria = true;
    if (value === null) {
      missingDetails.push(label);
    } else if (
      (minimum !== undefined && value < minimum) ||
      (maximum !== undefined && value > maximum)
    ) {
      mismatches.push(label);
    }
  };
  const checkList = (allowedValues, value, label, normalize = (item) => item) => {
    if (!allowedValues?.length) return;
    hasRecordedCriteria = true;
    if (!value || value === "preferNotToSay") {
      missingDetails.push(label);
    } else if (!allowedValues.map(normalize).includes(normalize(value))) {
      mismatches.push(label);
    }
  };

  checkRange(criteria.minAge, criteria.maxAge, profile.age, "age");
  checkRange(
    criteria.minAnnualIncome,
    criteria.maxAnnualIncome,
    profile.annualFamilyIncome,
    "annual family income",
  );
  checkList(criteria.states, profile.stateCode, "state/UT", (value) => value.toUpperCase());
  checkList(
    criteria.districts,
    profile.district,
    "district",
    (value) => value.toLocaleLowerCase("en-IN"),
  );
  checkList(criteria.occupations, profile.occupation, "occupation");
  checkList(criteria.genders, profile.gender, "gender");
  checkList(criteria.familyCategories, profile.familyCategory, "family category");

  if (mismatches.length) return null;
  const matchStatus =
    !hasRecordedCriteria || missingDetails.length ? "needs_review" : "potential_match";
  const eligibilityNotes = [];
  if (!hasRecordedCriteria) {
    eligibilityNotes.push("Scheme-specific eligibility criteria are not recorded in this catalogue.");
  }
  if (missingDetails.length) {
    eligibilityNotes.push(`Please confirm: ${[...new Set(missingDetails)].join(", ")}.`);
  }
  return { ...scheme, matchStatus, eligibilityNotes };
}

function readEligibilityCriteria(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    const error = new Error("Eligibility criteria must be an object.");
    error.status = 400;
    throw error;
  }

  const allowedFields = new Set([
    "minAge",
    "maxAge",
    "minAnnualIncome",
    "maxAnnualIncome",
    "states",
    "districts",
    "occupations",
    "genders",
    "familyCategories",
  ]);
  if (Object.keys(value).some((field) => !allowedFields.has(field))) {
    const error = new Error("Eligibility criteria contain an unsupported field.");
    error.status = 400;
    throw error;
  }

  const criteria = {};
  for (const [field, maximum] of [
    ["minAge", 120],
    ["maxAge", 120],
    ["minAnnualIncome", 1_000_000_000],
    ["maxAnnualIncome", 1_000_000_000],
  ]) {
    const fieldValue = value[field];
    if (fieldValue === undefined || fieldValue === null || fieldValue === "") continue;
    const isAge = field.endsWith("Age");
    if (
      typeof fieldValue !== "number" ||
      !Number.isFinite(fieldValue) ||
      (isAge && !Number.isInteger(fieldValue)) ||
      fieldValue < 0 ||
      fieldValue > maximum
    ) {
      const error = new Error(`${field} must be a valid number from 0 to ${maximum}.`);
      error.status = 400;
      throw error;
    }
    criteria[field] = fieldValue;
  }

  const allowedValues = {
    states: regionCodes,
    districts: null,
    occupations: new Set(occupationOptions.map((option) => option.value)),
    genders: new Set(genderOptions.map((option) => option.value)),
    familyCategories: new Set(familyCategoryOptions.map((option) => option.value)),
  };
  for (const [field, allowed] of Object.entries(allowedValues)) {
    const list = value[field] === undefined ? [] : value[field];
    if (!Array.isArray(list) || list.length > (field === "districts" ? 100 : 36)) {
      const error = new Error(`${field} must be a list of supported eligibility values.`);
      error.status = 400;
      throw error;
    }
    const normalized = list.map((item) => {
      if (typeof item !== "string") return null;
      const trimmed = item.trim();
      const normalizedItem = field === "states" ? trimmed.toUpperCase() : trimmed;
      if (
        !normalizedItem ||
        normalizedItem.length > 100 ||
        (allowed && !allowed.has(normalizedItem))
      ) {
        return null;
      }
      return normalizedItem;
    });
    if (normalized.includes(null)) {
      const error = new Error(`${field} contains an unsupported eligibility value.`);
      error.status = 400;
      throw error;
    }
    criteria[field] = [...new Set(normalized)];
  }

  if (
    criteria.minAge !== undefined &&
    criteria.maxAge !== undefined &&
    criteria.minAge > criteria.maxAge
  ) {
    const error = new Error("Minimum age cannot exceed maximum age.");
    error.status = 400;
    throw error;
  }
  if (
    criteria.minAnnualIncome !== undefined &&
    criteria.maxAnnualIncome !== undefined &&
    criteria.minAnnualIncome > criteria.maxAnnualIncome
  ) {
    const error = new Error("Minimum income cannot exceed maximum income.");
    error.status = 400;
    throw error;
  }
  return criteria;
}

function readSchemeInput(body, existing = null) {
  const readText = (field, fallback = "") => {
    if (body[field] === undefined) return fallback;
    return typeof body[field] === "string" ? body[field].trim() : null;
  };
  const title = readText("title", existing?.title);
  const category = readText("category", existing?.category);
  const audience = readText("audience", existing?.audience || "");
  const keywords = readText("keywords", existing?.keywords);
  const description = readText("description", existing?.description);
  const url = readText("url", existing?.url);
  const icon = readText("icon", existing?.icon || "");
  const scope = readText("scope", existing?.scope || "central");
  const stateCodeValue = readText("stateCode", existing?.state_code || "");
  const stateCode = typeof stateCodeValue === "string" ? stateCodeValue.toUpperCase() : stateCodeValue;
  const eligibilitySourceUrl = readText(
    "eligibilitySourceUrl",
    existing?.eligibility_source_url || existing?.url,
  );
  const lastVerifiedAt = readText("lastVerifiedAt", existing?.last_verified_at || "");
  const validUntil = readText("validUntil", existing?.valid_until || "");
  const lifecycleStatus = readText(
    "lifecycleStatus",
    existing?.lifecycle_status || "unverified",
  );
  const existingCriteria = existing?.eligibility_criteria
    ? JSON.parse(existing.eligibility_criteria)
    : {};
  const eligibilityCriteria = readEligibilityCriteria(
    body.eligibilityCriteria === undefined ? existingCriteria : body.eligibilityCriteria,
  );

  const fields = [
    ["title", title, 2, 160],
    ["category", category, 2, 100],
    ["audience", audience, 0, 100],
    ["keywords", keywords, 0, 500],
    ["description", description, 10, 2000],
    ["url", url, 1, 2048],
    ["icon", icon, 0, 20],
    ["eligibility source URL", eligibilitySourceUrl, 1, 2048],
    ["last verified date", lastVerifiedAt, 0, 10],
    ["valid until date", validUntil, 0, 10],
  ];
  for (const [field, value, minimum, maximum] of fields) {
    if (typeof value !== "string" || value.length < minimum || value.length > maximum) {
      const error = new Error(
        `${field} must be ${minimum ? `between ${minimum} and ` : ""}${maximum} characters.`,
      );
      error.status = 400;
      throw error;
    }
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    const error = new Error("Enter a valid scheme URL.");
    error.status = 400;
    throw error;
  }
  if (parsedUrl.protocol !== "https:") {
    const error = new Error("Scheme URLs must use HTTPS.");
    error.status = 400;
    throw error;
  }

  let parsedSourceUrl;
  try {
    parsedSourceUrl = new URL(eligibilitySourceUrl);
  } catch {
    const error = new Error("Enter a valid eligibility source URL.");
    error.status = 400;
    throw error;
  }
  if (parsedSourceUrl.protocol !== "https:") {
    const error = new Error("Eligibility source URLs must use HTTPS.");
    error.status = 400;
    throw error;
  }

  const isValidDate = (value) => {
    if (!value) return true;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
  };
  if (!isValidDate(lastVerifiedAt) || !isValidDate(validUntil)) {
    const error = new Error("Use valid YYYY-MM-DD dates for verification and validity.");
    error.status = 400;
    throw error;
  }
  if (lastVerifiedAt && lastVerifiedAt > new Date().toISOString().slice(0, 10)) {
    const error = new Error("Last verified date cannot be in the future.");
    error.status = 400;
    throw error;
  }
  if (!["central", "state"].includes(scope)) {
    const error = new Error("Choose central or state/UT jurisdiction.");
    error.status = 400;
    throw error;
  }
  if (
    typeof stateCode !== "string" ||
    stateCode.length > 2 ||
    (scope === "state" && !regionCodes.has(stateCode)) ||
    (scope === "central" && stateCode)
  ) {
    const error = new Error("Choose a valid state/UT for state-level schemes.");
    error.status = 400;
    throw error;
  }
  if (!["active", "unverified", "expired", "discontinued"].includes(lifecycleStatus)) {
    const error = new Error("Choose a valid scheme lifecycle status.");
    error.status = 400;
    throw error;
  }
  if (lifecycleStatus !== "unverified" && !lastVerifiedAt) {
    const error = new Error("Add a last verified date before setting a verified lifecycle status.");
    error.status = 400;
    throw error;
  }

  if (body.id !== undefined && typeof body.id !== "string") {
    const error = new Error("Scheme ID must be text.");
    error.status = 400;
    throw error;
  }
  const id = existing?.id || body.id?.trim() || schemeIdFromTitle(title);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || id.length > 100) {
    const error = new Error("Scheme ID must be a lowercase URL-safe slug.");
    error.status = 400;
    throw error;
  }

  return {
    id,
    title,
    category,
    audience,
    keywords,
    description,
    url,
    icon,
    scope,
    stateCode,
    eligibilitySourceUrl,
    lastVerifiedAt,
    validUntil,
    eligibilityCriteria,
    lifecycleStatus,
  };
}

function getAuthenticatedUser(request, response) {
  const user = authenticatedUser(request, response);
  if (!user) {
    sendJson(response, 401, { error: "Please log in to continue." });
    return null;
  }
  return user;
}

function getAdminUser(request, response) {
  const user = getAuthenticatedUser(request, response);
  if (!user) return null;
  if (user.role !== "admin") {
    sendJson(response, 403, { error: "Administrator access is required." });
    return null;
  }
  return user;
}

function validateApplicationDate(value, label) {
  if (typeof value !== "string" || (value !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(value))) {
    const error = new Error(`${label} must be a valid calendar date.`);
    error.status = 400;
    throw error;
  }
  if (value) {
    const [year, month, day] = value.split("-").map(Number);
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (year < 1900 || month < 1 || month > 12 || day < 1 || day > lastDay) {
      const error = new Error(`${label} must be a valid calendar date.`);
      error.status = 400;
      throw error;
    }
  }
  return value;
}

function validateDocumentChecklist(value) {
  if (!Array.isArray(value) || value.length > 50) {
    const error = new Error("Document checklist must contain at most 50 items.");
    error.status = 400;
    throw error;
  }
  return value.map((item) => {
    if (
      !item ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      Object.keys(item).some((key) => !["name", "completed"].includes(key)) ||
      typeof item.name !== "string" ||
      !item.name.trim() ||
      item.name.trim().length > 120 ||
      typeof item.completed !== "boolean"
    ) {
      const error = new Error("Each document checklist item needs a name and completion status.");
      error.status = 400;
      throw error;
    }
    return { name: item.name.trim(), completed: item.completed };
  });
}

function listApplications(userId) {
  return database
    .prepare(`
      SELECT applications.id, applications.scheme_id, applications.reference,
             applications.application_date, applications.document_checklist,
             applications.status_timeline, applications.reminder_date,
             applications.notes, applications.status, applications.created_at,
             applications.updated_at, schemes.title AS scheme_title,
             schemes.icon AS scheme_icon, schemes.url AS scheme_url
      FROM applications
      JOIN schemes ON schemes.id = applications.scheme_id
      WHERE applications.user_id = ?
      ORDER BY applications.updated_at DESC, applications.id DESC
    `)
    .all(userId)
    .map((row) => ({
      id: row.id,
      schemeId: row.scheme_id,
      schemeTitle: row.scheme_title,
      schemeIcon: row.scheme_icon,
      schemeUrl: row.scheme_url,
      reference: row.reference,
      applicationDate: row.application_date,
      documentChecklist: JSON.parse(row.document_checklist),
      statusTimeline: JSON.parse(row.status_timeline),
      reminderDate: row.reminder_date,
      notes: row.notes,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
}

async function handleApi(request, response, pathname) {
  if (request.method === "GET" && pathname === "/api/health") {
    sendJson(response, 200, { status: "ok" });
    return;
  }

  if (request.method === "GET" && pathname === "/api/eligibility/options") {
    sendJson(response, 200, { options: listEligibilityOptions() });
    return;
  }

  if (request.method === "POST" && pathname === "/api/eligibility/matches") {
    const body = await readJson(request);
    const audience = typeof body.audience === "string" ? body.audience.trim() : "";
    const activeAudience = database
      .prepare("SELECT 1 FROM schemes WHERE audience = ? AND is_active = 1 LIMIT 1")
      .get(audience);
    if (!activeAudience) {
      sendJson(response, 400, { error: "Choose a valid eligibility option." });
      return;
    }

    const profile = validateEligibilityProfile(body.profile);
    const searchParams = new URLSearchParams({ audience, limit: "200" });
    if (profile.stateCode) searchParams.set("region", profile.stateCode);
    const catalogue = listSchemes(searchParams);
    const schemes = catalogue.schemes
      .map((scheme) => evaluateEligibilityCriteria(scheme, profile))
      .filter(Boolean);

    sendJson(
      response,
      200,
      { ...catalogue, schemes, total: schemes.length },
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/feedback") {
    if (!checkRateLimit(request, response, "feedback", 5, 15 * 60 * 1000)) return;
    const body = await readJson(request);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim() : "";
    const category = typeof body.category === "string" ? body.category.trim() : "";
    const message = typeof body.message === "string" ? body.message.trim() : "";
    const validCategories = new Set(["suggestion", "bug", "scheme", "accessibility", "other"]);

    if (!validCategories.has(category)) {
      sendJson(response, 400, { error: "Select a valid feedback category." });
      return;
    }
    if (name.length > 100) {
      sendJson(response, 400, { error: "Name must be 100 characters or fewer." });
      return;
    }
    if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)) {
      sendJson(response, 400, { error: "Enter a valid email address." });
      return;
    }
    if (message.length < 10 || message.length > 2000) {
      sendJson(response, 400, { error: "Feedback must be between 10 and 2000 characters." });
      return;
    }

    const user = authenticatedUser(request, response);
    const result = database
      .prepare(`
        INSERT INTO feedback (user_id, name, email, category, message)
        VALUES (?, ?, ?, ?, ?)
      `)
      .run(user?.id || null, name, email, category, message);

    sendJson(response, 201, { feedback: { id: Number(result.lastInsertRowid) } });
    return;
  }

  if (request.method === "POST" && pathname === "/api/auth/register") {
    await register(request, response);
    return;
  }
  if (request.method === "POST" && pathname === "/api/auth/login") {
    await login(request, response);
    return;
  }
  if (request.method === "POST" && pathname === "/api/auth/logout") {
    const token = readCookie(request, sessionCookieName);
    if (token) {
      database.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
    }
    sendJson(response, 200, { success: true }, { "Set-Cookie": cookieHeader("", 0) });
    return;
  }
  if (request.method === "GET" && pathname === "/api/auth/me") {
    sendJson(response, 200, { user: authenticatedUser(request, response) });
    return;
  }
  if (
    (request.method === "GET" || request.method === "PATCH") &&
    pathname === "/api/profile"
  ) {
    const user = authenticatedUser(request, response);
    if (!user) {
      sendJson(response, 401, { error: "Please log in to view your profile." });
      return;
    }

    if (request.method === "GET") {
      sendJson(response, 200, { user });
      return;
    }

    const body = await readJson(request);
    const fields = ["phone", "state", "district"];
    const profile = {};
    for (const field of fields) {
      if (typeof body[field] !== "string") {
        sendJson(response, 400, { error: "Profile fields must be text." });
        return;
      }
      profile[field] = body[field].trim();
      if (profile[field].length > 100) {
        sendJson(response, 400, { error: "Profile fields must be 100 characters or fewer." });
        return;
      }
    }
    const phoneDigits = profile.phone.replace(/\D/g, "");
    if (
      profile.phone &&
      (!/^\+?[\d\s().-]+$/.test(profile.phone) ||
        phoneDigits.length < 7 ||
        phoneDigits.length > 15)
    ) {
      sendJson(response, 400, { error: "Enter a valid phone number." });
      return;
    }

    const normalizedAccountPhone = normalizeIndianPhone(profile.phone);
    if (profile.phone && !normalizedAccountPhone) {
      sendJson(response, 400, { error: "Enter a valid phone number with 10 to 15 digits." });
      return;
    }
    if (
      normalizedAccountPhone &&
      database
        .prepare("SELECT 1 FROM users WHERE phone = ? AND id != ?")
        .get(normalizedAccountPhone, user.id)
    ) {
      sendJson(response, 409, { error: "This phone number is already linked to another account." });
      return;
    }

    database
      .prepare(`
        UPDATE profiles
        SET phone = ?, state = ?, district = ?,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE user_id = ?
      `)
      .run(profile.phone, profile.state, profile.district, user.id);
    database
      .prepare("UPDATE users SET phone = ? WHERE id = ?")
      .run(normalizedAccountPhone, user.id);
    sendJson(response, 200, { user: getUser(user.id) });
    return;
  }

  if (request.method === "GET" && pathname === "/api/schemes") {
    sendJson(response, 200, listSchemes(new URL(request.url, "http://localhost").searchParams));
    return;
  }
  const publicSchemeMatch = pathname.match(/^\/api\/schemes\/([^/]+)$/);
  if (request.method === "GET" && publicSchemeMatch) {
    const schemeId = decodeURIComponent(publicSchemeMatch[1]);
    const row = database
      .prepare(`
        SELECT id, title, category, audience, keywords, description, url, icon,
               scope, state_code, eligibility_source_url, last_verified_at,
               valid_until, eligibility_criteria, lifecycle_status
        FROM schemes WHERE id = ? AND is_active = 1
      `)
      .get(schemeId);
    if (!row) {
      sendJson(response, 404, { error: "Scheme not found." });
      return;
    }
    sendJson(response, 200, { scheme: schemeFromRow(row) });
    return;
  }

  const savedSchemeMatch = pathname.match(/^\/api\/saved-schemes\/([^/]+)$/);
  if (pathname === "/api/saved-schemes" || savedSchemeMatch) {
    const user = getAuthenticatedUser(request, response);
    if (!user) return;

    if (request.method === "GET") {
      const rows = database
        .prepare(`
          SELECT schemes.*, saved_schemes.created_at AS saved_at
          FROM saved_schemes
          JOIN schemes ON schemes.id = saved_schemes.scheme_id
          WHERE saved_schemes.user_id = ? AND schemes.is_active = 1
          ORDER BY saved_schemes.created_at DESC
        `)
        .all(user.id);
      sendJson(response, 200, {
        schemes: rows.map((row) => ({
          ...schemeFromRow(row),
          savedAt: row.saved_at,
        })),
      });
      return;
    }

    if (request.method === "POST") {
      const body = await readJson(request);
      const schemeId = typeof body.schemeId === "string" ? body.schemeId : "";
      const exists = database
        .prepare("SELECT 1 FROM schemes WHERE id = ? AND is_active = 1")
        .get(schemeId);
      if (!exists) {
        sendJson(response, 404, { error: "Scheme not found." });
        return;
      }
      database
        .prepare("INSERT OR IGNORE INTO saved_schemes (user_id, scheme_id) VALUES (?, ?)")
        .run(user.id, schemeId);
      sendJson(response, 201, { success: true });
      return;
    }

    if (request.method === "DELETE" && savedSchemeMatch) {
      const schemeId = decodeURIComponent(savedSchemeMatch[1]);
      database
        .prepare("DELETE FROM saved_schemes WHERE user_id = ? AND scheme_id = ?")
        .run(user.id, schemeId);
      sendJson(response, 200, { success: true });
      return;
    }
  }

  if (pathname === "/api/applications") {
    const user = getAuthenticatedUser(request, response);
    if (!user) return;

    if (request.method === "GET") {
      sendJson(response, 200, { applications: listApplications(user.id) });
      return;
    }

    if (request.method === "POST") {
      const body = await readJson(request);
      const allowedFields = new Set([
        "schemeId",
        "reference",
        "applicationDate",
        "documentChecklist",
        "reminderDate",
        "notes",
        "status",
      ]);
      if (Object.keys(body).some((field) => !allowedFields.has(field))) {
        const error = new Error("Tracker entry contains an unsupported field.");
        error.status = 400;
        throw error;
      }
      const schemeId = typeof body.schemeId === "string" ? body.schemeId : "";
      const scheme = database
        .prepare("SELECT 1 FROM schemes WHERE id = ? AND is_active = 1")
        .get(schemeId);
      if (!scheme) {
        sendJson(response, 404, { error: "Scheme not found." });
        return;
      }
      const reference = body.reference === undefined ? "" : body.reference;
      const notes = body.notes === undefined ? "" : body.notes;
      const status = body.status === undefined ? "planned" : body.status;
      const applicationDate = validateApplicationDate(
        body.applicationDate === undefined ? "" : body.applicationDate,
        "Application date",
      );
      const reminderDate = validateApplicationDate(
        body.reminderDate === undefined ? "" : body.reminderDate,
        "Reminder date",
      );
      const documentChecklist = validateDocumentChecklist(
        body.documentChecklist === undefined ? [] : body.documentChecklist,
      );
      if (
        typeof reference !== "string" ||
        typeof notes !== "string" ||
        reference.trim().length > 120 ||
        notes.trim().length > 500
      ) {
        sendJson(response, 400, { error: "Reference and notes are longer than allowed." });
        return;
      }
      if (typeof status !== "string" || !applicationStatuses.has(status)) {
        sendJson(response, 400, { error: "Choose a valid tracker status." });
        return;
      }
      const createdAt = new Date().toISOString();
      const result = database
        .prepare(`
          INSERT INTO applications (
            user_id, scheme_id, reference, application_date, document_checklist,
            status_timeline, reminder_date, notes, status, created_at, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          user.id,
          schemeId,
          reference.trim(),
          applicationDate,
          JSON.stringify(documentChecklist),
          JSON.stringify([{ status, changedAt: createdAt }]),
          reminderDate,
          notes.trim(),
          status,
          createdAt,
          createdAt,
        );
      const application = listApplications(user.id).find(
        (item) => item.id === Number(result.lastInsertRowid),
      );
      sendJson(response, 201, { application });
      return;
    }
  }

  const applicationMatch = pathname.match(/^\/api\/applications\/(\d+)$/);
  if (applicationMatch && ["PATCH", "DELETE"].includes(request.method)) {
    const user = getAuthenticatedUser(request, response);
    if (!user) return;
    const applicationId = Number(applicationMatch[1]);
    const existing = database
      .prepare(`
        SELECT id, reference, application_date, document_checklist,
               status_timeline, reminder_date, notes, status
        FROM applications
        WHERE id = ? AND user_id = ?
      `)
      .get(applicationId, user.id);
    if (!existing) {
      sendJson(response, 404, { error: "Tracker entry not found." });
      return;
    }

    if (request.method === "DELETE") {
      database
        .prepare("DELETE FROM applications WHERE id = ? AND user_id = ?")
        .run(applicationId, user.id);
      sendJson(response, 200, { success: true });
      return;
    }

    const body = await readJson(request);
    const allowedFields = new Set([
      "reference",
      "applicationDate",
      "documentChecklist",
      "reminderDate",
      "notes",
      "status",
    ]);
    if (Object.keys(body).some((field) => !allowedFields.has(field))) {
      const error = new Error("Tracker entry contains an unsupported field.");
      error.status = 400;
      throw error;
    }
    const reference = body.reference === undefined ? existing.reference : body.reference;
    const applicationDate = validateApplicationDate(
      body.applicationDate === undefined ? existing.application_date : body.applicationDate,
      "Application date",
    );
    const reminderDate = validateApplicationDate(
      body.reminderDate === undefined ? existing.reminder_date : body.reminderDate,
      "Reminder date",
    );
    const documentChecklist =
      body.documentChecklist === undefined
        ? JSON.parse(existing.document_checklist)
        : validateDocumentChecklist(body.documentChecklist);
    const notes = body.notes === undefined ? existing.notes : body.notes;
    const status = body.status === undefined ? existing.status : body.status;
    if (
      typeof reference !== "string" ||
      typeof notes !== "string" ||
      reference.trim().length > 120 ||
      notes.trim().length > 500
    ) {
      sendJson(response, 400, { error: "Reference or notes are invalid or too long." });
      return;
    }
    if (typeof status !== "string" || !applicationStatuses.has(status)) {
      sendJson(response, 400, { error: "Choose a valid tracker status." });
      return;
    }
    const statusTimeline = JSON.parse(existing.status_timeline);
    if (status !== existing.status) {
      statusTimeline.push({ status, changedAt: new Date().toISOString() });
    }
    database
      .prepare(`
        UPDATE applications
        SET reference = ?, application_date = ?, document_checklist = ?,
            status_timeline = ?, reminder_date = ?, notes = ?, status = ?,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ? AND user_id = ?
      `)
      .run(
        reference.trim(),
        applicationDate,
        JSON.stringify(documentChecklist),
        JSON.stringify(statusTimeline),
        reminderDate,
        notes.trim(),
        status,
        applicationId,
        user.id,
      );
    const application = listApplications(user.id).find((item) => item.id === applicationId);
    sendJson(response, 200, { application });
    return;
  }

  if (pathname === "/api/admin/schemes" && request.method === "GET") {
    const user = getAdminUser(request, response);
    if (!user) return;
    const rows = database
      .prepare(`
        SELECT id, title, category, audience, keywords, description, url, icon,
               scope, state_code, eligibility_source_url, last_verified_at,
               valid_until, eligibility_criteria, lifecycle_status, is_active
        FROM schemes ORDER BY title COLLATE NOCASE
      `)
      .all();
    sendJson(response, 200, { schemes: rows.map(schemeFromRow) });
    return;
  }

  if (pathname === "/api/admin/schemes" && request.method === "POST") {
    const user = getAdminUser(request, response);
    if (!user) return;
    const scheme = readSchemeInput(await readJson(request));
    if (database.prepare("SELECT 1 FROM schemes WHERE id = ?").get(scheme.id)) {
      sendJson(response, 409, { error: "A scheme with this ID already exists." });
      return;
    }
    try {
      database
        .prepare(`
          INSERT INTO schemes
            (id, title, category, audience, keywords, description, url, icon,
             scope, state_code, eligibility_source_url, last_verified_at,
             valid_until, eligibility_criteria, lifecycle_status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          scheme.id,
          scheme.title,
          scheme.category,
          scheme.audience,
          scheme.keywords,
          scheme.description,
          scheme.url,
          scheme.icon,
          scheme.scope,
          scheme.stateCode,
          scheme.eligibilitySourceUrl,
          scheme.lastVerifiedAt,
          scheme.validUntil,
          JSON.stringify(scheme.eligibilityCriteria),
          scheme.lifecycleStatus,
        );
    } catch (error) {
      if (error.errcode === sqliteUniqueConstraint) {
        sendJson(response, 409, { error: "A scheme with this ID already exists." });
        return;
      }
      throw error;
    }
    sendJson(response, 201, { scheme: { ...scheme, active: true } });
    return;
  }

  const adminSchemeMatch = pathname.match(/^\/api\/admin\/schemes\/([^/]+)$/);
  if (adminSchemeMatch && ["PATCH", "DELETE"].includes(request.method)) {
    const user = getAdminUser(request, response);
    if (!user) return;
    const schemeId = decodeURIComponent(adminSchemeMatch[1]);
    const existing = database
      .prepare(`
        SELECT id, title, category, audience, keywords, description, url, icon,
               scope, state_code, eligibility_source_url, last_verified_at,
               valid_until, eligibility_criteria, lifecycle_status, is_active
        FROM schemes WHERE id = ?
      `)
      .get(schemeId);
    if (!existing) {
      sendJson(response, 404, { error: "Scheme not found." });
      return;
    }

    if (request.method === "DELETE") {
      database
        .prepare(`
          UPDATE schemes
          SET is_active = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE id = ?
        `)
        .run(schemeId);
      sendJson(response, 200, { success: true });
      return;
    }

    const body = await readJson(request);
    if (body.active !== undefined && typeof body.active !== "boolean") {
      sendJson(response, 400, { error: "The active field must be true or false." });
      return;
    }
    const scheme = readSchemeInput(body, existing);
    database
      .prepare(`
        UPDATE schemes
        SET title = ?, category = ?, audience = ?, keywords = ?, description = ?,
            url = ?, icon = ?, scope = ?, state_code = ?, eligibility_source_url = ?,
            last_verified_at = ?, valid_until = ?, eligibility_criteria = ?,
            lifecycle_status = ?, is_active = ?,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ?
      `)
      .run(
        scheme.title,
        scheme.category,
        scheme.audience,
        scheme.keywords,
        scheme.description,
        scheme.url,
        scheme.icon,
        scheme.scope,
        scheme.stateCode,
        scheme.eligibilitySourceUrl,
        scheme.lastVerifiedAt,
        scheme.validUntil,
        JSON.stringify(scheme.eligibilityCriteria),
        scheme.lifecycleStatus,
        body.active === undefined ? existing.is_active : Number(body.active),
        schemeId,
      );
    sendJson(response, 200, { scheme: { ...scheme, active: body.active ?? Boolean(existing.is_active) } });
    return;
  }

  sendJson(response, 404, { error: "API endpoint not found." });
}

function applySecurityHeaders(response) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("X-Permitted-Cross-Domain-Policies", "none");
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  response.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' https://translate.google.com https://translate.googleapis.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://translate.googleapis.com https://www.gstatic.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: https://translate.google.com https://www.gstatic.com; connect-src 'self' https://translate.google.com https://translate.googleapis.com https://translate-pa.googleapis.com; frame-src https://translate.google.com https://translate.googleapis.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
  );
  if (process.env.NODE_ENV === "production" && response.socket?.encrypted) {
    response.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
}

function serveFrontend(request, response, pathname) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    sendJson(response, 405, { error: "Method not allowed." }, { Allow: "GET, HEAD" });
    return;
  }
  if (!existsSync(buildDirectory)) {
    sendJson(response, 404, { error: "Frontend build not found. Run npm run build first." });
    return;
  }

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    sendJson(response, 400, { error: "Invalid URL path." });
    return;
  }

  const relativePath = decodedPath === "/" ? "index.html" : decodedPath.replace(/^[/\\]+/, "");
  const filePath = path.resolve(buildDirectory, relativePath);
  const resolvedRelativePath = path.relative(buildDirectory, filePath);
  if (resolvedRelativePath.startsWith("..") || path.isAbsolute(resolvedRelativePath)) {
    sendJson(response, 403, { error: "Forbidden." });
    return;
  }

  const targetPath =
    existsSync(filePath) && statSync(filePath).isFile()
      ? filePath
      : path.join(buildDirectory, "index.html");
  const contentTypes = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".ico": "image/x-icon",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
  };
  response.writeHead(200, {
    "Cache-Control": targetPath.includes(`${path.sep}assets${path.sep}`)
      ? "public, max-age=31536000, immutable"
      : "no-cache",
    "Content-Type": contentTypes[path.extname(targetPath)] || "application/octet-stream",
  });
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  createReadStream(targetPath).pipe(response);
}

function isSameOriginMutation(request) {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) return true;

  if (request.headers["sec-fetch-site"] === "cross-site") return false;
  const origin = request.headers.origin;
  if (!origin) return true;

  try {
    const parsedOrigin = new URL(origin);
    return (
      ["http:", "https:"].includes(parsedOrigin.protocol) &&
      parsedOrigin.host.toLowerCase() === (request.headers.host || "").toLowerCase()
    );
  } catch {
    return false;
  }
}

const server = createServer((request, response) => {
  applySecurityHeaders(response);
  let pathname;
  try {
    pathname = new URL(request.url, "http://localhost").pathname;
  } catch {
    sendJson(response, 400, { error: "Invalid request URL." });
    return;
  }

  if (pathname.startsWith("/api/") && !isSameOriginMutation(request)) {
    sendJson(response, 403, { error: "Cross-origin requests are not allowed." });
    return;
  }

  const action = pathname.startsWith("/api/")
    ? handleApi(request, response, pathname)
    : Promise.resolve(serveFrontend(request, response, pathname));

  action.catch((error) => {
    if (response.headersSent) {
      response.destroy(error);
      return;
    }
    if (error.status) {
      sendJson(response, error.status, { error: error.message });
      return;
    }
    console.error("Request failed:", error);
    sendJson(response, 500, { error: "An unexpected server error occurred." });
  });
});

const port = Number(process.env.PORT || 3001);
const host = "0.0.0.0";
server.requestTimeout = 30_000;
server.headersTimeout = 10_000;
server.keepAliveTimeout = 5_000;
server.listen(port, host, () => {
  console.log(`JanSuvidha API listening at http://${host}:${port}`);
  console.log("SQLite database ready.");
});

function shutdown() {
  server.close(() => {
    database.close();
    process.exit(0);
  });
}


process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
