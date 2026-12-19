function toMinutes(value, field) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value ?? ""));
  if (!match) throw new Error(`${field} must use 24-hour time, such as 19:10.`);
  return Number(match[1]) * 60 + Number(match[2]);
}

export function calculateConnection({ scheduledArrival, connectionDeparture, transferBufferMinutes, delayMinutes }) {
  let arrival = toMinutes(scheduledArrival, "Scheduled arrival");
  let departure = toMinutes(connectionDeparture, "Connection departure");
  if (departure <= arrival) departure += 1440;
  const buffer = Number(transferBufferMinutes);
  const delay = Number(delayMinutes);
  if (!Number.isFinite(buffer) || buffer < 0 || buffer > 180) throw new Error("Transfer buffer must be between 0 and 180 minutes.");
  if (!Number.isFinite(delay) || delay < 0 || delay > 720) throw new Error("Scenario delay is outside the supported range.");

  const slackMinutes = departure - (arrival + delay) - buffer;
  if (slackMinutes <= 0) return { status: "AT_RISK", slackMinutes, message: `Projected to miss the connection by ${Math.abs(slackMinutes)} minutes.` };
  if (slackMinutes <= 5) return { status: "WATCH", slackMinutes, message: `Only ${slackMinutes} minutes remain beyond your transfer buffer.` };
  return { status: "ON_TRACK", slackMinutes, message: `${slackMinutes} minutes remain beyond your transfer buffer.` };
}
