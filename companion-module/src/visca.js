'use strict'
// VISCA over IP to one camera: Sony-style (8-byte header with a sequence number, UDP 52381: BirdDog P400,
// Sony) or plain VISCA in UDP packets (PTZOptics: UDP 1259).
//
// Built for live use, where a button must never wait on the camera:
// - Commands go out at once; nothing queues behind an unanswered one.
// - A move, stop or preset recall that the camera doesn't acknowledge is sent again (lost UDP packet).
//   A newer command on the same axis replaces an older one still waiting, so a stale move is never
//   sent again after its stop.
// - "Command buffer full" is tried again shortly after; a camera that says its sequence numbers are off
//   gets a sequence reset.
// - A power inquiry every 2 s tells whether the camera answers (the module's status), without holding up
//   anything else.

const dgram = require('node:dgram')
const { EventEmitter } = require('node:events')

const PT = { COMMAND: 0x0100, INQUIRY: 0x0110, REPLY: 0x0111, CONTROL: 0x0200, CONTROL_REPLY: 0x0201 }
const PORTS = { sony: 52381, udp: 1259 }
const PAN_MAX = 24
const TILT_MAX = { sony: 23, udp: 20 } // PTZOptics G2: tilt speeds 1-20
const ZOOM_MAX = 7
const FOCUS_MAX = 7
const PRESETS = 128 // shown 1-128 (as TrackXen and BirdUI count), sent as VISCA 0-127

const ERRORS = {
	0x01: 'message length error',
	0x02: 'syntax error',
	0x03: 'command buffer full',
	0x04: 'command cancelled',
	0x05: 'no socket',
	0x41: 'command not executable',
}

const clamp = (value, low, high) => Math.max(low, Math.min(high, Math.round(Number(value) || 0)))
const msg = (...bytes) => Buffer.from([0x81, ...bytes, 0xff])

// --- messages (Sony VISCA, as in BirdDog's and PTZOptics' lists) ---------------------------------------

/** Pan/tilt drive: pan < 0 left, > 0 right; tilt > 0 up, < 0 down; the size is the speed step. */
function panTilt(pan, tilt, tiltMax = TILT_MAX.sony) {
	const p = clamp(Math.abs(pan), 0, PAN_MAX)
	const t = clamp(Math.abs(tilt), 0, tiltMax)
	const panDir = p === 0 ? 3 : pan < 0 ? 1 : 2
	const tiltDir = t === 0 ? 3 : tilt > 0 ? 1 : 2
	return msg(0x01, 0x06, 0x01, Math.max(p, 1), Math.max(t, 1), panDir, tiltDir)
}

/** Zoom: > 0 in (tele), < 0 out (wide), 0 stop; the size is the speed 1-8 (VISCA 0-7). */
function zoom(speed) {
	if (!speed) return msg(0x01, 0x04, 0x07, 0x00)
	const s = clamp(Math.abs(speed) - 1, 0, ZOOM_MAX)
	return msg(0x01, 0x04, 0x07, (speed > 0 ? 0x20 : 0x30) | s)
}

/** Focus: > 0 far, < 0 near, 0 stop; the size is the speed 1-8 (VISCA 0-7). */
function focus(speed) {
	if (!speed) return msg(0x01, 0x04, 0x08, 0x00)
	const s = clamp(Math.abs(speed) - 1, 0, FOCUS_MAX)
	return msg(0x01, 0x04, 0x08, (speed > 0 ? 0x20 : 0x30) | s)
}

const presetNumber = (number) => clamp(number, 1, PRESETS) - 1

