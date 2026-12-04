import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  Wifi,
  MessageSquare,
  Send,
  Mic,
  MicOff,
  Video,
  VideoOff,
  FolderUp,
  Gauge,
  Monitor,
  Keyboard,
  Pencil,
  Type,
  Eraser,
  X,
} from "lucide-react";
import type { ChatMessage, Device, QualityMode } from "../types";
import { apiFetch, getStoredToken } from "../api";

interface RemoteSessionViewProps {
  device: Device;
  ws: WebSocket | null;
  chatMessages: ChatMessage[];
  onChatLoaded: (deviceId: string, messages: ChatMessage[]) => void;
  onBack: () => void;
  registerFrameHandler: (fn: ((buf: ArrayBuffer) => void) | null) => void;
  registerRTCHandler: (
    fn: ((deviceId: string, signal: Record<string, unknown>) => void) | null
  ) => void;
  registerPasswordRequiredHandler: (
    fn: ((deviceId: string, error: string) => void) | null
  ) => void;
}

const QUALITY_LABELS: Record<QualityMode, { label: string; desc: string }> = {
  high: { label: "สูง (HD)", desc: "คมชัด 15 FPS" },
  balanced: { label: "สมดุล", desc: "75% / 10 FPS" },
  low_bandwidth: { label: "ประหยัดเน็ต", desc: "ต่างจังหวัด 50% / 5 FPS" },
};

