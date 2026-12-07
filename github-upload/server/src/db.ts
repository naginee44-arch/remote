import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dataDir = path.resolve(process.cwd(), "data");
fs.mkdirSync(dataDir, { recursive: true });

const dbPath = path.join(dataDir, "remote.db");
export const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    hostname TEXT NOT NULL,
    employee_name TEXT NOT NULL DEFAULT '',
    employee_code TEXT NOT NULL DEFAULT '',
    group_name TEXT NOT NULL DEFAULT 'สำนักงานใหญ่',
    os_info TEXT NOT NULL DEFAULT 'Windows',
    ip_address TEXT NOT NULL DEFAULT '',
    quality TEXT NOT NULL DEFAULT 'balanced',
    allow_client_password INTEGER NOT NULL DEFAULT 0,
    client_password_hash TEXT NOT NULL DEFAULT '',
    short_id TEXT NOT NULL DEFAULT '',
    device_token TEXT UNIQUE NOT NULL,
    created_at TEXT NOT NULL,
    last_seen TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    sender TEXT NOT NULL CHECK(sender IN ('admin', 'client')),
    message TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS packages (
    id TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    original_name TEXT NOT NULL,
    size INTEGER NOT NULL,
    silent_args TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'package',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS deployments (
    id TEXT PRIMARY KEY,
    package_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    message TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    FOREIGN KEY(package_id) REFERENCES packages(id) ON DELETE CASCADE,
    FOREIGN KEY(device_id) REFERENCES devices(id) ON DELETE CASCADE
  );
`);

// Safe migration for existing databases
for (const col of [
  "ALTER TABLE devices ADD COLUMN employee_name TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE devices ADD COLUMN employee_code TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE devices ADD COLUMN quality TEXT NOT NULL DEFAULT 'balanced'",
  "ALTER TABLE devices ADD COLUMN allow_client_password INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE devices ADD COLUMN client_password_hash TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE devices ADD COLUMN short_id TEXT NOT NULL DEFAULT ''",
]) {
  try {
    db.exec(col);
  } catch {
    // column already exists
  }
}

export function getSetting(key: string): string | undefined {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value;
}

export function setSetting(key: string, value: string): void {
  db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(key, value);
}

export function ensureDefaults(): { jwtSecret: string; enrollmentKey: string } {
  let jwtSecret = getSetting("jwt_secret");
  if (!jwtSecret) {
    jwtSecret = crypto.randomBytes(32).toString("hex");
    setSetting("jwt_secret", jwtSecret);
  }

  let enrollmentKey = getSetting("enrollment_key");
  if (!enrollmentKey) {
    enrollmentKey = "ENROLL-" + crypto.randomBytes(8).toString("hex").toUpperCase();
    setSetting("enrollment_key", enrollmentKey);
  }

  return { jwtSecret, enrollmentKey };
}

export interface DeviceRow {
  id: string;
  name: string;
  hostname: string;
  employee_name: string;
  employee_code: string;
  group_name: string;
  os_info: string;
  ip_address: string;
  quality: string;
  allow_client_password: number;
  client_password_hash: string;
  short_id: string;
  device_token: string;
  created_at: string;
  last_seen: string;
}

export interface ChatMessageRow {
  id: number;
  device_id: string;
  sender: "admin" | "client";
  message: string;
  created_at: string;
}

export function listDevices(): DeviceRow[] {
  return db
    .prepare("SELECT * FROM devices ORDER BY last_seen DESC")
    .all() as unknown as DeviceRow[];
}

export function getDeviceById(id: string): DeviceRow | undefined {
  return db.prepare("SELECT * FROM devices WHERE id = ?").get(id) as
    | DeviceRow
    | undefined;
}

export function getDeviceByToken(token: string): DeviceRow | undefined {
  return db
    .prepare("SELECT * FROM devices WHERE device_token = ?")
    .get(token) as DeviceRow | undefined;
}

export function getDeviceByHostname(hostname: string): DeviceRow | undefined {
  return db
    .prepare("SELECT * FROM devices WHERE hostname = ? ORDER BY last_seen DESC LIMIT 1")
    .get(hostname) as DeviceRow | undefined;
}

export function getDeviceByShortId(shortId: string): DeviceRow | undefined {
  const clean = shortId.replace(/\D/g, "");
  if (!clean) return undefined;
  return db
    .prepare("SELECT * FROM devices WHERE short_id = ? LIMIT 1")
    .get(clean) as DeviceRow | undefined;
}

export function generateUniqueShortId(): string {
  for (let i = 0; i < 20; i++) {
    const num = String(100000000 + crypto.randomInt(900000000));
    if (!getDeviceByShortId(num)) return num;
  }
  return String(100000000 + crypto.randomInt(900000000));
}

export function ensureDeviceShortId(device: DeviceRow): DeviceRow {
  if (device.short_id && device.short_id.length === 9) return device;
  const sid = generateUniqueShortId();
  db.prepare("UPDATE devices SET short_id = ? WHERE id = ?").run(sid, device.id);
  return getDeviceById(device.id)!;
}

export function createDevice(params: {
  hostname: string;
  osInfo: string;
  ipAddress: string;
  groupName?: string;
  employeeName?: string;
  employeeCode?: string;
}): DeviceRow {
  const id = crypto.randomUUID();
  const shortId = generateUniqueShortId();
  const deviceToken = crypto.randomBytes(32).toString("hex");
  const now = new Date().toISOString();
  const groupName = params.groupName?.trim() || "ทั่วไป";
  const employeeName = params.employeeName?.trim() || "";
  const employeeCode = params.employeeCode?.trim() || "";
  const displayName = employeeName
    ? `${employeeName}${employeeCode ? ` (${employeeCode})` : ""}`
    : params.hostname;

  db.prepare(
    `INSERT INTO devices (id, name, hostname, employee_name, employee_code, group_name, os_info, ip_address, short_id, device_token, created_at, last_seen)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    displayName,
    params.hostname,
    employeeName,
    employeeCode,
    groupName,
    params.osInfo,
    params.ipAddress,
    shortId,
    deviceToken,
    now,
    now
  );

  return getDeviceById(id)!;
}

