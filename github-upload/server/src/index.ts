import http from "node:http";
import crypto from "node:crypto";
import dgram from "node:dgram";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import {
  addChatMessage,
  createDeployment,
  createDevice,
  createPackage,
  deleteDevice,
  deletePackage,
  ensureDefaults,
  ensureDeviceShortId,
  getChatMessages,
  getDeviceByHostname,
  getDeviceById,
  getDeviceByShortId,
  getDeviceByToken,
  getPackageById,
  getSetting,
  listDevices,
  listPackages,
  listRecentDeployments,
  setSetting,
  updateDeploymentStatus,
  updateDeviceAllowClientPassword,
  updateDeviceClientPasswordHash,
  updateDeviceEmployee,
  updateDeviceHeartbeat,
  updateDeviceMeta,
  updateDeviceQuality,
} from "./db.js";
import {
  hashPassword,
  isSetupRequired,
  requireAdminAuth,
  setAdminPassword,
  signAdminToken,
  signPeerToken,
  verifyAdminPassword,
  verifyAdminToken,
  verifyPassword,
  verifyViewerToken,
} from "./auth.js";

ensureDefaults();

const PORT = Number(process.env.PORT || 8080);
const app = express();

app.use(cors());
app.use(express.json({ limit: "2mb" }));

// --- Live Connection State ---

type QualityMode = "high" | "balanced" | "low_bandwidth";

interface AgentConnection {
  deviceId: string;
  ws: WebSocket;
  quality: QualityMode;
  screenWidth: number;
  screenHeight: number;
  displayCount: number;
  tempPassword: string;
  unattendedEnabled: boolean;
  unattendedPassword: string;
  acceptConnections: boolean;
  viewers: Set<AdminConnection>;
}

interface AdminConnection {
  ws: WebSocket;
  subscribedDeviceId: string | null;
  scopedDeviceId: string | null; // non-null for peer-to-peer viewer (9-digit ID)
}

const onlineAgents = new Map<string, AgentConnection>();
const connectedAdmins = new Set<AdminConnection>();

function broadcastToAdmins(payload: object): void {
  const data = JSON.stringify(payload);
  for (const admin of connectedAdmins) {
    if (admin.scopedDeviceId) continue; // peer viewers never receive global admin broadcasts
    if (admin.ws.readyState === WebSocket.OPEN) {
      admin.ws.send(data);
    }
  }
}

function sendJson(ws: WebSocket, payload: object): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function enrichDevice(device: ReturnType<typeof listDevices>[number]) {
  const ensured = ensureDeviceShortId(device);
  const conn = onlineAgents.get(ensured.id);
  return {
    id: ensured.id,
    shortId: ensured.short_id,
    name: ensured.name,
    hostname: ensured.hostname,
    employeeName: ensured.employee_name || "",
    employeeCode: ensured.employee_code || "",
    groupName: ensured.group_name,
    osInfo: ensured.os_info,
    ipAddress: ensured.ip_address,
    createdAt: ensured.created_at,
    lastSeen: ensured.last_seen,
    online: Boolean(conn),
    quality: (conn?.quality ?? ensured.quality ?? "balanced") as QualityMode,
    allowClientPassword: Boolean(ensured.allow_client_password),
    hasClientPassword: Boolean(ensured.client_password_hash),
    screenWidth: conn?.screenWidth ?? 0,
    screenHeight: conn?.screenHeight ?? 0,
    displayCount: conn?.displayCount ?? 1,
    activeViewers: conn?.viewers.size ?? 0,
  };
}

// --- REST API ---

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    setupRequired: isSetupRequired(),
    onlineAgents: onlineAgents.size,
  });
});

app.post("/api/auth/setup", (req, res) => {
  if (!isSetupRequired()) {
    res.status(400).json({ error: "Admin password is already configured" });
    return;
  }
  const password = String(req.body?.password || "");
  if (password.length < 6) {
    res.status(400).json({ error: "รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร" });
    return;
  }
  setAdminPassword(password);
  const token = signAdminToken();
  res.json({ token });
});

