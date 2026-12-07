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

The ready-made buttons (Presets) have everything set up; drag them onto the page. They share one look:
dark keys with a tint per category, short capital labels, and a key that switches something says so in
words and lights up when on (green: on or selected, blue: a preset or the loop, orange: the profile in
use, red: on air and STOP).

- **Pan/Tilt**: the arrows as a pad around HOME, STOP, speed down / the speed / up, Slow / Medium / Fast.
- **Zoom & focus**: zoom in/out, zoom speed, auto / manual / one push focus, near / far.
- **Presets** 1-16 (the last recalled one lights up) and **Save presets** 1-16.
- **TrackXen**: Auto tracking ON/OFF, the tracking status, the target, Clear target, On air ON/OFF and
  On air from vMix, Audio follow ON/OFF, Go to home, pan/tilt/zoom, STOP ALL.
  **TrackXen: profiles**: Profiles 1-5 with their names, and the one in use.
  **TrackXen: loop**: start/stop, once A → D / D → A, the loop's status.
- **White balance**, **Colour**, **Exposure**, **Picture** (below).
- **Dials (Stream Deck +)**: turn to change, press for the default: pan/tilt and zoom speed, zoom and
  focus a little per click, kelvin, red/blue gain, iris, shutter, gain, exposure compensation, sharpness,
  saturation, hue, brightness, contrast.
- **Camera**: power on, standby, whether the camera answers and whether TrackXen has it.

A TrackXen key is greyed out while TrackXen isn't running.

Move buttons (pan/tilt, zoom, focus) move while held: in a button of your own, put the move action on
press and the matching stop action on release.

Presets are counted from 1, like TrackXen and BirdUI (preset 1 is VISCA preset 0).

### Colour and picture

The categories **White balance**, **Colour**, **Exposure** and **Picture** have buttons for the camera's
picture settings, sent straight to the camera over VISCA (TrackXen isn't needed):

- **White balance**: Auto, Indoor, Outdoor, One push (+ *One push now*), ATW, Manual and Kelvin mode;
  3200 / 4300 / 5600 / 6500 K; kelvin up/down; red and blue gain up/down/reset (in Manual).
- **Colour**: saturation, hue, picture brightness and contrast up/down/default; black and white.
- **Exposure**: Full auto, Manual, Shutter priority, Iris priority, Bright; iris, shutter, gain,
  brightness and exposure compensation up/down; exposure compensation on/off; backlight.
- **Picture**: auto sharpness, sharpness up/down, WDR strength up/down, noise reduction Off / Low /
  Medium / High, anti-flicker Off / 50 Hz / 60 Hz, mirror, flip (ceiling mount).

A value only changes in the mode that sets it by hand: red/blue gain in white balance Manual, iris in
exposure Manual or Iris priority, and so on. The commands are the Sony VISCA set as PTZOptics and
BirdDog list it; a command a camera doesn't have is logged as "syntax error" and does nothing.

### Feedback: what the camera really has

The module reads the camera's settings back over VISCA, one question at a time: the whole set every
4 seconds, and a changed setting a quarter of a second after its key is pressed. So the keys show what
the camera has, also when it was changed on its web page or with a remote:

- mode keys light up green for the camera's mode (white balance, exposure, focus, noise reduction,
  anti-flicker, power); switches say ON/OFF (mirror, flip, B&W, backlight, exposure compensation, auto
  sharpness), and a toggle starts from the camera's state;
- up/down keys show the value: red/blue gain, kelvin, iris, shutter, gain, brightness, exposure
  compensation (-7 to +7), sharpness, WDR, saturation, hue, brightness and contrast; saturation and the
  others step from the camera's value;
- variables for all of these, plus focus, power, noise reduction, anti-flicker and the zoom position.

A camera that doesn't answer a question ("syntax error" twice) isn't asked it again; that key then
shows the last setting sent from here. Iris, shutter and gain are positions in the camera's own table,
not f-stops or seconds. **Read the camera's settings back** in the connection's settings switches this
off (only the 2-second "answering?" question is sent then).

**Picture: set a value** sets red/blue gain, iris, shutter, gain and the others to an exact number.

### Loop

**Loop** starts and stops TrackXen's loop through its shots A and B, and C and D when they are set (set
them on TrackXen's Loop tab, where you also choose back and forth, A B C D C B A, or round, A B C D A):
the camera glides from shot to shot, eased, pausing at each; the button lights up while looping.
**Once forward** (A → B → C → D) / **Once back** (D → C → B → A) go through the shots once. A move
button pressed meanwhile ends the loop.

### When TrackXen starts or stops

The module asks TrackXen every second. A move that started through TrackXen goes on directly if
TrackXen stops answering; TrackXen itself stops the camera if Companion stops sending (a lost release,
Companion closed). **STOP ALL** stops this camera directly too, with or without TrackXen.

### Status

- *Camera not answering VISCA*: the camera's address or VISCA setting, or the network.
- *TrackXen not running* / *does not have this camera*: TrackXen isn't open on that PC, or no TrackXen
  camera has this address (choose the camera in the connection's settings).
- *TrackXen asks for a PIN*: type TrackXen's PIN in the connection's settings.
