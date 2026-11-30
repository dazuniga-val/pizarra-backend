/**
 * Contrato de `GET /api/student/dashboard`.
 * Debe coincidir con `features/student-dashboard/types/student-dashboard.ts` del frontend.
 * Fechas en ISO 8601 UTC.
 */

export type StudentClassStatus = "live" | "scheduled" | "finished" | "cancelled";

export type StudentClass = {
  id: string;
  title: string;
  groupId: string;
  groupName: string;
  teacherName: string;
  classroomId: string | null;
  startsAt: string;
  endsAt: string | null;
  status: StudentClassStatus;
};

export type StudentGroup = {
  id: string;
  name: string;
  code: string;
  category: string | null;
  teacherName: string;
  memberCount: number;
  nextClassAt: string | null;
};

export type StudentDashboardData = {
  student: { name: string };
  generatedAt: string;
  todayClasses: StudentClass[];
  upcomingClasses: StudentClass[];
  groups: StudentGroup[];
};
