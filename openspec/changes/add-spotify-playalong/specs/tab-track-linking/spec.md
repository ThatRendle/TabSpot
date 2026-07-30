## ADDED Requirements

### Requirement: A tab is paired with a recording chosen by hand

TabSpot SHALL let the user link one Spotify track to the Ultimate Guitar Pro tab they are viewing.
The user chooses the track. TabSpot SHALL NOT infer or auto-select a track from the tab's title,
artist, or any other metadata, because the specific recording being learned matters — remasters,
live versions, and deluxe editions are different performances and only the user knows which one the
band plays.

#### Scenario: Linking a track to a tab

- **WHEN** the user is viewing a UG Pro tab with no linked track and chooses a Spotify track for it
- **THEN** that track becomes the recording paired with that tab
- **AND** the tab becomes active

#### Scenario: No track is ever chosen automatically

- **WHEN** the user opens a UG Pro tab that has never been linked
- **THEN** no track is selected on the user's behalf
- **AND** the tab remains dormant until the user links one

#### Scenario: Replacing a linked track

- **WHEN** the user links a different Spotify track to a tab that already has one
- **THEN** the new track replaces the previous one as the paired recording

#### Scenario: Removing a link

- **WHEN** the user removes the link from an active tab
- **THEN** the tab returns to being dormant

### Requirement: A pairing outlives the session that created it

A link between a tab and a recording SHALL persist. Returning to a tab on a later day SHALL find it
still paired, with no need to choose the track again.

#### Scenario: Returning to a linked tab later

- **WHEN** the user opens a UG Pro tab that was linked in an earlier session
- **THEN** the tab is active with the same Spotify track still paired to it

### Requirement: An unlinked tab is untouched

TabSpot SHALL activate per page. A tab with no linked track SHALL be dormant, and Ultimate Guitar
Pro SHALL behave exactly as it does without TabSpot present — including its own synth playback.

#### Scenario: Dormant on an unlinked tab

- **WHEN** the user plays a UG Pro tab that has no linked track
- **THEN** UG Pro plays its synth as normal
- **AND** TabSpot changes nothing about the page's behaviour
