import { randomUUID } from "node:crypto";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand, DeleteCommand } from "@aws-sdk/lib-dynamodb";
import { SNSClient, PublishCommand } from "@aws-sdk/client-sns";
import { scenarioDefinitions, publicScenarioList } from "./scenarios.mjs";
import { calculateConnection } from "./risk.mjs";
import { classifyFreshness, decideAlert } from "./alert-policy.mjs";

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sns = new SNSClient({});
const corsHeaders = {
  "Content-Type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS"
};

function reply(statusCode, body) {
  return { statusCode, headers: corsHeaders, body: JSON.stringify(body) };
}
function minutesOf(time) {
  const [hours, minutes] = String(time).split(":").map(Number);
  return hours * 60 + minutes;
}
function timeOf(totalMinutes) {
  const value = ((totalMinutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

async function saveSnapshot({ simulationId, eventIndex, scenarioId, event, trip, risk }) {
  const tableName = process.env.SIMULATION_TABLE;
  // SAM local is deliberately stateless; no AWS resources or credentials needed to test.
  if (!tableName || process.env.AWS_SAM_LOCAL === "true") return false;
  const now = Math.floor(Date.now() / 1000);
  await db.send(new PutCommand({
    TableName: tableName,
    Item: {
      simulationId: `SIM#${simulationId}`,
      eventKey: `EVENT#${String(eventIndex).padStart(3, "0")}`,
      scenarioId,
      eventIndex,
      event,
      riskStatus: risk.status,
      slackMinutes: risk.slackMinutes,
      transferNeedMinutes: Number(trip.transferBufferMinutes ?? 0),
      platformWalkMinutes: Number(trip.platformWalkMinutes ?? 0),
      boardingCutoffMinutes: Number(trip.boardingCutoffMinutes ?? 0),
      personalBufferMinutes: Number(trip.personalBufferMinutes ?? 0),
      updateAgeMinutes: Number(event.reportedAgeMinutes ?? 0),
      route: {
        origin: String(trip.origin ?? "").slice(0, 60),
        interchange: String(trip.interchange ?? "").slice(0, 60),
        destination: String(trip.destination ?? "").slice(0, 60),
        firstTrain: String(trip.firstTrain ?? "").slice(0, 20),
        secondTrain: String(trip.secondTrain ?? "").slice(0, 20)
      },
      recordedAt: new Date().toISOString(),
      expiresAt: now + 7 * 24 * 60 * 60
    }
  }));
  return true;
}

async function deliverAlert({ simulationId, scenario, eventData, trip, risk, alertDecision, minutesToDeparture }) {
  if (!alertDecision) return { mode: "NO_ALERT", sent: false };
  const topicArn = process.env.ALERT_TOPIC_ARN;
  if (!topicArn || process.env.ENABLE_SNS_PUBLISH !== "true" || process.env.AWS_SAM_LOCAL === "true") return { mode: "DRY_RUN", sent: false };

  const tableName = process.env.SIMULATION_TABLE;
  const partition = `SIM#${simulationId}`;
  const eventKey = `ALERT#${alertDecision.category}`;
  const now = Math.floor(Date.now() / 1000);
  let reserved = false;
  if (tableName) {
    try {
      await db.send(new PutCommand({
        TableName: tableName,
        Item: { simulationId: partition, eventKey, category: alertDecision.category, recordedAt: new Date().toISOString(), expiresAt: now + 7 * 86400 },
        ConditionExpression: "attribute_not_exists(eventKey)"
      }));
      reserved = true;
    } catch (error) {
      if (error.name === "ConditionalCheckFailedException") return { mode: "DEDUPED", sent: false };
      throw error;
    }
  }

  const route = [trip.origin, trip.interchange, trip.destination].filter(Boolean).join(" → ") || "Demo route";
  const message = [
    "FOG MODE · SYNTHETIC SCENARIO ALERT (not live railway status)",
    `Alert: ${alertDecision.title}`,
    `Scenario: ${scenario.name}`,
    `Route: ${route}`,
    `First service: ${trip.firstTrain || "demo service"}; connection: ${trip.secondTrain || "demo service"}`,
    `Synthetic update: ${eventData.station}; delay ${eventData.delayMinutes} min; update age ${eventData.reportedAgeMinutes ?? 0} min`,
    `Transfer need: ${trip.transferBufferMinutes} min (platform walk ${trip.platformWalkMinutes ?? 0} + boarding cut-off ${trip.boardingCutoffMinutes ?? 0} + safety margin ${trip.personalBufferMinutes ?? 0})`,
    `Connection slack: ${risk.slackMinutes} min; time until scheduled departure: ${minutesToDeparture} min`,
    alertDecision.message,
    "Verify actual train and platform information through an authorized official source."
  ].join("\n");

  try {
    await sns.send(new PublishCommand({
      TopicArn: topicArn,
      Subject: `Fog Mode · ${alertDecision.title}`.slice(0, 100),
      Message: message
    }));
    return { mode: "SNS_PUBLISHED", sent: true };
  } catch (error) {
    if (reserved && tableName) {
      await db.send(new DeleteCommand({ TableName: tableName, Key: { simulationId: partition, eventKey } })).catch(() => {});
    }
    console.error("SNS publish failed:", error.message);
    return { mode: "SNS_ERROR", sent: false };
  }
}

export const lambdaHandler = async (event) => {
  const method = event.httpMethod ?? event.requestContext?.http?.method ?? "GET";
  const path = event.path ?? event.rawPath ?? "/";
  if (method === "OPTIONS") return { statusCode: 204, headers: corsHeaders, body: "" };
  if (method === "GET" && path.endsWith("/health")) return reply(200, { ok: true, mode: "synthetic-scenario-api", liveRailData: false });
  if (method === "GET" && path.endsWith("/scenarios")) return reply(200, { scenarios: publicScenarioList(), source: "synthetic-fixtures" });
  if (method !== "POST" || !path.endsWith("/simulate/step")) return reply(404, { error: "Route not found." });

  let input;
  try { input = JSON.parse(event.body ?? "{}"); }
  catch { return reply(400, { error: "Request body must be valid JSON." }); }

  const scenario = scenarioDefinitions.find((item) => item.id === String(input.scenarioId ?? ""));
  if (!scenario) return reply(400, { error: "Choose a supported scenario." });
  const index = Number(input.eventIndex);
  if (!Number.isInteger(index) || index < 0 || index >= scenario.events.length) return reply(400, { error: "Event index is outside this scenario." });
  const simulationId = String(input.simulationId ?? randomUUID());
  if (!/^[A-Za-z0-9-]{1,80}$/.test(simulationId)) return reply(400, { error: "Simulation ID format is invalid." });
  const trip = input.trip ?? {};

  try {
    const eventData = scenario.events[index];
    const risk = calculateConnection({
      scheduledArrival: trip.scheduledArrival,
      connectionDeparture: trip.connectionDeparture,
      transferBufferMinutes: trip.transferBufferMinutes,
      delayMinutes: eventData.delayMinutes
    });
    const arrival = minutesOf(trip.scheduledArrival);
    let departure = minutesOf(trip.connectionDeparture);
    if (departure <= arrival) departure += 1440;
    const simulationClockMinutes = minutesOf("18:00") + eventData.minute;
    while (departure <= simulationClockMinutes) departure += 1440;
    const minutesToDeparture = departure - simulationClockMinutes;
    const projectedArrival = timeOf(arrival + eventData.delayMinutes);
    const freshness = classifyFreshness(eventData.reportedAgeMinutes ?? 0, scenario.expectedUpdateIntervalMinutes);
    const previousEvent = index > 0 ? scenario.events[index - 1] : null;
    const previousRisk = previousEvent ? calculateConnection({
      scheduledArrival: trip.scheduledArrival,
      connectionDeparture: trip.connectionDeparture,
      transferBufferMinutes: trip.transferBufferMinutes,
      delayMinutes: previousEvent.delayMinutes
    }) : { status: "ON_TRACK" };
    const previousFreshness = previousEvent
      ? classifyFreshness(previousEvent.reportedAgeMinutes ?? 0, scenario.expectedUpdateIntervalMinutes).status
      : "FRESH";
    const alertDecision = decideAlert({
      status: risk.status,
      previousStatus: previousRisk.status,
      freshness,
      previousFreshness,
      minutesToDeparture,
      slackMinutes: risk.slackMinutes
    });
    const saved = await saveSnapshot({ simulationId, eventIndex: index, scenarioId: scenario.id, event: eventData, trip, risk });
    const notification = await deliverAlert({
      simulationId, scenario, eventData, trip, risk, alertDecision, minutesToDeparture
    });

    return reply(200, {
      simulationId,
      scenarioId: scenario.id,
      eventIndex: index,
      eventCount: scenario.events.length,
      event: eventData,
      projectedArrival,
      ...risk,
      freshness,
      minutesToDeparture,
      alertDecision,
      notification,
      action: scenario.action,
      actionTitle: scenario.actionTitle,
      simulationClock: timeOf(simulationClockMinutes),
      recordedAt: new Date().toISOString(),
      source: "synthetic-scenario",
      savedToDynamoDB: saved
    });
  } catch (error) {
    console.error("Simulation step failed:", error.message);
    return reply(400, { error: error.message || "Could not compute this simulation step." });
  }
};
