# Fog Mode Simulation API — scenario and SNS alert milestone

This backend runs deterministic **synthetic** railway scenarios. It never claims live train status and requires no provider/Gemini API key.

## Alert policy: when SNS should notify

The Lambda evaluates a candidate notification on each event. It combines the risk band with the complete transfer need: platform walk + boarding cut-off + personal safety margin.

- Freshness is compared with the scenario's expected update interval; the stale limit is at least 12 simulated minutes or 1.5× the expected interval.
- When data becomes stale within 60 minutes of the connection, send a **data-gap** notice, not a false “connection missed/on time” claim.
- On a fresh update, notify when the state crosses into `AT_RISK` within 120 minutes of departure, or crosses into `WATCH` within 45 minutes.
- Do not notify on every tick; only state transitions are candidates. The DynamoDB alert ledger deduplicates each alert class per simulation.
- The `patchy` fixture demonstrates a stale gap followed by a fresh at-risk update.

## Local dry-run (no SNS messages)

The webpage can fall back to `backend/scenarios.json` without SAM/Docker. To exercise the API and alert-decision response, use SAM Local:

```powershell
cd C:\Users\ARYAN\Documents\fog-mode-simulator\backend
npm install
sam validate
sam local start-api --port 3000
```

SAM Local returns notification candidates in dry-run mode and skips DynamoDB/SNS writes. The UI updates immediately and sends snapshot requests in the background.

## AWS resources in the SAM template (not deployed)

API Gateway REST, Lambda, an on-demand DynamoDB table with 7-day TTL, and an SNS topic. The Lambda has scoped `sns:Publish` and DynamoDB permissions. No email address is baked into the template. After an approved deployment, add an SNS email subscription in the AWS Console and confirm the inbox subscription before expecting delivery. SMS is intentionally omitted to avoid per-message cost.

No resources are deployed here. Obtain explicit approval and review region, topic subscription, costs, and demo data labeling before deployment.
