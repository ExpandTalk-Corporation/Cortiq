// Conversion goal health over the last 30 days. Pure; no '@/' imports.
import { matchesGoal } from './goalMatching.ts';

export type GoalHealthStatus = 'healthy' | 'fires_too_often' | 'silent' | 'duplicate_primary';

export interface GoalHealth {
  goalId: string;
  goalName: string;
  /** Conversion events for the goal (a visit can have several). */
  conversions: number;
  /** Share of sessions with at least one conversion for the goal; null when there were no sessions. */
  firingRate: number | null;
  lastFiredAt: string | null;
  status: GoalHealthStatus;
  warning: string | null;
}

export interface HealthGoal { id: string; name: string; selector?: string; is_primary?: boolean }
export interface HealthEvent {
  event_name: string | null; element_selector: string | null; session_id: string | null; created_at: string;
}

export function computeGoalHealth(goals: HealthGoal[], events: HealthEvent[], totalSessions: number): GoalHealth[] {
  const primaries = goals.filter((g) => g.is_primary).length;
  return goals.map((goal) => {
    const matching = events.filter((e) => matchesGoal(e, { name: goal.name, selector: goal.selector }));
    const sessions = new Set(matching.map((e) => e.session_id).filter(Boolean)).size;
    // A session that started before the window can convert inside it, hence the cap.
    const firingRate = totalSessions > 0 ? Math.min(1, sessions / totalSessions) : null;
    const lastFiredAt = matching.reduce<string | null>(
      (last, e) => (last === null || e.created_at > last ? e.created_at : last), null);

    let status: GoalHealthStatus = 'healthy';
    let warning: string | null = null;
    if (primaries > 1 && goal.is_primary) {
      status = 'duplicate_primary';
      warning = `${primaries} Primary goals active — Smart Bidding splits signal across all of them. Keep only one Primary goal.`;
    } else if (firingRate !== null && firingRate > 0.30) {
      status = 'fires_too_often';
      warning = `Fires in ${Math.round(firingRate * 100)}% of sessions — not a commercial signal. Change to Observation or deactivate.`;
    } else if (matching.length === 0) {
      status = 'silent';
      warning = 'No conversions in the last 30 days. Verify the tracking tag is firing.';
    }
    return { goalId: goal.id, goalName: goal.name, conversions: matching.length, firingRate, lastFiredAt, status, warning };
  });
}
