import { useState, type FormEvent } from "react";
import { ShieldCheck, Lock, AlertCircle } from "lucide-react";
import { apiFetch, setStoredToken } from "../api";

interface LoginViewProps {
  setupRequired: boolean;
  onAuthenticated: (token: string) => void;
}

export function LoginView({ setupRequired, onAuthenticated }: LoginViewProps) {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");

    if (setupRequired) {
      if (password.length < 6) {
        setError("รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร");
        return;
      }
      if (password !== confirmPassword) {
        setError("รหัสผ่านทั้งสองช่องไม่ตรงกัน");
        return;
      }
    }

    setLoading(true);
    try {
      const endpoint = setupRequired ? "/api/auth/setup" : "/api/auth/login";
      const res = await apiFetch<{ token: string }>(endpoint, {
        method: "POST",
        body: JSON.stringify({ password }),
      });
      setStoredToken(res.token);
      onAuthenticated(res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "เกิดข้อผิดพลาด");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-950 p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-8 shadow-2xl">
        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-14 h-14 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center mb-4">
            <ShieldCheck className="w-8 h-8 text-indigo-400" />
          </div>
          <h1 className="text-2xl font-bold text-white">
            Remote Control & RMM
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            {setupRequired
              ? "ตั้งรหัสผ่าน Admin กลางสำหรับเข้าควบคุมทุกเครื่อง"
              : "เข้าสู่ระบบด้วยรหัสผ่าน Admin กลาง"}
          </p>
        </div>

        {error && (
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-300 mb-1.5">
              {setupRequired ? "รหัสผ่าน Admin ใหม่" : "รหัสผ่าน Admin"}
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                required
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="อย่างน้อย 6 ตัวอักษร"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 pl-10 pr-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </div>
          </div>

          {setupRequired && (
            <div>
              <label className="block text-sm font-medium text-slate-300 mb-1.5">
                ยืนยันรหัสผ่าน Admin
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="กรอกรหัสผ่านอีกครั้ง"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 pl-10 pr-4 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 py-2.5 text-sm font-semibold text-white transition cursor-pointer"
          >
            {loading
              ? "กำลังดำเนินการ..."
              : setupRequired
                ? "บันทึกรหัสผ่านและเข้าใช้งาน"
                : "เข้าสู่ระบบ"}
          </button>
        </form>
      </div>
    </div>
  );
}

