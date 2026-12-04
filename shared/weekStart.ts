export const DEFAULT_WEEK_START_DAY = 1; // Monday

export function getProfileWeekStartDay(weekStartDay: number, explicitlySet?: boolean): number {
  // Older profiles stored Sunday even when the user never chose a week start.
  return weekStartDay === 0 && !explicitlySet ? DEFAULT_WEEK_START_DAY : weekStartDay;
}
