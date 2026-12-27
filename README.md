# Late Again

![Late Again](preview.jpg)

A tiny live model of every city bus in London, Ontario, and a record of how late each route really runs.
It is not a trip planner. It is unofficial and is not run or endorsed by London Transit.

## Run it

Needs Node 24 or newer. There is nothing to install.

```
npm run record   # terminal 1: the only process that polls the feeds, writes data/late.db
npm start        # terminal 2: http://127.0.0.1:4173
npm test
```

The recorder and the website are separate so you can restart the site without losing a minute of history.
The recorder refuses to start if another one is already running on the same database.
`PORT` and `HOST` change where the site listens.

To stop a background recorder, use the pid in the first line of `data/recorder.log`:
`Stop-Process -Id <pid>` in PowerShell, or `kill <pid>`.

## What "late" means

London Transit's feed gives predictions, not arrivals, so the recorder works arrivals out itself.

1. **An arrival is the bus's GPS track reaching the stop.** Each position is snapped to the trip's route shape.
   When two reports up to 90 s apart fall on either side of a point 20 m before a stop, the time in between is interpolated.
2. **Longer gaps use the feed's last prediction**, but only for gaps up to 10 minutes, and only if the prediction falls inside the gap. Otherwise nothing is recorded. The `source` column says which was used.
3. **Lateness = arrival minus timetable.** Timetable times count from noon minus 12 hours in America/Toronto, so `25:10:00` is 1:10 am on the next calendar day but still belongs to the previous service date.
   The feed dates trips that start after midnight by the calendar instead, so the recorder moves them back a day.
4. **One row per trip, stop visit and service date.** That is the primary key, and the first arrival wins.

Why not just save the feed's predictions? In nine minutes of samples taken while building this, 70% of predictions for already-passed stops kept changing afterwards, usually by up to 75 s and sometimes by several minutes. The GPS arrivals agree with the last prediction to a median of 17 s, with the middle half between 1 and 32 s.

**Zero delays.** `delay: 0` is what the feed sends for trips no bus has started, so trips without a live bus are ignored, and a bus still at its first stop shows as waiting. Once a bus is moving, zero nearly always appears at timepoints, where early buses are held until the scheduled time. There it does mean "expected on time". A stop with no arrival data is "no data", never "on time".

**Left out of the averages:** first stops (buses lay over there), skipped stops, positions more than 60 m off the route, GPS jumps, trips missing from the timetable, and delays outside −20 to +90 minutes.

**Small samples are held back.** An average needs at least 5 trips and 20 arrivals. Trips matter more, because one late trip makes dozens of late arrivals. Every figure shows its sample size.

**Never showed up.** A timetabled trip counts as missing when no bus reported running it by an hour after its scheduled end. It is only judged if the recorder was watching from start to finish, with no hole over 5 minutes, and the same rule applies to trips that did come, so gaps in the recording cannot tilt the share. On the first evening 433 of 434 trips were seen, and the feed had marked the other one cancelled.

### Limits

- **Recording began on the evening of December 23, 2026.** Until it has run through a few normal term weeks it says nothing about normal service. The page says so while there are fewer than 14 days.
- Buses that never came are counted separately and are not in the lateness averages. A bus with a broken tracker looks the same as a bus that never came.
- An early arrival at a timepoint counts as early even if the bus then waits, which pulls averages down a little.
- Averages weight every stop arrival equally, so long trips count for more.
- Detours of more than 60 m go unmeasured. Accuracy is roughly ±30 s, because buses report about every 30 s.
- If the recorder was off, there is a hole. Nothing is filled in.
- The live scoreboard uses the feed's own prediction for each bus's next stop. Receipts use recorded arrivals.

## What's coming to a stop

Tap a street lamp (zoom in first) or a stop name on a bus's card. Pulsing waves mean a bus is on that trip right now and the time is London Transit's own prediction. Grey is only the timetable. "Should be out, but no bus on the tracker" means the trip should have started at least 5 minutes ago and no bus has reported running it. If live data stops, everything falls back to the timetable and says so. The live-versus-timetable idea comes from the Transit app.

## The map

Bus size is exaggerated so you can see them. Tapping a bus follows it until you move the map.

Buses are drawn about 75 seconds behind real time so they can glide between two real reports instead of being guessed forward. If a bus stops reporting it stops moving, and it fades after 5 minutes. Bus routes are the published route shapes and street lamps are real stops.

Everything else on the ground is real too: 116,000 buildings, the river, parks, streets and paths, from [OpenStreetMap](https://www.openstreetmap.org/copyright) (© OpenStreetMap contributors, ODbL). Purple is Western and other colleges, pink is residences, teal is hospitals. Two things are estimated: the height of buildings nobody has tagged with a floor count, and single trees inside a wood.

The map files in `public/map/` are already built. To refresh them, delete `data/osm/` and run:

```
node tools/fetch-osm.mjs
node tools/build-map.mjs
```

## Data and terms

Data: London Transit open data, under its [Terms of Use](https://www.londontransit.ca/open-data/ltcs-open-data-terms-of-use/) (read December 23, 2026). They allow copying, adapting and publishing, including commercially. They do **not** allow using London Transit's names, crests, logos or official marks, or suggesting official status or endorsement. Credit is optional but encouraged, and is in the page footer. The data comes with no warranty. The terms give no rate limit; this polls positions every 20 s, trip updates every 60 s, alerts every 5 min and the timetable daily, and backs off on errors.

## Hosting it 24/7

The recorder must run all the time and keep its disk, so static or serverless hosting won't work. Any always-on machine will: the smallest VPS from most providers (usually a few dollars a month), or a Raspberry Pi at home. Check current prices.

- Run `recorder.js` and `server.js` as two services that restart on failure (systemd `Restart=always`, for example).
- Keep `HOST=127.0.0.1` and put a reverse proxy such as Caddy in front for HTTPS and rate limiting.
- Trip updates are about 5 MB each, so expect roughly 8 GB of downloads a day. Check the bandwidth allowance; most VPS plans include enough inbound traffic.
- Back up `data/late.db` with `sqlite3 late.db ".backup copy.db"`, not by copying the live file.
- A full weekday should add very roughly 100,000 to 200,000 rows. That is an estimate, so watch the file size in the first week. Statistics scan the table in a background thread every 5 minutes, at about 2 seconds per 2 million rows for each filter. The site stays responsive, but add a roll-up table once a refresh takes minutes.
