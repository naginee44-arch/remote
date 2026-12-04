import { useEffect, useRef, useState } from "react";
import {
  Package,
  Upload,
  Play,
  Trash2,
  X,
  CheckCircle2,
  XCircle,
  Loader2,
  CheckSquare,
} from "lucide-react";
import { apiFetch, getStoredToken } from "../api";
import type { Deployment, Device, SoftwarePackage } from "../types";

interface BulkDeployModalProps {
  devices: Device[];
  deployments: Deployment[];
  onDeploymentsLoaded: (list: Deployment[]) => void;
  onClose: () => void;
}

export function BulkDeployModal({
  devices,
  deployments,
  onDeploymentsLoaded,
  onClose,
}: BulkDeployModalProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [packages, setPackages] = useState<SoftwarePackage[]>([]);
  const [selectedPkgId, setSelectedPkgId] = useState<string>("");
  const [selectedDevices, setSelectedDevices] = useState<Set<string>>(
    () => new Set(devices.filter((d) => d.online).map((d) => d.id))
  );
  const [silentArgs, setSilentArgs] = useState("/S");
  const [uploading, setUploading] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [error, setError] = useState("");

  async function loadPackages() {
    try {
      const res = await apiFetch<{
        packages: SoftwarePackage[];
        deployments: Deployment[];
      }>("/api/packages");
      setPackages(res.packages);
      onDeploymentsLoaded(res.deployments);
      if (res.packages.length > 0 && !selectedPkgId) {
        setSelectedPkgId(res.packages[0].id);
        setSilentArgs(res.packages[0].silent_args || "/S");
      }
    } catch {}
  }

  useEffect(() => {
    loadPackages();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleFileUpload(file: File) {
    setError("");
    setUploading(true);
    try {
      const defaultArgs = file.name.toLowerCase().endsWith(".msi")
        ? "/qn /norestart"
        : silentArgs || "/S";
      const res = await fetch("/api/files/upload", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${getStoredToken()}`,
          "Content-Type": "application/octet-stream",
          "X-File-Name": encodeURIComponent(file.name),
          "X-Silent-Args": defaultArgs,
          "X-File-Kind": "package",
        },
        body: file,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "อัปโหลดไม่สำเร็จ");
      setSelectedPkgId(data.package.id);
      setSilentArgs(defaultArgs);
      await loadPackages();
    } catch (err) {
      setError(err instanceof Error ? err.message : "อัปโหลดไม่สำเร็จ");
    } finally {
      setUploading(false);
    }
  }

  async function handleDeletePkg(id: string) {
    await apiFetch(`/api/packages/${id}`, { method: "DELETE" });
    if (selectedPkgId === id) setSelectedPkgId("");
    await loadPackages();
  }

  function toggleDevice(id: string) {
    setSelectedDevices((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectAllOnline() {
    setSelectedDevices(new Set(devices.filter((d) => d.online).map((d) => d.id)));
  }

  async function handleDeploy() {
    if (!selectedPkgId || selectedDevices.size === 0) return;
    setError("");
    setDeploying(true);
    try {
      await apiFetch("/api/deploy", {
        method: "POST",
        body: JSON.stringify({
          packageId: selectedPkgId,
          deviceIds: Array.from(selectedDevices),
          silentArgs,
        }),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "สั่งติดตั้งไม่สำเร็จ");
    } finally {
      setDeploying(false);
    }
  }

  const deviceMap = new Map(devices.map((d) => [d.id, d]));
  const pkgMap = new Map(packages.map((p) => [p.id, p]));

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-4xl max-h-[90vh] rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Package className="w-5 h-5 text-indigo-400" />
            <h2 className="text-lg font-bold">
              ลงโปรแกรมตัวเดียวพร้อมกันหลายเครื่อง (Bulk Deploy)
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {error && (
            <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-sm text-red-300">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Left: Upload & Choose Package */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-200">
                  1. เลือกหรืออัปโหลดไฟล์ติดตั้ง (.exe / .msi)
                </h3>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".exe,.msi"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleFileUpload(f);
                    e.target.value = "";
                  }}
                />
                <button
                  onClick={() => fileRef.current?.click()}
                  disabled={uploading}
                  className="flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {uploading ? "กำลังอัปโหลด..." : "อัปโหลดโปรแกรม"}
                </button>
              </div>

              <div className="space-y-2 max-h-44 overflow-y-auto pr-1">
                {packages.length === 0 && (
                  <div className="rounded-xl border border-dashed border-slate-700 p-6 text-center text-xs text-slate-500">
                    ยังไม่มีไฟล์ติดตั้ง กดปุ่ม &quot;อัปโหลดโปรแกรม&quot; ด้านบน
                  </div>
                )}
                {packages.map((p) => (
                  <div
                    key={p.id}
                    onClick={() => {
                      setSelectedPkgId(p.id);
                      if (p.silent_args) setSilentArgs(p.silent_args);
                    }}
                    className={`rounded-xl border p-3 flex items-center justify-between gap-2 cursor-pointer transition ${
                      selectedPkgId === p.id
                        ? "border-indigo-500 bg-indigo-500/10"
                        : "border-slate-800 bg-slate-950/70 hover:border-slate-700"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium truncate">
                        {p.original_name}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {(p.size / 1024 / 1024).toFixed(2)} MB
                      </div>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeletePkg(p.id);
                      }}
                      className="p-1.5 text-slate-500 hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Silent Install Flags (ตัวเลือกติดตั้งอัตโนมัติไม่ขึ้นหน้าต่างถาม)
                </label>
                <input
                  type="text"
                  value={silentArgs}
                  onChange={(e) => setSilentArgs(e.target.value)}
                  placeholder="เช่น /S หรือ /VERYSILENT หรือ /qn /norestart"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
                />
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {[
                    { label: "NSIS (/S)", val: "/S" },
                    { label: "Inno (/VERYSILENT)", val: "/VERYSILENT /NORESTART" },
                    { label: "MSI (/qn)", val: "/qn /norestart" },
                  ].map((preset) => (
                    <button
                      key={preset.val}
                      type="button"
                      onClick={() => setSilentArgs(preset.val)}
                      className="text-[11px] px-2 py-0.5 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Right: Select Target Machines */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-200">
                  2. เลือกเครื่องลูก ({selectedDevices.size} เครื่อง)
                </h3>
                <button
                  onClick={selectAllOnline}
                  className="flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300 cursor-pointer"
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  เลือกทั้งหมดที่ออนไลน์
                </button>
              </div>

              <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                {devices.map((d) => (
                  <label
                    key={d.id}
                    className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2.5 cursor-pointer hover:border-slate-700"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={selectedDevices.has(d.id)}
                        onChange={() => toggleDevice(d.id)}
                        className="accent-indigo-500 w-4 h-4"
                      />
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          d.online ? "bg-emerald-400" : "bg-slate-600"
                        }`}
                      />
                      <span className="text-sm truncate">{d.name}</span>
                    </div>
                    <span className="text-[11px] text-slate-500 shrink-0">
                      {d.groupName}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              onClick={handleDeploy}
              disabled={!selectedPkgId || selectedDevices.size === 0 || deploying}
              className="flex items-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 px-5 py-2.5 text-sm font-semibold text-white transition cursor-pointer"
            >
              <Play className="w-4 h-4" />
              {deploying
                ? "กำลังส่งคำสั่ง..."
                : `สั่งติดตั้งพร้อมกัน (${selectedDevices.size} เครื่อง)`}
            </button>
          </div>

          {/* Live Deployment Status */}
          {deployments.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-slate-800">
              <h3 className="text-sm font-semibold text-slate-300">
                สถานะการติดตั้งล่าสุด (Real-time)
              </h3>
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {deployments.slice(0, 20).map((dep) => {
                  const dev = deviceMap.get(dep.device_id);
                  const pkg = pkgMap.get(dep.package_id);
                  return (
                    <div
                      key={dep.id}
                      className="rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-200">
                          {dev?.name || dep.device_id.slice(0, 8)}
                        </span>
                        <span className="text-slate-500 mx-2">•</span>
                        <span className="text-slate-400">
                          {pkg?.original_name || "โปรแกรม"}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-slate-400">{dep.message}</span>
                        {dep.status === "success" && (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                        )}
                        {dep.status === "failed" && (
                          <XCircle className="w-4 h-4 text-red-400" />
                        )}
                        {(dep.status === "pending" ||
                          dep.status === "downloading" ||
                          dep.status === "installing") && (
                          <Loader2 className="w-4 h-4 text-sky-400 animate-spin" />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

