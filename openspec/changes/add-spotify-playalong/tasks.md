## 1. Spike — answer the blocking unknowns before building

Throwaway code. The goal is knowledge, not a foundation. Nothing here survives into the extension.
If group 1 cannot be completed, stop and revisit `design.md` — TabSpot needs a different shape.

- [x] 1.1 Load a minimal unpacked MV3 extension into a UG Pro tab page and confirm a content script
      can reach the page's own JavaScript context
- [x] 1.2 Determine whether UG Pro's player exposes play and stop events, by any means (page objects,
      DOM mutation, or otherwise) — record what was found and how
- [x] 1.3 Determine whether the player exposes a current position, and whether it is expressed as
      elapsed time or as a bar/beat location (decides `design.md` decision 7)
- [x] 1.4 Determine whether UG's synth output can be silenced without silencing the page entirely
- [x] 1.5 Determine whether the tab's tempo data is reachable, as the fallback for 1.3
- [ ] 1.6 Prove the Spotify Web Playback SDK can be injected into and run inside a UG Pro tab page,
      and measure the precision of its `player.seek()` — latency, accuracy and variance (decides
      `design.md` decision 6, re-aimed by ADR-0004)
- [ ] 1.7 Confirm the external pitch shifter's Tab Capture mode shifts the SDK's audio in the UG tab
      page and preserves timing, and that it coexists with TabSpot driving that page (ADR-0004) —
      Tab Capture on UG's own synth is already confirmed working by the Product Owner
- [ ] 1.8 Write the findings into `design.md`, closing open questions 1–4 and confirming or revising
      decisions 6 and 7

## 2. Project setup

- [ ] 2.1 Initialise a WXT project with TypeScript, targeting Chromium MV3
- [ ] 2.2 Configure the manifest: content script matching `tabs.ultimate-guitar.com`, and the
      permissions established as necessary by group 1
- [ ] 2.3 Verify the development loop — build, load unpacked, hot reload against a live UG tab page
- [ ] 2.4 Add linting and formatting, and a check command that runs them with the TypeScript compiler

## 3. UG interop module

All Ultimate Guitar interaction is confined here, so that breakage caused by UG changing its player
is localised and diagnosable (`design.md`, Risks).

- [ ] 3.1 Define the typed interface this module presents to the rest of TabSpot: play/stop events,
      current position, synth muting
- [ ] 3.2 Implement play/stop detection using the mechanism found in 1.2
- [ ] 3.3 Implement position reading using the mechanism found in 1.3
- [ ] 3.4 Implement synth muting using the mechanism found in 1.4
- [ ] 3.5 Make failure explicit — when UG's shape is not what the module expects, surface it rather
      than failing silently mid-practice

## 4. Spotify control module

- [ ] 4.1 Implement Spotify authorisation for a single user
- [ ] 4.2 Implement play, stop, and seek via the Web Playback SDK player hosted in the UG tab page,
      using the mechanism proven in 1.6 (ADR-0004)
- [ ] 4.3 Implement track search and selection, for the user to pick a recording by hand
- [ ] 4.4 Surface playback failure, including the recording being unavailable
      (`synchronized-playback`: "Failure to play the recording is visible")

## 5. Storage

- [ ] 5.1 Define the per-song record: linked track, alignment correction, key offset
- [ ] 5.2 Implement `chrome.storage.local` persistence keyed on the UG tab's identity derived from
      its URL
- [ ] 5.3 Implement read on page load and write on change

## 6. Capability — tab-track-linking

- [ ] 6.1 Inject TabSpot's panel into a UG Pro tab page
- [ ] 6.2 Implement linking a chosen Spotify track to the current tab, with no automatic matching
- [ ] 6.3 Implement replacing and removing a link
- [ ] 6.4 Implement dormant state — an unlinked tab leaves UG's behaviour, including its synth,
      entirely untouched
- [ ] 6.5 Verify a pairing survives a browser restart

## 7. Capability — synchronized-playback

- [ ] 7.1 Implement the position mapping from `design.md` decision 7
      (`spotify_time = ug_time × rate + offset`)
- [ ] 7.2 Start the tab and the recording together from the first bar, on a single action
- [ ] 7.3 Start them together from an arbitrary bar
- [ ] 7.4 Stop both together
- [ ] 7.5 Mute UG's synth while an active tab is playing, and only then
- [ ] 7.6 Verify repeated stop/start cycles from varying positions each align as reliably as the
      first — this is the requirement that makes TabSpot usable rather than a demonstration

## 8. Capability — alignment-calibration

- [ ] 8.1 Implement a control for adjusting the alignment during playback
- [ ] 8.2 Implement two-point calibration deriving both `offset` and `rate`
- [ ] 8.3 Persist corrections per song and apply them on subsequent starts
- [ ] 8.4 Verify corrections are independent between songs

## 9. Capability — key-matching

- [ ] 9.1 Implement setting and storing a per-song key offset in semitones
- [ ] 9.2 Apply the offset through the external pitch shifter's Tab Capture mode, per ADR-0004 —
      TabSpot does not process audio itself
- [ ] 9.3 Verify that shifting the key leaves timing untouched: start mid-song with an offset set and
      confirm alignment is no worse than without one
- [ ] 9.4 Verify no shift is applied when a song has no offset set

## 10. Validation against the success test

- [ ] 10.1 Set up a song end to end: link, calibrate, set key — for example Hotel California in Am
- [ ] 10.2 Use TabSpot for a full practice session and record where it broke down
- [ ] 10.3 Confirm the success test in the Product Owner's words: a song learned against the real
      record, with the tab correct