/** Values that step up and down: the step command's byte and the direct command's byte. */
const ADJUST = {
	red_gain: { label: 'Red gain', step: 0x03, direct: 0x43, max: 255 },
	blue_gain: { label: 'Blue gain', step: 0x04, direct: 0x44, max: 255 },
	colour_temperature: { label: 'Colour temperature', step: 0x20, direct: null, max: 0x37 },
	iris: { label: 'Iris', step: 0x0b, direct: 0x4b, max: 255 },
	shutter: { label: 'Shutter', step: 0x0a, direct: 0x4a, max: 255 },
	gain: { label: 'Gain', step: 0x0c, direct: 0x4c, max: 255 },
	brightness: { label: 'Brightness (exposure mode Bright)', step: 0x0d, direct: 0x4d, max: 255 },
	exposure_compensation: { label: 'Exposure compensation', step: 0x0e, direct: 0x4e, max: 14 },
	sharpness: { label: 'Sharpness (aperture)', step: 0x02, direct: 0x42, max: 15 },
	wdr: { label: 'Wide dynamic range (WDR) strength', step: 0x21, direct: 0x51, max: 255 },
}

/** Picture levels with no step command: set directly, so the module keeps the last value it sent. */
const LEVELS = {
	saturation: { label: 'Saturation', min: 0, max: 14, start: 4 },
	hue: { label: 'Hue', min: 0, max: 14, start: 7 },
	picture_brightness: { label: 'Picture brightness', min: 0, max: 14, start: 7, direct: 0xa1 },
	contrast: { label: 'Contrast', min: 0, max: 14, start: 7, direct: 0xa2 },
}

const messages = {
	panTilt,
	panTiltStop: () => panTilt(0, 0),
	home: () => msg(0x01, 0x06, 0x04),
	zoom,
	focus,
	focusAuto: () => msg(0x01, 0x04, 0x38, 0x02),
	focusManual: () => msg(0x01, 0x04, 0x38, 0x03),
	focusOnePush: () => msg(0x01, 0x04, 0x18, 0x01),
	presetRecall: (number) => msg(0x01, 0x04, 0x3f, 0x02, presetNumber(number)),
	presetSave: (number) => msg(0x01, 0x04, 0x3f, 0x01, presetNumber(number)),
	power: (on) => msg(0x01, 0x04, 0x00, on ? 0x02 : 0x03),
	exposureMode: (mode) => msg(0x01, 0x04, 0x39, mode),
	/** what: 0x0a shutter, 0x0b iris, 0x0c gain, 0x0d brightness; step: 0x02 up, 0x03 down, 0x00 reset */
	exposureStep: (what, step) => msg(0x01, 0x04, what, step),
	backlight: (on) => msg(0x01, 0x04, 0x33, on ? 0x02 : 0x03),
	whiteBalance: (mode) => msg(0x01, 0x04, 0x35, mode),
	whiteBalanceTrigger: () => msg(0x01, 0x04, 0x10, 0x05),

	// --- picture: colour, sharpness, noise, exposure values ---
	// Byte codes follow Sony VISCA as PTZOptics (G2) and BirdDog (X5) list them. BirdDog didn't publish a
	// P400 list; it speaks the same Sony set. A camera that lacks one answers "syntax error" (logged).
	/** Relative step of a value (ADJUST below): step 0x02 up, 0x03 down, 0x00 back to the default. */
	adjust: (code, step) => msg(0x01, 0x04, code, step),
	/** A value set directly (DIRECT below), sent as two nibbles 0p 0q. */
	direct: (code, value) => {
		const v = clamp(value, 0, 255)
		return msg(0x01, 0x04, code, 0x00, 0x00, v >> 4, v & 0x0f)
	},
	/** Colour temperature in kelvin (2500-8000, 100 K steps); used in the white balance mode "Colour temperature". */
	colourTemperature: (kelvin) => {
		const v = clamp((clamp(kelvin, 2500, 8000) - 2500) / 100, 0, 0x37)
		return msg(0x01, 0x04, 0x20, v >> 4, v & 0x0f)
	},
	/** Saturation (colour gain) 0-14: 0 = 60 %, 4 = 100 %, 14 = 200 %. */
	saturation: (level) => msg(0x01, 0x04, 0x49, 0x00, 0x00, 0x00, clamp(level, 0, 14)),
	/** Hue 0-14: 7 = no shift, 0 = -14°, 14 = +14°. */
	hue: (level) => msg(0x01, 0x04, 0x4f, 0x00, 0x00, 0x00, clamp(level, 0, 14)),
	/** Sharpness (aperture) mode: auto or manual. */
	sharpnessAuto: (on) => msg(0x01, 0x04, 0x05, on ? 0x02 : 0x03),
	/** 2D noise reduction 0 (off) - 5. */
	noise2d: (level) => msg(0x01, 0x04, 0x53, clamp(level, 0, 5)),
	/** 3D noise reduction 0 (off) - 8. */
	noise3d: (level) => msg(0x01, 0x04, 0x54, clamp(level, 0, 8)),
	exposureCompensation: (on) => msg(0x01, 0x04, 0x3e, on ? 0x02 : 0x03),
	/** Anti-flicker: 0 off, 1 50 Hz, 2 60 Hz. */
	flicker: (mode) => msg(0x01, 0x04, 0x23, clamp(mode, 0, 2)),
	/** Mirror (left-right). */
	mirror: (on) => msg(0x01, 0x04, 0x61, on ? 0x02 : 0x03),
	/** Flip (upside down, e.g. a ceiling mount). */
	flip: (on) => msg(0x01, 0x04, 0x66, on ? 0x02 : 0x03),
	/** Black and white picture on or off. */
	blackAndWhite: (on) => msg(0x01, 0x04, 0x63, on ? 0x04 : 0x00),
	inquiryPower: () => Buffer.from([0x81, 0x09, 0x04, 0x00, 0xff]),
}

