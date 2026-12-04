import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Monitor,
  MonitorCheck,
  MonitorOff,
  Search,
  Settings,
  LogOut,
  KeyRound,
  Copy,
  Check,
  RefreshCw,
  Trash2,
  Pencil,
  X,
  Plus,
  Package,
} from "lucide-react";
import {
  apiFetch,
  clearStoredToken,
  getAdminWsUrl,
  getStoredToken,
} from "./api";
import type { ChatMessage, Deployment, Device } from "./types";
import { LoginView } from "./components/LoginView";
import { RemoteSessionView } from "./components/RemoteSessionView";
import { BulkDeployModal } from "./components/BulkDeployModal";
import departments from "./departments.json";

export default function App() {
  const [booting, setBooting] = useState(true);
  const [setupRequired, setSetupRequired] = useState(false);
  const [token, setToken] = useState<string>(() => getStoredToken());

  const [devices, setDevices] = useState<Device[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);
  const [chatsByDevice, setChatsByDevice] = useState<
    Record<string, ChatMessage[]>
  >({});

  const [search, setSearch] = useState("");
  const [onlyOnline, setOnlyOnline] = useState(false);
  const [selectedGroup, setSelectedGroup] = useState("ALL");

  const [showSettings, setShowSettings] = useState(false);
  const [showBulkDeploy, setShowBulkDeploy] = useState(false);
  const [deployments, setDeployments] = useState<Deployment[]>([]);
  const [enrollmentKey, setEnrollmentKey] = useState("");
  const [serverUrls, setServerUrls] = useState<string[]>([]);
  const [copiedField, setCopiedField] = useState<string>("");
  const [editingDevice, setEditingDevice] = useState<Device | null>(null);
  const [editName, setEditName] = useState("");
  const [editGroup, setEditGroup] = useState("");
  const [editAllowClientPwd, setEditAllowClientPwd] = useState(false);
  const [editError, setEditError] = useState("");

  const [wsState, setWsState] = useState<"connecting" | "open" | "closed">(
    "closed"
  );
  const wsRef = useRef<WebSocket | null>(null);
  const frameHandlerRef = useRef<((buf: ArrayBuffer) => void) | null>(null);
  const rtcHandlerRef = useRef<
    ((deviceId: string, signal: Record<string, unknown>) => void) | null
  >(null);
  const pwdReqHandlerRef = useRef<
    ((deviceId: string, error: string) => void) | null
  >(null);

  const registerFrameHandler = useCallback(
    (fn: ((buf: ArrayBuffer) => void) | null) => {
      frameHandlerRef.current = fn;
    },
    []
  );

  const registerRTCHandler = useCallback(
    (
      fn: ((deviceId: string, signal: Record<string, unknown>) => void) | null
    ) => {
      rtcHandlerRef.current = fn;
    },
    []
  );

  const registerPasswordRequiredHandler = useCallback(
    (fn: ((deviceId: string, error: string) => void) | null) => {
      pwdReqHandlerRef.current = fn;
    },
    []
  );

  // Check server health & setup status
  useEffect(() => {
    apiFetch<{ ok: boolean; setupRequired: boolean }>("/api/health")
      .then((res) => {
        setSetupRequired(res.setupRequired);
        if (res.setupRequired) {
          clearStoredToken();
          setToken("");
        }
      })
      .catch(() => {})
      .finally(() => setBooting(false));
  }, []);

  // Load devices & settings when authenticated
  const loadDashboardData = useCallback(async () => {
    if (!token) return;
    try {
      const [devRes, setRes] = await Promise.all([
        apiFetch<{ devices: Device[] }>("/api/devices"),
        apiFetch<{ enrollmentKey: string; serverUrls?: string[] }>("/api/settings"),
      ]);
      setDevices(devRes.devices);
      setEnrollmentKey(setRes.enrollmentKey);
      setServerUrls(setRes.serverUrls || []);
    } catch {
      setToken("");
    }
  }, [token]);

  useEffect(() => {
    loadDashboardData();
  }, [loadDashboardData]);

  // Admin WebSocket with auto-reconnect
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    let reconnectTimer: number | undefined;

    function connect() {
      if (cancelled) return;
      setWsState("connecting");
      const ws = new WebSocket(getAdminWsUrl(token));
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;

      ws.onopen = () => {
        if (!cancelled) setWsState("open");
      };

      ws.onmessage = (evt) => {
        if (evt.data instanceof ArrayBuffer) {
          frameHandlerRef.current?.(evt.data);
          return;
        }
        try {
          const msg = JSON.parse(String(evt.data));
          if (msg.type === "device_updated" && msg.device) {
            setDevices((prev) => {
              const idx = prev.findIndex((d) => d.id === msg.device.id);
              if (idx === -1) return [msg.device, ...prev];
              const copy = [...prev];
              copy[idx] = msg.device;
              return copy;
            });
          } else if (msg.type === "device_deleted" && msg.deviceId) {
            setDevices((prev) => prev.filter((d) => d.id !== msg.deviceId));
            setActiveDeviceId((cur) => (cur === msg.deviceId ? null : cur));
          } else if (msg.type === "chat" && msg.deviceId && msg.message) {
            setChatsByDevice((prev) => {
              const list = prev[msg.deviceId] || [];
              if (list.some((m) => m.id === msg.message.id)) return prev;
              return { ...prev, [msg.deviceId]: [...list, msg.message] };
            });
          } else if (msg.type === "rtc_signal" && msg.deviceId && msg.signal) {
            rtcHandlerRef.current?.(msg.deviceId, msg.signal);
          } else if (msg.type === "device_password_required" && msg.deviceId) {
            pwdReqHandlerRef.current?.(msg.deviceId, String(msg.error || ""));
          } else if (msg.type === "deploy_status" && msg.deployment) {
            setDeployments((prev) => {
              const idx = prev.findIndex((d) => d.id === msg.deployment.id);
              if (idx === -1) return [msg.deployment, ...prev];
              const copy = [...prev];
              copy[idx] = msg.deployment;
              return copy;
            });
          }
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        if (cancelled) return;
        setWsState("closed");
        reconnectTimer = window.setTimeout(connect, 2000);
      };
    }

    connect();
    return () => {
      cancelled = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [token]);

  const handleChatLoaded = useCallback(
    (deviceId: string, messages: ChatMessage[]) => {
      setChatsByDevice((prev) => ({ ...prev, [deviceId]: messages }));
    },
    []
  );

  const groups = useMemo(() => {
    const set = new Set<string>();
    for (const d of devices) set.add(d.groupName || "ทั่วไป");
    return ["ALL", ...Array.from(set)];
  }, [devices]);

  const filteredDevices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return devices.filter((d) => {
      if (onlyOnline && !d.online) return false;
      if (selectedGroup !== "ALL" && d.groupName !== selectedGroup) return false;
      if (!q) return true;
      return (
        d.name.toLowerCase().includes(q) ||
        d.hostname.toLowerCase().includes(q) ||
        (d.employeeName || "").toLowerCase().includes(q) ||
        (d.employeeCode || "").toLowerCase().includes(q) ||
        d.ipAddress.toLowerCase().includes(q) ||
        d.groupName.toLowerCase().includes(q)
      );
    });
  }, [devices, search, onlyOnline, selectedGroup]);

  const onlineCount = useMemo(
    () => devices.filter((d) => d.online).length,
    [devices]
  );

  const activeDevice = useMemo(
    () => devices.find((d) => d.id === activeDeviceId) || null,
    [devices, activeDeviceId]
  );

  function handleLogout() {
    clearStoredToken();
    setToken("");
    setActiveDeviceId(null);
  }

  async function handleRotateKey() {
    const res = await apiFetch<{ enrollmentKey: string }>(
      "/api/settings/rotate-key",
      { method: "POST" }
    );
    setEnrollmentKey(res.enrollmentKey);
  }

  async function handleSaveEdit() {
    if (!editingDevice) return;
    setEditError("");
    try {
      await apiFetch(`/api/devices/${editingDevice.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: editName,
          groupName: editGroup,
          allowClientPassword: editAllowClientPwd,
        }),
      });
      setEditingDevice(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
    }
  }

  async function handleDeleteDevice(device: Device) {
    if (!window.confirm(`ต้องการลบเครื่อง "${device.name}" ออกจากระบบหรือไม่?`)) {
      return;
    }
    await apiFetch(`/api/devices/${device.id}`, { method: "DELETE" });
  }

  function copyText(text: string, field: string) {
    navigator.clipboard.writeText(text);
    setCopiedField(field);
    window.setTimeout(() => setCopiedField(""), 2000);
  }

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-400">
        กำลังเชื่อมต่อเซิร์ฟเวอร์...
      </div>
    );
  }

  if (!token) {
    return (
      <LoginView
        setupRequired={setupRequired}
        onAuthenticated={(newToken) => {
          setSetupRequired(false);
          setToken(newToken);
        }}
      />
    );
  }

  if (activeDevice) {
    return (
      <RemoteSessionView
        device={activeDevice}
        ws={wsRef.current}
        chatMessages={chatsByDevice[activeDevice.id] || []}
        onChatLoaded={handleChatLoaded}
        onBack={() => setActiveDeviceId(null)}
        registerFrameHandler={registerFrameHandler}
        registerRTCHandler={registerRTCHandler}
        registerPasswordRequiredHandler={registerPasswordRequiredHandler}
      />
    );
  }

  const serverUrlDisplay =
    serverUrls[0] ||
    `${window.location.protocol}//${window.location.hostname}:8080`;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Header */}
      <header className="border-b border-slate-800 bg-slate-900/80 backdrop-blur sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-indigo-600/20 border border-indigo-500/40 flex items-center justify-center">
              <Monitor className="w-5 h-5 text-indigo-400" />
            </div>
            <div>
              <h1 className="font-bold text-base leading-tight">
                Remote Control & RMM
              </h1>
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <span
                  className={`w-2 h-2 rounded-full ${
                    wsState === "open"
                      ? "bg-emerald-400"
                      : wsState === "connecting"
                        ? "bg-amber-400 animate-pulse"
                        : "bg-red-400"
                  }`}
                />
                <span>
                  {wsState === "open"
                    ? "เชื่อมต่อ Real-time แล้ว"
                    : "กำลังเชื่อมต่อเซิร์ฟเวอร์..."}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowBulkDeploy(true)}
              className="flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3.5 py-2 text-sm font-medium text-white transition cursor-pointer"
            >
              <Package className="w-4 h-4" />
              ลงโปรแกรมหลายเครื่อง
            </button>
            <button
              onClick={() => setShowSettings(true)}
              className="flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-3.5 py-2 text-sm font-medium text-white transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              เพิ่มเครื่องลูก
            </button>
            <button
              onClick={() => setShowSettings(true)}
              className="p-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-300 transition cursor-pointer"
              title="ตั้งค่าและคีย์ลงทะเบียน"
            >
              <Settings className="w-4 h-4" />
            </button>
            <button
              onClick={handleLogout}
              className="p-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-red-500/20 hover:border-red-500/40 hover:text-red-300 text-slate-300 transition cursor-pointer"
              title="ออกจากระบบ"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* Stats Row */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 flex items-center gap-4">
            <div className="w-11 h-11 rounded-xl bg-slate-800 flex items-center justify-center">
              <Monitor className="w-5 h-5 text-slate-300" />
            </div>
            <div>
              <p className="text-xs text-slate-400">เครื่องทั้งหมด</p>
              <p className="text-2xl font-bold">{devices.length}</p>
            </div>
          </div>

          <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/5 p-4 flex items-center gap-4">
            <div className="w-11 h-11 rounded-xl bg-emerald-500/15 flex items-center justify-center">
              <MonitorCheck className="w-5 h-5 text-emerald-400" />
            </div>
            <div>
              <p className="text-xs text-emerald-300/80">ออนไลน์อยู่</p>
              <p className="text-2xl font-bold text-emerald-400">
                {onlineCount}
              </p>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 flex items-center gap-4">
            <div className="w-11 h-11 rounded-xl bg-slate-800 flex items-center justify-center">
              <MonitorOff className="w-5 h-5 text-slate-500" />
            </div>
            <div>
              <p className="text-xs text-slate-400">ออฟไลน์</p>
              <p className="text-2xl font-bold text-slate-400">
                {devices.length - onlineCount}
              </p>
            </div>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ค้นหาชื่อเครื่อง, IP, สาขา..."
              className="w-full rounded-xl border border-slate-800 bg-slate-900 pl-10 pr-4 py-2 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <select
            value={selectedGroup}
            onChange={(e) => setSelectedGroup(e.target.value)}
            className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-sm text-slate-200 focus:border-indigo-500 focus:outline-none"
          >
            {groups.map((g) => (
              <option key={g} value={g}>
                {g === "ALL" ? "ทุกกลุ่ม / ทุกสาขา" : g}
              </option>
            ))}
          </select>

          <button
            onClick={() => setOnlyOnline((v) => !v)}
            className={`px-3.5 py-2 rounded-xl text-sm font-medium border transition cursor-pointer ${
              onlyOnline
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : "border-slate-800 bg-slate-900 text-slate-400 hover:text-white"
            }`}
          >
            เฉพาะเครื่องออนไลน์
          </button>
        </div>

        {/* Device Grid */}
        {filteredDevices.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-12 text-center">
            <Monitor className="w-12 h-12 text-slate-700 mx-auto mb-3" />
            <h3 className="text-base font-semibold text-slate-300">
              ยังไม่มีเครื่องลูกในระบบ
            </h3>
            <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
              กดปุ่ม &quot;เพิ่มเครื่องลูก&quot; ด้านบนเพื่อคัดลอกคำสั่งติดตั้ง Agent
              ลงทะเบียนครั้งเดียวแล้วจะเข้าควบคุมได้ตลอดโดยไม่ติดรหัส
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredDevices.map((d) => (
              <div
                key={d.id}
                className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 flex flex-col justify-between gap-4 hover:border-slate-700 transition"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`w-3 h-3 rounded-full shrink-0 ${
                          d.online
                            ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]"
                            : "bg-slate-600"
                        }`}
                      />
                      <h3 className="font-semibold text-base truncate">
                        {d.hasClientPassword ? "🔒 " : d.allowClientPassword ? "🔓 " : ""}
                        {d.name}
                      </h3>
                    </div>
                    <span className="text-xs px-2.5 py-0.5 rounded-full bg-slate-800 text-slate-300 shrink-0">
                      {d.groupName}
                    </span>
                  </div>

                  <div className="mt-3 space-y-1 text-xs text-slate-400">
                    {(d.employeeName || d.employeeCode) && (
                      <div className="text-indigo-300 font-medium">
                        พนักงาน: {d.employeeName || "-"} {d.employeeCode ? `(${d.employeeCode})` : ""}
                      </div>
                    )}
                    <div>Hostname: {d.hostname}</div>
                    <div>IP: {d.ipAddress || "-"}</div>
                    <div>OS: {d.osInfo}</div>
                    <div>
                      ออนไลน์ล่าสุด:{" "}
                      {new Date(d.lastSeen).toLocaleString("th-TH")}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-2 border-t border-slate-800/80">
                  <button
                    onClick={() => setActiveDeviceId(d.id)}
                    className={`flex-1 rounded-xl py-2 text-sm font-semibold transition cursor-pointer ${
                      d.online
                        ? "bg-indigo-600 hover:bg-indigo-500 text-white"
                        : "bg-slate-800 hover:bg-slate-700 text-slate-300"
                    }`}
                  >
                    {d.online ? "รีโมทเข้าเครื่อง" : "เปิดดู / แชท"}
                  </button>
                  <button
                    onClick={() => {
                      setEditingDevice(d);
                      setEditName(d.name);
                      setEditGroup(d.groupName);
                      setEditAllowClientPwd(Boolean(d.allowClientPassword));
                      setEditError("");
                    }}
                    className="p-2 rounded-xl border border-slate-800 bg-slate-950 hover:bg-slate-800 text-slate-400 hover:text-white transition cursor-pointer"
                    title="แก้ไขชื่อ/กลุ่ม"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => handleDeleteDevice(d)}
                    className="p-2 rounded-xl border border-slate-800 bg-slate-950 hover:bg-red-500/20 hover:border-red-500/40 text-slate-400 hover:text-red-300 transition cursor-pointer"
                    title="ลบเครื่อง"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>

      {/* Settings / Add Device Modal */}
      {showSettings && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold flex items-center gap-2">
                <KeyRound className="w-5 h-5 text-indigo-400" />
                เพิ่มเครื่องลูก (Unattended Access)
              </h2>
              <button
                onClick={() => setShowSettings(false)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-medium text-slate-400">
                1. ที่อยู่ Server URL (นำไปกรอกใน RemoteAgent.exe บนเครื่องลูก)
              </label>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-sky-400 font-mono truncate">
                  {serverUrlDisplay}
                </code>
                <button
                  onClick={() => copyText(serverUrlDisplay, "url")}
                  className="px-3 py-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedField === "url" ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-400" /> คัดลอกแล้ว
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" /> คัดลอก
                    </>
                  )}
                </button>
              </div>
              {serverUrls.length > 1 && (
                <div className="text-[11px] text-slate-500">
                  IP อื่นของเครื่องนี้: {serverUrls.slice(1).join(" , ")}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <label className="text-xs font-medium text-slate-400">
                2. Enrollment Key (ใช้กรอกครั้งแรกครั้งเดียว)
              </label>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-emerald-400 font-mono">
                  {enrollmentKey}
                </code>
                <button
                  onClick={() => copyText(enrollmentKey, "key")}
                  className="px-3 py-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedField === "key" ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-400" /> คัดลอกแล้ว
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" /> คัดลอก
                    </>
                  )}
                </button>
                <button
                  onClick={handleRotateKey}
                  className="p-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                  title="สุ่มคีย์ใหม่"
                >
                  <RefreshCw className="w-4 h-4" />
                </button>
              </div>
            </div>

            <p className="text-xs text-slate-400 leading-relaxed rounded-xl bg-slate-950/70 border border-slate-800 p-3">
              <strong className="text-slate-200">วิธีเชื่อมต่อเครื่องลูก:</strong>{" "}
              นำไฟล์ <code className="text-indigo-300">RemoteAgent.exe</code> ไปดับเบิลคลิกที่เครื่องลูก แล้ววาง{" "}
              <span className="text-sky-400">Server URL</span> กับ{" "}
              <span className="text-emerald-400">Enrollment Key</span> ด้านบน (กรอกแค่ครั้งแรกครั้งเดียว ครั้งต่อไปจะออนไลน์เองอัตโนมัติ)
            </p>
          </div>
        </div>
      )}

      {/* Bulk Software Deployment Modal */}
      {showBulkDeploy && (
        <BulkDeployModal
          devices={devices}
          deployments={deployments}
          onDeploymentsLoaded={setDeployments}
          onClose={() => setShowBulkDeploy(false)}
        />
      )}

      {/* Edit Device Modal */}
      {editingDevice && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">แก้ไขข้อมูลเครื่อง</h2>
              <button
                onClick={() => setEditingDevice(null)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  ชื่อเรียกเครื่อง
                </label>
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  แผนก / สาขา (พิมพ์ค้นหาหรือเลือกจากรายการ)
                </label>
                <input
                  type="text"
                  list="dept-options"
                  value={editGroup}
                  onChange={(e) => setEditGroup(e.target.value)}
                  placeholder="พิมพ์ค้นหาแผนก..."
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
                />
                <datalist id="dept-options">
                  {(departments as string[]).map((dept) => (
                    <option key={dept} value={dept} />
                  ))}
                </datalist>
              </div>
              <label className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editAllowClientPwd}
                  onChange={(e) => setEditAllowClientPwd(e.target.checked)}
                  className="mt-0.5 accent-amber-500 w-4 h-4"
                />
                <span className="text-xs text-slate-200 leading-relaxed">
                  <strong className="text-amber-300 block">
                    ปลดสิทธิ์ให้เครื่องลูกตั้งรหัสผ่านป้องกันเอง
                  </strong>
                  เมื่อเปิดแล้ว เครื่องลูกจะตั้งรหัสผ่านส่วนตัวได้ และแอดมินทุกคนจะเข้าไม่ได้หากไม่รู้รหัสนี้
                </span>
              </label>
              {editError && (
                <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
                  {editError}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setEditingDevice(null)}
                className="px-4 py-2 rounded-xl border border-slate-700 text-sm text-slate-300 hover:bg-slate-800 cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                onClick={handleSaveEdit}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-sm font-semibold text-white cursor-pointer"
              >
                บันทึก
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

