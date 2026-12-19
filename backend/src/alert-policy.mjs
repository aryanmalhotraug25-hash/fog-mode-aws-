const STALE_ALERT_WINDOW_MINUTES = 60;
const RISK_ALERT_WINDOW_MINUTES = 120;
const WATCH_ALERT_WINDOW_MINUTES = 45;

export function classifyFreshness(ageMinutes, expectedIntervalMinutes = 8) {
  const age = Math.max(0, Number(ageMinutes) || 0);
  const expected = Math.max(1, Number(expectedIntervalMinutes) || 8);
  const staleAfterMinutes = Math.max(12, Math.ceil(expected * 1.5));
  return {
    ageMinutes: age,
    expectedIntervalMinutes: expected,
    staleAfterMinutes,
    status: age > staleAfterMinutes ? "STALE" : age > expected ? "AGING" : "FRESH"
  };
}

/**
 * Decide whether one notification is useful for this update.
 * Policy: stale-data warning close to departure takes precedence over a risk claim;
 * fresh risk alerts are emitted on state transitions, not on every update.
 */
export function decideAlert({ status, previousStatus, freshness, previousFreshness, minutesToDeparture, slackMinutes }) {
  const mins = Math.max(0, Number(minutesToDeparture) || 0);
  const freshnessStatus = typeof freshness === "string" ? freshness : freshness?.status;
  const stale = freshnessStatus === "STALE";
  const wasStale = previousFreshness === "STALE";

  if (stale && !wasStale && mins > 0 && mins <= STALE_ALERT_WINDOW_MINUTES) {
    return {
      category: "DATA_GAP",
      title: "Train update overdue",
      message: `The latest synthetic update is ${freshness.ageMinutes} minutes old, beyond the ${freshness.staleAfterMinutes}-minute freshness limit. Verify status through an authorized railway source; do not assume the train is on time.`
    };
  }

  if (!stale && status === "AT_RISK" && (previousStatus !== "AT_RISK" || wasStale) && mins > 0 && mins <= RISK_ALERT_WINDOW_MINUTES) {
    return {
      category: "CONNECTION_AT_RISK",
      title: "Connection at risk",
      message: `A fresh update projects ${Math.abs(slackMinutes)} minutes less than the full transfer requirement, with ${mins} minutes until the connection departs.`
    };
  }

  if (!stale && status === "WATCH" && previousStatus === "ON_TRACK" && mins > 0 && mins <= WATCH_ALERT_WINDOW_MINUTES) {
    return {
      category: "CONNECTION_WATCH",
      title: "Connection window tightening",
      message: `Only ${slackMinutes} minutes remain beyond the full platform-walk, boarding cut-off, and safety buffer.`
    };
  }

  return null;
}