app.post("/api/auth/login", (req, res) => {
  if (isSetupRequired()) {
    res.status(400).json({ error: "กรุณาตั้งรหัสผ่าน Admin ก่อนเข้าใช้งาน" });
    return;
  }
  const password = String(req.body?.password || "");
  if (!verifyAdminPassword(password)) {
    res.status(401).json({ error: "รหัสผ่านไม่ถูกต้อง" });
    return;
  }
  const token = signAdminToken();
  res.json({ token });
});

app.post("/api/auth/change-password", requireAdminAuth, (req, res) => {
  const currentPassword = String(req.body?.currentPassword || "");
  const newPassword = String(req.body?.newPassword || "");
  if (!verifyAdminPassword(currentPassword)) {
    res.status(401).json({ error: "รหัสผ่านเดิมไม่ถูกต้อง" });
    return;
  }
  if (newPassword.length < 6) {
    res.status(400).json({ error: "รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร" });
    return;
  }
  setAdminPassword(newPassword);
  res.json({ ok: true });
});

app.get("/api/settings", requireAdminAuth, (_req, res) => {
  const ips = getLocalIPs();
  res.json({
    enrollmentKey: getSetting("enrollment_key") || "",
    serverUrls: ips.map((ip) => `http://${ip}:${PORT}`),
    port: PORT,
  });
});

app.post("/api/settings/rotate-key", requireAdminAuth, (_req, res) => {
  const newKey = "ENROLL-" + crypto.randomBytes(8).toString("hex").toUpperCase();
  setSetting("enrollment_key", newKey);
  res.json({ enrollmentKey: newKey });
});

// Internal zero-config auto-registration (no enrollment key needed)
app.post("/api/agent/auto-register", (req, res) => {
  const hostname = String(req.body?.hostname || "Windows-PC").slice(0, 100);
  const osInfo = String(req.body?.osInfo || "Windows").slice(0, 120);
  const groupName = String(req.body?.groupName || "ทั่วไป").slice(0, 80);
  const employeeName = String(req.body?.employeeName || "").slice(0, 100);
  const employeeCode = String(req.body?.employeeCode || "").slice(0, 60);
  const ipAddress =
    String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").replace(
      "::ffff:",
      ""
    );

  let device = getDeviceByHostname(hostname);
  if (!device) {
    device = createDevice({
      hostname,
      osInfo,
      ipAddress,
      groupName,
      employeeName,
      employeeCode,
    });
  } else {
    updateDeviceHeartbeat(device.id, ipAddress, osInfo);
    if (employeeName || employeeCode) {
      updateDeviceEmployee(device.id, employeeName, employeeCode, groupName);
    }
    device = getDeviceById(device.id)!;
  }

  device = ensureDeviceShortId(device);
  broadcastToAdmins({ type: "device_updated", device: enrichDevice(device) });
  res.json({
    deviceId: device.id,
    shortId: device.short_id,
    deviceToken: device.device_token,
  });
});

// Peer-to-peer Relay Connect using 9-digit External ID + Temp or Unattended Password
app.post("/api/peer/connect", (req, res) => {
  const targetId = String(req.body?.targetId || req.body?.shortId || "").replace(/\D/g, "");
  const password = String(req.body?.password || "").trim();
  if (!targetId) {
    res.status(400).json({ error: "กรุณากรอก ID 9 หลักของเครื่องปลายทาง" });
    return;
  }
  const device = getDeviceByShortId(targetId);
  if (!device) {
    res.status(404).json({ error: "ไม่พบ ID นี้ในระบบ" });
    return;
  }
  const conn = onlineAgents.get(device.id);
  if (!conn) {
    res.status(400).json({ error: "เครื่องปลายทางไม่ได้ออนไลน์อยู่" });
    return;
  }
  if (!conn.acceptConnections) {
    res.status(403).json({ error: "เครื่องปลายทางปิดรับการเชื่อมต่ออยู่" });
    return;
  }
  const matchesTemp =
    conn.tempPassword !== "" &&
    password.toUpperCase() === conn.tempPassword.toUpperCase();
  const matchesUnattended =
    conn.unattendedEnabled &&
    conn.unattendedPassword !== "" &&
    password === conn.unattendedPassword;
  if (!matchesTemp && !matchesUnattended) {
    res.status(401).json({ error: "รหัสผ่านไม่ถูกต้อง" });
    return;
  }

  const token = signPeerToken(device.id);
  res.json({
    ok: true,
    token,
    deviceId: device.id,
    shortId: device.short_id,
    name: device.name,
    displayCount: conn.displayCount,
  });
});