/**
 * The settings the module reads back from the camera (VISCA inquiries, 81 09 04 xx FF), for the buttons'
 * feedback. `size`: the reply's data bytes (1: a mode byte; 4: nibbles 0p 0q 0r 0s). A camera that doesn't
 * know one answers "syntax error"; it is then left out.
 */
const INQUIRIES = {
	power: { code: 0x00, size: 1, label: 'Power' }, // 02 on, 03 standby
	focus_mode: { code: 0x38, size: 1, label: 'Focus mode' }, // 02 auto, 03 manual
	wb: { code: 0x35, size: 1, label: 'White balance mode' },
	ae: { code: 0x39, size: 1, label: 'Exposure mode' },
	exposure_compensation_on: { code: 0x3e, size: 1, label: 'Exposure compensation on' },
	backlight: { code: 0x33, size: 1, label: 'Backlight' },
	sharpness_auto: { code: 0x05, size: 1, label: 'Auto sharpness' },
	black_and_white: { code: 0x63, size: 1, label: 'Picture effect' }, // 04 black and white
	mirror: { code: 0x61, size: 1, label: 'Mirror' },
	flip: { code: 0x66, size: 1, label: 'Flip' },
	noise2d: { code: 0x53, size: 1, label: '2D noise reduction' },
	noise3d: { code: 0x54, size: 1, label: '3D noise reduction' },
	flicker: { code: 0x55, size: 1, label: 'Anti-flicker' },
	colour_temperature: { code: 0x20, size: [1, 2, 4], label: 'Colour temperature' },
	red_gain: { code: 0x43, size: 4, label: 'Red gain' },
	blue_gain: { code: 0x44, size: 4, label: 'Blue gain' },
	iris: { code: 0x4b, size: 4, label: 'Iris' },
	shutter: { code: 0x4a, size: 4, label: 'Shutter' },
	gain: { code: 0x4c, size: 4, label: 'Gain' },
	brightness: { code: 0x4d, size: 4, label: 'Brightness' },
	exposure_compensation: { code: 0x4e, size: 4, label: 'Exposure compensation' },
	sharpness: { code: 0x42, size: 4, label: 'Sharpness' },
	wdr: { code: 0x51, size: 4, label: 'WDR strength' },
	saturation: { code: 0x49, size: 4, label: 'Saturation' },
	hue: { code: 0x4f, size: 4, label: 'Hue' },
	picture_brightness: { code: 0xa1, size: 4, label: 'Picture brightness' },
	contrast: { code: 0xa2, size: 4, label: 'Contrast' },
	zoom_position: { code: 0x47, size: 4, label: 'Zoom position' },
}

