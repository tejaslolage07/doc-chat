import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import { jwtVerify, SignJWT } from "jose";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "./db.js";
import { env } from "./env.js";

declare global {
  namespace Express {
    interface Request {
      /** Set by requireAuth from the verified session cookie. Never read userId from anywhere else. */
      userId: string;
    }
  }
}

const COOKIE = "session";
const SESSION_DAYS = 7;
const secret = new TextEncoder().encode(env.JWT_SECRET);

const cookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: env.NODE_ENV === "production",
  path: "/",
} as const;

async function startSession(res: Response, userId: string) {
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_DAYS}d`)
    .sign(secret);
  res.cookie(COOKIE, token, { ...cookieOptions, maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000 });
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token: unknown = req.cookies?.[COOKIE];
  if (typeof token === "string") {
    try {
      const { payload } = await jwtVerify(token, secret, { algorithms: ["HS256"] });
      if (typeof payload.sub === "string" && payload.sub) {
        req.userId = payload.sub;
        next();
        return;
      }
    } catch {
      // invalid or expired token: fall through to 401
    }
  }
  res.status(401).json({ error: "Not signed in" });
}

const credentials = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  // bcrypt only uses the first 72 bytes, so cap the byte length instead of silently truncating
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .refine((p) => Buffer.byteLength(p, "utf8") <= 72, "Password must be at most 72 bytes"),
});

const loginBody = z.object({ email: z.string().trim().toLowerCase(), password: z.string() });

const INVALID_LOGIN = "Invalid email or password";
// Compared against when the email is unknown, so response time doesn't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);

export const authRouter = Router();

authRouter.post("/signup", async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }
  const { email, password } = parsed.data;
  const id = randomUUID();
  const hash = await bcrypt.hash(password, 10);
  try {
    db.prepare("INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)").run(id, email, hash, Date.now());
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "SQLITE_CONSTRAINT_UNIQUE") {
      res.status(409).json({ error: "An account with this email already exists" });
      return;
    }
    throw err;
  }
  await startSession(res, id);
  res.status(201).json({ id, email });
});

authRouter.post("/login", async (req, res) => {
  const parsed = loginBody.safeParse(req.body);
  const user = parsed.success
    ? db.prepare("SELECT id, email, password_hash FROM users WHERE email = ?").get(parsed.data.email) as
        | { id: string; email: string; password_hash: string }
        | undefined
    : undefined;
  const ok = await bcrypt.compare(parsed.success ? parsed.data.password : "", user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) {
    res.status(401).json({ error: INVALID_LOGIN });
    return;
  }
  await startSession(res, user.id);
  res.json({ id: user.id, email: user.email });
});

authRouter.post("/logout", (_req, res) => {
  res.clearCookie(COOKIE, cookieOptions);
  res.status(204).end();
});

authRouter.get("/me", requireAuth, (req, res) => {
  const user = db.prepare("SELECT id, email FROM users WHERE id = ?").get(req.userId) as
    | { id: string; email: string }
    | undefined;
  if (!user) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  res.json(user);
});