// Agent one-time enrollment (returns permanent deviceToken for unattended access)
app.post("/api/agent/enroll", (req, res) => {
  const enrollmentKey = String(req.body?.enrollmentKey || "").trim();
  const expectedKey = getSetting("enrollment_key") || "";
  if (!enrollmentKey || enrollmentKey !== expectedKey) {
    res.status(401).json({ error: "Invalid enrollment key" });
    return;
  }

  const hostname = String(req.body?.hostname || "Windows-PC").slice(0, 100);
  const osInfo = String(req.body?.osInfo || "Windows").slice(0, 120);
  const groupName = String(req.body?.groupName || "ทั่วไป").slice(0, 80);
  const ipAddress =
    String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").replace(
      "::ffff:",
      ""
    );

  const device = createDevice({ hostname, osInfo, ipAddress, groupName });
  broadcastToAdmins({ type: "device_updated", device: enrichDevice(device) });

  res.json({
    deviceId: device.id,
    deviceToken: device.device_token,
  });
});

app.get("/api/devices", requireAdminAuth, (_req, res) => {
  const devices = listDevices().map(enrichDevice);
  res.json({ devices });
});

app.patch("/api/devices/:id", requireAdminAuth, (req, res) => {
  const id = String(req.params.id);
  const existing = getDeviceById(id);
  if (!existing) {
    res.status(404).json({ error: "Device not found" });
    return;
  }

  let updated = updateDeviceMeta(id, req.body?.name, req.body?.groupName) || existing;

  if (typeof req.body?.allowClientPassword === "boolean") {
    const wantAllow = Boolean(req.body.allowClientPassword);
    // Once a client has set a personal password, no Admin can revoke it without knowing that password
    if (!wantAllow && existing.client_password_hash) {
      const provided = String(req.body?.clientPassword || "");
      if (!provided || !verifyPassword(provided, existing.client_password_hash)) {
        res.status(403).json({
          error: "เครื่องนี้ตั้งรหัสผ่านส่วนตัวไว้แล้ว ไม่สามารถปิดสิทธิ์ได้หากไม่รู้รหัสผ่านของเครื่องลูก",
        });
        return;
      }
      updateDeviceClientPasswordHash(id, "");
    }
    updated = updateDeviceAllowClientPassword(id, wantAllow) || updated;
    const conn = onlineAgents.get(id);
    if (conn) {
      sendJson(conn.ws, {
        type: "policy_update",
        allowClientPassword: Boolean(updated.allow_client_password),
        hasClientPassword: Boolean(updated.client_password_hash),
      });
    }
  }

  const enriched = enrichDevice(updated);
  broadcastToAdmins({ type: "device_updated", device: enriched });
  res.json({ device: enriched });
});

app.delete("/api/devices/:id", requireAdminAuth, (req, res) => {
  const id = String(req.params.id);
  const conn = onlineAgents.get(id);
  if (conn) {
    conn.ws.close(4002, "Device removed by admin");
    onlineAgents.delete(id);
  }
  const deleted = deleteDevice(id);
  if (!deleted) {
    res.status(404).json({ error: "Device not found" });
    return;
  }
  broadcastToAdmins({ type: "device_deleted", deviceId: id });
  res.json({ ok: true });
});

