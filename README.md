# LiftLog

An offline-capable workout tracker for the iPhone Home Screen.

**Use the app:** https://knappy-boy.github.io/workout/

Open that address in Safari, choose **Share → Add to Home Screen**, then open the
Home Screen icon. While online, wait until **Settings → Offline access** says the
app is ready before trying an offline launch.

Workouts, unfinished sets, exercise notes, routines and bodyweight entries stay
in that browser's storage on that device. They are not uploaded to GitHub or shared
with other visitors. A new installation starts empty: create exercises in Library
or from the workout exercise picker, and optionally build routines in Library.
There is no account or automatic sync between devices. Do not clear website data
or remove an existing installation as an update procedure. Export an occasional
JSON backup for recovery from a lost phone or cleared storage.

## Interrupted workouts

While an edit to an existing workout is saving, LiftLog keeps a temporary
checkpoint of that workout in local browser storage when available. A successful
save clears the checkpoint. On reopening, LiftLog can recover edits less than
24 hours old if the unfinished workout, saved version and restore generation
still match. It skips active writers when browser locks are available and
leaves conflicting edits alone. The recovery copy stays on this device.
Keep a JSON backup for longer-term recovery.

## Upgrading the original app

Keep using the existing address and Home Screen icon. Finish any workout in the
original app and close its open windows before the first upgrade. LiftLog imports
the original local data once into its durable store and retains the original bytes
as a recovery copy. It does not require importing a backup on each update.

If your original app has records but the updated app appears empty, stop before
logging or restoring anything. Check that you opened the original Home Screen
icon at the original address; Safari and installations can have separate stores.
Use the saved JSON backup if recovery is needed.

Later updates download when the app is open online. The downloaded release is
validated and waits for active workouts, editors and pending writes to finish
before activating. See [UPDATE-RELIABILITY.md](UPDATE-RELIABILITY.md).

## Versions and development

The original implementation is preserved at commit
`6f9a83a8e0279e2f49a3f6357e30b1f3c56a7a63` and the `archive/v1-original` branch.
That branch is a code archive; only `main` is published to GitHub Pages. Reverting
to the original code is not a complete data rollback: its old storage view will
not contain workouts saved by the new version. Export current data before any
recovery or rollback work.

This release contains the production application only. The temporary phone
preview and comparison site's fictional histories and diagnostics are separate.
`test-data.json` is an existing synthetic test fixture; the application never
loads it. No personal workout backup belongs in this repository.

To validate changes locally, use Node.js 18 or newer:

```sh
npm ci
npm run check
npm test
```

GitHub Pages currently publishes the repository root on `main`. Publishing the
complete commit updates the existing website. Add every required runtime file to
the marked asset array in `sw.js`; the updater derives versions from actual file
contents. There is no manual cache-version bump or phone reinstallation step.

See [RELEASE.md](RELEASE.md) for the implemented features and phone acceptance
checklist.

## CSV analysis export

CSV keeps its original 15 set columns first, then adds workout/routine/exercise IDs,
exact saved start/finish strings, measured duration, type, muscle and equipment.
Entries omitted from an old workout's order are included. Subsequent tables give
one row per workout, routine averages, then the existing bodyweight readings.
Raw weights remain kilograms regardless of the display setting. Formula-leading
text is escaped. JSON backup and restore format is unchanged.

Workout totals count completed sets (including cardio) and strength reps. External
volume is raw kg × reps. Bodyweight, assisted and weighted volumes estimate effective
load from each set's saved bodyweight snapshot. They use bodyweight, bodyweight minus
assistance, or bodyweight plus added weight. Assistance kilograms are never treated
as lifted load. Per-mode estimates remain separate, with an explicitly labelled
combined total that includes estimates. If any completed strength set lacks a
required load/snapshot, its mode and combined total are blank, with a missing-load
count. Recorded zero remains zero.

Durations use valid start/finish date-times, including minute-precision, local and
offset ISO times. Date-only, absent, reversed or invalid intervals stay blank.
Routine means use only measured intervals, averaging raw durations before rounding
to at most two decimal places. Zero duration is included. Stable routine IDs group
renames together. Legacy name-only workouts stay separate and unlabelled/Freestyle
workouts share their own group. Missing IDs/timestamps are not invented.

## Gyms

The Gyms tab displays attendance at Greenwich and Greenwich Movement for
approved devices only. Workouts remain usable without pairing or an internet
connection. When paired, opening the tab, returning to it, reconnecting or
pressing refresh requests a snapshot. Check the observation or last-check
time to see how recent the count is.

### Approve a device

1. The owner opens Account → Devices on the private attendance Site, labels
   the intended device and selects Create Code.
2. Share the code privately. It can be redeemed once within 10 minutes.
3. In the browser or Home Screen app you actually use, open Gyms, paste the
   code and tap Approve Device. Never enter a membership PIN into LiftLog.
4. Repeat for each separate browser profile. Approval starts at 180 days.
   Opening Gyms or tapping refresh successfully keeps approval valid for at
   least 60 more days. For example, use on day 170 extends access to day 230.
   Automatic reads, workout logging and failed requests do not renew access.
   After expiry, ask for another code.
   Safari and the iPhone Home Screen app can have separate storage.

Use Remove Device Access to unpair without affecting workouts. The owner can
also revoke a lost device from Account → Devices. If unpairing during an
outage, revoke the device on the owner Site too. Revocation blocks subsequent
reads. An already displayed reading can remain visible until the next check.

### Privacy and chart behaviour

The gateway verifies the one-time code and issues a revocable bearer token.
Only this attendance credential and its expiry are saved in a separate
browser storage entry. A browser that disallows persistent storage may need
a new code on the next visit. Treat the browser profile as trusted. Scripts
running on the same Pages origin can access its storage. Keep other projects
on that origin trusted too. Codes, tokens, secrets and real counts do not
belong in source control, URLs, workout backups, CSV files or offline caches.

The chart uses London time. The solid line shows recorded observations
and the dashed line shows hourly predictions. Missing samples create gaps.
Drag to inspect or use the arrow keys, Home, End and Escape. A data table is
available to screen readers.

Before releasing, verify the protected gateway from the Pages origin. An
unapproved request must return 401 and a paired browser must be able to read
both gyms. Test single use, expiry and revocation. These client files do not
enable collection schedules or change Site access.

### Ten-minute collection

From 15:00 London time on 1 January 2027, LiftLog keeps one genuine reading per
gym in each ten-minute interval. Earlier quarter-hour observations retain their
original timestamps and intervals. A full hour now needs six distinct readings.
Forecasts remain hourly. All observations for an hour count as one week of evidence.

An authorised timer can ask the gateway to check both gyms. GitHub Actions
provides two further opportunities per interval at minutes 03 and 08, then every
ten minutes. An early transient failure can retry once in the same interval
using a fresh job identity. The private collector skips gyms already recorded.
An approved app visit can also fill missing readings for both gyms. Neither
the timer nor the GitHub runner receives membership details or counts.

The owner Site's history section shows current coverage and up to 24 completed
hours. GitHub can delay or drop jobs. To recover a missing reading in the
current interval, run **Collect attendance** on main and confirm both
observations privately. Past gaps stay empty. Keep the owner Site private
and the old AI collector paused. Earlier app versions can continue to request
quarter-hour or hourly history.

Run `python3 .github/tests/collector.py` to test the workflow offline.
