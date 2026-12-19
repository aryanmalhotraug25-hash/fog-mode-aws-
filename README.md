# Fog Mode — Railway Connection Risk Simulator

**Live demo:** [https://fog-mode-aws.vercel.app/](https://fog-mode-aws.vercel.app/)

Fog Mode is a browser-based simulator for exploring how synthetic train delays and stale status updates can affect a rail connection. It is a project demo, **not a live railway tracker**: it does not fetch actual train times, platforms, delays, or railway status.

## Run locally on Windows

1. Download or extract the project folder to your computer.
2. Open PowerShell in the project root—the folder containing `index.html` and `app.js`.
3. Start Python's local web server:

   ```powershell
   py -m http.server 5500
   ```

4. Open [http://127.0.0.1:5500/](http://127.0.0.1:5500/) in your browser.
5. To stop the server, return to PowerShell and press **Ctrl+C**.

Run it through the local server rather than opening `index.html` directly. The browser fetches the synthetic scenario file, and browsers restrict that request when the page is opened as a `file://` URL.

## Using the simulator

1. Select **From**, **Change at**, and **To** stations from the dropdowns.
2. Enter the first service's scheduled arrival and the connecting service's departure. Train IDs are optional.
3. Enter transfer assumptions in minutes: platform walk, boarding cut-off, and safety margin.
4. Choose a disruption pattern, then select **Play simulation** or advance using **Step**.
5. Review the connection status, alert-policy dry run, timeline, and Decision Lab alternatives.
6. Choose **Replay from start** for a newly randomized synthetic update stream.

Each run is randomized, so results can differ between runs. The alternative connection times are what-if estimates, not actual timetables.

## What the demo includes

- Editable route and service-time inputs with Indian station names and codes.
- Synthetic clear, cascading-delay, dense-fog, recovery, and patchy-update patterns.
- Transfer slack and connection-risk calculations using the three transfer components.
- A Decision Lab comparing the entered connection with two hypothetical later options.
- An explainable alert-policy **dry run** for stale updates and worsening connection risk, with repeat previews suppressed.
- A responsive interface with separate CSS, Playfair Display typography, and an attributed Vande Bharat photo.

## Data, privacy, and AWS status

- All train events are synthetic. The app does not connect to Indian Railways or another live data provider.
- The current local and Vercel browser demo calculates its replay in JavaScript and loads scenario templates from `backend/scenarios.json`.
- The SNS panel is a preview only. **No SNS email or SMS is sent.**
- AWS SAM/Lambda/API Gateway/DynamoDB/SNS backend code is scaffolded in `backend/`, but AWS resources have not been deployed and the browser demo does not call that backend.
- No API key is needed to run the local simulator.

## Project layout

```text
index.html                 Page structure and inputs
styles.css                 Layout and visual design
app.js                     Browser simulation and decision logic
assets/vande-bharat.jpg    Hero image
backend/scenarios.json     Synthetic scenario templates
backend/src/               Optional, undeployed SAM backend source
backend/template.yaml      Optional, undeployed SAM infrastructure template
```

## Photo attribution

“Solapur Vande Bharat Express at Thane railway station” by Pavan Kumar (uploaded by Harshul12345), Wikimedia Commons, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). [Source page](https://commons.wikimedia.org/wiki/File:Solapur_Vande_Bharat_Express_at_Thane_railway_station.jpg).