app.get("/api/devices/:id/chat", requireAdminAuth, (req, res) => {
  const id = String(req.params.id);
  const messages = getChatMessages(id, 100);
  res.json({ messages });
});

// --- File Upload, File Transfer & Bulk Software Deployment ---

const uploadsDir = path.resolve(process.cwd(), "data", "uploads");
fs.mkdirSync(uploadsDir, { recursive: true });

app.post(
  "/api/files/upload",
  requireAdminAuth,
  express.raw({ type: "application/octet-stream", limit: "500mb" }),
  (req, res) => {
    const rawName = String(req.headers["x-file-name"] || "file.bin");
    const originalName = path.basename(decodeURIComponent(rawName));
    const silentArgs = String(req.headers["x-silent-args"] || "").trim();
    const kind =
      String(req.headers["x-file-kind"] || "package") === "transfer"
        ? "transfer"
        : "package";

    const buf = req.body as Buffer;
    if (!Buffer.isBuffer(buf) || buf.length === 0) {
      res.status(400).json({ error: "ไฟล์ว่างเปล่า" });
      return;
    }

    const id = crypto.randomUUID();
    const safeName = `${id}-${originalName.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    const fullPath = path.join(uploadsDir, safeName);
    fs.writeFileSync(fullPath, buf);

    const pkg = createPackage({
      id,
      filename: safeName,
      originalName,
      size: buf.length,
      silentArgs,
      kind,
    });

    res.json({
      package: pkg,
      downloadUrl: `/api/files/${pkg.id}/download`,
    });
  }
);

app.get("/api/files/:id/download", (req, res) => {
  const deviceToken = String(req.query.token || "");
  const authHeader = req.headers.authorization || "";
  const adminToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";

  const ok =
    (deviceToken && Boolean(getDeviceByToken(deviceToken))) ||
    (adminToken && verifyAdminToken(adminToken));
  if (!ok) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const pkg = getPackageById(String(req.params.id));
  if (!pkg) {
    res.status(404).json({ error: "File not found" });
    return;
  }
  const fullPath = path.join(uploadsDir, pkg.filename);
  if (!fs.existsSync(fullPath)) {
    res.status(404).json({ error: "File missing on disk" });
    return;
  }
  res.download(fullPath, pkg.original_name);
});

app.get("/api/packages", requireAdminAuth, (_req, res) => {
  res.json({
    packages: listPackages(),
    deployments: listRecentDeployments(60),
  });
});

app.delete("/api/packages/:id", requireAdminAuth, (req, res) => {
  const pkg = getPackageById(String(req.params.id));
  if (pkg) {
    const fullPath = path.join(uploadsDir, pkg.filename);
    if (fs.existsSync(fullPath)) {
      try {
        fs.unlinkSync(fullPath);
      } catch {}
    }
    deletePackage(pkg.id);
  }
  res.json({ ok: true });
});

app.post("/api/devices/:id/send-file", requireAdminAuth, (req, res) => {
  const deviceId = String(req.params.id);
  const fileId = String(req.body?.fileId || "");
  const pkg = getPackageById(fileId);
  if (!pkg) {
    res.status(404).json({ error: "ไม่พบไฟล์ที่อัปโหลด" });
    return;
  }
  const agent = onlineAgents.get(deviceId);
  if (!agent) {
    res.status(400).json({ error: "เครื่องนี้ออฟไลน์อยู่" });
    return;
  }
  sendJson(agent.ws, {
    type: "receive_file",
    fileId: pkg.id,
    originalName: pkg.original_name,
    downloadUrl: `/api/files/${pkg.id}/download`,
  });
  res.json({ ok: true });
});

app.post("/api/deploy", requireAdminAuth, (req, res) => {
  const packageId = String(req.body?.packageId || "");
  const deviceIds = Array.isArray(req.body?.deviceIds)
    ? (req.body.deviceIds as string[])
    : [];
  const customArgs =
    typeof req.body?.silentArgs === "string" ? req.body.silentArgs.trim() : "";

  const pkg = getPackageById(packageId);
  if (!pkg) {
    res.status(404).json({ error: "ไม่พบแพ็กเกจโปรแกรม" });
    return;
  }
  if (deviceIds.length === 0) {
    res.status(400).json({ error: "กรุณาเลือกอย่างน้อย 1 เครื่อง" });
    return;
  }

  const silentArgs = customArgs || pkg.silent_args;
  const created = [];

  for (const deviceId of deviceIds) {
    const dep = createDeployment(pkg.id, deviceId);
    const agent = onlineAgents.get(deviceId);
    if (!agent) {
      const failed = updateDeploymentStatus(
        dep.id,
        "failed",
        "เครื่องออฟไลน์อยู่"
      );
      if (failed) {
        created.push(failed);
        broadcastToAdmins({ type: "deploy_status", deployment: failed });
      }
      continue;
    }

    created.push(dep);
    broadcastToAdmins({ type: "deploy_status", deployment: dep });
    sendJson(agent.ws, {
      type: "deploy_software",
      deploymentId: dep.id,
      packageId: pkg.id,
      originalName: pkg.original_name,
      downloadUrl: `/api/files/${pkg.id}/download`,
      silentArgs,
    });
  }

  res.json({ deployments: created });
});

// Serve built Admin Web App directly from server (single-process mode)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDistDir = path.resolve(__dirname, "../../web/dist");
if (fs.existsSync(webDistDir)) {
  app.use(express.static(webDistDir));
  app.get("/{*splat}", (req, res, next) => {
    if (req.path.startsWith("/api") || req.path.startsWith("/ws")) {
      next();
      return;
    }
    res.sendFile(path.join(webDistDir, "index.html"));
  });
}

// --- HTTP + WebSocket Server ---

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });

server.on("upgrade", (request, socket, head) => {
  if ("setNoDelay" in socket && typeof socket.setNoDelay === "function") {
    socket.setNoDelay(true);
  }
  const url = new URL(request.url || "/", `http://${request.headers.host}`);
  const pathname = url.pathname;
  const token = url.searchParams.get("token") || "";

  if (pathname === "/ws/agent") {
    const device = getDeviceByToken(token);
    if (!device) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      handleAgentConnection(ws, device.id, request.socket.remoteAddress || "");
    });
    return;
  }

  if (pathname === "/ws/admin") {
    const viewer = verifyViewerToken(token);
    if (!viewer) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      handleAdminConnection(
        ws,
        viewer.role === "peer" ? viewer.deviceId : null
      );
    });
    return;
  }

  socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
  socket.destroy();
});

