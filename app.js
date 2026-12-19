// User-entered journey with randomized synthetic replays. No live rail feed or AWS writes.
// Each run is generated in-browser; UI updates stay synchronous and responsive.
const API_BASE = (window.FOG_API_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
const byId = (id) => document.getElementById(id);
const els = Object.fromEntries([
  "origin", "interchange", "destination", "arrivalTime", "departureTime", "platformWalkMinutes", "boardingCutoffMinutes", "personalBufferMinutes",
  "scenarioSelect", "scenarioDescription", "simClock", "eventCount", "playButton", "stepButton", "alertPreview", "alertIcon", "alertTitle", "alertText", "alertState",
  "replayButton", "resetTop", "updateLabel", "delayValue", "delayFoot", "slackValue", "riskCard",
  "riskValue", "riskMessage", "riskGlyph", "timelineTrack", "actionContent", "fallbackCard",
  "fallbackTitle", "fallbackText", "officialButton", "altWait1", "altWait2", "optionTime1", "optionTime2",
  "currentOptionCard", "optionCard1", "optionCard2", "currentOptionStatus", "optionStatus1", "optionStatus2",
  "currentOptionName", "currentOptionTime", "currentOptionSlack", "currentOptionTolerance",
  "optionSlack1", "optionSlack2", "optionTolerance1", "optionTolerance2", "optionWait1", "optionWait2",
  "decisionRecommendation", "recommendationTitle", "recommendationText"
].map((id) => [id, byId(id)]));

let scenarios = [];
let backendConnected = false;
let selectedScenario = null;
let eventIndex = -1;
let simulationId = newId();
let timer = null;
let playing = false;
let timeline = [];
let writeQueue = Promise.resolve();

function newId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
function clockString(minutes) {
  const normalized = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(normalized / 60)).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}`;
}
function minutesFromTime(value) {
  const [hours, minutes] = String(value || "18:40").split(":").map(Number);
  return hours * 60 + minutes;
}
function currentTrip() {
  return {
    origin: els.origin.value.trim(),
    interchange: els.interchange.value.trim(),
    destination: els.destination.value.trim(),
    firstTrain: byId("firstTrain").value.trim(),
    secondTrain: byId("secondTrain").value.trim(),
    scheduledArrival: els.arrivalTime.value,
    connectionDeparture: els.departureTime.value,
    platformWalkMinutes: Number(els.platformWalkMinutes.value || 0),
    boardingCutoffMinutes: Number(els.boardingCutoffMinutes.value || 0),
    personalBufferMinutes: Number(els.personalBufferMinutes.value || 0),
    transferBufferMinutes: Number(els.platformWalkMinutes.value || 0) + Number(els.boardingCutoffMinutes.value || 0) + Number(els.personalBufferMinutes.value || 0)
  };
}
function optionMetrics(extraWaitMinutes, delayMinutes) {
  const arrival = minutesFromTime(els.arrivalTime.value);
  let baseDeparture = minutesFromTime(els.departureTime.value);
  if (baseDeparture <= arrival) baseDeparture += 1440;
  const wait = Math.max(0, Number(extraWaitMinutes) || 0);
  const departure = baseDeparture + wait;
  const transferBuffer = Math.max(0, Number(els.platformWalkMinutes.value || 0) + Number(els.boardingCutoffMinutes.value || 0) + Number(els.personalBufferMinutes.value || 0));
  const tolerance = departure - arrival - transferBuffer;
  const slack = tolerance - Number(delayMinutes || 0);
  const status = slack <= 0 ? "AT_RISK" : slack <= 5 ? "WATCH" : "ON_TRACK";
  return { slack, tolerance, wait, status, departureTime: clockString(departure) };
}
function statusClass(status) {
  return status === "AT_RISK" ? "at-risk" : status === "WATCH" ? "watch" : "on-track";
}
function renderDecisionLab(delayMinutes = 0) {
  if (!els.optionCard1) return;
  const trip = currentTrip();
  const options = [
    { card: els.currentOptionCard, status: els.currentOptionStatus, slack: els.currentOptionSlack, tolerance: els.currentOptionTolerance, time: els.currentOptionTime, wait: 0, name: `Current connection · ${byId("secondTrain").value.trim() || "service"}`, current: true },
    { card: els.optionCard1, status: els.optionStatus1, slack: els.optionSlack1, tolerance: els.optionTolerance1, time: els.optionTime1, wait: els.altWait1.value, waitLabel: els.optionWait1, name: "Later connection · A" },
    { card: els.optionCard2, status: els.optionStatus2, slack: els.optionSlack2, tolerance: els.optionTolerance2, time: els.optionTime2, wait: els.altWait2.value, waitLabel: els.optionWait2, name: "Later connection · B" }
  ].map((item) => ({ ...item, metrics: optionMetrics(item.wait, delayMinutes) }));

  for (const option of options) {
    const m = option.metrics;
    option.status.textContent = m.status.replaceAll("_", " ");
    option.slack.textContent = `${m.slack} min`;
    option.tolerance.textContent = `${m.tolerance} min`;
    option.time.textContent = option.current ? trip.connectionDeparture : m.departureTime;
    option.card.className = `option-card ${statusClass(m.status)}${option.current ? " current-choice" : ""}`;
    if (!option.current) option.waitLabel.textContent = `+${m.wait} min`;
  }
  els.currentOptionName.textContent = options[0].name;

  const safe = options.filter((item) => item.metrics.status === "ON_TRACK").sort((a, b) => a.metrics.wait - b.metrics.wait);
  const watch = options.filter((item) => item.metrics.status === "WATCH").sort((a, b) => a.metrics.wait - b.metrics.wait);
  const recommended = safe[0] || watch[0] || [...options].sort((a, b) => b.metrics.slack - a.metrics.slack)[0];
  recommended.card.classList.add("recommended");
  els.recommendationTitle.textContent = recommended.current ? "Keep your current connection" : `Consider ${recommended.name.toLowerCase()}`;
  els.recommendationText.textContent = recommended.metrics.status === "AT_RISK"
    ? `Every option is at risk in this scenario. ${recommended.name} leaves the most slack (${recommended.metrics.slack} min); verify authorized travel information before changing plans.`
    : `${recommended.name} is the earliest option rated ${recommended.metrics.status.replaceAll("_", " ").toLowerCase()} with ${recommended.metrics.slack} minutes of slack after your buffer.`;
}
function calculateStep(eventData, index) {
  const trip = currentTrip();
  let arrival = minutesFromTime(trip.scheduledArrival);
  let departure = minutesFromTime(trip.connectionDeparture);
  if (departure <= arrival) departure += 1440;
  const slackMinutes = departure - (arrival + Number(eventData.delayMinutes)) - Math.max(0, trip.transferBufferMinutes);
  const status = slackMinutes <= 0 ? "AT_RISK" : slackMinutes <= 5 ? "WATCH" : "ON_TRACK";
  const message = status === "AT_RISK"
    ? `Projected to miss the connection by ${Math.abs(slackMinutes)} minutes.`
    : status === "WATCH"
      ? `Only ${slackMinutes} minutes remain beyond your transfer buffer.`
      : `${slackMinutes} minutes remain beyond your transfer buffer.`;
  return {
    simulationId, scenarioId: selectedScenario.id, eventIndex: index,
    eventCount: selectedScenario.events.length, event: eventData,
    projectedArrival: clockString(arrival + Number(eventData.delayMinutes)),
    slackMinutes, status, message,
    action: selectedScenario.action,
    actionTitle: selectedScenario.actionTitle
  };
}
function simulationMinute(eventMinute) {
  const arrival = minutesFromTime(currentTrip().scheduledArrival);
  const events = selectedScenario?.events || [];
  const last = events[events.length - 1];
  const totalMinutes = Math.max(1, Number(last?.minute) || 1);
  const elapsed = Math.max(0, Number(eventMinute) || 0);
  const finalDelay = Math.max(0, Number(last?.delayMinutes) || 0);
  // Start one simulated hour before scheduled arrival; the final checkpoint occurs
  // at its projected arrival (scheduled arrival plus the generated delay).
  return arrival - 60 + Math.round((elapsed / totalMinutes) * (60 + finalDelay));
}
function timeUntilConnection(eventMinute) {
  const trip = currentTrip();
  let departure = minutesFromTime(trip.connectionDeparture);
  const arrival = minutesFromTime(trip.scheduledArrival);
  if (departure <= arrival) departure += 1440;
  const clock = simulationMinute(eventMinute);
  return Math.max(0, departure - clock);
}
function evaluateAlertPolicy(result) {
  const scenario = selectedScenario;
  const event = result.event;
  const expectedInterval = Number(scenario.expectedUpdateIntervalMinutes || 8);
  const staleAfter = Math.max(12, Math.ceil(expectedInterval * 1.5));
  const age = Number(event.reportedAgeMinutes || 0);
  const previousEvent = result.eventIndex > 0 ? scenario.events[result.eventIndex - 1] : null;
  const previousAge = Number(previousEvent?.reportedAgeMinutes || 0);
  const previousStatus = previousEvent ? calculateStep(previousEvent, result.eventIndex - 1).status : "ON_TRACK";
  const freshness = age > staleAfter ? "STALE" : age > expectedInterval ? "AGING" : "FRESH";
  const previousWasStale = previousAge > staleAfter;
  const trip = currentTrip();
  const minutesToDeparture = timeUntilConnection(event.minute);
  const previousMinutesToDeparture = previousEvent ? timeUntilConnection(previousEvent.minute) : Infinity;
  const enteredRiskWindow = previousMinutesToDeparture > 120 && minutesToDeparture <= 120;
  const enteredWatchWindow = previousMinutesToDeparture > 45 && minutesToDeparture <= 45;
  const enteredDataGapWindow = previousMinutesToDeparture > 60 && minutesToDeparture <= 60;

  if (freshness === "STALE" && (previousAge <= staleAfter || enteredDataGapWindow) && minutesToDeparture > 0 && minutesToDeparture <= 60) {
    return { category: "DATA_GAP", freshness, age, staleAfter, minutesToDeparture, reason: `No reliable update for ${age} simulated minutes; verify the train status before relying on this connection.` };
  }
  if (freshness !== "STALE" && result.status === "AT_RISK" && (previousStatus !== "AT_RISK" || previousWasStale || enteredRiskWindow) && minutesToDeparture > 0 && minutesToDeparture <= 120) {
    return { category: "CONNECTION_AT_RISK", freshness, age, staleAfter, minutesToDeparture, reason: `Fresh update crosses into at-risk territory with ${minutesToDeparture} minutes until departure.` };
  }
  if (freshness !== "STALE" && result.status === "WATCH" && (previousStatus === "ON_TRACK" || enteredWatchWindow) && minutesToDeparture > 0 && minutesToDeparture <= 45) {
    return { category: "CONNECTION_WATCH", freshness, age, staleAfter, minutesToDeparture, reason: `Connection is tightening: ${result.slackMinutes} minutes beyond the full transfer requirement.` };
  }
  if (result.status === "AT_RISK" && previousStatus === "AT_RISK" && previousMinutesToDeparture <= 120 && freshness !== "STALE" && minutesToDeparture <= 120) {
    return { category: null, freshness, age, staleAfter, minutesToDeparture, reason: "The at-risk alert condition was previewed earlier in this simulation; suppressing a repeat preview. No SNS message was sent." };
  }
  const noAlertReason = minutesToDeparture === 0
    ? "The connecting departure has passed in this simulation; no new alert is actionable. No SNS message was sent."
    : freshness === "STALE"
      ? previousWasStale && minutesToDeparture <= 60
      ? "The feed is still stale; a data-gap warning was previewed earlier, so this repeat preview is suppressed. No SNS message was sent."
      : "The feed is stale, but this update is outside the 60-minute alert window; a warning is held until it becomes actionable."
    : result.status === "AT_RISK" && minutesToDeparture > 120
      ? `Connection is at risk, but departure is still ${minutesToDeparture} minutes away; alert window opens within 120 minutes.`
      : "No alert: risk has not crossed a notification threshold.";
  return { category: null, freshness, age, staleAfter, minutesToDeparture, reason: noAlertReason };
}
function renderAlertPreview(result) {
  const decision = evaluateAlertPolicy(result);
  els.alertPreview.className = `alert-preview${decision.category === "DATA_GAP" || decision.category === "CONNECTION_WATCH" ? " warn" : decision.category ? " urgent" : ""}`;
  els.alertIcon.textContent = decision.category === "DATA_GAP" ? "◷" : decision.category ? "!" : "◎";
  els.alertTitle.textContent = decision.category ? `Would notify: ${decision.category.replaceAll("_", " ").toLowerCase()}` : "No notification for this update";
  els.alertText.textContent = `${decision.reason} Update age: ${decision.age} min (${decision.freshness.toLowerCase()}); transfer need: ${currentTrip().transferBufferMinutes} min.`;
  els.alertState.textContent = backendConnected ? "SNS POLICY PREVIEW" : "LOCAL DRY RUN · NO EMAIL";
  return decision;
}
function queueSnapshot(result, localAlertDecision) {
  if (!backendConnected) return;
  const trip = currentTrip();
  writeQueue = writeQueue.then(async () => {
    const response = await fetch(`${API_BASE}/simulate/step`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        simulationId: result.simulationId,
        scenarioId: result.scenarioId,
        eventIndex: result.eventIndex,
        trip
      })
    });
    if (!response.ok) throw new Error(`Snapshot write returned ${response.status}`);
    const body = await response.json();
    if (body.notification?.mode === "SNS_PUBLISHED") els.alertState.textContent = "PUBLISHED TO SNS TOPIC";
    else if (body.notification?.mode === "DRY_RUN" && body.alertDecision?.category) els.alertState.textContent = "DRY RUN · SNS NOT SENT";
    else if (body.notification?.mode === "DEDUPED") els.alertState.textContent = "DUPLICATE SUPPRESSED";
    return body;
  }).catch((error) => {
    // Keep the visual replay responsive if the optional persistence call is slow or unavailable.
    console.warn("Synthetic event snapshot was not stored:", error.message);
  });
}
function setAction(text, fallback = false, title = "Suggested next step") {
  els.actionContent.hidden = false;
  els.actionContent.replaceChildren();
  const icon = document.createElement("div");
  icon.className = "action-icon";
  icon.textContent = fallback ? "!" : "✧";
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  els.actionContent.append(icon, paragraph);
  els.fallbackCard.hidden = true;
  if (fallback) {
    els.actionContent.hidden = true;
    els.fallbackCard.hidden = false;
    els.fallbackTitle.textContent = title;
    els.fallbackText.textContent = text;
  }
}
function renderTimeline() {
  els.timelineTrack.replaceChildren();
  if (!timeline.length) {
    const empty = document.createElement("div");
    empty.className = "timeline-empty";
    empty.textContent = "Run the scenario to populate the event stream.";
    els.timelineTrack.append(empty);
    return;
  }
  [...timeline].reverse().forEach((item, index) => {
    const row = document.createElement("div");
    row.className = `event-item ${index === 0 ? "latest" : ""}`;
    const time = document.createElement("span");
    time.className = "event-time";
    time.textContent = `${clockString(simulationMinute(item.minute))} · ${item.station}`;
    const note = document.createElement("span");
    note.className = "event-text";
    note.textContent = `${item.note}${index === 0 ? ` Projected interchange arrival: ${item.projectedArrival}.` : ""}`;
    const delay = document.createElement("span");
    delay.className = "event-delay";
    delay.textContent = `+${item.delayMinutes}m`;
    row.append(time, note, delay);
    els.timelineTrack.append(row);
  });
}
function applyResult(result) {
  const event = result.event;
  eventIndex = result.eventIndex;
  timeline.push({ ...event, projectedArrival: result.projectedArrival });
  els.delayValue.innerHTML = `${event.delayMinutes} <small>min</small>`;
  els.delayFoot.textContent = `Scenario update at ${event.station}`;
  els.slackValue.innerHTML = `${result.slackMinutes} <small>min</small>`;
  els.riskCard.className = `risk-card ${result.status === "AT_RISK" ? "at-risk" : result.status === "WATCH" ? "watch" : "on-track"}`;
  els.riskValue.textContent = result.status.replaceAll("_", " ");
  els.riskMessage.textContent = result.message;
  els.riskGlyph.textContent = result.status === "AT_RISK" ? "!" : result.status === "WATCH" ? "△" : "✓";
  els.simClock.textContent = clockString(simulationMinute(event.minute));
  els.eventCount.textContent = `${eventIndex + 1} / ${result.eventCount}`;
  els.updateLabel.textContent = `Synthetic event ${eventIndex + 1} · ${event.station}`;
  setAction(result.action, result.status === "AT_RISK", result.actionTitle || "Check the next service now");
  renderTimeline();
  renderDecisionLab(event.delayMinutes);
  const alert = renderAlertPreview(result);
  queueSnapshot(result, alert);
  if (eventIndex >= result.eventCount - 1) stopPlayback();
}
function showApiError(error) {
  stopPlayback();
  els.updateLabel.textContent = "API not connected";
  els.riskCard.className = "risk-card at-risk";
  els.riskValue.textContent = "BACKEND OFFLINE";
  els.riskMessage.textContent = error.message;
  setAction("Start the SAM API in a second terminal from the backend folder: sam local start-api --port 3000. No provider API key is used.");
}
async function loadScenarios() {
  const response = await fetch(`${window.location.origin}/backend/scenarios.json`);
  if (!response.ok) throw new Error("Could not load scenario patterns. Start the static server from the project root.");
  scenarios = await response.json();
  backendConnected = false;
  const previous = els.scenarioSelect.value;
  els.scenarioSelect.replaceChildren();
  for (const item of scenarios) {
    const option = document.createElement("option");
    option.value = item.id;
    option.textContent = item.name;
    els.scenarioSelect.append(option);
  }
  els.scenarioSelect.value = scenarios.some((item) => item.id === previous) ? previous : scenarios[0]?.id;
  selectScenario();
  if (!backendConnected) els.updateLabel.textContent = "Local replay · SAM/Docker offline";
}
function selectScenario() {
  selectedScenario = scenarios.find((item) => item.id === els.scenarioSelect.value) || scenarios[0] || null;
  els.scenarioDescription.textContent = selectedScenario?.description || "Scenario catalog is unavailable.";
  resetScenario();
}
function advance(manual = false) {
  if (!selectedScenario) return;
  if (eventIndex === -1 && !selectedScenario.generatedRun) {
    if (!validateJourney()) return;
    makeRandomRun();
    resetScenario();
  }
  if (eventIndex >= selectedScenario.events.length - 1) {
    if (manual) stopPlayback();
    return;
  }
  const nextIndex = eventIndex + 1;
  const result = calculateStep(selectedScenario.events[nextIndex], nextIndex);
  applyResult(result); // synchronous UI update; network persistence runs in the background.
}
function stopPlayback() {
  if (timer) clearTimeout(timer);
  timer = null;
  playing = false;
  els.playButton.innerHTML = '<span aria-hidden="true">▶</span> Play simulation';
}
function scheduleNext() {
  if (!playing || !selectedScenario || eventIndex >= selectedScenario.events.length - 1) return;
  timer = setTimeout(() => {
    timer = null;
    advance(false);
    scheduleNext();
  }, 700);
}
function validateJourney() {
  const required = [els.origin, els.interchange, els.destination, els.arrivalTime, els.departureTime];
  const missing = required.find((field) => !field.value.trim());
  if (missing) {
    missing.focus();
    missing.reportValidity?.();
    els.updateLabel.textContent = "Complete route and both times to start";
    return false;
  }
  if (minutesFromTime(els.departureTime.value) === minutesFromTime(els.arrivalTime.value)) {
    els.departureTime.focus();
    els.updateLabel.textContent = "Enter a connecting departure later than the arrival";
    return false;
  }
  return true;
}
function makeRandomRun() {
  const source = scenarios.find((item) => item.id === els.scenarioSelect.value) || scenarios[0];
  if (!source) return;
  const seed = Math.floor(Math.random() * 1000000);
  const delayFloor = source.id === "fog" ? 3 : source.id === "cascading" ? 1 : 0;
  let delay = delayFloor + Math.floor(Math.random() * (source.id === "clear" ? 3 : 7));
  selectedScenario = {
    ...source,
    id: `${source.id}-${seed}`,
    generatedRun: true,
    name: `${source.name} · run ${seed}`,
    actionTitle: "Review connection options",
    action: `This is a synthetic route from ${currentTrip().origin} via ${currentTrip().interchange} to ${currentTrip().destination}. Check official railway information before changing travel plans.`,
    events: source.events.map((event, index) => {
      let step = 0;
      if (index > 0) {
        if (source.id === "fog") step = 4 + Math.floor(Math.random() * 9);
        else if (source.id === "cascading") step = 2 + Math.floor(Math.random() * 9);
        else if (source.id === "recovery") step = -(2 + Math.floor(Math.random() * 7));
        else if (source.id === "clear") step = Math.floor(Math.random() * 5) - 2;
        else step = Math.floor(Math.random() * 9) - 2;
      }
      delay = Math.max(0, Math.min(90, delay + step));
      const isPatch = source.id === "patchy" ? index === 1 || index === 2 : Math.random() < 0.18;
      const eventStation = index === 0
        ? currentTrip().origin
        : index === source.events.length - 1
          ? currentTrip().interchange
          : `En-route checkpoint ${String(index + 1).padStart(2, "0")}`;
      return {
        ...event,
        station: eventStation,
        delayMinutes: delay,
        reportedAgeMinutes: isPatch ? 13 + Math.floor(Math.random() * 24) : Math.floor(Math.random() * 9),
        minute: index === 0 ? 0 : event.minute + Math.floor(Math.random() * 5) - 2,
        note: `Fresh randomized replay update ${index + 1}; synthetic delay ${delay} minutes.`
      };
    })
  };
  backendConnected = false;
  els.scenarioDescription.textContent = `${selectedScenario.description} Every run generates a new synthetic delay and update-age sequence.`;
}
function startPlayback() {
  if (!validateJourney() || playing) return;
  if (eventIndex === -1 || eventIndex >= (selectedScenario?.events?.length ?? 0) - 1) {
    makeRandomRun();
    resetScenario();
  }
  playing = true;
  els.playButton.innerHTML = '<span aria-hidden="true">Ⅱ</span> Pause simulation';
  advance(false);
  scheduleNext();
}
function calculateInitialSlack() {
  let arrival = minutesFromTime(els.arrivalTime.value);
  let departure = minutesFromTime(els.departureTime.value);
  if (departure <= arrival) departure += 1440;
  return departure - arrival - currentTrip().transferBufferMinutes;
}
function refreshCurrentMetrics() {
  const delay = eventIndex >= 0 && selectedScenario ? selectedScenario.events[eventIndex].delayMinutes : 0;
  const current = optionMetrics(els.departureTime.value, delay);
  els.slackValue.innerHTML = `${current.slack} <small>min</small>`;
  if (eventIndex >= 0) {
    els.riskCard.className = `risk-card ${statusClass(current.status)}`;
    els.riskValue.textContent = current.status.replaceAll("_", " ");
    els.riskMessage.textContent = current.status === "AT_RISK"
      ? `Projected to miss the connection by ${Math.abs(current.slack)} minutes.`
      : current.status === "WATCH"
        ? `Only ${current.slack} minutes remain beyond your transfer buffer.`
        : `${current.slack} minutes remain beyond your transfer buffer.`;
  }
  renderDecisionLab(delay);
}
function resetScenario() {
  stopPlayback();
  eventIndex = -1;
  timeline = [];
  simulationId = newId();
  writeQueue = Promise.resolve();
  els.simClock.textContent = els.arrivalTime.value ? clockString(simulationMinute(0)) : "--:--";
  els.eventCount.textContent = `0 / ${selectedScenario?.events?.length ?? 0}`;
  els.updateLabel.textContent = "Waiting for simulation";
  els.delayValue.innerHTML = '0 <small>min</small>';
  els.delayFoot.textContent = "No simulated updates yet";
  els.slackValue.innerHTML = `${calculateInitialSlack()} <small>min</small>`;
  els.riskCard.className = "risk-card";
  els.riskValue.textContent = "READY";
  els.riskMessage.textContent = "Start a scenario to see the connection outlook.";
  els.riskGlyph.textContent = "◎";
  setAction("Choose a scenario to reveal an actionable fallback when the connection tightens.");
  renderTimeline();
  renderDecisionLab(0);
}
function replay() {
  resetScenario();
  startPlayback();
}

els.scenarioSelect.addEventListener("change", selectScenario);
els.playButton.addEventListener("click", () => playing ? stopPlayback() : startPlayback());
els.stepButton.addEventListener("click", () => advance(true));
els.replayButton.addEventListener("click", replay);
els.resetTop.addEventListener("click", () => {
  for (const field of [els.origin, els.interchange, els.destination, byId("firstTrain"), byId("secondTrain"), els.arrivalTime, els.departureTime, els.platformWalkMinutes, els.boardingCutoffMinutes, els.personalBufferMinutes]) field.value = "";
  selectScenario();
  byId("journey").scrollIntoView({ behavior: "smooth" });
});
for (const input of [els.platformWalkMinutes, els.boardingCutoffMinutes, els.personalBufferMinutes, els.arrivalTime, els.departureTime, els.altWait1, els.altWait2]) {
  input.addEventListener("input", refreshCurrentMetrics);
}
byId("secondTrain").addEventListener("input", () => renderDecisionLab(eventIndex >= 0 ? selectedScenario.events[eventIndex].delayMinutes : 0));
els.officialButton.addEventListener("click", () => window.open("https://enquiry.indianrail.gov.in/mntes/", "_blank", "noopener,noreferrer"));
loadScenarios().catch(showApiError);
