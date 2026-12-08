# TrackXen user guide

TrackXen points up to four BirdDog P400 cameras at the people on stage by itself: each camera
follows its own person, and moves calmer while it is on air in vMix. This guide is for running it; every setting is described in
[features.md](features.md), and the development notes are in `development/`.

**Safety first:** the red **STOP ALL** button (top right, on every screen except the PIN screen)
switches Auto tracking and Audio follow off on every camera and stops every camera at once. Keep a
person near it whenever TrackXen moves cameras in front of people. After STOP ALL, switch Audio follow
on again per camera (tracking panel) when you want it. If the button can't reach TrackXen, a message
says so: press it again.

## 1. Installing and starting

- Run the setup program `TrackXen-Setup-0.1.0.exe`. Windows may say "Windows protected your PC"
  (the program isn't signed): **More info** → **Run anyway**. Choose **Install for all users** (needs
  an administrator; also lets tablets and the cameras' FreeD position data through the Windows
  Firewall, on every network profile: Private, Domain and Public, as a camera network is often taken for
  a public one) or **only for me** (no administrator; Windows then asks about the firewall on the first
  start: allow both private and public networks).
- An NVIDIA RTX card is recommended; without one TrackXen runs on the processor and can only follow
  people slowly.
- TrackXen starts in the background (a red triangle in the notification area, near the clock) and
  opens its page in the browser. Right-click the triangle: **Open TrackXen**, **Open the logs folder**,
  **Quit TrackXen**. Starting TrackXen again while it runs just opens its page.
- If TrackXen can't start (for example another program uses port 8090), a message says why and
  there is no triangle.
- Tablets and phones on the same network: open `http://<this PC's address>:8090`, or the PC's name
  (`http://<PC name>:8090`). Other names, such as an alias set up on the router, are refused.
- **The first start needs the internet:** TrackXen downloads NVIDIA's graphics libraries for this
  card (about 1.5 GB, once per PC; the welcome page shows the progress). Then it prepares the
  graphics engine for the card (2-10 minutes). TrackXen already works meanwhile, more slowly.

### Updates from GitHub

Every push to `main` on GitHub builds a new setup program there (GitHub Actions, about 20-40 minutes)
and publishes it as a release named after its build number. The installed TrackXen installs it from
**Settings → System → Updates**:

1. **Check for updates** shows whether GitHub has a newer build than this one, with its notes. No
   access token is needed: the repository is public.
2. **Download** fetches the setup program (about 600 MB) and checks it against the checksum published
   with it; a file that doesn't match is not used.
3. **Install now… → Stop TrackXen and install:** TrackXen closes (every camera stops), the setup
   program installs the new version and starts TrackXen again, in about a minute. Reload the page
   then. Not while a camera is on air: TrackXen refuses while vMix (or the On air switch) has one on air.
   An install "for all users" makes Windows ask to allow the setup program.

A version built by hand (`packaging\build.ps1`) counts as build 0, so any GitHub build is newer.

**An access token (optional)** is only for a private copy of the repository, or when GitHub refuses
because of too many checks from one network (about 60 an hour without a token).
- Make one on GitHub: your picture → Settings → Developer settings → Fine-grained tokens → Generate new
  token. Repository access: **Only select repositories → TrackXen**; Permissions: **Contents:
  Read-only**.
- Paste it in **GitHub access token** and press **Save token**.
- It is kept on this PC in `%APPDATA%\TrackXen\update.json`, never in the settings or a show file.
- **Remove** forgets it.

## 2. First start: the welcome page

1. **This PC:** check that the graphics card is found. "Test this PC's speed" measures it and
   recommends Light, Auto or HYPER; press **Use it**.
2. **Cameras:** press **Find cameras**. The P400s appear (NDI must be on in each camera, in BirdUI).
   Tick them. PTZOptics cameras: type the IP address under "Cameras without NDI", **Test**, then **Add
   to the list**. Up to four cameras in all; press **Add**.
