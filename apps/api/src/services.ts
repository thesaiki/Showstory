import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { sha256 } from "./auth.js";

/** Outbound email. Production: Amazon SES in ca-central-1. Tests: MemoryMailer. */
export interface Mailer {
  send(msg: { to: string; subject: string; text: string; dedupeKey: string }): Promise<void>;
}

export class MemoryMailer implements Mailer {
  sent: Array<{ to: string; subject: string; text: string; dedupeKey: string }> = [];
  async send(msg: { to: string; subject: string; text: string; dedupeKey: string }) {
    this.sent.push(msg);
  }
  lastTo(to: string) {
    return [...this.sent].reverse().find((m) => m.to.toLowerCase() === to.toLowerCase());
  }
}

export class ConsoleMailer implements Mailer {
  async send(msg: { to: string; subject: string; text: string }) {
    console.log(`[mail] to=${msg.to} subject=${msg.subject}\n${msg.text}`);
  }
}

/**
 * Photo and voice-note storage. Production: S3 API on the SeaweedFS gateway in Toronto
 * (Akamai Object Storage is not offered in ca-central). Dev/tests: local disk.
 */
export interface BlobStore {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
}

export class LocalBlobStore implements BlobStore {
  constructor(private root: string) {}
  private file(key: string) {
    const p = path.resolve(this.root, key);
    if (!p.startsWith(path.resolve(this.root) + path.sep)) throw new Error("bad key");
    return p;
  }
  async put(key: string, data: Buffer) {
    const f = this.file(key);
    await mkdir(path.dirname(f), { recursive: true });
    await writeFile(f, data);
  }
  async get(key: string) {
    try {
      return await readFile(this.file(key));
    } catch {
      return null;
    }
  }
  async delete(key: string) {
    await rm(this.file(key), { force: true });
  }
}

/**
 * Consent text shown when a buyer accepts an invitation. Its hash is stored with the
 * consent so we can prove which words were agreed to (TRESA Code of Ethics s.12, PIPEDA).
 */
export const CONSENT = {
  version: "2026-11-26.1",
  purpose: "story_participation",
  text: [
    "Your realtor uses ShowingStory to share homes with you and collect your feedback.",
    "By joining, you agree that your realtor may share the information you give about your home search",
    "(preferences, notes, ratings, photos and voice notes) with ShowingStory, which stores it in Canada",
    "to run this story. ShowingStory does not sell your information or use it for advertising.",
    "You can download your data or ask us to delete it at any time from Settings.",
  ].join(" "),
};
export const CONSENT_SHA256 = sha256(CONSENT.text);
