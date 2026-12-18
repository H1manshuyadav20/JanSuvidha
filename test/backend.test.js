import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { createServer } from "node:net";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function findAvailablePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function waitForServer(url, processHandle, getLogs) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (processHandle.exitCode !== null) {
      throw new Error(`Backend exited before becoming ready.\n${getLogs()}`);
    }
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error(`Backend did not become ready.\n${getLogs()}`);
}

test("backend supports accounts, catalogue, saved schemes, admin and personal tracking", async () => {
  const temporaryDirectory = mkdtempSync(path.join(os.tmpdir(), "jans-backend-test-"));
  const databasePath = path.join(temporaryDirectory, "test.sqlite");
  const legacyDatabase = new DatabaseSync(databasePath);
  legacyDatabase.exec(`
    CREATE TABLE schemes (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      audience TEXT NOT NULL DEFAULT '',
      keywords TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL,
      url TEXT NOT NULL,
      icon TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE applications (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      scheme_id TEXT NOT NULL,
      reference TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'planned'
        CHECK (status IN ('planned', 'submitted', 'in_review', 'approved', 'rejected')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  legacyDatabase.prepare(`
    INSERT INTO schemes (id, title, category, description, url)
    VALUES (?, ?, ?, ?, ?)
  `).run(
    "legacy-scheme",
    "Legacy Scheme",
    "Testing",
    "A scheme from the pre-metadata database schema.",
    "https://example.gov.in/legacy-scheme",
  );
  legacyDatabase.prepare(`
    INSERT INTO applications (
      id, user_id, scheme_id, reference, notes, status, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    77,
    999,
    "legacy-scheme",
    "LEGACY-REF",
    "Preserve this tracker record.",
    "submitted",
    "2025-01-02T03:04:05.000Z",
    "2025-02-03T04:05:06.000Z",
  );
  legacyDatabase.close();
  const port = await findAvailablePort();
  const serverUrl = `http://127.0.0.1:${port}`;
  let logs = "";
  const server = spawn(process.execPath, [path.join(rootDirectory, "server", "index.js")], {
    cwd: rootDirectory,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      JANSUVIDHA_DB_PATH: databasePath,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (chunk) => { logs += chunk.toString(); });
  server.stderr.on("data", (chunk) => { logs += chunk.toString(); });

  try {
    await waitForServer(`${serverUrl}/api/health`, server, () => logs);
    const healthResponse = await fetch(`${serverUrl}/api/health`);
    assert.equal(healthResponse.headers.get("x-content-type-options"), "nosniff");
    assert.equal(healthResponse.headers.get("x-frame-options"), "DENY");
    assert.match(
      healthResponse.headers.get("content-security-policy"),
      /object-src 'none'/,
    );
    const migratedDatabase = new DatabaseSync(databasePath);
    const migratedApplicationColumns = migratedDatabase
      .prepare("PRAGMA table_info(applications)")
      .all()
      .map((column) => column.name);
    assert.ok(migratedApplicationColumns.includes("application_date"));
    assert.ok(migratedApplicationColumns.includes("document_checklist"));
    assert.ok(migratedApplicationColumns.includes("status_timeline"));
    assert.ok(migratedApplicationColumns.includes("reminder_date"));
    const migratedApplication = migratedDatabase
      .prepare("SELECT * FROM applications WHERE id = 77")
      .get();
    assert.equal(migratedApplication.reference, "LEGACY-REF");
    assert.equal(migratedApplication.application_date, "");
    assert.equal(migratedApplication.document_checklist, "[]");
    assert.deepEqual(JSON.parse(migratedApplication.status_timeline), [{
      status: "submitted",
      changedAt: "2025-02-03T04:05:06.000Z",
    }]);
    assert.equal(migratedApplication.reminder_date, "");
    migratedDatabase.close();

    const crossOriginLogin = await fetch(`${serverUrl}/api/auth/login`, {
      method: "POST",
      headers: {
        Origin: "https://attacker.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: "someone@example.test", password: "wrong-password" }),
    });
    assert.equal(crossOriginLogin.status, 403);

    const injectionSearch = await fetch(
      `${serverUrl}/api/schemes?q=${encodeURIComponent("' OR 1=1 --")}`,
    );
    assert.equal(injectionSearch.status, 200);
    assert.equal((await injectionSearch.json()).total, 0);

    const eligibilityOptionsResponse = await fetch(`${serverUrl}/api/eligibility/options`);
    const { options: eligibilityOptions } = await eligibilityOptionsResponse.json();
    assert.equal(eligibilityOptionsResponse.status, 200);
    assert.ok(eligibilityOptions.some((option) => option.value === "student"));
    const initialCatalogue = await (
      await fetch(`${serverUrl}/api/schemes?limit=200`)
    ).json();
    const catalogueAudiences = new Set(
      initialCatalogue.schemes.map((scheme) => scheme.audience).filter(Boolean),
    );
    assert.ok(
      [...catalogueAudiences].every((audience) =>
        eligibilityOptions.some((option) => option.value === audience),
      ),
    );

    const eligibilityMatchesResponse = await fetch(`${serverUrl}/api/eligibility/matches`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ audience: "student" }),
    });
    const eligibilityMatches = await eligibilityMatchesResponse.json();
    assert.equal(eligibilityMatchesResponse.status, 200);
    assert.ok(eligibilityMatches.schemes.length > 0);
    assert.ok(eligibilityMatches.schemes.every((scheme) => scheme.audience === "student"));

    const invalidEligibilityResponse = await fetch(`${serverUrl}/api/eligibility/matches`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ audience: "unknown" }),
    });
    assert.equal(invalidEligibilityResponse.status, 400);

    const catalogueResponse = await fetch(`${serverUrl}/api/schemes?limit=200`);
    const catalogue = await catalogueResponse.json();
    assert.equal(catalogueResponse.status, 200);
    assert.ok(catalogue.total >= 30);
    assert.equal(catalogue.schemes.length, catalogue.total);
    assert.ok(catalogue.categories.includes("Agriculture"));
    assert.ok(catalogue.schemes.every((scheme) => scheme.scope === "central"));
    assert.ok(catalogue.schemes.every((scheme) => scheme.eligibilitySourceUrl));
    assert.ok(catalogue.schemes.every((scheme) => scheme.lifecycleStatus === "unverified"));
    const migratedLegacySchemeResponse = await fetch(`${serverUrl}/api/schemes/legacy-scheme`);
    const { scheme: migratedLegacyScheme } = await migratedLegacySchemeResponse.json();
    assert.equal(migratedLegacyScheme.scope, "central");
    assert.equal(migratedLegacyScheme.lifecycleStatus, "unverified");
    assert.equal(
      migratedLegacyScheme.eligibilitySourceUrl,
      "https://example.gov.in/legacy-scheme",
    );
    const invalidRegionResponse = await fetch(`${serverUrl}/api/schemes?region=ZZ`);
    assert.equal(invalidRegionResponse.status, 400);
    const firstPage = await (await fetch(`${serverUrl}/api/schemes?limit=5&offset=0`)).json();
    const secondPage = await (await fetch(`${serverUrl}/api/schemes?limit=5&offset=5`)).json();
    assert.equal(firstPage.schemes.length, 5);
    assert.equal(secondPage.schemes.length, 5);
    assert.notEqual(firstPage.schemes[0].id, secondPage.schemes[0].id);
    const centralSearch = await (await fetch(`${serverUrl}/api/schemes?q=central`)).json();
    assert.equal(centralSearch.total, catalogue.total);

    const searchResponse = await fetch(`${serverUrl}/api/schemes?q=fasal`);
    const search = await searchResponse.json();
    assert.equal(search.total, 1);
    assert.match(search.schemes[0].title, /Fasal Bima/);

    const anonymousSavedResponse = await fetch(`${serverUrl}/api/saved-schemes`);
    assert.equal(anonymousSavedResponse.status, 401);

    const registration = await fetch(`${serverUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Backend Test User",
        email: "backend-test@example.test",
        phone: "+91 98765 43210",
        password: "A secure test password 1!",
      }),
    });
    assert.equal(registration.status, 201);
    const { user } = await registration.json();
    assert.equal(user.role, "user");
    assert.equal(user.phone, "919876543210");
    assert.match(registration.headers.get("set-cookie"), /HttpOnly/);
    assert.match(registration.headers.get("set-cookie"), /SameSite=Lax/);
    const userRecordDb = new DatabaseSync(databasePath);
    const storedCredentials = userRecordDb
      .prepare("SELECT password_salt, password_hash FROM users WHERE id = ?")
      .get(user.id);
    userRecordDb.close();
    assert.equal(storedCredentials.password_hash.length, 128);
    assert.notEqual(storedCredentials.password_hash, "A secure test password 1!");
    const userCookie = registration.headers.get("set-cookie").split(";")[0];
    const authHeaders = { Cookie: userCookie };

    const duplicatePhoneRegistration = await fetch(`${serverUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Duplicate Phone User",
        email: "duplicate-phone@example.test",
        phone: "919876543210",
        password: "A secure test password 3!",
      }),
    });
    assert.equal(duplicatePhoneRegistration.status, 409);

    const phoneLogin = await fetch(`${serverUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        phone: "+91 98765 43210",
        password: "A secure test password 1!",
      }),
    });
    assert.equal(phoneLogin.status, 200);

    const invalidLogin = await fetch(`${serverUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "backend-test@example.test",
        password: "Incorrect password 1!",
      }),
    });
    assert.equal(invalidLogin.status, 401);

    const oversizedFeedback = await fetch(`${serverUrl}/api/feedback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        category: "other",
        message: "x".repeat(2001),
      }),
    });
    assert.equal(oversizedFeedback.status, 400);

    const feedbackResponse = await fetch(`${serverUrl}/api/feedback`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Backend Test User",
        email: "backend-test@example.test",
        category: "suggestion",
        message: "Please improve the mobile navigation experience.",
      }),
    });
    assert.equal(feedbackResponse.status, 201);
    assert.ok((await feedbackResponse.json()).feedback.id);

    const profileResponse = await fetch(`${serverUrl}/api/profile`, {
      method: "PATCH",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "+91 9876543210", state: "Delhi", district: "New Delhi" }),
    });
    assert.equal(profileResponse.status, 200);
    assert.equal((await profileResponse.json()).user.profile.state, "Delhi");

    const schemeId = search.schemes[0].id;
    const saveResponse = await fetch(`${serverUrl}/api/saved-schemes`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ schemeId }),
    });
    assert.equal(saveResponse.status, 201);
    await fetch(`${serverUrl}/api/saved-schemes`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ schemeId }),
    });
    const savedResponse = await fetch(`${serverUrl}/api/saved-schemes`, {
      headers: authHeaders,
    });
    assert.equal((await savedResponse.json()).schemes.length, 1);
    const unsaveResponse = await fetch(`${serverUrl}/api/saved-schemes/${schemeId}`, {
      method: "DELETE",
      headers: authHeaders,
    });
    assert.equal(unsaveResponse.status, 200);
    assert.equal(
      (await (await fetch(`${serverUrl}/api/saved-schemes`, { headers: authHeaders })).json())
        .schemes.length,
      0,
    );
    await fetch(`${serverUrl}/api/saved-schemes`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ schemeId }),
    });

    const applicationResponse = await fetch(`${serverUrl}/api/applications`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        schemeId,
        reference: "REF-123",
        applicationDate: "2026-12-10",
        reminderDate: "2099-01-15",
        documentChecklist: [{ name: "Identity proof", completed: false }],
        notes: "Personal tracker test",
      }),
    });
    const applicationResponseBody = await applicationResponse.json();
    assert.equal(applicationResponse.status, 201, `${applicationResponseBody.error}\n${logs}`);
    const { application } = applicationResponseBody;
    assert.equal(application.status, "planned");
    assert.equal(application.reference, "REF-123");
    assert.equal(application.applicationDate, "2026-12-10");
    assert.equal(application.reminderDate, "2099-01-15");
    assert.deepEqual(application.documentChecklist, [
      { name: "Identity proof", completed: false },
    ]);
    assert.equal(application.statusTimeline.length, 1);
    assert.equal(application.statusTimeline[0].status, "planned");

    const invalidStatusResponse = await fetch(`${serverUrl}/api/applications/${application.id}`, {
      method: "PATCH",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "fake_status" }),
    });
    assert.equal(invalidStatusResponse.status, 400);

    const statusResponse = await fetch(`${serverUrl}/api/applications/${application.id}`, {
      method: "PATCH",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "in_review" }),
    });
    const updatedApplication = (await statusResponse.json()).application;
    assert.equal(updatedApplication.status, "in_review");
    assert.equal(updatedApplication.statusTimeline.length, 2);
    assert.equal(updatedApplication.statusTimeline[1].status, "in_review");

    const checklistUpdate = await fetch(`${serverUrl}/api/applications/${application.id}`, {
      method: "PATCH",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        documentChecklist: [{ name: "Identity proof", completed: true }],
        reminderDate: "",
      }),
    });
    const checklistUpdatedApplication = (await checklistUpdate.json()).application;
    assert.equal(checklistUpdatedApplication.documentChecklist[0].completed, true);
    assert.equal(checklistUpdatedApplication.reminderDate, "");
    assert.equal(checklistUpdatedApplication.statusTimeline.length, 2);

    const invalidApplicationDate = await fetch(
      `${serverUrl}/api/applications/${application.id}`,
      {
        method: "PATCH",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ applicationDate: "2026-02-31" }),
      },
    );
    assert.equal(invalidApplicationDate.status, 400);

    const invalidReminderDate = await fetch(
      `${serverUrl}/api/applications/${application.id}`,
      {
        method: "PATCH",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ reminderDate: "2026-04-31" }),
      },
    );
    assert.equal(invalidReminderDate.status, 400);

    const invalidDocumentChecklist = await fetch(
      `${serverUrl}/api/applications/${application.id}`,
      {
        method: "PATCH",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ documentChecklist: [{ name: "", completed: false }] }),
      },
    );
    assert.equal(invalidDocumentChecklist.status, 400);

    const adminDenied = await fetch(`${serverUrl}/api/admin/schemes`, {
      headers: authHeaders,
    });
    assert.equal(adminDenied.status, 403);

    const otherRegistration = await fetch(`${serverUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Other Test User",
        email: "other-test@example.test",
        password: "A secure test password 2!",
      }),
    });
    assert.equal(otherRegistration.status, 201);
    const otherCookie = otherRegistration.headers.get("set-cookie").split(";")[0];
    const otherApplications = await fetch(`${serverUrl}/api/applications`, {
      headers: { Cookie: otherCookie },
    });
    assert.equal((await otherApplications.json()).applications.length, 0);
    const otherCannotUpdateApplication = await fetch(
      `${serverUrl}/api/applications/${application.id}`,
      {
        method: "PATCH",
        headers: { Cookie: otherCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "approved" }),
      },
    );
    assert.equal(otherCannotUpdateApplication.status, 404);

    execFileSync(
      process.execPath,
      ["scripts/set-role.js", "backend-test@example.test", "admin"],
      {
        cwd: rootDirectory,
        env: { ...process.env, JANSUVIDHA_DB_PATH: databasePath },
      },
    );
    const adminHeaders = { Cookie: userCookie };
    const adminListResponse = await fetch(`${serverUrl}/api/admin/schemes`, {
      headers: adminHeaders,
    });
    assert.equal(adminListResponse.status, 200);

    const newSchemeResponse = await fetch(`${serverUrl}/api/admin/schemes`, {
      method: "POST",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Test Scheme",
        category: "Testing",
        audience: "testAudience",
        keywords: "test",
        description: "A test-only scheme record for API integration coverage.",
        url: "https://example.gov.in/test-scheme",
        icon: "🧪",
        scope: "state",
        stateCode: "DL",
        eligibilitySourceUrl: "https://example.gov.in/test-eligibility",
        lastVerifiedAt: new Date().toISOString().slice(0, 10),
        validUntil: "2000-01-01",
        lifecycleStatus: "active",
        eligibilityCriteria: {
          minAge: 18,
          maxAge: 35,
          minAnnualIncome: 0,
          maxAnnualIncome: 500000,
          states: ["DL"],
          districts: ["New Delhi"],
          occupations: ["student"],
          genders: ["woman"],
          familyCategories: ["ews"],
        },
      }),
    });
    assert.equal(newSchemeResponse.status, 201);
    const { scheme: createdScheme } = await newSchemeResponse.json();
    assert.equal(createdScheme.id, "test-scheme");

    const regionalCatalogueResponse = await fetch(`${serverUrl}/api/schemes?region=DL&limit=200`);
    const regionalCatalogue = await regionalCatalogueResponse.json();
    assert.ok(regionalCatalogue.schemes.some((scheme) => scheme.id === "test-scheme"));
    assert.ok(
      regionalCatalogue.schemes.every(
        (scheme) => scheme.scope === "central" || scheme.stateCode === "DL",
      ),
    );
    const expiredSchemeResponse = await fetch(`${serverUrl}/api/schemes/test-scheme`);
    const { scheme: expiredScheme } = await expiredSchemeResponse.json();
    assert.equal(expiredScheme.lifecycleStatus, "expired");
    assert.equal(expiredScheme.eligibilitySourceUrl, "https://example.gov.in/test-eligibility");
    assert.equal(expiredScheme.validUntil, "2000-01-01");
    const discontinuedSchemeResponse = await fetch(
      `${serverUrl}/api/admin/schemes/test-scheme`,
      {
        method: "PATCH",
        headers: { ...adminHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ lifecycleStatus: "discontinued" }),
      },
    );
    assert.equal(discontinuedSchemeResponse.status, 200);
    const discontinuedScheme = await (
      await fetch(`${serverUrl}/api/schemes/test-scheme`)
    ).json();
    assert.equal(discontinuedScheme.scheme.lifecycleStatus, "discontinued");

    const updatedEligibilityOptions = await (
      await fetch(`${serverUrl}/api/eligibility/options`)
    ).json();
    assert.ok(
      updatedEligibilityOptions.options.some(
        (option) => option.value === "testAudience" && option.label === "Test Audience",
      ),
    );
    const customEligibilityMatches = await fetch(`${serverUrl}/api/eligibility/matches`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audience: "testAudience",
        profile: {
          age: 25,
          annualFamilyIncome: 200000,
          stateCode: "DL",
          district: "New Delhi",
          occupation: "student",
          gender: "woman",
          familyCategory: "ews",
        },
      }),
    });
    assert.equal(customEligibilityMatches.status, 200);
    const matchedEligibility = await customEligibilityMatches.json();
    assert.equal(matchedEligibility.schemes[0].id, "test-scheme");
    assert.equal(matchedEligibility.schemes[0].matchStatus, "potential_match");

    const incomeMismatch = await fetch(`${serverUrl}/api/eligibility/matches`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audience: "testAudience",
        profile: {
          age: 25,
          annualFamilyIncome: 500001,
          stateCode: "DL",
          district: "New Delhi",
          occupation: "student",
          gender: "woman",
          familyCategory: "ews",
        },
      }),
    });
    assert.equal((await incomeMismatch.json()).schemes.length, 0);

    const incompleteEligibility = await fetch(`${serverUrl}/api/eligibility/matches`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audience: "testAudience",
        profile: {
          age: 25,
          annualFamilyIncome: 200000,
          stateCode: "DL",
          occupation: "student",
        },
      }),
    });
    const incompleteEligibilityResult = await incompleteEligibility.json();
    assert.equal(incompleteEligibilityResult.schemes[0].matchStatus, "needs_review");
    assert.match(incompleteEligibilityResult.schemes[0].eligibilityNotes[0], /district/);

    const invalidEligibilityProfile = await fetch(`${serverUrl}/api/eligibility/matches`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audience: "testAudience",
        profile: { age: 121, annualFamilyIncome: 200000, stateCode: "DL" },
      }),
    });
    assert.equal(invalidEligibilityProfile.status, 400);
    const profileSchemaDb = new DatabaseSync(databasePath);
    const profileColumns = profileSchemaDb
      .prepare("PRAGMA table_info(profiles)")
      .all()
      .map((column) => column.name);
    profileSchemaDb.close();
    assert.ok(!profileColumns.includes("age"));
    assert.ok(!profileColumns.includes("annual_family_income"));
    assert.ok(!profileColumns.includes("gender"));

    const futureVerificationDate = await fetch(`${serverUrl}/api/admin/schemes`, {
      method: "POST",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Future Verification Date Scheme",
        category: "Testing",
        description: "A record with an invalid future verification date.",
        url: "https://example.gov.in/future-date",
        eligibilitySourceUrl: "https://example.gov.in/future-date-source",
        lastVerifiedAt: "2999-01-01",
        lifecycleStatus: "active",
      }),
    });
    assert.equal(futureVerificationDate.status, 400);

    const duplicateScheme = await fetch(`${serverUrl}/api/admin/schemes`, {
      method: "POST",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Test Scheme",
        category: "Testing",
        eligibilitySourceUrl: "https://example.gov.in/test-eligibility",
        description: "A duplicate scheme record for conflict validation.",
        url: "https://example.gov.in/test-scheme",
      }),
    });
    assert.equal(duplicateScheme.status, 409);

    const invalidUrl = await fetch(`${serverUrl}/api/admin/schemes`, {
      method: "POST",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Insecure Scheme",
        category: "Testing",
        eligibilitySourceUrl: "https://example.gov.in/insecure-source",
        description: "This should be rejected because it uses HTTP.",
        url: "http://example.gov.in/scheme",
      }),
    });
    assert.equal(invalidUrl.status, 400);

    const updateResponse = await fetch(`${serverUrl}/api/admin/schemes/test-scheme`, {
      method: "PATCH",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Updated Test Scheme" }),
    });
    assert.equal((await updateResponse.json()).scheme.title, "Updated Test Scheme");

    const archiveResponse = await fetch(`${serverUrl}/api/admin/schemes/test-scheme`, {
      method: "DELETE",
      headers: adminHeaders,
    });
    assert.equal(archiveResponse.status, 200);
    const archivedPublicScheme = await fetch(`${serverUrl}/api/schemes/test-scheme`);
    assert.equal(archivedPublicScheme.status, 404);
    const restoreResponse = await fetch(`${serverUrl}/api/admin/schemes/test-scheme`, {
      method: "PATCH",
      headers: { ...adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ active: true }),
    });
    assert.equal((await restoreResponse.json()).scheme.active, true);

    const deleteApplication = await fetch(`${serverUrl}/api/applications/${application.id}`, {
      method: "DELETE",
      headers: authHeaders,
    });
    assert.equal(deleteApplication.status, 200);

    const logout = await fetch(`${serverUrl}/api/auth/logout`, {
      method: "POST",
      headers: authHeaders,
    });
    assert.equal(logout.status, 200);
    const loggedOutSaved = await fetch(`${serverUrl}/api/saved-schemes`, {
      headers: authHeaders,
    });
    assert.equal(loggedOutSaved.status, 401);

    const backupOutput = execFileSync(
      process.execPath,
      ["scripts/backup-db.js"],
      {
        cwd: rootDirectory,
        env: { ...process.env, JANSUVIDHA_DB_PATH: databasePath },
        encoding: "utf8",
      },
    );
    assert.match(backupOutput, /Database backup created:/);
    const backupFiles = readdirSync(path.join(temporaryDirectory, "backups"));
    assert.equal(backupFiles.length, 1);
    const backupDb = new DatabaseSync(path.join(temporaryDirectory, "backups", backupFiles[0]));
    assert.ok(backupDb.prepare("SELECT COUNT(*) AS count FROM users").get().count >= 2);
    backupDb.close();

    const rateLimitResponses = [];
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const response = await fetch(`${serverUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "nobody@example.test",
          password: "Incorrect password 2!",
        }),
      });
      rateLimitResponses.push(response.status);
    }
    assert.ok(rateLimitResponses.includes(401));
    assert.equal(rateLimitResponses[rateLimitResponses.length - 1], 429);
  } finally {
    if (server.exitCode === null) {
      const exited = once(server, "exit");
      server.kill("SIGTERM");
      await exited;
    }
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});