3. **vMix and the mixer** (optional, see section 6).

For exact positions, set each P400's FreeD output (BirdUI → CamControl → FreeD) to this PC's
address; Settings → Cameras shows which port each camera uses. A P400 with firmware 21.05.191 has no
FreeD setting (newer firmware has): TrackXen then asks its position over VISCA 10 times a second. That
works, but each position is 40-90 ms old when it arrives (TrackXen dates it and moves it on to now).

### Measuring each camera (Settings → Cameras)

Two cameras of the same type can differ a lot: of two P400s, one turned 0.39 times as fast as the other
at every speed step. The P400's starting values were measured on one camera (firmware 21.05.191): its
speeds and a video delay of 0.20 s over NDI. Measure each camera once, with nobody in front of it:

- **Calibrate speeds**: the camera turns to its left (pan −75°), drives right at every speed step, then
  tilts up from −10°, and comes back where it was. A few minutes. **Quick speed check** measures pan
  steps 8, 16 and 24 and tilt steps 8 and 20 and scales the table by them: about half a minute.
- **Measure video delay**: the camera pans to and fro six times; TrackXen compares when the camera
  started moving with when the picture did. Point it at a scene with detail first, not a plain wall. It
  is refused when the six runs disagree by more than 50 ms.
- **Use these values**, then **Save**. Until then the camera keeps its old values.
- Both run on the camera as it was last saved, turn tracking off for it, and refuse a camera that is on
  air unless you confirm. STOP ALL ends a measurement at once (the camera then stays where it stopped).
- **Test camera** shows how fast the camera answers a position question (VISCA), and for an NDI camera
  the picture size, frame rate, the gaps between frames (p50, p99, max) and missing frames, at full
  and at low NDI bandwidth (about 15 seconds).

A camera can also come in through an **HDMI/SDI capture card** instead of NDI: Settings → Cameras →
"Video from: HDMI / SDI capture card" and its device number. It is still controlled over the network.

### PTZOptics cameras (G2: PT20X-SDI-G2, PT12X-SDI-G2)

They have no NDI and no FreeD; TrackXen takes their **own network stream** (RTSP) and asks them for
their position 20 times a second over VISCA.

- **Camera type** (Settings → Cameras, or the welcome page): **PTZOptics G2 20X** or **PTZOptics G2 12X**.
  - Each fills in that model's measured numbers: the field of view at every zoom position, the speed
    of each speed step, the units per degree (14.4) and the video delay.
  - The 12X is the wider one (67° at full wide, 12x zoom); the 20X is 58° wide with 17.5x zoom.
- **In the camera's web page** (type its IP address in a browser and log in):
  - Network: VISCA over UDP on, port **1259** (the default). RTSP Auth **Off** (the default).
  - Video → First stream: **H.264, 1920×1080, 4096 kbps, CBR**, I Key Frame Interval **25**. The frame rate
    is **25** (in a 60 Hz country: 30 and an I-frame interval of 30).
  - Then System → **Reboot**: the stream changes take effect only after a restart.
  - **Why 4 Mbps:** at its default 12 Mbps the G2's stream falls 1-3 seconds behind and brings only 18-21
    pictures a second, and the camera even answers its controls slower. At 4 Mbps it brings a steady 25 a
    second about 0.1 s late. Above 6 Mbps the camera starts to struggle again.
  - **MJPEG doesn't work:** TrackXen needs H.264.
- **The video** comes from `rtsp://<camera IP>:554/1` (the main stream); **Sub stream** switches to `/2`.
- **Test camera** shows whether the camera answers and what its video is like. It warns when the stream
  brings too few pictures: the camera then can't keep up, and its stream needs the settings above.
- **VISCA over UDP** works next to vMix or a joystick. The camera accepts only **one** TCP control
  connection, so don't choose TCP when vMix also controls it over TCP.