/** An inquiry reply's value: a mode byte as it is, else the low nibbles joined (00 00 0p 0q -> pq). */
function inquiryValue(data, size) {
	const sizes = Array.isArray(size) ? size : [size]
	if (!sizes.includes(data.length)) return null
	if (data.length === 1) return data[0]
	let value = 0
	for (const b of data) value = (value << 4) | (b & 0x0f)
	return value
}

// --- framing and replies ------------------------------------------------------------------------------------

function frame(payloadType, payload, seq) {
	const header = Buffer.alloc(8)
	header.writeUInt16BE(payloadType, 0)
	header.writeUInt16BE(payload.length, 2)
	header.writeUInt32BE(seq >>> 0, 4)
	return Buffer.concat([header, payload])
}

function unframe(packet) {
	if (packet.length < 8) return null
	const length = packet.readUInt16BE(2)
	return { type: packet.readUInt16BE(0), seq: packet.readUInt32BE(4), payload: packet.subarray(8, 8 + length) }
}

/** VISCA messages in a payload (each ends with 0xFF), as {kind: 'ack'|'done'|'error', socket, data, error}. */
function parseReplies(payload) {
	const out = []
	let start = 0
	for (let i = 0; i < payload.length; i++) {
		if (payload[i] !== 0xff) continue
		const m = payload.subarray(start, i + 1)
		start = i + 1
		if (m.length < 3 || (m[0] & 0xf0) !== 0x90) continue
		const kind = m[1] & 0xf0
		const socket = m[1] & 0x0f
		if (kind === 0x40) out.push({ kind: 'ack', socket })
		else if (kind === 0x50) out.push({ kind: 'done', socket, data: m.subarray(2, m.length - 1) })
		else if (kind === 0x60) out.push({ kind: 'error', socket, error: m.length > 3 ? m[2] : 0 })
	}
	return out
}

// --- the camera -------------------------------------------------------------------------------------------

// How a command is sent again when the camera doesn't acknowledge it: moves and presets once, stops twice
// and sooner. Relative steps (iris up, ...) are never repeated: a lost acknowledgement would step twice.
const RETRY = {
	move: { tries: 2, after: 250 },
	stop: { tries: 3, after: 150 },
	once: { tries: 2, after: 300 },
	step: { tries: 1, after: 300 },
}
const KEEPALIVE_MS = 2000
const POLL_MS = 4000 // one round of reading the camera's settings
const ASK_TIMEOUT_MS = 400 // an inquiry not answered by then is given up (the next one goes)
const REFRESH_AFTER_MS = 250 // a setting changed from here is read back this much later
const SILENT_AFTER_MS = 4500 // no reply for this long: the camera isn't answering

