## TrackXen PTZ

Controls a PTZ camera over VISCA: BirdDog P400 (Sony VISCA over IP, UDP 52381), PTZOptics (plain VISCA
over UDP 1259) and other VISCA-over-IP cameras. It needs nothing else: no BirdDog REST API, so it also
works with older P400 firmware.

When **TrackXen** runs and has this camera, the TrackXen buttons come alive (auto tracking,
profiles, status, STOP ALL...), and moves and preset recalls go through TrackXen. Close TrackXen and the
camera keeps working from Companion on its own.

### Setup

Add one connection per camera.

- **Camera IP address** and **VISCA**: Sony VISCA over IP for a BirdDog P400 or a Sony; plain VISCA over
  UDP for a PTZOptics. Leave the port at 0 for the usual one.
- **TrackXen PC address**: the PC TrackXen runs on, e.g. `192.168.1.5` (port 8090 unless given as
  `192.168.1.5:8090`). Leave it empty to use the camera without TrackXen.
- **Camera in TrackXen**: normally "The one with the same IP address", the camera TrackXen has at this
  connection's camera address.
- **TrackXen's PIN**: only when the PIN is switched on in TrackXen (Settings → System).
- **Move through TrackXen** (on by default): while TrackXen runs, pan, tilt, zoom and preset recalls go
  through TrackXen, so they are smoothed with the profile's Smoothness, tracking pauses or
  stops as set there ("Resume after a manual move"), and a recalled preset does what its preset
  action says. Off, the camera is always driven directly; TrackXen then still notices the move
  as a manual move.

### Buttons

The ready-made buttons (Presets) have everything set up: arrows, zoom, focus, camera presets 1-12 (and
saving them), speed, power, and the TrackXen buttons. A TrackXen button is greyed out while TrackXen
isn't running.

Move buttons (pan/tilt, zoom, focus) move while held: in a button of your own, put the move action on
press and the matching stop action on release.

Presets are counted from 1, like TrackXen and BirdUI (preset 1 is VISCA preset 0).

**Loop A ↔ B** starts and stops TrackXen's loop between two shots (set them on TrackXen's Loop tab):
the camera glides there and back, eased, pausing at each end; it lights up while looping. **Once
A → B** / **Once B → A** make a single move. A move button pressed meanwhile ends the loop.

### When TrackXen starts or stops

The module asks TrackXen every second. A move that started through TrackXen goes on directly if
TrackXen stops answering; TrackXen itself stops the camera if Companion stops sending (a lost release,
Companion closed). **STOP ALL** stops this camera directly too, with or without TrackXen.

### Status

- *Camera not answering VISCA*: the camera's address or VISCA setting, or the network.
- *TrackXen not running* / *does not have this camera*: TrackXen isn't open on that PC, or no TrackXen
  camera has this address (choose the camera in the connection's settings).
- *TrackXen asks for a PIN*: type TrackXen's PIN in the connection's settings.
