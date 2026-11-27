import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { LocalBlobStore, MemoryMailer, buildConsent } from "../src/services.js";
import { harness, type Harness } from "./helpers.js";

/** Staging conveniences: the API serves the web app, and test accounts sign in with a fixed code. */
let h: Harness;
let app: ReturnType<typeof buildApp>;
const mailer = new MemoryMailer();

beforeAll(async () => {
  h = await harness();
  const web = await mkdtemp(path.join(os.tmpdir(), "ss-web-"));
  await writeFile(path.join(web, "index.html"), "<!doctype html><title>ShowingStory</title>");
  app = buildApp({
    db: h.db,
    mailer,
    blobs: new LocalBlobStore(await mkdtemp(path.join(os.tmpdir(), "ss-b-"))),
    jwtSecret: "staging-test-secret-staging-test-secret",
    appUrl: "https://staging.test",
    consent: buildConsent("Test Operator Inc."),
    webDir: web,
    testLoginCode: "246810",
  });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await h.close();
});

describe("staging", () => {
  it("serves the web app at / and for deep links", async () => {
    for (const url of ["/", "/story/abc", "/sign-in"]) {
      const r = await app.inject({ method: "GET", url });
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain("<title>ShowingStory</title>");
    }
  });

  it("keeps API 404s as JSON", async () => {
    const r = await app.inject({ method: "GET", url: "/v1/nope" });
    expect(r.statusCode).toBe(404);
    expect(r.json().error).toBe("not_found");
  });

  it("lets @showingstory.test accounts sign in with the fixed code", async () => {
    await app.inject({ method: "POST", url: "/v1/auth/code", payload: { email: "realtor@showingstory.test" } });
    const r = await app.inject({ method: "POST", url: "/v1/auth/verify", payload: { email: "realtor@showingstory.test", code: "246810" } });
    expect(r.statusCode).toBe(200);
  });

  it("never gives the fixed code to a real address", async () => {
    await app.inject({ method: "POST", url: "/v1/auth/code", payload: { email: "someone@gmail.test" } });
    expect(mailer.lastTo("someone@gmail.test")!.text).not.toContain("246810");
    const r = await app.inject({ method: "POST", url: "/v1/auth/verify", payload: { email: "someone@gmail.test", code: "246810" } });
    expect(r.statusCode).toBe(401);
  });
});