export function updateDeviceEmployee(
  id: string,
  employeeName: string,
  employeeCode: string,
  groupName?: string
): DeviceRow | undefined {
  const existing = getDeviceById(id);
  if (!existing) return undefined;
  const eName = employeeName.trim();
  const eCode = employeeCode.trim();
  const nextGroup = groupName?.trim() || existing.group_name;
  const nextName = eName
    ? `${eName}${eCode ? ` (${eCode})` : ""}`
    : existing.hostname;

  db.prepare(
    "UPDATE devices SET name = ?, employee_name = ?, employee_code = ?, group_name = ? WHERE id = ?"
  ).run(nextName, eName, eCode, nextGroup, id);
  return getDeviceById(id);
}

export function updateDeviceHeartbeat(
  id: string,
  ipAddress?: string,
  osInfo?: string
): void {
  const now = new Date().toISOString();
  if (ipAddress && osInfo) {
    db.prepare(
      "UPDATE devices SET last_seen = ?, ip_address = ?, os_info = ? WHERE id = ?"
    ).run(now, ipAddress, osInfo, id);
  } else if (ipAddress) {
    db.prepare("UPDATE devices SET last_seen = ?, ip_address = ? WHERE id = ?").run(
      now,
      ipAddress,
      id
    );
  } else {
    db.prepare("UPDATE devices SET last_seen = ? WHERE id = ?").run(now, id);
  }
}

export function updateDeviceMeta(
  id: string,
  name?: string,
  groupName?: string
): DeviceRow | undefined {
  const existing = getDeviceById(id);
  if (!existing) return undefined;

  const nextName = name?.trim() || existing.name;
  const nextGroup = groupName?.trim() || existing.group_name;
  db.prepare("UPDATE devices SET name = ?, group_name = ? WHERE id = ?").run(
    nextName,
    nextGroup,
    id
  );
  return getDeviceById(id);
}

