## Why

Learning bass parts for a band needs two things at once: a tab you can trust, and the actual
recording to play along to. Today neither tool provides both. Songsterr plays the tab against a real
YouTube recording, but its tabs are crowdsourced and can be wrecked by any editor. Ultimate Guitar
Pro has official, staff-maintained tabs that stay correct, but you can only practise against its
synth playback, which sounds nothing like the record.

TabSpot connects the two halves that already exist: the official UG Pro tab on screen, and the real
recording in a Spotify Premium account that is already paid for. It exists so the Songsterr
experience can be had without giving up the tab quality that motivated the move to UG Pro.

## What Changes

This is a greenfield project. Everything below is new.

- Link a specific Spotify track to a specific UG Pro tab page, chosen by hand rather than guessed
  from title and artist.
- Persist that link so a tab opened tomorrow is still paired with its recording.
- Activate per page: a tab with a linked track is active; a tab without one stays dormant and leaves
  UG's behaviour completely untouched.
- Replace UG's synth playback with the linked recording — the Spotify track is the only audio.
- Start the tab animation and the recording together from **any** position in the tab, not only from
  the first bar, and do so reliably across the dozens of stop/start cycles a practice session
  involves.
- Let the alignment be corrected by hand when it lands wrong, and remember the correction.
- Hear the recording in the key the band actually plays the song in, set once per song and
  remembered — without that shift disturbing the timing the alignment depends on.

Explicitly **not** in this change, and recorded as later phases:

- Keeping the tab and recording aligned *through* the song rather than only at the moment of
  starting.
- Playback speed control with the recording following.
- Section looping with the recording following.
- Accommodating alternative *tunings* (the instrument tuned down, drop tunings, and so on).
  `key-matching` covers the band playing a song in a different **key** from the record — a different
  arrangement decision — not the bass being tuned differently. The two are separate problems and
  only the former is in scope.

## Capabilities

### New Capabilities

- `tab-track-linking`: pairing a UG Pro tab with a chosen Spotify track, persisting that pairing,
  and the resulting dormant/active state of the tool on any given page.
- `synchronized-playback`: starting tab animation and recording playback together from an arbitrary
  position in the tab, and muting UG's own synth so the recording is the only audio.
- `alignment-calibration`: manual adjustment of where a tab position maps to a point in the
  recording, and persistence of those corrections.
- `key-matching`: hearing the recording in the band's key rather than the record's, fixed per song,
  under the constraint that shifting the key must not alter the timing.

### Modified Capabilities

None — no existing specs.

## Impact

- **New codebase.** No existing code, no existing specs, no history. The repository currently
  contains only OpenSpec scaffolding.
- **Platform, language, frameworks, storage and packaging are all undecided** and deliberately left
  open by this proposal. The Product Owner's initial instinct was a Chrome extension; that is
  recorded as an instinct to be tested during design, not as a requirement.
- **External dependencies (fixed constraints).** Ultimate Guitar Pro (`tabs.ultimate-guitar.com`,
  paid Pro account) is where tabs live and will not be replaced. Spotify Premium is the source of
  the recordings. Both are third-party surfaces outside the project's control.
- **Single user.** Built for one person on their own machine. No sharing, no accounts, no
  multi-user concerns.
- **Principal risk.** Starting from an arbitrary bar requires a dependable map from position in the
  tab to position in the recording, which assumes the tab's tempo matches what the band actually
  played. Songs with tempo changes or ordinary human looseness will stress this, and error grows the
  further into the song playback begins. The Product Owner accepted this risk rather than scoping
  around it. One mitigation is held in reserve: accumulating per-section corrections instead of
  relying on a single song-wide tempo map.
- **Secondary risk — key shifting versus timing, largely retired.** `key-matching` is a must-have,
  and the means of shifting a recording's pitch may not be under this project's control. The Product
  Owner accepts a solution where a separate pitch-shifting tool is used alongside TabSpot rather
  than TabSpot doing it, conditional on that tool preserving the recording's timing.

  That condition is supported by direct evidence rather than assumption: the Product Owner has used
  a browser plug-in named Transpose together with Songsterr for years, shifting the key of the
  YouTube recording Songsterr syncs its tab cursor to, without the synchronisation breaking. That is
  materially the same arrangement TabSpot needs — a tab following an externally pitch-shifted
  recording — so the mechanism is known to preserve timing.

  The residual unknown is narrower: whether that plug-in, or an equivalent, reaches Spotify's
  playback the way it reaches YouTube's. **That is the open question for design.** Transpose remains
  a lead to evaluate, not a decision already taken.
- **Assumption to confirm.** TabSpot is scoped to the key of the *recording*. Transposing the tab
  itself is treated as an existing Ultimate Guitar Pro feature that the user sets independently.
  TabSpot does not keep the two in step.
