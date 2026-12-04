import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import type { Request, Response, NextFunction } from "express";
import { ensureDefaults, getSetting, setSetting } from "./db.js";

const { jwtSecret } = ensureDefaults();

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, key] = stored.split(":");
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, "hex");
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function isSetupRequired(): boolean {
  return !getSetting("admin_password_hash");
}

export function setAdminPassword(password: string): void {
  setSetting("admin_password_hash", hashPassword(password));
}

export function verifyAdminPassword(password: string): boolean {
  const stored = getSetting("admin_password_hash");
  if (!stored) return false;
  return verifyPassword(password, stored);
}

export function signAdminToken(): string {
  return jwt.sign({ role: "admin" }, jwtSecret, { expiresIn: "7d" });
}

export function verifyAdminToken(token: string): boolean {
  try {
    const decoded = jwt.verify(token, jwtSecret) as { role?: string };
    return decoded?.role === "admin";
  } catch {
    return false;
  }
}

export function requireAdminAuth(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!token || !verifyAdminToken(token)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
}