- **Another PTZOptics model** (not a G2 12X or 20X): choose "Other VISCA camera" and measure its numbers
  once, with someone there (it moves). Point it first at something 3 m or more away with plenty of fine
  detail, not at people or screens. Clear the camera's pan/tilt limits before `calibrate`, or it measures
  the limits instead of the end stops.
  ```
  .venv\Scripts\python tools\visca_probe.py <camera IP> --transport udp calibrate --yes
  .venv\Scripts\python tools\visca_probe.py <camera IP> --transport udp --yes sweep --axis pan --units-per-degree 14.4
  .venv\Scripts\python tools\lens_probe.py <camera IP> --yes lens
  .venv\Scripts\python tools\lens_probe.py <camera IP> --yes delay
  ```
  `lens_probe` only compares pictures in memory; nothing is saved but the numbers.
- A network stream has more delay than NDI or a capture card. If the PTZOptics cameras later go into
  vMix over SDI, vMix can also pass them on as NDI (vMix External Output / NDI). That is the quickest
  way into TrackXen.

## 3. Everyday use (the Cameras page)

- The pictures show what each camera sees. A red border and **ON AIR** = that camera is on
  Program in vMix.
- **Box size:** drag a camera box's bottom-right corner (or click the corner and use the arrow keys).
  - The picture always shows whole, in the camera's own shape, and a box never grows past the view.
  - The sizes are kept on this computer or tablet only.
  - Double-click the corner, or press **Auto size** above the pictures, to go back to the automatic size
    (two side by side).
  - Double-click a picture to show only that camera, large; double-click again for all of them.
  - On a phone the boxes are as wide as the screen and the page scrolls.
- Click a camera to control it on the right. The **Tracking** tab starts with what you need during a
  service: **Auto tracking** on/off (also on each picture's header), the **Status** (No target,
  Searching, Tracking, Fixed shot, Target lost) and the target; then On air and Audio
  follow; then the profile. **Save** stays at the bottom of the panel.
- Above the pictures: **Click in picture** (what a click in the picture does) and **Go home** for the
  selected camera. The camera list on the left appears from two cameras on.
- **Pick the person** by clicking them in the picture (Click in picture: "Pick the target"). With Pick
  automatically or known faces switched on, TrackXen picks by itself.
- **Profiles 1-5:** five complete tracking setups per camera (for example "Sermon", "Worship",
  "Panel"). Switch with the five buttons; changes work at once and **Save** keeps them. Other saves
  (faces, connections, a vMix input, Apply in Settings) also keep the changes made so far.
- The **PTZ** tab moves the camera by hand; its moves start and stop softly by Smoothness
  (section 4). Moving a camera by hand (here, in vMix, with a joystick) stops tracking, unless
  "Resume after a manual move" is on (Guided setup: Picking the target).
- The **Loop** tab glides the camera through two to four shots, over and over (below).

### The loop through shots A–D

For a slow, steady move between shots: a stage from left to right during a song, a slow push in on
the altar and back, a round of the band. The camera glides from shot **A** to shot **B**, pauses, and
so on, until you stop it. Shots **C** and **D** are optional.

1. **Shots:** frame shot A with the PTZ tab (or a camera preset) and press **Set from view** next to A,
   or choose a preset and press **Set** (the camera goes to the preset and takes its view there). The
   same for B, and for C and D if you want more stops. **Go to** shows a shot again; **Clear** leaves C
   or D out.
   With three or four shots, choose the **Route**: *Back and forth* (A → B → C → D → C → B → A ...) or
   *Round* (A → B → C → D → A ...).
2. **Motion:** the **easing**, as in an editing program's keyframes: *Linear* (even speed, starts and
   stops at once), *Ease in* (starts slowly), *Ease out* (slows down into the shot) or *Ease in-out*
   (both: the smoothest). **Easing strength** is how strong the slow start and stop are. **Time per
   move** is how long one glide takes (every move the same, short or long); **Pause at each shot** how
   long it stays at each. **Zoom
   too** off: only pan and tilt move.
3. **Start loop** (or **Once A → D** / **Once D → A** to go through the shots once). If the camera isn't at the
   first shot, it glides there first. The picture of one round shows where the camera is on the curve.
