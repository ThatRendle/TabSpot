## ADDED Requirements

### Requirement: The recording is heard in the key the band plays

Songs are not always played in the key they were recorded in — a song may sit better for the singer a
tone down, and the band's arrangement then differs from the record for good. TabSpot SHALL let the
user specify, per song, the interval by which the paired recording must be shifted so that what they
hear matches what the band plays.

The required outcome is that the recording is heard in the band's key. **How** the shift is achieved
is deliberately unspecified: TabSpot performing it directly, TabSpot cooperating with a separate
pitch-shifting tool, or the user operating such a tool alongside TabSpot are all acceptable, provided
the timing constraint below holds.

#### Scenario: Setting a song's key offset

- **WHEN** the user specifies a key offset for an active tab
- **THEN** the paired recording is heard shifted by that interval

#### Scenario: The offset is remembered

- **WHEN** the user opens a tab whose key offset was set in an earlier session
- **THEN** the recording is heard in the band's key without the offset being set again

#### Scenario: Offsets are per song

- **WHEN** the user sets a key offset for one song
- **THEN** the key of other linked songs is unaffected

#### Scenario: No shift by default

- **WHEN** a song has no key offset set
- **THEN** the recording is heard in its original key

### Requirement: Changing the key SHALL NOT change the timing

Pitch and duration are coupled in the naive approach to shifting audio — playing a recording faster
or slower changes both. That is unacceptable here, because it would invalidate the mapping from
position in the tab to position in the recording and break playback starting from an arbitrary bar.
Whatever performs the shift SHALL preserve the recording's timing.

#### Scenario: Starting mid-song in a transposed key

- **WHEN** the user starts playback from a bar part-way through a song that has a key offset set
- **THEN** the recording begins at the point corresponding to that bar, as it would with no offset
- **AND** the alignment is no worse than it is without the offset

#### Scenario: A shifting mechanism that alters timing is not acceptable

- **WHEN** a means of shifting the key alters the recording's duration or tempo
- **THEN** it does not satisfy this capability
