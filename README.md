# Planner

Personal planner for an 8-week consultant rota: week/fortnight focus view with copyable summary, month and year-at-a-glance views, leave booking by clinical session with quick wins and breaks, and structured workout planning (Motion, Home Gym, David Lloyd, Other) with a monthly Motion allowance.

Data is saved in the browser on each device (localStorage). To keep devices in step, turn on **Settings → Sync between devices**, which stores the data in a secret gist on your GitHub account (needs a classic token with the `gist` scope). **Settings → Backup** copies it manually.

Hosted with GitHub Pages: https://mattevans133.github.io/leave-planner/

## Rota sync (CLW)

`.github/workflows/rota.yml` runs `scripts/fetch_rota.py` five times a day. It reads the CLW work and leave calendars and saves a compact `rota.json` into the same secret gist the planner syncs with. The planner then shows theatre allocations, on-calls and rota leave. No rota data is stored in this repo.

Repository secrets needed (Settings → Secrets and variables → Actions): `CLW_WORK_URL`, `CLW_LEAVE_URL`, `GIST_TOKEN` (classic token with the `gist` scope) and `GIST_ID`.

## Structure

`index.html` is the whole app (styles, data model and views in one file). `sw.js` keeps a copy for offline use and always fetches the newest version when online.

## Fitness

`fitness/` is a second, separate app: a private training journal at https://mattevans133.github.io/leave-planner/fitness/. It uses the same GitHub key as Planner, keeps its data in its own secret gist (`fitness.json` and `health.json`), and reads planned workouts from the planner's gist without changing it. No personal data is stored in this repo.

`.github/workflows/fitness.yml` runs `scripts/fitness_sync.mjs` through the day. An iPhone Shortcut writes food, weight and workouts to `apple.txt` in the gist, which the app reads directly. The job keeps the longer history, and copies everything to Notion. It needs `GIST_TOKEN` and `NOTION_TOKEN`; the Notion connection needs read, update and insert content, with access to the Fitness database. The first run creates the gist from what Notion already holds.

## Logbook

`logbook/` is a third, separate app: an anonymised anaesthetic case log at https://mattevans133.github.io/leave-planner/logbook/. It works offline. Cases wait in the browser until there is signal, then go straight from the device to the Anaesthetic Logbook database in Notion. No cases are stored in this repo or in a gist.

It needs its own Notion connection with read, insert and update content, given access to the Anaesthetic Logbook (and CPD, for the app below) and nothing else. The key is pasted into the app on each device and stays in that browser. If a reply is lost, the app checks Notion before sending a case again, so patchy signal doesn't create duplicates.

## CPD Diary

`cpd/` is a fourth app: a CPD record at https://mattevans133.github.io/leave-planner/cpd/. It works like the Logbook: offline first, then straight from the device to the CPD database in Notion, using the same Notion key. Certificates, receipts and agendas (PDF or photo, up to 5 MB each) wait in the browser and upload with the entry. Reflections and files can be added later to entries already in Notion; anything changed in Notion meanwhile is never overwritten. No entries or files are stored in this repo or in a gist.

The **Evidence** tab in the same app saves other appraisal evidence (feedback, compliments, quality improvement) to a separate Appraisal evidence database, with the same key and offline queue. Files need a tick to confirm no patient can be identified. Incident and complaint entries take a reference number and reflection only, never a file.

The Logbook's **List** tab takes text scanned from a printed theatre list, splits it into cases and holds them on the device until each is completed and saved. Matching uses fixed rules on the device. The scanned text is never stored or sent, and text that looks like patient details is refused.

**Photograph list** reads a boxed part of a photo on the device with [Tesseract](https://github.com/naptha/tesseract.js) (Apache 2.0), stored in `logbook/ocr/v1/` and downloaded once. The photo is never stored or sent, and is discarded after reading. To change the reader, use a new version folder, because the old address is saved permanently on each device.