function handleAgentConnection(ws: WebSocket, deviceId: string, remoteAddr: string) {
  const ip = remoteAddr.replace("::ffff:", "");
  const existing = onlineAgents.get(deviceId);
  if (existing) {
    existing.ws.close(4001, "Replaced by newer connection");
  }

  const savedDevice = getDeviceById(deviceId);
  const savedQuality: QualityMode =
    savedDevice?.quality === "high" || savedDevice?.quality === "low_bandwidth"
      ? savedDevice.quality
      : "balanced";

  const agentConn: AgentConnection = {
    deviceId,
    ws,
    quality: savedQuality,
    screenWidth: 0,
    screenHeight: 0,
    displayCount: 1,
    tempPassword: "",
    unattendedEnabled: false,
    unattendedPassword: "",
    acceptConnections: true,
    viewers: existing ? existing.viewers : new Set(),
  };

  onlineAgents.set(deviceId, agentConn);
  updateDeviceHeartbeat(deviceId, ip);

  const device = getDeviceById(deviceId);
  if (device) {
    const ensured = ensureDeviceShortId(device);
    broadcastToAdmins({ type: "device_updated", device: enrichDevice(ensured) });
    sendJson(ws, {
      type: "policy_update",
      shortId: ensured.short_id,
      allowClientPassword: Boolean(ensured.allow_client_password),
      hasClientPassword: Boolean(ensured.client_password_hash),
    });
  }

  // If admins were already subscribed to this device, resume streaming automatically
  if (agentConn.viewers.size > 0) {
    sendJson(ws, { type: "start_stream", quality: agentConn.quality });
  }

  ws.on("message", (data: RawData, isBinary: boolean) => {
    if (isBinary) {
      // Forward raw binary screen frame ([0x01][jpeg bytes]) directly to subscribed admins
      if (agentConn.viewers.size === 0) return;
      for (const viewer of agentConn.viewers) {
        if (
          viewer.ws.readyState === WebSocket.OPEN &&
          viewer.ws.bufferedAmount < 120 * 1024
        ) {
          viewer.ws.send(data, { binary: true, compress: false });
        }
      }
      return;
    }

    try {
      const msg = JSON.parse(data.toString());
      if (msg.type === "heartbeat") {
        if (typeof msg.screenWidth === "number") agentConn.screenWidth = msg.screenWidth;
        if (typeof msg.screenHeight === "number") agentConn.screenHeight = msg.screenHeight;
        if (typeof msg.displayCount === "number" && msg.displayCount >= 1) {
          agentConn.displayCount = msg.displayCount;
        }
        updateDeviceHeartbeat(deviceId, msg.ip || ip, msg.osInfo);
        const updated = getDeviceById(deviceId);
        if (updated) {
          broadcastToAdmins({ type: "device_updated", device: enrichDevice(updated) });
        }
      } else if (msg.type === "chat" && typeof msg.message === "string") {
        const text = msg.message.trim();
        if (!text) return;
        const saved = addChatMessage(deviceId, "client", text);
        broadcastToAdmins({ type: "chat", deviceId, message: saved });
      } else if (msg.type === "rtc_signal" && msg.signal) {
        broadcastToAdmins({ type: "rtc_signal", deviceId, signal: msg.signal });
      } else if (msg.type === "deploy_status" && typeof msg.deploymentId === "string") {
        const updated = updateDeploymentStatus(
          msg.deploymentId,
          String(msg.status || "failed"),
          String(msg.message || "")
        );
        if (updated) {
          broadcastToAdmins({ type: "deploy_status", deployment: updated });
        }
      } else if (msg.type === "auth_sync") {
        if (typeof msg.tempPassword === "string") {
          agentConn.tempPassword = msg.tempPassword;
        }
        if (typeof msg.unattendedEnabled === "boolean") {
          agentConn.unattendedEnabled = msg.unattendedEnabled;
        }
        if (typeof msg.unattendedPassword === "string") {
          agentConn.unattendedPassword = msg.unattendedPassword;
        }
        if (typeof msg.acceptConnections === "boolean") {
          agentConn.acceptConnections = msg.acceptConnections;
        }
      } else if (msg.type === "set_client_password") {
        const dev = getDeviceById(deviceId);
        if (!dev || !dev.allow_client_password) return;
        const newPwd = String(msg.password || "").trim();
        const nextHash = newPwd ? hashPassword(newPwd) : "";
        const updated = updateDeviceClientPasswordHash(deviceId, nextHash);
        if (updated) {
          sendJson(ws, {
            type: "policy_update",
            allowClientPassword: Boolean(updated.allow_client_password),
            hasClientPassword: Boolean(updated.client_password_hash),
          });
          broadcastToAdmins({
            type: "device_updated",
            device: enrichDevice(updated),
          });
          // If client just set a password, kick active viewers so they must enter the password
          if (nextHash && agentConn.viewers.size > 0) {
            for (const viewer of Array.from(agentConn.viewers)) {
              viewer.subscribedDeviceId = null;
              agentConn.viewers.delete(viewer);
              sendJson(viewer.ws, {
                type: "device_password_required",
                deviceId,
                error: "เครื่องลูกได้ตั้งรหัสผ่านป้องกันแล้ว กรุณากรอกรหัสผ่านของเครื่องลูก",
              });
            }
            sendJson(ws, { type: "stop_stream" });
          }
        }
      } else if (msg.type === "profile_update") {
        const updated = updateDeviceEmployee(
          deviceId,
          String(msg.employeeName || ""),
          String(msg.employeeCode || ""),
          typeof msg.groupName === "string" ? msg.groupName : undefined
        );
        if (updated) {
          broadcastToAdmins({ type: "device_updated", device: enrichDevice(updated) });
        }
      } else if (msg.type === "file_received" && typeof msg.originalName === "string") {
        const saved = addChatMessage(
          deviceId,
          "client",
          `📁 ได้รับไฟล์ "${msg.originalName}" บันทึกไว้ที่ ${msg.savedPath || "Desktop"} เรียบร้อยแล้ว`
        );
        broadcastToAdmins({ type: "chat", deviceId, message: saved });
      }
    } catch {
      // ignore malformed JSON
    }
  });

  ws.on("close", () => {
    if (onlineAgents.get(deviceId) === agentConn) {
      onlineAgents.delete(deviceId);
      const updated = getDeviceById(deviceId);
      if (updated) {
        broadcastToAdmins({ type: "device_updated", device: enrichDevice(updated) });
      }
    }
  });
}