class ViscaCamera extends EventEmitter {
	/**
	 * @param {{host: string, port?: number, protocol?: 'sony'|'udp', log?: (level: string, text: string) => void,
	 *          keepaliveMs?: number, silentAfterMs?: number, readSettings?: boolean, pollMs?: number}} options
	 */
	constructor({
		host,
		port,
		protocol = 'sony',
		log,
		keepaliveMs = KEEPALIVE_MS,
		silentAfterMs = SILENT_AFTER_MS,
		readSettings = true,
		pollMs = POLL_MS,
	}) {
		super()
		this.host = host
		this.protocol = protocol === 'udp' ? 'udp' : 'sony'
		this.port = port || PORTS[this.protocol]
		this.tiltMax = TILT_MAX[this.protocol]
		this.log = log || (() => {})
		this.keepaliveMs = keepaliveMs
		this.silentAfterMs = silentAfterMs
		this.pollMs = pollMs
		this.seq = 0
		this.pending = new Map() // seq -> {buffer, channel, retry, tries, timer}
		this.channels = new Map() // 'pantilt' | 'zoom' | 'focus' | ... -> seq of the newest command
		this.lastReply = 0
		this.ok = false
		this.state = 'connecting' // 'connecting' | 'ok' | 'silent'
		this.isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host)
		this.socket = null
		this.timers = new Set()
		this.loggedErrors = new Set()
		// reading the camera's settings back (inquiries, one at a time)
		this.readSettings = readSettings
		this.values = {} // INQUIRIES id -> the camera's value
		this.unsupported = new Set() // inquiries the camera doesn't know
		this.syntaxErrors = new Map() // id -> syntax errors so far
		this.asking = null // {id, seq, timer} of the inquiry waiting for its reply
		this.askQueue = [] // ids to ask first (after a command, or the keepalive)
		this.cycle = [] // the rest of the round of inquiries
		this.lastSentInquiry = false // (plain VISCA: an error answers the last packet sent)
	}

	start() {
		if (this.socket) return
		const socket = dgram.createSocket('udp4')
		this.socket = socket
		socket.on('message', (data, rinfo) => this._onPacket(data, rinfo))
		socket.on('error', (err) => {
			this.log('warn', `VISCA socket: ${err.message}`)
		})
		socket.bind(0, () => {
			if (this.socket !== socket) return
			if (this.protocol === 'sony') this._resetSequence()
			this._keepalive()
		})
		this.startedAt = Date.now()
		this.keepaliveTimer = setInterval(() => this._keepalive(), this.keepaliveMs)
	}

	close() {
		clearInterval(this.keepaliveTimer)
		if (this.asking) clearTimeout(this.asking.timer)
		this.asking = null
		for (const t of this.timers) clearTimeout(t)
		this.timers.clear()
		for (const p of this.pending.values()) clearTimeout(p.timer)
		this.pending.clear()
		const socket = this.socket
		this.socket = null
		if (!socket) return
		const shut = () => {
			try {
				socket.close()
			} catch (e) {
				// already closed
			}
		}
		// A stop sent just before (the connection closed while a button was held) still goes out.
		if (socket.sending > 0) socket.once('flushed', shut)
		else shut()
	}

	status() {
		const message = { connecting: 'connecting', ok: 'answering', silent: 'not answering' }[this.state]
		return { ok: this.ok, state: this.state, message }
	}

	_setState(state) {
		if (state === this.state) return
		this.state = state
		this.ok = state === 'ok'
		this.emit('status', this.status())
		if (this.ok) this._askNext() // (start reading the settings)
	}

	// --- what the buttons do ---

	/** Signed pan/tilt speeds (0, 0 = stop). */
	panTilt(pan, tilt) {
		const stop = !pan && !tilt
		this.send(messages.panTilt(pan, tilt, this.tiltMax), 'pantilt', stop ? RETRY.stop : RETRY.move)
	}

	/** Signed zoom speed 1-8 (0 = stop). */
	zoom(speed) {
		this.send(messages.zoom(speed), 'zoom', speed ? RETRY.move : RETRY.stop)
	}

	/** Signed focus speed 1-8, > 0 far (0 = stop). */
	focus(speed) {
		this.send(messages.focus(speed), 'focus', speed ? RETRY.move : RETRY.stop)
	}

	stopAll() {
		this.panTilt(0, 0)
		this.zoom(0)
	}

	presetRecall(number) {
		this.send(messages.presetRecall(number), 'pantilt', RETRY.once) // replaces a move still waiting
	}

	/** Any other command: `repeatable` ones are sent again when not acknowledged. */
	command(buffer, repeatable = true) {
		this.send(buffer, null, repeatable ? RETRY.once : RETRY.step)
	}

	// --- sending ---

	send(buffer, channel, retry = RETRY.once) {
		if (!this.socket) return
		if (channel) {
			const older = this.channels.get(channel)
			if (older !== undefined) this._settle(older) // a newer command on this axis replaces it
		}
		const entry = { buffer, channel, retry, tries: 0, timer: null, seq: 0 }
		this._transmit(entry)
	}

	_transmit(entry) {
		if (!this.socket) return
		entry.tries += 1
		this.seq = (this.seq + 1) >>> 0
		const seq = this.seq
		entry.seq = seq
		this.pending.set(seq, entry)
		if (entry.channel) this.channels.set(entry.channel, seq)
		this._write(this.protocol === 'sony' ? frame(PT.COMMAND, entry.buffer, seq) : entry.buffer)
		this.lastSentInquiry = false
		entry.timer = setTimeout(() => {
			if (this.pending.get(seq) !== entry) return
			this.pending.delete(seq)
			if (entry.tries < entry.retry.tries) this._transmit(entry)
			else if (entry.channel && this.channels.get(entry.channel) === seq) this.channels.delete(entry.channel)
		}, entry.retry.after)
	}

	_settle(seq) {
		const entry = this.pending.get(seq)
		if (!entry) return null
		clearTimeout(entry.timer)
		this.pending.delete(seq)
		if (entry.channel && this.channels.get(entry.channel) === seq) this.channels.delete(entry.channel)
		return entry
	}

	_write(packet) {
		const socket = this.socket
		if (!socket) return
		socket.sending = (socket.sending || 0) + 1 // packets handed to the socket and not yet sent
		try {
			socket.send(packet, this.port, this.host, () => {
				socket.sending -= 1
				if (socket.sending === 0) socket.emit('flushed')
			})
		} catch (e) {
			socket.sending -= 1
			this._logOnce('send', 'warn', `VISCA send to ${this.host}:${this.port} failed: ${e.message}`)
		}
	}

	_resetSequence() {
		this.seq = 0
		this._write(frame(PT.CONTROL, Buffer.from([0x01]), 0))
	}

	_keepalive() {
		if (!this.socket) return
		this.ask(['power'])
		const since = this.lastReply || this.startedAt
		if (Date.now() - since > this.silentAfterMs) this._setState('silent')
	}

	// --- reading the camera's settings ---

	/** Read these settings next (soon after a command changed them: `delay` ms). */
	ask(ids, delay = 0) {
		const go = () => {
			for (const id of ids) {
				if (INQUIRIES[id] && !this.unsupported.has(id) && !this.askQueue.includes(id)) this.askQueue.push(id)
			}
			this._askNext()
		}
		if (!delay) return go()
		const t = setTimeout(() => {
			this.timers.delete(t)
			go()
		}, delay)
		this.timers.add(t)
	}

	/** Read these settings back a moment after a command changed them. */
	refresh(ids) {
		if (this.readSettings) this.ask(ids, REFRESH_AFTER_MS)
	}

	_askNext() {
		if (!this.socket || this.asking) return
		let id = this.askQueue.shift()
		if (!id && this.readSettings && this.state === 'ok') {
			if (!this.cycle.length) {
				const now = Date.now()
				if (now - (this.cycleStarted || 0) < this.pollMs) return this._askLater(this.pollMs - (now - this.cycleStarted))
				this.cycleStarted = now
				this.cycle = Object.keys(INQUIRIES).filter((k) => k !== 'power' && !this.unsupported.has(k))
			}
			id = this.cycle.shift()
		}
		if (!id) return
		const inquiry = INQUIRIES[id]
		const packet = Buffer.from([0x81, 0x09, 0x04, inquiry.code, 0xff])
		this.seq = (this.seq + 1) >>> 0
		const seq = this.seq
		const asking = { id, seq, timer: null }
		asking.timer = setTimeout(() => {
			if (this.asking !== asking) return
			this.asking = null
			this._askNext()
		}, ASK_TIMEOUT_MS)
		this.asking = asking
		this._write(this.protocol === 'sony' ? frame(PT.INQUIRY, packet, seq) : packet)
		this.lastSentInquiry = true
	}

	_askLater(ms) {
		if (this.askTimer) return
		this.askTimer = setTimeout(
			() => {
				this.timers.delete(this.askTimer)
				this.askTimer = null
				this._askNext()
			},
			Math.max(20, ms),
		)
		this.timers.add(this.askTimer)
	}

	/** The inquiry waiting got its answer (data) or an error. */
	_answered(reply) {
		const asking = this.asking
		clearTimeout(asking.timer)
		this.asking = null
		if (reply.kind === 'error') {
			if (reply.error === 0x02) {
				const n = (this.syntaxErrors.get(asking.id) || 0) + 1
				this.syntaxErrors.set(asking.id, n)
				if (n >= 2) {
					this.unsupported.add(asking.id)
					this.log('debug', `camera ${this.host} doesn't answer "${INQUIRIES[asking.id].label}": left out`)
				}
			}
		} else {
			const value = inquiryValue(reply.data, INQUIRIES[asking.id].size)
			if (value !== null && this.values[asking.id] !== value) {
				this.values[asking.id] = value
				this.emit('values', { [asking.id]: value })
			}
		}
		// a little gap between inquiries spreads a round over the poll time
		const gap = this.askQueue.length ? 0 : Math.min(150, this.pollMs / (Object.keys(INQUIRIES).length * 2))
		if (gap) this._askLater(gap)
		else this._askNext()
	}

	// --- replies ---

	_onPacket(data, rinfo) {
		if (this.isIp && rinfo && rinfo.address !== this.host) return // only the camera's own replies
		this.lastReply = Date.now()
		this._setState('ok')
		if (this.protocol === 'sony') {
			const packet = unframe(data)
			if (!packet) return
			if (packet.type === PT.CONTROL_REPLY) {
				// 0x01 = reset acknowledged; 0x0F 0x01 = the camera found the sequence numbers out of order
				if (packet.payload[0] === 0x0f) this._resetSequence()
				return
			}
			for (const reply of parseReplies(packet.payload)) this._onReply(reply, packet.seq)
		} else {
			for (const reply of parseReplies(data)) this._onReply(reply, null)
		}
	}

	_onReply(reply, seq) {
		// an inquiry's answer: by its sequence number (Sony header), else the one waiting (plain VISCA)
		const asking = this.asking
		if (asking && seq !== null && seq === asking.seq && reply.kind !== 'ack') return this._answered(reply)
		if (reply.kind === 'done' && reply.socket === 0) {
			if (asking && seq === null) this._answered(reply)
			return // (an answer that came too late: dropped)
		}
		if (asking && seq === null && reply.kind === 'error' && reply.socket === 0 && this.lastSentInquiry) {
			return this._answered(reply)
		}
		// which command is answered: by its sequence number (Sony header), else the oldest one waiting
		if (seq === null || !this.pending.has(seq)) {
			if (reply.kind === 'done') return // a completion: the ACK already settled it
			seq = this.pending.keys().next().value
			if (seq === undefined) return
		}
		if (reply.kind === 'error') {
			const entry = this._settle(seq)
			if (reply.error === 0x03 && entry && entry.tries < entry.retry.tries + 1) {
				// buffer full: once more a little later (unless a newer command took this axis meanwhile)
				const t = setTimeout(() => {
					this.timers.delete(t)
					if (!entry.channel || !this.channels.has(entry.channel)) this._transmit(entry)
				}, 100)
				this.timers.add(t)
				return
			}
			if (reply.error !== 0x04) {
				const text = ERRORS[reply.error] || `error 0x${reply.error.toString(16)}`
				this._logOnce(`error-${reply.error}`, 'warn', `camera ${this.host}: ${text}`)
			}
			return
		}
		if (reply.kind === 'ack' || reply.kind === 'done') this._settle(seq)
	}

	_logOnce(key, level, text) {
		if (this.loggedErrors.has(key)) return
		this.loggedErrors.add(key)
		this.log(level, text)
		const t = setTimeout(() => {
			this.timers.delete(t)
			this.loggedErrors.delete(key)
		}, 60000)
		this.timers.add(t)
	}
}

module.exports = {
	ViscaCamera,
	messages,
	ADJUST,
	LEVELS,
	INQUIRIES,
	inquiryValue,
	frame,
	unframe,
	parseReplies,
	PT,
	PORTS,
	PAN_MAX,
	TILT_MAX,
	PRESETS,
}