export function RemoteSessionView({
  device,
  ws,
  chatMessages,
  onChatLoaded,
  onBack,
  registerFrameHandler,
  registerRTCHandler,
  registerPasswordRequiredHandler,
}: RemoteSessionViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const lastMoveSentRef = useRef<number>(0);

  const [quality, setQuality] = useState<QualityMode>(
    device.quality || "balanced"
  );
  const [activeDisplay, setActiveDisplay] = useState(0);
  const [showChat, setShowChat] = useState(true);
  const [chatInput, setChatInput] = useState("");
  const [fps, setFps] = useState(0);
  const [kbps, setKbps] = useState(0);
  const [frameRes, setFrameRes] = useState({ w: 0, h: 0 });
  const [controlEnabled, setControlEnabled] = useState(true);
  const [micActive, setMicActive] = useState(false);
  const [camActive, setCamActive] = useState(false);
  const [hasRemoteVideo, setHasRemoteVideo] = useState(false);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteVideoStream, setRemoteVideoStream] =
    useState<MediaStream | null>(null);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [rightClickTouch, setRightClickTouch] = useState(false);
  const [drawMode, setDrawMode] = useState(false);
  const [penColor, setPenColor] = useState("#ef4444");
  const [penSize, setPenSize] = useState(8);
  const [showBannerModal, setShowBannerModal] = useState(false);
  const [bannerText, setBannerText] = useState("");
  const [bannerColor, setBannerColor] = useState("#facc15");
  const [bannerDuration, setBannerDuration] = useState(10);
  const [needsClientPassword, setNeedsClientPassword] = useState(
    Boolean(device.hasClientPassword)
  );
  const [clientPwdInput, setClientPwdInput] = useState("");
  const [clientPwdError, setClientPwdError] = useState("");
  const drawingStrokeRef = useRef<{ x: number; y: number }[] | null>(null);
  const [toast, setToast] = useState("");

  // Bind video streams reliably after <video> elements mount
  useEffect(() => {
    const el = localVideoRef.current;
    if (el) {
      el.srcObject = localStream;
      if (localStream) el.play().catch(() => { });
    }
  }, [localStream, camActive, hasRemoteVideo]);

  useEffect(() => {
    const el = remoteVideoRef.current;
    if (el) {
      el.srcObject = remoteVideoStream;
      if (remoteVideoStream) el.play().catch(() => { });
    }
  }, [remoteVideoStream, camActive, hasRemoteVideo]);

  const statsRef = useRef({ frames: 0, bytes: 0 });

  // Load chat history on open
  useEffect(() => {
    apiFetch<{ messages: ChatMessage[] }>(`/api/devices/${device.id}/chat`)
      .then((res) => onChatLoaded(device.id, res.messages))
      .catch(() => { });
  }, [device.id, onChatLoaded]);

  // Auto-scroll chat
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatMessages, showChat]);

  // Listen for server device_password_required rejections
  useEffect(() => {
    registerPasswordRequiredHandler((devId, err) => {
      if (devId !== device.id) return;
      setNeedsClientPassword(true);
      setClientPwdError(err);
    });
    return () => registerPasswordRequiredHandler(null);
  }, [device.id, registerPasswordRequiredHandler]);

  function submitClientPassword(e: FormEvent) {
    e.preventDefault();
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    setClientPwdError("");
    setNeedsClientPassword(false);
    ws.send(
      JSON.stringify({
        type: "subscribe",
        deviceId: device.id,
        quality,
        devicePassword: clientPwdInput,
      })
    );
  }

  // Subscribe to device stream
  useEffect(() => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (device.hasClientPassword) {
      setNeedsClientPassword(true);
    } else {
      ws.send(
        JSON.stringify({
          type: "subscribe",
          deviceId: device.id,
          quality,
        })
      );
    }

    return () => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "unsubscribe", deviceId: device.id }));
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws, device.id]);

  // FPS & Bandwidth meter every 1s
  useEffect(() => {
    const timer = window.setInterval(() => {
      setFps(statsRef.current.frames);
      setKbps(Math.round(statsRef.current.bytes / 1024));
      statsRef.current = { frames: 0, bytes: 0 };
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Binary JPEG frame renderer (latest-frame-wins queue + rAF for silky smooth playback)
  useEffect(() => {
    let decoding = false;
    let pendingBuf: ArrayBuffer | null = null;
    let unmounted = false;

    function processNext() {
      if (unmounted || decoding || !pendingBuf) return;
      const buf = pendingBuf;
      pendingBuf = null;
      decoding = true;

      const blob = new Blob([buf.slice(1)], { type: "image/jpeg" });
      createImageBitmap(blob)
        .then((bitmap) => {
          if (unmounted) {
            bitmap.close();
            return;
          }
          requestAnimationFrame(() => {
            const canvas = canvasRef.current;
            if (canvas) {
              if (
                canvas.width !== bitmap.width ||
                canvas.height !== bitmap.height
              ) {
                canvas.width = bitmap.width;
                canvas.height = bitmap.height;
                setFrameRes({ w: bitmap.width, h: bitmap.height });
              }
              const ctx = canvas.getContext("2d");
              ctx?.drawImage(bitmap, 0, 0);
            }
            bitmap.close();
            decoding = false;
            if (pendingBuf) processNext();
          });
        })
        .catch(() => {
          decoding = false;
          if (pendingBuf) processNext();
        });
    }

    registerFrameHandler((buf: ArrayBuffer) => {
      statsRef.current.frames += 1;
      statsRef.current.bytes += buf.byteLength;
      pendingBuf = buf;
      processNext();
    });

    return () => {
      unmounted = true;
      pendingBuf = null;
      registerFrameHandler(null);
    };
  }, [registerFrameHandler]);

  function handleQualityChange(next: QualityMode) {
    setQuality(next);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: "set_quality",
          deviceId: device.id,
          quality: next,
        })
      );
    }
  }

  function sendInput(event: Record<string, unknown>) {
    if (!controlEnabled || !ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: "input", deviceId: device.id, event }));
  }

  function getNormalizedFromPoint(clientX: number, clientY: number) {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    return { x, y };
  }

  function getNormalizedCoords(e: React.MouseEvent<HTMLCanvasElement>) {
    return getNormalizedFromPoint(e.clientX, e.clientY);
  }

  function handleTouchStart(e: React.TouchEvent<HTMLCanvasElement>) {
    e.preventDefault();
    const t = e.touches[0];
    if (!t) return;
    const pt = getNormalizedFromPoint(t.clientX, t.clientY);
    if (drawMode) {
      drawingStrokeRef.current = [pt];
      return;
    }
    sendInput({
      type: "mouse_down",
      button: rightClickTouch ? "right" : "left",
      x: pt.x,
      y: pt.y,
    });
  }

  function handleTouchMove(e: React.TouchEvent<HTMLCanvasElement>) {
    e.preventDefault();
    const t = e.touches[0];
    if (!t) return;
    const pt = getNormalizedFromPoint(t.clientX, t.clientY);
    if (drawMode) {
      if (!drawingStrokeRef.current) return;
      const pts = drawingStrokeRef.current;
      const prev = pts[pts.length - 1];
      pts.push(pt);
      const canvas = canvasRef.current;
      if (canvas && prev) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.strokeStyle = penColor;
          ctx.lineWidth = Math.max(2, penSize * (canvas.width / 1920));
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(prev.x * canvas.width, prev.y * canvas.height);
          ctx.lineTo(pt.x * canvas.width, pt.y * canvas.height);
          ctx.stroke();
        }
      }
      if (pts.length >= 6) {
        sendInput({
          type: "overlay_stroke",
          points: pts.slice(),
          color: penColor,
          size: penSize,
        });
        drawingStrokeRef.current = [pt];
      }
      return;
    }
    const now = performance.now();
    if (now - lastMoveSentRef.current < 40) return;
    lastMoveSentRef.current = now;
    sendInput({ type: "mouse_move", x: pt.x, y: pt.y });
  }

  function handleTouchEnd(e: React.TouchEvent<HTMLCanvasElement>) {
    e.preventDefault();
    const t = e.changedTouches[0];
    if (!t) return;
    const pt = getNormalizedFromPoint(t.clientX, t.clientY);
    if (drawMode) {
      const pts = drawingStrokeRef.current;
      drawingStrokeRef.current = null;
      if (pts && pts.length >= 2) {
        sendInput({
          type: "overlay_stroke",
          points: pts,
          color: penColor,
          size: penSize,
        });
      }
      return;
    }
    sendInput({
      type: "mouse_up",
      button: rightClickTouch ? "right" : "left",
      x: pt.x,
      y: pt.y,
    });
  }

  function mapButton(btn: number): "left" | "middle" | "right" {
    if (btn === 2) return "right";
    if (btn === 1) return "middle";
    return "left";
  }

  function handleMouseMove(e: React.MouseEvent<HTMLCanvasElement>) {
    if (drawMode) {
      if (!drawingStrokeRef.current) return;
      const pt = getNormalizedCoords(e);
      const pts = drawingStrokeRef.current;
      const prev = pts[pts.length - 1];
      pts.push(pt);
      // Draw immediate local feedback on canvas
      const canvas = canvasRef.current;
      if (canvas && prev) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.strokeStyle = penColor;
          ctx.lineWidth = Math.max(2, penSize * (canvas.width / 1920));
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(prev.x * canvas.width, prev.y * canvas.height);
          ctx.lineTo(pt.x * canvas.width, pt.y * canvas.height);
          ctx.stroke();
        }
      }
      // Stream short stroke segments in real time to remote PC
      if (pts.length >= 6) {
        sendInput({
          type: "overlay_stroke",
          points: pts.slice(),
          color: penColor,
          size: penSize,
        });
        drawingStrokeRef.current = [pt];
      }
      return;
    }

    const now = performance.now();
    if (now - lastMoveSentRef.current < 20) return;
    lastMoveSentRef.current = now;
    const { x, y } = getNormalizedCoords(e);
    sendInput({ type: "mouse_move", x, y });
  }

  function handleMouseDown(e: React.MouseEvent<HTMLCanvasElement>) {
    e.preventDefault();
    canvasRef.current?.focus();
    if (drawMode) {
      if (e.button !== 0) return;
      drawingStrokeRef.current = [getNormalizedCoords(e)];
      return;
    }
    const { x, y } = getNormalizedCoords(e);
    sendInput({ type: "mouse_down", button: mapButton(e.button), x, y });
  }

  function handleMouseUp(e: React.MouseEvent<HTMLCanvasElement>) {
    e.preventDefault();
    if (drawMode) {
      const pts = drawingStrokeRef.current;
      drawingStrokeRef.current = null;
      if (pts && pts.length >= 2) {
        sendInput({
          type: "overlay_stroke",
          points: pts,
          color: penColor,
          size: penSize,
        });
      }
      return;
    }
    const { x, y } = getNormalizedCoords(e);
    sendInput({ type: "mouse_up", button: mapButton(e.button), x, y });
  }

  function handleWheel(e: React.WheelEvent<HTMLCanvasElement>) {
    sendInput({ type: "mouse_wheel", deltaY: Math.round(e.deltaY) });
  }

  function handleKey(type: "key_down" | "key_up", e: React.KeyboardEvent) {
    if (!controlEnabled) return;
    e.preventDefault();
    let vk = e.keyCode;
    // Ensure Grave Accent (~ / ตัวหนอน) always sends VK_OEM_3 (192) even when Thai IME reports 229
    if (e.code === "Backquote") {
      vk = 192;
    }
    sendInput({
      type,
      vk,
      code: e.code,
      key: e.key,
    });
  }

  function showToast(msg: string) {
    setToast(msg);
    window.setTimeout(() => setToast(""), 3500);
  }

  function sendRTCSignal(signal: Record<string, unknown>) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: "rtc_signal", deviceId: device.id, signal }));
  }

  function stopMediaCall(notifyRemote = true) {
    if (notifyRemote && (pcRef.current || micActive || camActive)) {
      sendRTCSignal({ kind: "hangup" });
    }
    if (pcRef.current) {
      try {
        pcRef.current.close();
      } catch { }
      pcRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    setLocalStream(null);
    setRemoteVideoStream(null);
    setMicActive(false);
    setCamActive(false);
    setHasRemoteVideo(false);
  }

  async function acquireLocalMedia(withCamera: boolean): Promise<MediaStream | null> {
    if (!navigator.mediaDevices?.getUserMedia) return null;
    const attempts: MediaStreamConstraints[] = withCamera
      ? [{ audio: true, video: true }, { video: true }, { audio: true }]
      : [{ audio: true }];
    for (const constraints of attempts) {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch {
        // try next fallback
      }
    }
    return null;
  }

  async function startMediaCall(withCamera: boolean) {
    stopMediaCall(false);
    try {
      const stream = await acquireLocalMedia(withCamera);
      localStreamRef.current = stream;
      if (stream && stream.getVideoTracks().length > 0) {
        setLocalStream(stream);
      }

      const pc = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      });
      pcRef.current = pc;

      if (stream) {
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      }

      // Always add recvonly transceivers if local tracks are missing so we can still receive remote camera/mic
      if (!stream || stream.getAudioTracks().length === 0) {
        pc.addTransceiver("audio", { direction: "recvonly" });
      }
      if (withCamera && (!stream || stream.getVideoTracks().length === 0)) {
        pc.addTransceiver("video", { direction: "recvonly" });
      }

      pc.onicecandidate = (e) => {
        if (e.candidate) {
          sendRTCSignal({ kind: "ice", candidate: e.candidate });
        }
      };

      pc.ontrack = (e) => {
        const remoteStream = e.streams[0] || new MediaStream([e.track]);
        if (e.track.kind === "video") {
          setHasRemoteVideo(true);
          setRemoteVideoStream(remoteStream);
        } else if (remoteAudioRef.current) {
          remoteAudioRef.current.srcObject = remoteStream;
          remoteAudioRef.current.play().catch(() => { });
        }
      };

      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: withCamera,
      });
      await pc.setLocalDescription(offer);

      sendRTCSignal({
        kind: "offer",
        sdp: pc.localDescription,
        wantCamera: withCamera,
        wantClientMic: true,
      });

      setMicActive(true);
      setCamActive(withCamera);
      showToast(
        withCamera
          ? "เปิดกล้องสื่อสารแล้ว (กำลังเชื่อมต่อภาพจากเครื่องลูก...)"
          : "เปิดไมค์สื่อสารสองทางแล้ว — พูดโต้ตอบได้ทั้งสองฝั่งแม้พับหน้าต่างลง"
      );
    } catch (err) {
      stopMediaCall(false);
      showToast(
        "ไม่สามารถเปิดไมค์/กล้องได้: " +
        (err instanceof Error ? err.message : "กรุณาอนุญาตสิทธิ์ในหน้าต่างโปรแกรม")
      );
    }
  }

  function handleToggleMic() {
    if (micActive && !camActive) {
      stopMediaCall(true);
    } else {
      startMediaCall(false);
    }
  }

  function handleToggleCam() {
    if (camActive) {
      stopMediaCall(true);
    } else {
      startMediaCall(true);
    }
  }

  // Handle incoming WebRTC Answer / ICE from Agent
  useEffect(() => {
    registerRTCHandler((devId, signal) => {
      if (devId !== device.id || !pcRef.current) return;
      if (signal.kind === "answer" && signal.sdp) {
        pcRef.current
          .setRemoteDescription(
            new RTCSessionDescription(signal.sdp as RTCSessionDescriptionInit)
          )
          .catch(() => { });
      } else if (signal.kind === "ice" && signal.candidate) {
        pcRef.current
          .addIceCandidate(
            new RTCIceCandidate(signal.candidate as RTCIceCandidateInit)
          )
          .catch(() => { });
      }
    });
    return () => {
      registerRTCHandler(null);
      stopMediaCall(true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device.id, registerRTCHandler]);

  async function handleSendFile(file: File) {
    setUploadingFile(true);
    showToast(`กำลังส่งไฟล์ "${file.name}" ไปที่เครื่องลูก...`);
    try {
      const uploadRes = await fetch("/api/files/upload", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${getStoredToken()}`,
          "Content-Type": "application/octet-stream",
          "X-File-Name": encodeURIComponent(file.name),
          "X-File-Kind": "transfer",
        },
        body: file,
      });
      const uploadData = await uploadRes.json();
      if (!uploadRes.ok) throw new Error(uploadData.error || "อัปโหลดไม่สำเร็จ");

      await apiFetch(`/api/devices/${device.id}/send-file`, {
        method: "POST",
        body: JSON.stringify({ fileId: uploadData.package.id }),
      });
      showToast(`ส่งไฟล์ "${file.name}" แล้ว (บันทึกไว้ที่ Desktop เครื่องลูก)`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "ส่งไฟล์ไม่สำเร็จ");
    } finally {
      setUploadingFile(false);
    }
  }

  function handleSendChat(e: FormEvent) {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text || !ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: "chat", deviceId: device.id, message: text }));
    setChatInput("");
  }

  return (
    <div className="h-screen flex flex-col bg-slate-950 text-slate-100 overflow-hidden">
      {/* Top Toolbar */}
      <header className="h-14 shrink-0 border-b border-slate-800 bg-slate-900/95 px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={onBack}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-sm font-medium transition cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            กลับ
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${device.online ? "bg-emerald-400" : "bg-slate-500"
                  }`}
              />
              <h2 className="font-semibold text-sm truncate">{device.name}</h2>
              <span className="text-xs px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 hidden sm:inline">
                {device.groupName}
              </span>
            </div>
            <div className="text-xs text-slate-400 flex items-center gap-3">
              <span>{device.ipAddress || "-"}</span>
              {frameRes.w > 0 && (
                <span>
                  {frameRes.w}×{frameRes.h}
                </span>
              )}
              <span className="text-emerald-400">{fps} FPS</span>
              <span className="text-sky-400">{kbps} KB/s</span>
            </div>
          </div>
        </div>

        {/* Quality / Low-Bandwidth Selector + Multi-Monitor + Tools */}
        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-lg border border-slate-700 bg-slate-950 p-0.5">
            {Array.from({ length: Math.max(device.displayCount || 1, 3) }, (_, i) => (
              <button
                key={i}
                onClick={() => {
                  setActiveDisplay(i);
                  sendInput({ type: "set_display", display: i });
                  showToast(`สลับไปหน้าจอ ${i + 1}`);
                }}
                className={`px-2 py-1 rounded-md text-xs font-semibold transition cursor-pointer ${
                  activeDisplay === i
                    ? "bg-sky-600 text-white"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                จอ {i + 1}
              </button>
            ))}
          </div>

          <div className="flex items-center rounded-lg border border-slate-700 bg-slate-950 p-0.5">
            <Gauge className="w-4 h-4 text-slate-400 ml-2 mr-1 hidden md:block" />
            {(["high", "balanced", "low_bandwidth"] as QualityMode[]).map((m) => (
              <button
                key={m}
                onClick={() => handleQualityChange(m)}
                title={QUALITY_LABELS[m].desc}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer ${quality === m
                    ? m === "low_bandwidth"
                      ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                      : "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-white"
                  }`}
              >
                {QUALITY_LABELS[m].label}
              </button>
            ))}
          </div>

          <button
            onClick={() => setControlEnabled((v) => !v)}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer hidden lg:flex items-center gap-1.5 ${controlEnabled
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : "border-slate-700 bg-slate-800 text-slate-400"
              }`}
          >
            <Monitor className="w-3.5 h-3.5" />
            {controlEnabled ? "ควบคุม: เปิด" : "ดูอย่างเดียว"}
          </button>

          {/* Mic, Camera & File Transfer Controls */}
          <div className="flex items-center gap-1.5 border-l border-slate-800 pl-2">
            <button
              onClick={handleToggleMic}
              disabled={!device.online}
              title={
                micActive
                  ? "ปิดไมค์"
                  : "เปิดไมค์พูด (เสียงไปออกลำโพงเครื่องลูก)"
              }
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer disabled:opacity-40 ${micActive && !camActive
                  ? "border-red-500/60 bg-red-500/20 text-red-300 animate-pulse"
                  : "border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200"
                }`}
            >
              {micActive && !camActive ? (
                <>
                  <MicOff className="w-4 h-4" />
                  <span className="hidden md:inline">กำลังพูด...</span>
                </>
              ) : (
                <>
                  <Mic className="w-4 h-4" />
                  <span className="hidden md:inline">พูดไมค์</span>
                </>
              )}
            </button>

            <button
              onClick={handleToggleCam}
              disabled={!device.online}
              title={camActive ? "ปิดกล้อง" : "เปิดกล้องสื่อสาร"}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer disabled:opacity-40 ${camActive
                  ? "border-emerald-500/60 bg-emerald-500/20 text-emerald-300"
                  : "border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200"
                }`}
            >
              {camActive ? (
                <>
                  <VideoOff className="w-4 h-4" />
                  <span className="hidden md:inline">ปิดกล้อง</span>
                </>
              ) : (
                <>
                  <Video className="w-4 h-4" />
                  <span className="hidden md:inline">กล้อง</span>
                </>
              )}
            </button>

            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleSendFile(f);
                e.target.value = "";
              }}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={!device.online || uploadingFile}
              title="ส่งไฟล์ไปที่ Desktop เครื่องลูก"
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 transition cursor-pointer disabled:opacity-40"
            >
              <FolderUp className="w-4 h-4" />
              <span className="hidden md:inline">
                {uploadingFile ? "กำลังส่ง..." : "ส่งไฟล์"}
              </span>
            </button>

            <button
              onClick={() => setRightClickTouch((v) => !v)}
              title="สลับคลิกขวาสำหรับมือถือ"
              className={`md:hidden px-2 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer ${rightClickTouch
                  ? "border-indigo-500 bg-indigo-600 text-white"
                  : "border-slate-700 bg-slate-800 text-slate-300"
                }`}
            >
              {rightClickTouch ? "คลิกขวา" : "คลิกซ้าย"}
            </button>

            <button
              onClick={() => setDrawMode((v) => !v)}
              disabled={!device.online}
              title="วาดปากกาลงหน้าจอเครื่องลูก"
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer disabled:opacity-40 ${drawMode
                  ? "border-amber-500/70 bg-amber-500/20 text-amber-300"
                  : "border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200"
                }`}
            >
              <Pencil className="w-4 h-4" />
              <span className="hidden md:inline">วาดจอ</span>
            </button>

            <button
              onClick={() => setShowBannerModal(true)}
              disabled={!device.online}
              title="พิมพ์ข้อความใหญ่ๆ แสดงกลางจอเครื่องลูก"
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 transition cursor-pointer disabled:opacity-40"
            >
              <Type className="w-4 h-4" />
              <span className="hidden md:inline">ข้อความขึ้นจอ</span>
            </button>

            <div className="relative">
              <button
                onClick={() => setShowShortcuts((v) => !v)}
                disabled={!device.online}
                title="ส่งคีย์ลัดไปเครื่องลูก (Ctrl+Alt+Del, Win+R)"
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 transition cursor-pointer disabled:opacity-40"
              >
                <Keyboard className="w-4 h-4" />
                <span className="hidden md:inline">คีย์ลัด</span>
              </button>
              {showShortcuts && (
                <div className="absolute right-0 mt-1.5 w-48 rounded-xl border border-slate-700 bg-slate-900 shadow-2xl py-1.5 z-40">
                  {[
                    { id: "switch_lang", label: "🌐 เปลี่ยนภาษา (ตัวหนอน ~)" },
                    { id: "ctrl_alt_del", label: "Ctrl + Alt + Del" },
                    { id: "win_r", label: "Win + R (Run)" },
                    { id: "taskmgr", label: "Task Manager" },
                    { id: "alt_tab", label: "Alt + Tab (สลับจอ)" },
                    { id: "win_d", label: "Win + D (Desktop)" },
                  ].map((sc) => (
                    <button
                      key={sc.id}
                      onClick={() => {
                        sendInput({ type: "shortcut", shortcut: sc.id });
                        setShowShortcuts(false);
                        showToast(`ส่งคีย์ลัด ${sc.label} ไปที่เครื่องลูกแล้ว`);
                      }}
                      className="w-full text-left px-3.5 py-2 text-xs text-slate-200 hover:bg-indigo-600 hover:text-white transition cursor-pointer"
                    >
                      {sc.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <button
            onClick={() => setShowChat((v) => !v)}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition cursor-pointer ${showChat
                ? "border-indigo-500/50 bg-indigo-600/20 text-indigo-300"
                : "border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700"
              }`}
          >
            <MessageSquare className="w-4 h-4" />
            แชท
          </button>
        </div>
      </header>

      {/* Main Content */}
      <div className="flex-1 flex min-h-0 relative">
        <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

        {toast && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-30 rounded-xl border border-indigo-500/40 bg-slate-900/95 px-4 py-2 text-xs font-medium text-indigo-200 shadow-2xl">
            {toast}
          </div>
        )}

        {/* Pen Drawing Floating Toolbar */}
        {drawMode && (
          <div className="absolute top-3 left-4 z-30 flex items-center gap-2 rounded-2xl border border-amber-500/40 bg-slate-900/95 px-3.5 py-2 shadow-2xl">
            <span className="text-xs font-semibold text-amber-300 mr-1">
              โหมดวาดจอ:
            </span>
            {["#ef4444", "#facc15", "#22c55e", "#38bdf8", "#f97316", "#ffffff"].map(
              (c) => (
                <button
                  key={c}
                  onClick={() => setPenColor(c)}
                  style={{ backgroundColor: c }}
                  className={`w-5 h-5 rounded-full cursor-pointer transition ${penColor === c
                      ? "ring-2 ring-white scale-110"
                      : "opacity-75 hover:opacity-100"
                    }`}
                />
              )
            )}
            <div className="h-4 w-px bg-slate-700 mx-1" />
            {[
              { label: "S", size: 4 },
              { label: "M", size: 8 },
              { label: "L", size: 14 },
              { label: "XL", size: 22 },
            ].map((sz) => (
              <button
                key={sz.size}
                onClick={() => setPenSize(sz.size)}
                className={`px-2 py-0.5 rounded-md text-xs font-semibold cursor-pointer ${penSize === sz.size
                    ? "bg-amber-500 text-slate-950"
                    : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                  }`}
              >
                {sz.label}
              </button>
            ))}
            <div className="h-4 w-px bg-slate-700 mx-1" />
            <button
              onClick={() => {
                sendInput({ type: "overlay_clear" });
                showToast("ล้างเส้นวาดและข้อความบนจอเครื่องลูกแล้ว");
              }}
              className="flex items-center gap-1 rounded-lg bg-red-500/20 border border-red-500/40 hover:bg-red-500/30 px-2.5 py-1 text-xs font-medium text-red-200 cursor-pointer"
            >
              <Eraser className="w-3.5 h-3.5" />
              ล้างจอ
            </button>
            <button
              onClick={() => setDrawMode(false)}
              className="p-1 text-slate-400 hover:text-white cursor-pointer"
              title="กลับสู่โหมดควบคุมเมาส์"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Big Banner Text Modal */}
        {showBannerModal && (
          <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold flex items-center gap-2">
                  <Type className="w-5 h-5 text-amber-400" />
                  พิมพ์ข้อความใหญ่ขึ้นหน้าจอเครื่องลูก
                </h3>
                <button
                  onClick={() => setShowBannerModal(false)}
                  className="p-1 text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <textarea
                rows={3}
                value={bannerText}
                onChange={(e) => setBannerText(e.target.value)}
                placeholder="เช่น กรุณารอสักครู่ ฝ่าย IT กำลังตั้งค่าเครื่องให้ครับ..."
                className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs text-slate-400">สีข้อความ:</span>
                  {["#facc15", "#ef4444", "#34d399", "#38bdf8", "#ffffff"].map(
                    (c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setBannerColor(c)}
                        style={{ backgroundColor: c }}
                        className={`w-5 h-5 rounded-full cursor-pointer ${bannerColor === c ? "ring-2 ring-white scale-110" : ""
                          }`}
                      />
                    )
                  )}
                </div>
                <select
                  value={bannerDuration}
                  onChange={(e) => setBannerDuration(Number(e.target.value))}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200"
                >
                  <option value={5}>แสดง 5 วินาที</option>
                  <option value={10}>แสดง 10 วินาที</option>
                  <option value={30}>แสดง 30 วินาที</option>
                  <option value={0}>ค้างไว้จนกว่าจะกดล้าง</option>
                </select>
              </div>
              <div className="flex justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    sendInput({ type: "overlay_clear" });
                    setShowBannerModal(false);
                    showToast("ลบข้อความบนจอเครื่องลูกแล้ว");
                  }}
                  className="px-3.5 py-2 rounded-xl border border-red-500/40 bg-red-500/15 text-xs font-medium text-red-300 hover:bg-red-500/25 cursor-pointer"
                >
                  ล้างข้อความบนจอ
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowBannerModal(false)}
                    className="px-3.5 py-2 rounded-xl border border-slate-700 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
                  >
                    ยกเลิก
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!bannerText.trim()) return;
                      sendInput({
                        type: "overlay_banner",
                        message: bannerText.trim(),
                        color: bannerColor,
                        duration: bannerDuration,
                      });
                      setShowBannerModal(false);
                      showToast("ส่งข้อความใหญ่ขึ้นหน้าจอเครื่องลูกแล้ว");
                    }}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
                  >
                    แสดงขึ้นจอทันที
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Floating Video Call PiP */}
        {(camActive || hasRemoteVideo) && (
          <div className="absolute bottom-4 left-4 z-30 rounded-2xl border border-slate-700 bg-slate-900/95 p-2 shadow-2xl flex gap-2 items-end">
            <video
              ref={remoteVideoRef}
              autoPlay
              playsInline
              className="w-56 h-40 rounded-xl bg-black object-cover"
            />
            {camActive && (
              <video
                ref={localVideoRef}
                autoPlay
                muted
                playsInline
                className="w-28 h-20 rounded-lg bg-slate-950 object-cover border border-slate-700"
              />
            )}
          </div>
        )}

        {/* Remote Screen Area */}
        <div className="flex-1 bg-black flex items-center justify-center relative overflow-hidden p-2">
          {needsClientPassword && (
            <div className="absolute inset-0 z-40 bg-slate-950/95 backdrop-blur-md flex items-center justify-center p-4">
              <form
                onSubmit={submitClientPassword}
                className="w-full max-w-sm rounded-2xl border border-amber-500/40 bg-slate-900 p-6 shadow-2xl space-y-4 text-center"
              >
                <div className="text-3xl">🔒</div>
                <h3 className="text-base font-bold text-white">
                  เครื่องนี้ล็อกด้วยรหัสผ่านส่วนตัว
                </h3>
                <p className="text-xs text-slate-400">
                  กรุณากรอกรหัสผ่านที่เครื่องลูกตั้งไว้เพื่อเข้าควบคุมหน้าจอ
                </p>
                {clientPwdError && (
                  <div className="text-xs text-red-300 bg-red-500/15 border border-red-500/40 rounded-lg px-3 py-2">
                    {clientPwdError}
                  </div>
                )}
                <input
                  type="password"
                  autoFocus
                  required
                  value={clientPwdInput}
                  onChange={(e) => setClientPwdInput(e.target.value)}
                  placeholder="กรอกรหัสผ่านของเครื่องลูก"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-amber-500 focus:outline-none"
                />
                <button
                  type="submit"
                  className="w-full rounded-xl bg-amber-500 hover:bg-amber-400 py-2.5 text-sm font-bold text-slate-950 cursor-pointer"
                >
                  ปลดล็อกและเข้าควบคุม
                </button>
              </form>
            </div>
          )}
          {!device.online ? (
            <div className="text-center text-slate-400">
              <Wifi className="w-10 h-10 mx-auto mb-2 text-slate-600" />
              <p className="font-medium">เครื่องนี้ออฟไลน์อยู่</p>
              <p className="text-xs text-slate-500 mt-1">
                ระบบจะเชื่อมต่อภาพให้อัตโนมัติทันทีที่เครื่องกลับมาออนไลน์
              </p>
            </div>
          ) : (
            <canvas
              ref={canvasRef}
              tabIndex={0}
              onMouseMove={handleMouseMove}
              onMouseDown={handleMouseDown}
              onMouseUp={handleMouseUp}
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
              onWheel={handleWheel}
              onContextMenu={(e) => e.preventDefault()}
              onKeyDown={(e) => handleKey("key_down", e)}
              onKeyUp={(e) => handleKey("key_up", e)}
              className="max-w-full max-h-full object-contain outline-none cursor-crosshair shadow-2xl border border-slate-800 touch-none"
            />
          )}
        </div>

        {/* Chat Drawer */}
        {showChat && (
          <aside className="w-80 shrink-0 border-l border-slate-800 bg-slate-900 flex flex-col">
            <div className="h-11 px-3 border-b border-slate-800 flex items-center justify-between">
              <span className="text-sm font-semibold flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-indigo-400" />
                แชทกับเครื่องลูก
              </span>
              <button
                onClick={() => setShowChat(false)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
              {chatMessages.length === 0 && (
                <p className="text-xs text-slate-500 text-center mt-6">
                  ยังไม่มีข้อความแชท — พิมพ์ข้อความด้านล่างเพื่อส่งไปที่เครื่องลูก
                </p>
              )}
              {chatMessages.map((m) => (
                <div
                  key={m.id}
                  className={`flex flex-col ${m.sender === "admin" ? "items-end" : "items-start"
                    }`}
                >
                  <div
                    className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm break-words ${m.sender === "admin"
                        ? "bg-indigo-600 text-white rounded-br-sm"
                        : "bg-slate-800 text-slate-100 rounded-bl-sm"
                      }`}
                  >
                    {m.message}
                  </div>
                  <span className="text-[10px] text-slate-500 mt-0.5 px-1">
                    {m.sender === "admin" ? "แอดมิน" : device.name} •{" "}
                    {new Date(m.created_at).toLocaleTimeString("th-TH", {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </div>
              ))}
              <div ref={chatEndRef} />
            </div>

            <form
              onSubmit={handleSendChat}
              className="p-3 border-t border-slate-800 flex gap-2"
            >
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="พิมพ์ข้อความ..."
                className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-xl bg-indigo-600 hover:bg-indigo-500 px-3 py-2 text-white transition cursor-pointer"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          </aside>
        )}
      </div>
    </div>
  );
}

