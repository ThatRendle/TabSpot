## ADDED Requirements

### Requirement: One action starts the tab and the recording together

On an active tab, starting playback SHALL start both the tab animation and the paired Spotify
recording, aligned with each other. The user SHALL NOT have to start them separately or coordinate
them by hand.

#### Scenario: Starting from the beginning of a tab

- **WHEN** the user starts playback from the first bar of an active tab
- **THEN** the tab begins animating
- **AND** the paired recording begins playing from the point that corresponds to the first bar

### Requirement: Playback starts from any position in the tab

Starting playback SHALL work from an arbitrary position in the tab, not only from the beginning. The
position in the tab determines the point in the recording where playback begins. This is essential
rather than optional: parts are learned by working on the difficult passage, not by playing the song
from the top.

#### Scenario: Starting part-way through a song

- **WHEN** the user starts playback from a bar in the middle of an active tab
- **THEN** the recording begins playing from the point corresponding to that bar
- **AND** the tab animates from that same bar

### Requirement: Repeated stop and start behaves consistently

A practice session involves many stop/start cycles from many different positions. Every start SHALL
align the tab and the recording, not only the first start after opening the tab.

#### Scenario: Restarting from a different position

- **WHEN** the user stops playback and starts again from a different bar
- **THEN** the recording begins playing from the point corresponding to the new bar

#### Scenario: Stopping playback

- **WHEN** the user stops playback on an active tab
- **THEN** the recording stops as well
- **AND** the tab animation stops

#### Scenario: Many cycles within one session

- **WHEN** the user stops and starts playback repeatedly over the course of a practice session
- **THEN** each start aligns the tab and the recording as reliably as the first

### Requirement: The recording is the only audio

On an active tab, Ultimate Guitar Pro's own synth playback SHALL be silent. The user is playing
along to the record, and the synth is neither wanted nor useful alongside it.

#### Scenario: Synth silent while a linked recording plays

- **WHEN** playback starts on an active tab
- **THEN** the Spotify recording is audible
- **AND** UG Pro's synth produces no sound

### Requirement: Failure to play the recording is visible

If the paired recording cannot be played, TabSpot SHALL make that plain rather than animating the
tab in silence or against the synth, so the user is never misled about what they are hearing.

#### Scenario: The recording cannot be played

- **WHEN** the user starts playback on an active tab and the paired recording cannot be played
- **THEN** TabSpot indicates that the recording is unavailable
