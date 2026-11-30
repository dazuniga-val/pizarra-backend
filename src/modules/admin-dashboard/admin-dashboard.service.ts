import { env } from "../../config/env.js";
import { getJson, setJson } from "../../lib/redis.js";
import { checkHealth, recordHealth } from "../health/health-check.js";
import { eachLocalDay, type ResolvedRange } from "./admin-dashboard.range.js";
import * as q from "./admin-dashboard.queries.js";
import type { AdminDashboardData, ServiceState } from "./admin-dashboard.types.js";

const LIST_LIMIT = 5;
const LIVE_LIMIT = 4;
const INACTIVE_MIN_DAYS = 14;
const INACTIVE_LIMIT = 10;
const AVAILABILITY_TARGET_PCT = 99;
const LATENCY_WARNING_MS = 250;
const HEALTH_WINDOW_MS = 24 * 3_600_000;

function cacheKey(viewer: q.Viewer, { range }: ResolvedRange): string {
  const owner = viewer.scope === "global" ? "all" : viewer.userId;
  return `admin-dashboard:v1:${viewer.scope}:${owner}:${range.from}:${range.to}`;
}

async function systemStatus(r: ResolvedRange, now: Date): Promise<NonNullable<AdminDashboardData["systemStatus"]>> {
  let health = await q.healthWindow(new Date(now.getTime() - HEALTH_WINDOW_MS));
  if (health.total === 0) {
    // Sin historial (servidor recién iniciado): se mide una vez en este momento.
    const current = await checkHealth();
    await recordHealth(current);
    health = { total: 1, ok: current.ok ? 1 : 0, latencyMs: current.latencyMs, latestOk: current.ok };
  }
  const availabilityPct = Math.round((health.ok / health.total) * 1000) / 10;
  const state: ServiceState =
    health.latestOk === false
      ? "down"
      : availabilityPct < AVAILABILITY_TARGET_PCT || health.latencyMs > LATENCY_WARNING_MS
        ? "degraded"
        : "operational";
  return {
    state,
    availabilityPct,
    latencyMs: health.latencyMs,
    reconnectionRatePct: await q.reconnectionRate(r.start, r.end),
  };
}

async function buildDashboard(viewer: q.Viewer, r: ResolvedRange, now: Date): Promise<AdminDashboardData> {
  const isGlobal = viewer.scope === "global";
  const { start, end, previousStart } = r;

  const [
    people,
    groups,
    sessions,
    scheduledClasses,
    engagementNow,
    engagementPrev,
    completionNow,
    completionPrev,
    daily,
    distribution,
    live,
    tools,
    peaks,
    upcoming,
    activeGroups,
    inactive,
    summary,
  ] = await Promise.all([
    isGlobal ? q.countUsersAt(start, end) : q.countEnrolledAt(viewer, start, end),
    q.countGroupsAt(viewer, start, end),
    q.countSessions(viewer, previousStart, start, end),
    q.countScheduledClasses(viewer, previousStart, start, end),
    q.sessionEngagement(viewer, start, end),
    q.sessionEngagement(viewer, previousStart, start),
    q.classCompletion(viewer, start, end, now),
    q.classCompletion(viewer, previousStart, start, now),
    q.dailyClasses(viewer, start, end),
    q.groupDistribution(viewer),
    q.openSessions(viewer, now),
    q.toolUsage(viewer, start, end),
    q.peakHours(viewer, start, end),
    q.upcomingClasses(viewer, now, LIST_LIMIT),
    q.groupActivity(viewer, start, end, LIST_LIMIT),
    q.inactiveGroups(viewer, now, INACTIVE_MIN_DAYS, INACTIVE_LIMIT),
    q.summaryTotals(viewer),
  ]);

  // RN-ADMDASH-002: usuarios y estado del sistema solo en alcance global.
  const [roles, recent, status] = isGlobal
    ? await Promise.all([q.usersByRole(), q.recentUsers(LIST_LIMIT), systemStatus(r, now)])
    : [null, null, null];

  return {
    scope: viewer.scope,
    range: r.range,
    generatedAt: now.toISOString(),
    kpis: [
      { key: isGlobal ? "registeredUsers" : "enrolledStudents", ...people },
      { key: "activeClasses", ...scheduledClasses },
      { key: "groups", ...groups },
      { key: "liveSessions", ...sessions },
    ],
    engagement:
      sessions.value + sessions.previousValue === 0
        ? []
        : [
            { key: "occupancy", value: engagementNow.occupancy, previousValue: engagementPrev.occupancy },
            { key: "avgDuration", value: engagementNow.avgDuration, previousValue: engagementPrev.avgDuration },
            { key: "pencilTurns", value: engagementNow.pencilTurns, previousValue: engagementPrev.pencilTurns },
            { key: "classCompletion", value: completionNow, previousValue: completionPrev },
          ],
    dailyClasses: eachLocalDay(r).map((date) => ({ date, count: daily.get(date) ?? 0 })),
    groupDistribution: distribution,
    liveSessions: { activeCount: live.length, items: live.slice(0, LIVE_LIMIT) },
    toolUsage: tools,
    peakHours: peaks,
    upcomingClasses: upcoming,
    groupActivity: activeGroups,
    inactiveGroups: inactive,
    summary,
    usersByRole: roles,
    recentUsers: recent,
    systemStatus: status,
  };
}

/** Obtiene el resumen, con caché corta en Redis por alcance, usuario y periodo. */
export async function getAdminDashboard(viewer: q.Viewer, range: ResolvedRange): Promise<AdminDashboardData> {
  const key = cacheKey(viewer, range);
  const cached = await getJson<AdminDashboardData>(key);
  if (cached) return cached;

  const data = await buildDashboard(viewer, range, new Date());
  await setJson(key, data, env.DASHBOARD_CACHE_TTL_SECONDS);
  return data;
}
