/**
 * Contrato de respuesta de GET /api/admin/dashboard.
 * DEBE coincidir con `features/admin-dashboard/types/admin-dashboard.ts` del frontend
 * (copia intencional: el servidor no importa código del frontend).
 */
import type { UserRole, UserStatus } from "../../generated/prisma/enums.js";

export type DashboardScope = "global" | "own-groups";
export type DateRange = { from: string; to: string };
export type ComparableValue = { value: number; previousValue: number };

export type KpiKey = "registeredUsers" | "enrolledStudents" | "activeClasses" | "groups" | "liveSessions";
export type EngagementKey = "occupancy" | "avgDuration" | "pencilTurns" | "classCompletion";
export type ToolKey = "whiteboard" | "screenShare" | "pencilToStudents" | "cameras";
export type ServiceState = "operational" | "degraded" | "down";

export type AdminDashboardData = {
  scope: DashboardScope;
  range: DateRange;
  generatedAt: string;
  kpis: (ComparableValue & { key: KpiKey })[];
  engagement: (ComparableValue & { key: EngagementKey })[];
  dailyClasses: { date: string; count: number }[];
  groupDistribution: { category: string; groups: number }[];
  liveSessions: {
    activeCount: number;
    items: { id: string; subject: string; group: string; participants: number; capacity: number; startedAt: string }[];
  };
  toolUsage: { totalSessions: number; items: { tool: ToolKey; sessions: number }[] };
  peakHours: { weekday: number; hour: number; sessions: number }[];
  upcomingClasses: {
    id: string;
    subject: string;
    group: string;
    teacherName: string;
    startsAt: string;
    enrolledStudents: number;
  }[];
  groupActivity: {
    id: string;
    name: string;
    category: string;
    enrolledStudents: number;
    sessions: number;
    avgParticipants: number;
  }[];
  inactiveGroups: { id: string; name: string; daysWithoutClass: number }[];
  summary: { totalClasses: number; totalGroups: number; savedBoards: number; classrooms: number };
  usersByRole: { role: UserRole; count: number }[] | null;
  recentUsers:
    | { id: string; name: string; email: string; role: UserRole; registeredAt: string; status: UserStatus }[]
    | null;
  systemStatus: {
    state: ServiceState;
    availabilityPct: number;
    latencyMs: number;
    reconnectionRatePct: number;
  } | null;
};
