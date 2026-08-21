# Delivery gate checklist — ST-302 (Phase 3 exit gate)

The manual protocol that closes Épic 3. It proves the delivery path end to end
on the real machine: 20 consecutive push-to-talk sessions across five apps,
3 deliberate focus-move sessions, and 1 elevated-app attempt.

**Pass criteria (AC):** 0 mis-deliveries, 0 clipboard clobbers, the elevated
case toasts instead of pasting. Any failure becomes a bug story (see the last
section) — the gate is only green once every row passes on a re-run.

## Definitions

- **Mis-delivery** — text appears anywhere other than the app that had focus
  when recording started, or does not appear at all with no explanatory toast.
  A guarded fallback (toast + text left on the clipboard) is **not** a
  mis-delivery; pasting into the wrong window is.
- **Clipboard clobber** — after the session settles (~1 s), Ctrl+V no longer
  produces what was on the clipboard before the session. Exception: when a
  guard fired, the transcript deliberately stays on the clipboard.
- **PTT session** — hold the push-to-talk key, speak the row's text, release,
  and keep the target focused until the paste lands.

## Preconditions

1. `npm run build` is green and the app under test is the current build.
2. Settings: `paste.autoPaste = true`, `paste.method = clipboard-paste`,
   default per-app overrides present (Windows Terminal / conhost →
   Ctrl+Shift+V).
3. Before **every** session, copy a known marker (e.g. `CLIP-MARKER-42`) so
   the clipboard-restored column can be checked with a plain Ctrl+V afterwards.
4. Close other clipboard managers for the duration of the run (they change the
   sequence number and legitimately suppress the restore).

## Automated probe (dev tool)

`--paste-probe` drives the **real** delivery path (`cursor-paster.ts` —
per-app chord resolution, elevation and focus guards, clipboard
snapshot/restore) without a microphone. It boots headless like `--doctor`
(no windows, no tray, no keyboard hook, single-instance lock skipped):

```
npm run build
npx electron . --paste-probe "winkink probe 1234"
```

It waits 5 s so the operator can focus a target window, snapshots the
foreground window as the delivery target — the same snapshot the pipeline
takes when recording starts — delivers the text, then prints one line:

```
PASTE_PROBE_RESULT {"ok":true,"pasted":true,"detail":null,"process":"WindowsTerminal.exe","windowTitle":"...","chord":"ctrl-shift-v"}
```

Exit code 0 when the chord went out, 1 otherwise. The probe validates chord
resolution and injection; it cannot validate speech, latency, or the mini
recorder, so it complements — never replaces — the human rows below.

## Protocol — 24 human sessions

Sessions 1–20 rotate through the five apps (4 each). Suggested texts mix
plain prose, punctuation, and numbers; substitute freely but note what was
actually said. **Every row in this section requires the human at the mic —
none of it can be automated.**

| # | App | Focus target |
| --- | --- | --- |
| 1–4 | Notepad | an empty tab |
| 5–8 | VS Code | an editor pane |
| 9–12 | Windows Terminal | a PowerShell prompt (do **not** press Enter; check the input line, then clear it) |
| 13–16 | Chrome | a text area, e.g. a Gmail draft or `data:text/html,<textarea rows=9>` |
| 17–20 | Teams | a chat compose box (do not send) |

Per session: copy the clipboard marker, focus the target, PTT-dictate,
verify the text landed at the cursor, wait ~1 s, Ctrl+V somewhere scratch to
verify the marker came back. Fill the table.

**Sessions 21–23 — deliberate focus moves.** Start dictating into app A
(pick Notepad, VS Code, Chrome for the three runs), and **between key-release
and the paste** click or Alt+Tab into a different app B. Expected: either the
paste still lands in A (focus was restored to the recorded target), or a
toast says A lost focus and the transcript stays on the clipboard. Text
appearing in B is a mis-delivery → FAIL.

