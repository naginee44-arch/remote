export type QualityMode = "high" | "balanced" | "low_bandwidth";

export interface Device {
  id: string;
  name: string;
  hostname: string;
  employeeName?: string;
  employeeCode?: string;
  groupName: string;
  osInfo: string;
  ipAddress: string;
  createdAt: string;
  lastSeen: string;
  online: boolean;
  quality: QualityMode;
  allowClientPassword?: boolean;
  hasClientPassword?: boolean;
  screenWidth: number;
  screenHeight: number;
  displayCount?: number;
  activeViewers: number;
}

export interface ChatMessage {
  id: number;
  device_id: string;
  sender: "admin" | "client";
  message: string;
  created_at: string;
}

export interface SoftwarePackage {
  id: string;
  filename: string;
  original_name: string;
  size: number;
  silent_args: string;
  created_at: string;
}

export interface Deployment {
  id: string;
  package_id: string;
  device_id: string;
  status: "pending" | "downloading" | "installing" | "success" | "failed";
  message: string;
  updated_at: string;
}

