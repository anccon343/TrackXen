'use strict'
// Which way a move or a preset recall goes: through TrackXen while it is linked, else straight to the
// camera over VISCA.
//
// Through TrackXen, a move is TrackXen's "manual" command, repeated every 150 ms while the button is held
// (TrackXen stops the camera by itself when the repeats stop arriving, so a lost release or a closed
// Companion can't leave it moving). TrackXen then smooths the move with the App Settings' Pan/Tilt
// Smoothness, and treats it as a manual operation: tracking pauses or stops as set there, and a recalled
// preset follows its Camera Preset Link.
//
// The way is chosen when a move starts and kept until it ends: if TrackXen stops answering during the
// move, the camera is driven directly from then on; a TrackXen that starts meanwhile takes over with the
// next move.

const REPEAT_MS = 150

class Control {
	/**
	 * @param {{camera: import('./visca').ViscaCamera, link: import('./trackxen').TrackXenLink,
	 *          throughTrackXen?: boolean, log?: (level: string, text: string) => void,
	 *          onChange?: () => void}} options
	 */
	constructor({ camera, link, throughTrackXen = true, log, onChange }) {
		this.camera = camera
		this.link = link
		this.throughTrackXen = throughTrackXen
		this.log = log || (() => {})
		this.onChange = onChange || (() => {})
		this.want = { pan: 0, tilt: 0, zoom: 0 }
		this.route = null // 'trackxen' | 'direct' while a move is under way
		this.timer = null
		this.inFlight = 0
		this.lastPreset = 0
	}

	get viaTrackXen() {
		return this.throughTrackXen && this.link.linked
	}

	get moving() {
		return Boolean(this.want.pan || this.want.tilt || this.want.zoom)
	}

	/** Signed pan/tilt speeds while a button is held; 0, 0 when it is let go. */
	panTilt(pan, tilt) {
		this.want.pan = pan
		this.want.tilt = tilt
		this._apply(['pantilt'])
	}

	/** Signed zoom speed 1-8 (> 0 in) while held; 0 when let go. */
	zoom(speed) {
		this.want.zoom = speed
		this._apply(['zoom'])
	}

	/** Stop pan, tilt and zoom. */
	stop() {
		this.want = { pan: 0, tilt: 0, zoom: 0 }
		this._apply(['pantilt', 'zoom'])
	}

	presetRecall(number) {
		this.lastPreset = number
		this.onChange()
		if (this.moving) this.stop() // a move still held would cancel the recall
		if (this.viaTrackXen) {
			this.link.command({ type: 'preset', number }).catch((e) => {
				this.log('warn', `preset ${number} through TrackXen failed (${e.message}): recalled directly`)
				this.camera.presetRecall(number)
			})
		} else {
			this.camera.presetRecall(number)
		}
	}

	/** TrackXen's link changed: a move going through TrackXen that has lost it goes on directly. */
	linkChanged() {
		if (this.route === 'trackxen' && !this.link.linked) {
			this.log('warn', `${this.link.describe()} during a move: driving the camera directly`)
			this._fallBack(this.want.pan, this.want.tilt, this.want.zoom)
		}
	}

	close() {
		clearInterval(this.timer)
		this.timer = null
	}

	// --- the move under way ---

	_apply(axes) {
		if (this.route === null) this.route = this.viaTrackXen ? 'trackxen' : 'direct'
		if (this.route === 'trackxen') this._sendTrackXen(true)
		else this._sendDirect(axes)
		if (this.moving) {
			if (this.route === 'trackxen' && !this.timer) this.timer = setInterval(() => this._sendTrackXen(false), REPEAT_MS)
		} else {
			this.close()
			this.route = null
		}
	}

	_sendTrackXen(changed) {
		if (this.route !== 'trackxen') return
		if (!changed && this.inFlight > 0) return // TrackXen is slow to answer: don't pile up repeats
		const { pan, tilt, zoom } = this.want
		this.inFlight += 1
		this.link
			.command({ type: 'manual', pan, tilt, zoom })
			.catch((e) => {
				if (this.route === 'trackxen' || (!pan && !tilt && !zoom)) {
					this.log('warn', `TrackXen didn't take the move (${e.message}): driving the camera directly`)
					this._fallBack(pan, tilt, zoom)
				}
			})
			.finally(() => {
				this.inFlight -= 1
			})
	}

	/** TrackXen failed during a move (or its stop): from now on straight to the camera. */
	_fallBack(pan, tilt, zoom) {
		if (this.route === 'trackxen') {
			this.close()
			this.route = this.moving ? 'direct' : null
			this._sendDirect(['pantilt', 'zoom'])
		} else if (!pan && !tilt && !zoom) {
			this.camera.stopAll() // the stop that failed: make sure the camera stops
		}
	}

	_sendDirect(axes) {
		if (axes.includes('pantilt')) this.camera.panTilt(this.want.pan, this.want.tilt)
		if (axes.includes('zoom')) this.camera.zoom(this.want.zoom)
	}
}

module.exports = { Control, REPEAT_MS }