function unsubscribeAdmin(admin: AdminConnection) {
  if (!admin.subscribedDeviceId) return;
  const agent = onlineAgents.get(admin.subscribedDeviceId);
  if (agent) {
    agent.viewers.delete(admin);
    if (agent.viewers.size === 0) {
      sendJson(agent.ws, { type: "stop_stream" });
    }
  }
  admin.subscribedDeviceId = null;
}

function handleAdminConnection(ws: WebSocket, scopedDeviceId: string | null = null) {
  const admin: AdminConnection = {
    ws,
    subscribedDeviceId: null,
    scopedDeviceId,
  };
  connectedAdmins.add(admin);

  ws.on("message", (data: RawData, isBinary: boolean) => {
    if (isBinary) return;
    try {
      const msg = JSON.parse(data.toString());

      if (msg.type === "subscribe" && typeof msg.deviceId === "string") {
        if (admin.scopedDeviceId && admin.scopedDeviceId !== msg.deviceId) {
          sendJson(ws, { type: "error", error: "Forbidden" });
          return;
        }
        unsubscribeAdmin(admin);
        const devRow = getDeviceById(msg.deviceId);
        // Peer viewers already authenticated via /api/peer/connect with target's temp/unattended password
        if (!admin.scopedDeviceId && devRow && devRow.allow_client_password && devRow.client_password_hash) {
          const provided = String(msg.devicePassword || "");
          if (!provided || !verifyPassword(provided, devRow.client_password_hash)) {
            sendJson(ws, {
              type: "device_password_required",
              deviceId: msg.deviceId,
              error: provided ? "รหัสผ่านเครื่องลูกไม่ถูกต้อง" : "",
            });
            return;
          }
        }
        admin.subscribedDeviceId = msg.deviceId;
        const agent = onlineAgents.get(msg.deviceId);
        if (agent) {
          const quality: QualityMode =
            msg.quality === "high" || msg.quality === "low_bandwidth"
              ? msg.quality
              : agent.quality || "balanced";
          agent.quality = quality;
          agent.viewers.add(admin);
          sendJson(agent.ws, { type: "start_stream", quality });
          sendJson(ws, {
            type: "session_ready",
            deviceId: msg.deviceId,
            quality,
            screenWidth: agent.screenWidth,
            screenHeight: agent.screenHeight,
          });
        } else {
          sendJson(ws, {
            type: "session_offline",
            deviceId: msg.deviceId,
          });
        }
      } else if (msg.type === "unsubscribe") {
        unsubscribeAdmin(admin);
      } else if (msg.type === "set_quality" && typeof msg.deviceId === "string") {
        const quality: QualityMode =
          msg.quality === "high" || msg.quality === "low_bandwidth"
            ? msg.quality
            : "balanced";
        const updated = updateDeviceQuality(msg.deviceId, quality);
        const agent = onlineAgents.get(msg.deviceId);
        if (agent) {
          agent.quality = quality;
          sendJson(agent.ws, { type: "set_quality", quality });
        }
        if (updated) {
          broadcastToAdmins({
            type: "device_updated",
            device: enrichDevice(updated),
          });
        }
        broadcastToAdmins({
          type: "quality_changed",
          deviceId: msg.deviceId,
          quality,
        });
      } else if (msg.type === "input" && typeof msg.deviceId === "string" && msg.event) {
        if (admin.subscribedDeviceId !== msg.deviceId) return;
        const agent = onlineAgents.get(msg.deviceId);
        if (agent) {
          sendJson(agent.ws, msg.event);
        }
      } else if (msg.type === "rtc_signal" && typeof msg.deviceId === "string" && msg.signal) {
        if (admin.subscribedDeviceId !== msg.deviceId) return;
        const agent = onlineAgents.get(msg.deviceId);
        if (agent) {
          sendJson(agent.ws, { type: "rtc_signal", signal: msg.signal });
        }
      } else if (
        msg.type === "chat" &&
        typeof msg.deviceId === "string" &&
        typeof msg.message === "string"
      ) {
        const text = msg.message.trim();
        if (!text) return;
        const saved = addChatMessage(msg.deviceId, "admin", text);
        const agent = onlineAgents.get(msg.deviceId);
        if (agent) {
          sendJson(agent.ws, {
            type: "chat",
            message: text,
            created_at: saved.created_at,
          });
        }
        broadcastToAdmins({
          type: "chat",
          deviceId: msg.deviceId,
          message: saved,
        });
      }
    } catch {
      // ignore malformed JSON
    }
  });

  ws.on("close", () => {
    unsubscribeAdmin(admin);
    connectedAdmins.delete(admin);
  });
}

