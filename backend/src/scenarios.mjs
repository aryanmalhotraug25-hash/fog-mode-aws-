import { readFileSync } from "node:fs";

// One canonical fixture file is shared by the Lambda API and the static local fallback.
export const scenarioDefinitions = JSON.parse(
  readFileSync(new URL("../scenarios.json", import.meta.url), "utf8")
);

export function publicScenarioList() {
  return scenarioDefinitions.map((scenario) => ({
    ...scenario,
    eventCount: scenario.events.length
  }));
}
