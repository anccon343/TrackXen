# Design decisions (2026-11-01)

Decisions taken on 2026-11-01 and built the same day (progress.md, "2026-11-01: work from the
decisions in decisions.md"). Only decision 4 is still open: it is checked on a P400.

1. **Access protection.** The web UI is open to every device on the church network (needed for
   tablets); cross-site requests from other web pages are blocked. Without a PIN, anyone on that
   network can also see the registered faces' small thumbnails (Settings → System can delete them).
   **Decision: an optional PIN in Settings.**
2. **Project folder.** The code is called TrackXen, but the folder was still `Desktop\birddog-tracker`.
   **Decision: renamed to `Desktop\TrackXen`** (the Python environment recreated).
3. **Version control.** **Decision: the work is kept in git**, locally at first and later on GitHub,
   where every push to `main` builds a release.
4. **Preset numbering.** The UI's preset buttons 1-9 send VISCA presets 0-8. On some cameras "preset 1"
   is VISCA 0, on others VISCA 1. **Open:** assumed 1 → 0; to be checked on a P400 (does button 1
   recall BirdUI's preset 1?).
5. **HYPER mode for 4 cameras.** On the development PC (RTX 4080 SUPER), the HYPER model at 960 px
   managed 123 images/s: enough for 2 cameras at 30 fps but not 4 (needs 168 with headroom). Moving
   the image preparation onto the GPU fixes that. **Decision: done at once.**
6. **Face recognition model.** OpenCV's YuNet + SFace (free, commercial use allowed). InsightFace is
   more accurate, but its free models are for non-commercial *research* only. **Decision: SFace.** (The
   two models come from OpenCV's model zoo with `tools/get_face_models.py`.)
7. **Inno Setup for the installer.** The program itself builds as `dist\TrackXen\TrackXen.exe`; turning
   it into a setup program needs Inno Setup (free; installing it means accepting its licence).
   **Decision: Inno Setup.**
8. **Installer size.** NVIDIA's CUDA, cuDNN and TensorRT libraries make TrackXen about 5 GB installed
   (a setup download of roughly 2-3 GB). A smaller setup can download them on first start instead, but
   then the first start needs internet. **Decision: download them on the first start.**
9. **"Unknown publisher" warning.** Without a code-signing certificate (~100-300 €/year) Windows shows a
   SmartScreen warning when the setup runs ("More info" → "Run anyway"). **Decision: unsigned is
   fine.**
10. **Latency with 4 cameras.** With all four cameras tracking, frame → result measured 31 ms (16 ms with
    one camera): the single detection thread was about 90 % busy, so frames waited a little. Tracking
    quality was unaffected in the simulator (98-99 % of the time on target). A two-stage pipeline
    (image preparation and detection in parallel) brings it down. **Decision: done at once.** Result
    the same day: 8-17 ms with four cameras, measured exactly. The "31 ms" came from a Windows clock
    that only ticks every 15.6 ms; see progress.md.

## 2026-12-07: plain words in the UI

The UI's words were copied from a vendor's auto-tracking software ("App Settings", "Halting Area",
"Angle Fixed", "Initialization"...): exact, but they say what the vendor's code does, not what the
operator wants. **Decision: plain words, sentence case, one word per thing everywhere** (UI, event
log, docs, Companion). The engine's ids and the API stay as they were (`slot`, `halting_areas`,
`angle_fixed`, `initialize`...), so show files, Companion buttons and API scripts keep working. A
profile still named "App Settings N" (the old default) is shown as "Profile N".

| Was | Now |
|-----|-----|
| App Settings 1-5 | Profile 1-5 |
| Setting Wizard / Settings pages | Guided setup / Edit profile |
| Initialization | Reset… (dialog "Reset to defaults"); for the preset table: Clear all |
| App Running | Tracking |
| Target Clear | Let go |
| Angle Fixed (state) | Fixed shot |
| LIVE / Program / while live / On-Air Motion | ON AIR / on air ("Program" only for vMix itself) |
| Mouse: Tracking Target Select, Click Centering, Silhouette Manipulation, Set Area | Click in picture: Pick the target, Center there, Move silhouette, Edit areas |
| Silhouette View | Show silhouette |
| View (moves the camera) / View Initial Position | Go to / Go home |
| Initial Position | Home position |
| Shooting Range, Pan/Tilt Operation Control | Pan/tilt limits |
| Fix Tilt Operation | Keep tilt fixed |
| Tracking Target Auto Select, Auto Select, Tracking Start Time, Auto Select Area | Picking the target, Pick automatically, Wait before picking, Pick area |
| Restart Tracking After Manual Operation | Resume after a manual move |
| Auto Select Exclusion Area | Ignore area |
| Tracking Halting Area | No-tracking area |
| Pan/Tilt Halting Area (the dead zone) | Still zone |
| Priority Display Area | Keep-in-shot area |
| Fixed Viewing Angle Area | Fixed shot area |
| Composition, Display Position, Display Size | Framing, Face position, Person size |
| Tracking Sensitivity, Pan/Tilt Smoothness | Sensitivity, Smoothness |
| Multi-Person, Face Direction, Sit/Stand | Groups, Looking direction, Sitting and standing |
| Registered Face Tracking | Known faces (switch: Follow known faces) |
| Camera Preset Link (On / Off) | Preset actions, page "Camera presets" (Start / Stop) |
| Settings: Clear | Discard changes |

The two "halting areas" were the worst: one is a place in the room where nobody is followed, the other
the quiet zone around the target in the picture. They are now two different words.