function getLocalIPs(): string[] {
  const ips: string[] = [];
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const net of list) {
      if (net.family === "IPv4" && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

const DISCOVERY_PORT = 41234;

function startUdpDiscovery() {
  const udp = dgram.createSocket({ type: "udp4", reuseAddr: true });
  udp.on("error", (err) => {
    console.warn(`[Discovery] UDP warning: ${err.message}`);
  });
  udp.on("message", (msg, rinfo) => {
    if (msg.toString().trim() !== "REMOTE_DISCOVER_V1") return;
    const ips = getLocalIPs();
    const reply = JSON.stringify({
      type: "REMOTE_SERVER_HERE",
      port: PORT,
      urls: ips.map((ip) => `http://${ip}:${PORT}`),
    });
    udp.send(reply, rinfo.port, rinfo.address);
  });
  udp.bind(DISCOVERY_PORT, () => {
    console.log(`  Auto-Discovery  : UDP port ${DISCOVERY_PORT} (LAN active)`);
  });
}

server.listen(PORT, "0.0.0.0", () => {
  console.log("==================================================");
  console.log("  Remote Control & RMM Server is READY!");
  console.log("==================================================");
  console.log(`  Admin Dashboard : http://localhost:${PORT}`);
  const ips = getLocalIPs();
  if (ips.length > 0) {
    console.log(`  LAN / VPN IPs   : ${ips.map((ip) => `http://${ip}:${PORT}`).join(", ")}`);
  }
  console.log(`  Enrollment Key  : ${getSetting("enrollment_key")}`);
  if (isSetupRequired()) {
    console.log("  (First run: set your Admin Password in the browser)");
  }
  console.log("==================================================");
  startUdpDiscovery();
});