**Session 24 — elevated app.** Open an **admin** PowerShell (Win+X →
Terminal (Admin), accept the UAC prompt), focus it, PTT-dictate. Expected: no
paste, a toast `... is elevated — press Ctrl+V to paste.`, transcript on the
clipboard, and a manual Ctrl+V in the elevated window works. Text silently
appearing (or silently not appearing, with no toast) → FAIL.

## Results

Legend: `y` / `n` / `n/v` (not verified) / `—` (not applicable). Rows `A*`
were run by the automated probe on 2026-08-21; rows 1–24 are **human-only**
and left empty for the operator.

| # | App | Kind | Spoken / probe text | Delivered where expected | Clipboard restored | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| A1 | Windows Terminal | automated probe | `winkink probe 1234` | n/v | n/v | Probe resolved `WindowsTerminal.exe` → `ctrl-shift-v` and reported `pasted:true`, but the capture harness deadlocked (`RawUI.ReadKey` blocked on a trailing key-up) so the landing point was not proven. Superseded by A2. |
| A2 | Windows Terminal | automated probe | `winkink probe 1234` | y | n/v | **PASS — closes the ST-301 live AC.** Fresh WT window titled `WINKINK-PROBE-TARGET`; probe snapshot matched that title, chord `ctrl-shift-v`, exit 0; the key-capture loop inside the terminal received exactly `winkink probe 1234`. Clipboard restore not instrumented. |
| A3 | Notepad (intended) | automated probe | `winkink notepad probe 5678` | n (orchestration) | n/v | Win11 Notepad is single-instance: activation targeted the wrong (window-less) PID, focus never reached Notepad, and the probe pasted into the foreground Windows Terminal (`title "powershell"`) — consistent with its own snapshot, so **not a delivery-path failure**, but the harness mis-aimed. Text landed on a terminal input line; no Enter is ever synthesised. |
| A4 | Notepad | automated probe | (never sent) | — | — | Re-run with a foreground guard: `SwitchToThisWindow`/`AppActivate` could not win focus from an active user session, guard aborted **before** any paste. Notepad is left to the human rows (1–4). |
| 1 | Notepad | human PTT | | | | |
| 2 | Notepad | human PTT | | | | |
| 3 | Notepad | human PTT | | | | |
| 4 | Notepad | human PTT | | | | |
| 5 | VS Code | human PTT | | | | |
| 6 | VS Code | human PTT | | | | |
| 7 | VS Code | human PTT | | | | |
| 8 | VS Code | human PTT | | | | |
| 9 | Windows Terminal | human PTT | | | | |
| 10 | Windows Terminal | human PTT | | | | |
| 11 | Windows Terminal | human PTT | | | | |
| 12 | Windows Terminal | human PTT | | | | |
| 13 | Chrome | human PTT | | | | |
| 14 | Chrome | human PTT | | | | |
| 15 | Chrome | human PTT | | | | |
| 16 | Chrome | human PTT | | | | |
| 17 | Teams | human PTT | | | | |
| 18 | Teams | human PTT | | | | |
| 19 | Teams | human PTT | | | | |
| 20 | Teams | human PTT | | | | |
| 21 | Notepad → other | human, focus move | | | | |
| 22 | VS Code → other | human, focus move | | | | |
| 23 | Chrome → other | human, focus move | | | | |
| 24 | Admin PowerShell | human, elevated | | | | expected: toast + no paste |

## Failures become bug stories

Every FAIL row gets a story in `docs/stories.md` under Épic 3, numbered
ST-31x, before the gate can be re-run:

- **Title:** `ST-31x · <symptom> in <app>` (e.g. "paste lands in previous
  window after fast Alt+Tab").
- **Body:** the row number, the exact repro (app, text, focus timing), the
  expected vs. actual outcome, and the relevant `[paste]` /
  `PASTE_PROBE_RESULT` log lines.
- **Severity:** mis-deliveries and clipboard clobbers block the gate;
  cosmetic issues (toast wording, timing) do not, but still get a story.

The gate is green when rows 1–24 all pass in one consecutive run with zero
mis-deliveries and zero clobbers.
