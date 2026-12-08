# TrackXen features

TrackXen follows speakers with up to four PTZ cameras. It runs on one Windows PC: it reads each
camera's picture (NDI, a capture card or the camera's own network stream), finds the people in it on
the GPU, and steers the cameras over VISCA, with their exact position from FreeD where the camera sends
it. It is operated from a browser, on the PC or on a tablet or phone.

This page describes what TrackXen can do and every setting. The [user guide](user-guide.md) says how to
use it day to day.

- [Profiles](#profiles)
- [Areas](#areas)
- [The settings pages](#the-settings-pages)
- [Loop through shots A–D](#loop-through-shots-ad)
- [Beyond the camera picture](#beyond-the-camera-picture)
- [Tuning tips](#tuning-tips)
- [How it works with the cameras](#how-it-works-with-the-cameras)

## Profiles

Each camera has **5 profiles**: complete, named tracking setups (a name of up to 40 characters,
for example "Sermon", "Worship", "Panel"). They switch live from the tracking panel, from Bitfocus
Companion, or by recalling a camera preset (Preset actions). Changes work at once; **Save** keeps
them. **Reset** resets the selected profile, or all of them and the preset actions.

## Areas

Areas are frames drawn on the camera picture. They are kept as camera angles, so they stay fixed to
the room when the camera moves. A **Go to** button next to an area turns the camera to show it.

| Area | What it does | How many | On the picture |
|------|--------------|----------|----------------|
| Pan/tilt limits | How far the camera may pan and tilt (top, bottom, left and right edges) | 1 | grey, solid |
| Home position | The home view: where tracking starts, and where the camera goes when the target is lost | 1 | orange, solid |
| Keep-in-shot area | Always kept in the picture (a screen, a whiteboard); wins over following the person | 1 | blue, dashed |
| Fixed shot areas | While the target is inside, the camera holds one shot (a podium); tracking goes on when they leave | up to 4 | yellow, green, blue, pink, dashed |
| Pick area | A person in it becomes the target | 1 | red, dotted |
| Ignore areas | Never picked from here (posters, photos, screens showing people) | up to 4 | purple, dotted |
| Still zone | A quiet zone around the target's place in the picture: no pan or tilt while their face stays inside | 1 | light blue, dotted |
| No-tracking areas | A target walking in is let go, and nobody inside is picked (the seats of people waiting their turn) | up to 4 | magenta, dotted |

Rules between areas (the settings pages warn when one is broken):
- A keep-in-shot area and fixed shot areas can't both be used.
- The home position and the fixed shot areas must be inside the pan/tilt limits.
- The keep-in-shot area and the pick area must be inside the home position's view. After
  changing the home position, check those two again.
- An ignore area wins over the pick area where they overlap.
- A no-tracking area wins over fixed shot, pick and ignore areas.
- The pan/tilt limits and the keep-in-shot area win over Auto framing.

## The settings pages

The **Guided setup** goes through the ten pages with Previous and Next; **Edit profile** opens any
one of them. Every page shows the camera picture with pan, tilt and zoom sliders around it. The pages
are in four groups. The main ones (1, 2, 3 and 6) are enough for most venues: Next goes through them
only, unless "Optional steps too" is ticked. The list marks a page in use with ✓, and a main step still
to do with !.

### Where the camera looks

**1. Pan/tilt limits**
- **Keep tilt fixed**: no tilting while tracking. It also switches off the top and bottom
  limits and Sitting and standing, and stops zooming in when that would push the target out of the picture.
- **Use pan/tilt limits**, with **Capture** (the edge of the current picture becomes the limit) and
  **Go to** for each of the four edges.

**2. Home position**
- **Capture** and **Go to** for the home view. It must be wide enough to find people in it.
- **When the target is lost**: *Stay where it is* or *Go back to the home position*, after
  **Wait before going back** (0–30 s).

### Who is followed

**3. Picking the target**
- **Pick automatically**: on, a person who stays in the pick area becomes the target after
  **Wait before picking** (0–10 s); off, the operator clicks the target in the picture.
- **Pick area**: off, the whole picture counts.
- **Resume after a manual move**: moving the camera by hand (vMix, a joystick, the camera's
  web page, TrackXen's PTZ buttons) stops tracking; on, tracking starts again by itself once the camera
  is still.

**4. Ignore areas** (optional): up to 4.

**5. No-tracking areas** (optional): up to 4.

### How the shot looks

**6. Framing**
- *Position and size*
  - **Face position**: drag the silhouette to where the target's face should be. Not at the
    picture's edges. A keep-in-shot area wins over it.
  - **Person size**: zoom so the person is this tall in the picture when a target is locked;
    **Auto zoom** keeps that size while tracking.
- *Movement*
  - **Still zone** and its size: smaller is livelier. Off, movement follows the sensitivity
    alone (a small quiet zone stays so the tilt doesn't follow a walking head's bob).
  - **Sensitivity** 1–10: higher follows more nimbly but may jump to people nearby; 1 is
    safest when changing target or moving the silhouette far.
  - **Smoothness** 1–10 (default 5): higher starts, stops and changes speed more softly; 1 is
    the liveliest. It also ramps TrackXen's own PTZ buttons, Companion and API moves. STOP ALL,
    switching tracking off, the "no video" stop and closing a camera always stop at once.
- *On air* (while vMix has the camera on Program, or it is switched On air by hand): a share of
  the top speed, softer starts and stops, a bigger still zone, slow or no zoom, and whether a new
  target waits until the camera is off Program. The change is blended over a second.

**7. Keep-in-shot and fixed shot areas** (optional)
- **Keep-in-shot area**: one frame, moved and resized on the picture.
- **Fixed shot areas 1–4**: each with its own shot (set with the sliders and **Capture**).

**8. Auto framing** (optional): a master switch with three parts.
- **Groups** (2–4 people coming and going): frames the target with the people near them.
  **Zoom speed** 1–3, **Smallest size when zooming out**, **Speed of changing between one and a group** 1–3 (lower:
  slower change between single and group). People drop out when the target goes to the picture's edge
  or far from them.
- **Looking direction** (one target): leaves space on the side the face points to. **Sensitivity**
  1–3, **Space** 1–3, and when the target faces forward: *Keep the space* or *Center them*.
- **Sitting and standing** (one target): closer while the person sits. Its own sitting and standing sizes;
  turning it on switches Person size and Auto zoom on. Not with Keep tilt fixed.

### Extras

**9. Known faces** (optional)
- Up to 7 registered faces per camera, in priority order, each on or off. A face registered on one
  camera can be added to the others.
- **Register**: the face of a person in the centred frame, or **Click a person…** anywhere in the
  picture (the frame follows their head). The frame turns green when the face is usable; then
  **Capture**.
- On: only registered faces that are switched on are picked, also after the target is lost; the
  highest in the list wins when several appear; once someone is tracked, a higher one appearing doesn't
  take over.
- Faces fail when turned away, too small, too dark or bright, partly covered or out of the picture, or
  with a very different expression. Register in the real conditions (same glasses, same angle).
- Face data stays on the TrackXen PC. Ask people before registering them; **Delete all face data**
  (Settings → System) when it is no longer needed.

**10. Preset actions** (optional; shared by all 5 profiles)
- Per camera preset: **Start** (start tracking with the chosen profile once the camera is there),
  **Stop** (stop tracking), or – (like any manual move).

## Loop through shots A–D

The **Loop** tab glides a camera from shot to shot, over and over, with a pause at each shot: between
**A** and **B**, or through **C** and **D** too. With three or four shots the route is **Back and forth**
(A B C D C B A ...) or **Round** (A B C D A ...). Or once through: A → D or D → A.

- **Shots A–D** (C and D optional): the camera's view now, or a camera preset's view (the camera goes
  there and takes it). **Clear** leaves C or D out again.
- **Easing**, as keyframes in an editing program: Linear, Ease in (slow start), Ease out (slow stop) or
  Ease in-out (both), with an **Easing strength** (10–80 %, a cubic Bézier curve's influence).
- **Time per move** (1–120 s on the slider, up to 600 s; every move takes the same time), **Pause at each
  shot** (0–30 s), **Zoom too**.
- A picture of one round shows the curve and a dot where the camera is on it.
- TrackXen drives the camera along the eased path itself: every control tick the path's speed plus a
  correction for where the camera really is, as the nearest speed step (a step changes only once the
  wanted speed is clearly nearer the next one). The zoom moves evenly in field of view, and its speed
  per step is learned from the camera's zoom positions. Pan, tilt and zoom keep one clock, so they
  arrive together.
- The fastest time the camera can do for the longest move is shown, and a shorter time is lengthened
  to it. Slower than the camera's slowest speed step, it can only go and stop in turns; the page says
  from how many seconds on.
- Auto tracking goes off while it runs. A manual move, a preset, auto tracking, STOP ALL, a lost camera
  position, or a camera that doesn't follow the path (another controller) ends it. **Stop** slows down
  over 0.6 s. Audio follow leaves a looping camera alone.
- From Companion: start/stop, once forward / back, a "looping" feedback and variable.

## Beyond the camera picture

- **On air from vMix:** TrackXen reads vMix's tally. A camera on Program moves calmly (On air),
  and a red border and **ON AIR** show it. Without vMix, the **On air** switch does the same.
- **Audio follow:** with a Midas MR18 or Behringer X Air mixer, a microphone that starts speaking can
  send a free camera to that person (a preset, or a registered face). A camera the operator just used is
  left alone, and STOP ALL switches audio follow off.
- **Bitfocus Companion:** the TrackXen PTZ module runs each camera over VISCA on its own (pan, tilt,
  zoom, focus, presets, power, and the picture: white balance and kelvin, red/blue gain, saturation,
  hue, brightness, contrast, exposure, sharpness, noise reduction, WDR, anti-flicker, mirror and
  flip), also BirdDog P400s on old firmware. When TrackXen runs, its buttons
  come alive: Auto tracking, the tracking status, profiles, the target, On air, Audio follow and
  STOP ALL; moves and presets then go through TrackXen (smoothed, Preset actions). The HTTP API
  does the same for other tools (user guide, section 7).
- **Statistics and problem lights:** detection time, frame rates, GPU and CPU load, camera replies, and
  a light for anything that needs attention; daily logs and graphs.
- **A PIN** for phones and tablets, and **show files** that keep a whole venue's setup.
- **Updates from GitHub:** Settings → System → Updates installs the newest build.

## Tuning tips

- **The target is lost or swapped:** Person size too big, sensitivity too low, still zone too
  wide, Face position at an edge, or the target far from the Keep-in-shot area. A no-tracking
  area over people who should never be tracked helps.
- **Too jumpy:** raise Smoothness, lower the sensitivity, switch Auto zoom off if zooming
  isn't needed, or use a Fixed shot areas at the podium. In Groups: a lower zoom speed, or
  a larger minimum zoom-out size.
- **Sluggish:** sensitivity too low, still zone too large, or Smoothness high (sudden moves
  are followed later, mostly in tight shots).
- **People drop out of a group (Groups):** zoom speed too low, minimum size too large, Display
  Size too large, Face position at the top, or the target far from the priority area.
- **Status says Tracking but the camera doesn't move:** the priority area is near the picture's edge,
  the person is inside a fixed area, the view is at the edge of the pan/tilt limits, someone is moving
  the camera by hand, or Pick automatically is off and nobody has been clicked.
- **Moving the camera by hand stops tracking:** switch on Resume after a manual move, or
  pick the target again.

## How it works with the cameras

- **Where it runs:** on one PC for all four cameras, with GPU detection on the cameras' pictures.
- **Where the camera points:** FreeD from the camera (BirdDog P400), or position inquiries over VISCA
  (PTZOptics, or a camera without FreeD, such as a P400 on firmware 21.05.191). The areas, the composition and
  the smoothing all build on it. Inquiries go out one at a time, 10 a second on a P400, each answer dated halfway
  between question and answer and moved on to the moment it is used; movement commands don't wait behind them.
- **Each camera measured:** Settings → Cameras measures a camera's own speed at every speed step (or a quick
  check of five steps) and its video delay, moving it and putting it back. Two cameras of one type can differ
  by more than 2x. A speed step too slow to move the camera (a P400's step 1) is never used.
- **Fine speeds at tele:** zoomed in, a speed between two steps far apart is reached by alternating between
  them (a few times a second), so the average speed is the one wanted.
- **Camera types:** BirdDog P400, PTZOptics G2 20X, PTZOptics G2 12X and "Other VISCA camera". A type fills
  in the camera's control, speeds, video delay and lens. The G2 types carry a measured zoom table: the field
  of view at each zoom position, which the pixel-to-angle conversion and the framing use. Without a table a
  lens curves evenly between its widest and narrowest view, which can be 25-37 % off in the middle.
- **Moves by someone else:** TrackXen notices when another controller moves the camera and treats it
  as a manual operation.
- **Presets recalled elsewhere:** the Preset actions acts on presets recalled from TrackXen,
  Companion or the API.
- **Smooth moves:** the cameras have no setting for how softly they start and stop, so TrackXen shapes
  every speed command itself (Smoothness).
