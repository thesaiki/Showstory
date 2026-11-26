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
 * consent so we can prove which words were agreed to (TRESA Code of Ethics s.12 requires
 * written consent naming the third party; PIPEDA requires saying who collects the data).
 *
 * The operator is the legal entity that runs ShowingStory. Until one exists, a clearly
 * marked placeholder is used, and production refuses to start with it (see server.ts).
 */
export const OPERATOR_PLACEHOLDER = "[OPERATOR LEGAL NAME NOT SET]";
export const CONSENT_VERSION = "2026-11-26.1";

export interface ConsentText {
  version: string;
  purpose: string;
  operator: string;
  text: string;
  sha256: string;
}

export function buildConsent(operator: string = OPERATOR_PLACEHOLDER): ConsentText {
  const text = [
    "Your realtor uses ShowingStory to share homes with you and collect your feedback.",
    `ShowingStory is operated by ${operator}.`,
    "By joining, you agree that your realtor may share the information you give about your home search",
    `(preferences, notes, ratings, photos and voice notes) with ${operator}, which stores it in Canada`,
    "to run this story. It is not sold or used for advertising.",
    "You can download your data or ask for it to be deleted at any time from Settings.",
  ].join(" ");
  // The version changes whenever the operator changes, so earlier consents stay provable.
  return { version: `${CONSENT_VERSION}:${sha256(operator).slice(0, 8)}`, purpose: "story_participation", operator, text, sha256: sha256(text) };
}
