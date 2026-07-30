## ADDED Requirements

### Requirement: The user can correct the alignment by hand

Where a tab position maps to in the recording cannot be assumed correct. Recordings begin with
silence, count-ins, and intros; a tab's notated tempo need not match what the band actually played.
TabSpot SHALL let the user adjust the alignment themselves until the notes on screen match the notes
they hear.

#### Scenario: Nudging the alignment

- **WHEN** the recording is playing ahead of or behind the tab
- **AND** the user adjusts the alignment
- **THEN** the mapping between tab position and recording position shifts by that adjustment

#### Scenario: The adjustment takes effect on the next start

- **WHEN** the user has adjusted the alignment for a song and starts playback again
- **THEN** playback begins at the corrected point in the recording

### Requirement: Corrections are remembered

An alignment correction SHALL persist alongside the tab's link to its recording. A song is set up
once, not re-tuned on every visit.

#### Scenario: Returning to a calibrated song

- **WHEN** the user opens a tab whose alignment was corrected in an earlier session
- **THEN** playback uses the stored correction without the user adjusting it again

#### Scenario: Corrections are per song

- **WHEN** the user corrects the alignment of one song
- **THEN** the alignment of other linked songs is unaffected
