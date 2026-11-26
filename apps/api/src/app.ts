import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import { ZodError } from "zod";
import { verifyAccessToken } from "./auth.js";
import type { Db } from "./db.js";
import { HttpError } from "./errors.js";
import type { BlobStore, ConsentText, Mailer } from "./services.js";
import { authRoutes } from "./routes/auth.js";
import { storyRoutes } from "./routes/stories.js";
import { listingRoutes } from "./routes/listings.js";
import { syncRoutes } from "./routes/sync.js";
import { reportRoutes } from "./routes/reports.js";
import { privacyRoutes } from "./routes/privacy.js";

export interface Deps {
  db: Db;
  mailer: Mailer;
  blobs: BlobStore;
  jwtSecret: string;
  appUrl: string;
  consent: ConsentText;
  /** Web app origins allowed to call the API from a browser. */
  corsOrigins?: string[];
  now?: () => number;
}

declare module "fastify" {
  interface FastifyRequest {
    userId?: string;
  }
}

export function buildApp(deps: Deps): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 15 * 1024 * 1024 });

  app.addContentTypeParser(["image/jpeg", "image/png", "image/heic", "audio/m4a", "audio/mp4", "audio/aac", "application/octet-stream"], { parseAs: "buffer" }, (_req, body, done) => done(null, body));

  app.register(cors, {
    origin: deps.corsOrigins ?? false,
    methods: ["GET", "POST", "PATCH", "PUT"],
    allowedHeaders: ["authorization", "content-type", "idempotency-key"],
    exposedHeaders: ["idempotent-replayed", "retry-after", "content-disposition"],
    maxAge: 600,
  });

  app.addHook("onRequest", async (req) => {
    const h = req.headers.authorization;
    if (h?.startsWith("Bearer ")) {
      const sub = verifyAccessToken(h.slice(7), deps.jwtSecret, deps.now?.() ?? Date.now());
      if (sub) req.userId = sub;
    }
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.code, message: err.message, ...err.extra });
    if (err instanceof ZodError) return reply.code(400).send({ error: "validation", issues: err.issues });
    const pgCode = (err as { code?: string }).code;
    if (pgCode === "23514" || pgCode === "22P02") return reply.code(400).send({ error: "bad_request", message: "Invalid value" });
    const fe = err as { statusCode?: number; message?: string };
    if (fe.statusCode && fe.statusCode < 500) return reply.code(fe.statusCode).send({ error: "bad_request", message: fe.message });
    app.log.error(err);
    return reply.code(500).send({ error: "internal" });
  });

  app.get("/healthz", async () => {
    await deps.db.query("SELECT 1");
    return { ok: true };
  });

  app.register(async (v1) => {
    await authRoutes(v1, deps);
    await storyRoutes(v1, deps);
    await listingRoutes(v1, deps);
    await syncRoutes(v1, deps);
    await reportRoutes(v1, deps);
    await privacyRoutes(v1, deps);
  }, { prefix: "/v1" });

  return app;
}