export function updateDeviceQuality(id: string, quality: string): DeviceRow | undefined {
  db.prepare("UPDATE devices SET quality = ? WHERE id = ?").run(quality, id);
  return getDeviceById(id);
}

export function updateDeviceAllowClientPassword(
  id: string,
  allow: boolean
): DeviceRow | undefined {
  db.prepare("UPDATE devices SET allow_client_password = ? WHERE id = ?").run(
    allow ? 1 : 0,
    id
  );
  return getDeviceById(id);
}

export function updateDeviceClientPasswordHash(
  id: string,
  hash: string
): DeviceRow | undefined {
  db.prepare("UPDATE devices SET client_password_hash = ? WHERE id = ?").run(
    hash,
    id
  );
  return getDeviceById(id);
}

export function deleteDevice(id: string): boolean {
  const result = db.prepare("DELETE FROM devices WHERE id = ?").run(id);
  return result.changes > 0;
}

export function addChatMessage(
  deviceId: string,
  sender: "admin" | "client",
  message: string
): ChatMessageRow {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      "INSERT INTO chat_messages (device_id, sender, message, created_at) VALUES (?, ?, ?, ?)"
    )
    .run(deviceId, sender, message, now);

  return {
    id: Number(result.lastInsertRowid),
    device_id: deviceId,
    sender,
    message,
    created_at: now,
  };
}

export function getChatMessages(deviceId: string, limit = 100): ChatMessageRow[] {
  const rows = db
    .prepare(
      "SELECT * FROM chat_messages WHERE device_id = ? ORDER BY id DESC LIMIT ?"
    )
    .all(deviceId, limit) as unknown as ChatMessageRow[];
  return rows.reverse();
}

export interface PackageRow {
  id: string;
  filename: string;
  original_name: string;
  size: number;
  silent_args: string;
  kind: string;
  created_at: string;
}

export interface DeploymentRow {
  id: string;
  package_id: string;
  device_id: string;
  status: string;
  message: string;
  updated_at: string;
}

export function createPackage(params: {
  id: string;
  filename: string;
  originalName: string;
  size: number;
  silentArgs: string;
  kind: string;
}): PackageRow {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO packages (id, filename, original_name, size, silent_args, kind, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.id,
    params.filename,
    params.originalName,
    params.size,
    params.silentArgs,
    params.kind,
    now
  );
  return getPackageById(params.id)!;
}

export function getPackageById(id: string): PackageRow | undefined {
  return db.prepare("SELECT * FROM packages WHERE id = ?").get(id) as
    | PackageRow
    | undefined;
}

export function listPackages(): PackageRow[] {
  return db
    .prepare("SELECT * FROM packages WHERE kind = 'package' ORDER BY created_at DESC")
    .all() as unknown as PackageRow[];
}

export function deletePackage(id: string): boolean {
  const res = db.prepare("DELETE FROM packages WHERE id = ?").run(id);
  return res.changes > 0;
}

export function createDeployment(packageId: string, deviceId: string): DeploymentRow {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO deployments (id, package_id, device_id, status, message, updated_at)
     VALUES (?, ?, ?, 'pending', 'รอเครื่องลูกตอบรับ', ?)`
  ).run(id, packageId, deviceId, now);
  return db.prepare("SELECT * FROM deployments WHERE id = ?").get(id) as unknown as DeploymentRow;
}

export function updateDeploymentStatus(
  id: string,
  status: string,
  message: string
): DeploymentRow | undefined {
  const now = new Date().toISOString();
  db.prepare(
    "UPDATE deployments SET status = ?, message = ?, updated_at = ? WHERE id = ?"
  ).run(status, message, now, id);
  return db.prepare("SELECT * FROM deployments WHERE id = ?").get(id) as
    | DeploymentRow
    | undefined;
}

export function listRecentDeployments(limit = 50): DeploymentRow[] {
  return db
    .prepare("SELECT * FROM deployments ORDER BY updated_at DESC LIMIT ?")
    .all(limit) as unknown as DeploymentRow[];
}