4. **Stop** slows it down softly. STOP ALL stops at once.

- Auto tracking goes off while the loop runs. Moving the camera by hand (the PTZ tab, Companion, a
  joystick, vMix), a preset, switching auto tracking on, or STOP ALL ends the loop. Audio follow leaves
  a looping camera alone.
- TrackXen drives the camera itself (a camera preset recall can't be eased): it follows an eased path
  with the camera's speed steps and its position, so the zoom and pan arrive together.
- The page says the fastest time this camera can do for the longest move (a shorter time is
  lengthened to it). Very slow moves are limited by the camera's slowest speed: below it, a camera can
  only move in small steps (a G2's slowest pan is about 1.7°/s; the page says from how many seconds on).
- Changes work from the next move, and are saved at once (the loop belongs to the camera, not to a
  profile). Setting or clearing C or D, or changing the route, stops a running loop.

## 4. Setting up a venue: the Guided setup

Press **Guided setup** (or **Edit profile** to jump to one page). Each page has the camera picture
with pan, tilt and zoom sliders around it. The frames you draw stay fixed to the room, even when
the camera moves.

The ten pages are in four groups. **Next** goes through the main steps (1, 2, 3 and 6),
which are enough for most venues; tick **Optional steps too** to go through all ten. The list on the
left always shows every page: ✓ = in use, ! = a main step still to do (the home position).

**Where the camera looks**
1. **Pan/tilt limits:** stop tilting (Keep tilt fixed), and the **pan/tilt limits**: move the
   camera to each limit and press Capture.
2. **Home position:** the view tracking starts from; when the person is lost, keep the view or go
   back here after a few seconds.

**Who is followed**
3. **Picking the target:** someone standing in the pick area for the start time
   becomes the target. Also "Resume after a manual move".
4. **Ignore areas** (optional): posters, photos and screens with people on them are
   never picked.
5. **No-tracking areas** (optional): for example the seats of people waiting their turn: someone
   walking in there is let go, and nobody there is picked.

**How the shot looks**
6. **Framing:** where the face sits in the picture (move the silhouette), how big the person is,
   the still zone (where small movements are ignored), sensitivity, **Smoothness** (below), and
   the calmer motion on air.
7. **Keep-in-shot area** (optional; always kept in the picture, for example a screen) or **fixed
   shot areas** (a podium: while the person stands inside, the shot stays still).
8. **Auto framing** (optional): Groups (frame the speaker with the people next to them), Looking
   direction (leave space in front of the face), Sitting and standing (closer when the person sits).

**Extras**
9. **Known faces** (optional): register up to 7 faces per camera; only those people are
   followed. Ask people first; the data stays on this PC.
10. **Preset actions** (optional): what tracking does after a camera preset is recalled.

### Smoothness

**Framing → Smoothness**, 1-10 per profile, default 5: on the setup's Framing
page and on the Cameras page under Sensitivity.

- **Higher is softer:** starts, stops and speed changes are gentler. The camera follows the person's
  walking speed smoothed over a longer time and keeps a speed step longer before it changes to the
  next; above 5 it also builds the acceleration up gradually (an S-curve) and accelerates less (at
  10: three quarters as hard).
- **1 is the liveliest:** the camera reacts at once to every change of the person's speed.
- **Off air and on air.** On air still works on top of it: on air, its slower top speed,
  softer starts and stops and bigger still zone come on top of the Smoothness, so on air stays calmer
  than off air at the same level.
- **It doesn't change** the top speed, how hard the camera corrects (Sensitivity) or the
  Still zone.
- **The cost of high values:** sudden moves are followed later, mostly in tight shots. Measured in
  the simulator with a person 15 m away in an 8-degree shot: when they stop and start again, 95 % of
  the time the head is within about 17 % of the picture of its position at 5 and 21 % at 10; a brisk
  walker (1.2 m/s) on a live G2, within about 7 % at 5 and 15 % at 10. In wide shots the difference is
  small.
- A **lower Sensitivity** also calms a tight shot, but lags a fast walker more, and the
  Smoothness adds to that lag: at sensitivity 3 in an 8-degree shot, a brisk walker is within about 7 %
  of the picture 95 % of the time at Smoothness 1 (as before), 10 % at 5 and 19 % at 10 (a G2: 13 % at
  5, 23 % at 10). Combine a low sensitivity with a low Smoothness in tight shots.
- **When a walking person stops,** the camera eases to a stop a little past them (it follows the walk,
  and the picture reaches TrackXen a moment late). Inside the Still zone it stays there
  instead of turning back; in a tight shot the overshoot is bigger than the still zone and it comes
  back. At a **pan/tilt limits** edge it always comes back (one short, slow move), so the picture never
  rests past the range, even when the person stops just inside it. A Person size or Auto zoom
  zoom-out there runs in one go while the camera pans back inside with it (the picture may show up to
  about a still zone past the edge for the second or two of the zoom).
- With the **Still zone off**, a small quiet zone stays: 0.15 degrees (a G2: 0.46 degrees,
  from its slowest speed), so the tilt doesn't follow the bob of a walking head. On a G2 in a tight
  shot that costs a little framing: a slowly drifting person at 8 degrees is within about 6 % of the
  picture 95 % of the time, against 4 % before (with 44 instead of 122 starts a minute).

**The arrow buttons** (PTZ tab, and around the setup's picture) are smoothed by the same setting:
TrackXen ramps the pan and tilt speed up and down along an S-curve instead of jumping to the button's
speed. A diagonal stays straight, and a change of direction passes through a stop.

- A speed change takes at most 0.5 s × (Smoothness − 1) / 9: none at 1 (sent as it is), 0.22 s at 5,
  0.5 s at 10. A small change in a wide shot is quicker.
- **Letting go:** pan and tilt are at speed 0 at most that long plus 20 ms after the release reaches
  TrackXen: at once at 1, within 0.24 s at 5, 0.52 s at 10. If the page loses its connection while a
  button is held, the camera stops at most 0.3 s plus the ramp after the last repeat (0.82 s at 10).
- Zoom is not ramped. Moves made in vMix, BirdUI or with a hardware joystick go straight to the
  camera; TrackXen doesn't ramp them.
- **Never ramped:** STOP ALL, switching Auto tracking off, "No video", closing a camera (Apply), and
  going to a preset, the home position or a clicked point. These stop the camera, or take over, at
  once.

**Camera tips for smooth moves**

- Neither camera has a setting of its own for how softly it starts and stops (none in the P400's user
  guide or web API, nor in the G2's menus), so TrackXen does it. `tools\visca_probe.py <camera IP> ramp`
  asks a camera whether it has Sony's ramp curve and slow mode anyway; it only asks, nothing moves.
- **P400 firmware:** keep it current, 5.5.115 / MCU 035 or later (5.5.089 improved pan and tilt at
  low speeds).
- **P400 Adaptive P/T** (camera menu, Pan Tilt Zoom) and **G2 SpeedByZoom** slow the camera down when
  zoomed in, which TrackXen already does itself. Before relying on either, run the speed sweep at full
  tele with it on and with it off (`tools/README.md`, lab checklist). If the speeds differ, the camera
  changes the speeds TrackXen asks for, and TrackXen's speed tables are right only with it off.
- **A G2 in very tight shots:** it can't turn slower than about 1.7 degrees per second (data sheet),
  half the picture width per second at full tele. A slowly walking person in a tight G2 shot gets small
  stop-and-go corrections: measured in the simulator at 8 degrees, about 10 starts a minute at
  Smoothness 5 and about 1 at 10, where a P400 makes none. Zoom out a little, raise the Smoothness,
  or use a P400 for the tightest shots.

Save a **show file** per venue (Settings → System → Save setup) and load it there next time. Loading
one keeps this PC's own web address, performance mode and hardware test result. A show file saved by
an earlier version with a camera id or FreeD port used twice, or a port of 0, is repaired as it loads:
the later camera gets a free id or no FreeD, the port its default. The message after loading and the
log say what was changed. Other values that are not valid are refused, and nothing is loaded.

**Settings → Apply** checks the settings first: every port 1-65535 (an empty FreeD port means no
FreeD), no two cameras with the same id or FreeD port. **Add camera** picks a free number and FreeD
port. If another device applied settings since this page loaded them, Apply says "The settings were
changed on another device. Reload them and try again." and loads the current settings: make your
changes again. The Audio follow and On air switches stay as they were over an Apply.

## 5. Registering a face

Guided setup → **Known faces** → **Register**. Then choose whose face:

- **In the centre frame:** ask the person to face the camera and zoom in so the face fills the frame in
  the middle of the picture.
- **Click a person…** and click anyone in the picture, wherever they stand: the frame then follows that
  person's head. Their face must be big enough (about 6 % of the picture's height, roughly 65 pixels in a
  1080p picture): zoom in if the frame says "too small: zoom in". If they leave the picture, click them
  again.

When the frame turns **green**, type a name and press **Capture**. Register in the real
conditions (same glasses, similar light). Tick or untick each face per camera, and drag the order:
higher in the list wins when two registered people appear.

## 6. vMix and microphones

- **Settings → vMix & mixer:** the vMix PC's address (127.0.0.1 if vMix runs on this PC), then pick
  which vMix input shows each camera (TrackXen suggests the match). While a camera is on air it moves
  more slowly and calmly; set how calm on the setup's Framing page (On air). The **On air** switch (Auto / On / Off) on the
  tracking panel does the same by hand.
- **Mixer:** the MR18 / X Air address (or Find mixers).
- **Settings → Audio follow:** switch on the microphones to follow. For each: who uses it (a
  registered face) and, per camera, the preset that shows their place. When that microphone starts
  speaking, a camera that is not on air goes there and frames the person. A camera you just moved by
  hand (here, with a preset, in vMix or with a joystick) is left alone for a while.
- A microphone cue still waiting for its person is dropped when you click a person, move the camera
  with the PTZ tab, recall a preset, switch Auto tracking off, or switch Audio follow off for that
  camera (or in Settings → Audio follow). A camera still on its way to the mic's preset then doesn't
  start Auto tracking there. Moving it in vMix or with a joystick on the way isn't noticed: it still
  starts Auto tracking where it stops (switch Audio follow off for that camera to prevent that). STOP
  ALL switches Audio follow off on every camera.
- **If vMix is not connected,** each camera keeps its last on-air state until vMix reports again,
  and a problem light says so. Use the **On air** switch if needed.

## 7. Buttons on a Stream Deck (Bitfocus Companion)

### The TrackXen PTZ module

The **TrackXen PTZ** module runs the cameras from Companion on its own, over VISCA, and adds the
tracking buttons when TrackXen runs. It works with Companion 3 and newer, and with BirdDog P400s on old
firmware too (it needs no BirdDog REST API).

1. Download `TrackXen-Companion-<version>.tgz` from the same GitHub release as the setup program.
2. In Companion: **Modules → Import module package**, and choose the file.
3. **Connections → Add connection**, search for **TrackXen PTZ**. Add one connection per camera:
   - **Camera IP address**, and **VISCA**: *Sony VISCA over IP* for a BirdDog P400, *plain VISCA over
     UDP* for a PTZOptics. Leave the port at 0.
   - **TrackXen PC address**: the TrackXen PC, for example `192.168.1.5`. Leave it empty to use the
     camera without TrackXen.
   - **TrackXen's PIN**: only if the PIN is on (section 9).
4. Drag ready-made buttons from the connection's **Presets** (one look throughout: a tint per category,
   ON/OFF in words, lit when on; the picture keys show what the camera really has, read back from it): arrows as a pad, speeds, zoom, focus, camera presets 1-16 (and saving
   them), power, Stream Deck + dials, the picture (White balance, Colour, Exposure, Picture: kelvin, red/blue
   gain, saturation, hue, brightness, contrast, iris, shutter, gain, sharpness, noise reduction, WDR,
   anti-flicker, mirror, flip...), and the TrackXen buttons (Auto tracking, status, Profiles 1-5, the loop, the
   target, the home position, On air, STOP ALL).

Without TrackXen the camera buttons work and the TrackXen buttons are greyed out. Open TrackXen and,
within a second, they come alive and show the tracking status. While TrackXen runs, moves and preset
recalls go through it: they are smoothed with the profile's Smoothness, tracking pauses or
stops as set there, and a preset follows its Preset actions. Close TrackXen and the camera goes on
working from Companion; a move under way goes on directly. **STOP ALL** also stops the camera directly.

The module finds the camera in TrackXen by its IP address. If TrackXen has it under another address
(for example a name), choose it in **Camera in TrackXen**.

### Without the module (Generic HTTP)

Companion's "Generic HTTP" connection also works: **POST** to `http://<TrackXen PC>:8090/api/command`
with the header `Content-Type: application/json` and one of these bodies (cameras are `cam1`-`cam4`).
If the PIN is on (section 9), also add the header `X-TrackXen-PIN` with the PIN as its value.

| Button | Body |
|---|---|
| STOP ALL | `{"type": "stop_all"}` |
| Auto tracking on / off | `{"type": "tracking", "camera": "cam1", "on": true}` (or `false`) |
| Profile 2 | `{"type": "slot", "camera": "cam1", "index": 1}` (index 0-4 = slots 1-5) |
| Camera preset 3 | `{"type": "preset", "camera": "cam2", "number": 3}` (follows the Preset actions) |
| Let go of the target | `{"type": "clear_target", "camera": "cam1"}` |
| On air: on / off / follow vMix | `{"type": "on_air", "camera": "cam1", "on": true}` (`false`, or `null`) |
| Audio follow on / off | `{"type": "audio_follow", "camera": "cam1", "on": true}` |
| Loop start / stop | `{"type": "loop", "camera": "cam1", "action": "toggle"}` (or `"start"`, `"stop"`) |
| Loop once through the shots | `{"type": "loop", "camera": "cam1", "action": "start", "mode": "forward"}` (or `"back"`) |
| Loop shot from the view / a preset | `{"type": "loop", "camera": "cam1", "action": "capture", "point": "c"}` (`"preset": 3` for a preset) |
| Loop: leave C or D out | `{"type": "loop", "camera": "cam1", "action": "clear", "point": "d"}` |
| Loop route | `{"type": "loop", "camera": "cam1", "action": "set", "settings": {"route": "round"}}` (or `"back_and_forth"`) |

On/off values are `true` or `false` (`1`/`0` and `"true"`/`"false"` also work); anything else is
refused. `GET /api/companion` gives each camera's address and tracking status.

## 8. Statistics and logs

- The bottom bar always shows detection time, GPU and CPU load, and problem lights. **Statistics**
  opens the full table (like vMix's): per camera frame rate, dropped frames, detection times, camera
  replies; **History** shows past days' graphs and events, with downloads.
- A problem light comes on after about 3 s and goes off about 5 s after the problem is gone. Besides
  the frame rate, GPU, CPU and memory lights: a camera not answering VISCA, FreeD position data not
  arriving, vMix or the mixer not connected, and log files that can't be written. GPU load and GPU
  temperature have a light each.
- The log file is written automatically: `%APPDATA%\TrackXen\logs\TrackXen-YYYYMMDD.log`.
- **Settings → Performance:** Light (slower PCs, or vMix on the same PC), Auto, HYPER (best and most
  responsive); the hardware test recommends one.

## 9. A PIN for phones and tablets

Without a PIN, anyone on the church network can open TrackXen's page and move the cameras.
**Settings → System → PIN for other devices**: type a PIN of 4 to 8 digits twice and press **Switch the
PIN on**. Every other device (phone, tablet, another PC) then shows a number pad once; after the right
PIN it stays signed in. The TrackXen PC itself never asks, unless you tick **Ask on this PC too**.

- After 5 wrong tries a device has to wait 30 seconds, then longer each time.
- **Change the PIN** signs every other device out. **Sign out other devices** does that without a new
  PIN, for example after a tablet was lost.
- Changing or switching off the PIN from another device needs the current PIN.
- Signing out, **Change the PIN**, **Sign out other devices** and switching the PIN on also close
  pages already open on other devices; they show the number pad.
- The TrackXen PC needs no PIN only when its page is opened as `localhost` or `127.0.0.1` (the tray triangle's
  **Open TrackXen** does that). Opened by the PC's name or address, it asks too.

## 10. When something is off

| What you see | What to try |
|---|---|
| "NVIDIA libraries missing: no internet connection" | Connect the PC to the internet once; it tries again every minute (or **Download again**) |
| A number pad asks for a PIN | Settings → System on the TrackXen PC: the PIN, or switch it off |
| "No video" on a camera | NDI on in the camera? Same network? Settings → Cameras → Find devices |
| The camera doesn't move | Is the camera's address right? Statistics → VISCA errors. Is Auto tracking on? |
| Problem light "camera not answering VISCA" | Is the camera on and on the network, and its address and VISCA port right? TrackXen keeps trying; the light goes off once it answers |
| Problem light "FreeD position data not arriving" | As for "Position shows VISCA" below; tracking still works on VISCA positions (40-90 ms old: less exact on fast moves). A P400 with firmware 21.05.191 has no FreeD at all: newer firmware has |
| The camera lags or overshoots after a new camera or firmware | Settings → Cameras: Calibrate speeds and Measure video delay on that camera, Use these values, Save |
| Problem light "vMix ... not connected" or "mixer ... not connected" | Is vMix running, or the mixer on? Settings → vMix & mixer: the address |
| "The settings were changed on another device" | The page has loaded the current settings: make your changes again and Apply |
| "No video", and the log says "NDI name ... matches several sources" | Settings → Cameras: choose the camera's full NDI name from the list |
| "No video", and the log says "NDI source not found" while the camera is on | Part of an NDI name is taken only as whole words: "BIRDDOG-12345" finds "BIRDDOG-12345 (CAM)", "BIRDDOG-123" doesn't, and "CAM1" never takes "PC (CAM10)". Choose the camera's full NDI name from the list |
| A "settings" warning in the log after a start | settings.json was damaged or held a value no longer accepted, and TrackXen repaired it (a damaged file is kept as `settings.json.broken-<time>`; the last good copy `settings.json.bak` or the defaults are used). Check the settings |
| It follows the wrong person | Click the right one; add ignore or no-tracking areas; lower the sensitivity |
| Too jumpy | Raise Smoothness, lower the sensitivity, widen the Still zone (or switch it on), use a fixed area at the podium |
| Too slow to follow | Raise the sensitivity, make the Still zone smaller, lower Smoothness |
| The camera moves on briefly after letting go of an arrow button | The soft stop of Smoothness: at most 0.52 s at 10. Lower it; at 1 it stops at once. STOP ALL always stops at once |
| A tight shot on a G2 moves in small stop-and-go steps | The G2's slowest speed (section 4, camera tips): zoom out a little, or raise Smoothness |
| Tracking stops after someone used the joystick | Guided setup page 3, Picking the target: "Resume after a manual move" |
| Everything slow | Settings → Performance → Light, or run the hardware test |
| Tablets can't open the page | Windows Firewall: allow TrackXen on private and public networks (or install for all users: that allows every network profile) |
| Statistics → Position shows "VISCA" for a P400 (no FreeD arrives) | The camera's FreeD output must go to this PC's address and the port in Settings → Cameras; Windows Firewall: allow TrackXen on private networks (or install for all users) |
