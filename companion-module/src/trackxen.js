'use strict'
// The link to TrackXen, when it runs: its HTTP API on the TrackXen PC (port 8090).
//
// It asks GET /api/companion every second: TrackXen's cameras with their addresses and states. The
// camera of this Companion connection is found by its address (or by the TrackXen camera chosen in the
// connection's settings). While TrackXen answers and has the camera, the link is "linked": the module's
// TrackXen buttons work, and moves and preset recalls go through TrackXen. When TrackXen is closed or
// stops answering, the link drops within about a second and the module drives the camera directly.

const http = require('node:http')
const { EventEmitter } = require('node:events')

const DEFAULT_PORT = 8090
const POLL_MS = 1000
const POLL_TIMEOUT_MS = 900
const COMMAND_TIMEOUT_MS = 1200

const STATES = {
	off: 'not used',
	connecting: 'connecting',
	offline: 'not running',
	pin: 'asks for a PIN',
	no_camera: 'does not have this camera',
	linked: 'linked',
}

/** "192.168.1.5", "192.168.1.5:8090" or "http://pc:8090/" -> {host, port}; empty -> null. */
function parseAddress(text) {
	let t = String(text || '').trim()
	if (!t) return null
	t = t.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
	const m = t.match(/^([^:]+)(?::(\d+))?$/)
	if (!m) return null
	return { host: m[1], port: m[2] ? Number(m[2]) : DEFAULT_PORT }
}

const sameHost = (a, b) =>
	String(a || '')
		.trim()
		.toLowerCase() ===
	String(b || '')
		.trim()
		.toLowerCase()

class TrackXenLink extends EventEmitter {
	/**
	 * @param {{address: string, pin?: string, camera?: string, cameraHost: string,
	 *          log?: (level: string, text: string) => void, pollMs?: number}} options
	 * `camera` is a TrackXen camera id (cam1..cam4), or "auto": the one with this connection's camera address.
	 */
	constructor({ address, pin, camera = 'auto', cameraHost, log, pollMs = POLL_MS }) {
		super()
		this.target = parseAddress(address)
		this.pin = String(pin || '').trim()
		this.cameraChoice = camera || 'auto'
		this.cameraHost = cameraHost
		this.log = log || (() => {})
		this.pollMs = pollMs
		this.state = this.target ? 'connecting' : 'off'
		this.camera = null // this camera as TrackXen sees it (from /api/companion)
		this.version = ''
		this.agent = new http.Agent({ keepAlive: true, maxSockets: 4 })
		this.timer = null
		this.closed = false
	}

	get linked() {
		return this.state === 'linked' && this.camera !== null
	}

	/** TrackXen answers (whether or not it has this camera): STOP ALL can go to it. */
	get online() {
		return this.state === 'linked' || this.state === 'no_camera'
	}

	describe() {
		if (this.state === 'linked') return `TrackXen linked (${this.camera.name || this.camera.id})`
		return `TrackXen ${STATES[this.state]}`
	}

	start() {
		if (this.target) this._poll()
	}

	close() {
		this.closed = true
		clearTimeout(this.timer)
		this.agent.destroy()
	}

	/** Send a command (POST /api/command). Camera commands go to this camera unless `camera` is given. */
	async command(body) {
		if (!this.online) throw new Error(`TrackXen ${STATES[this.state]}`)
		const cmd = { ...body }
		if (cmd.type !== 'stop_all' && cmd.camera === undefined) {
			if (!this.linked) throw new Error(`TrackXen ${STATES[this.state]}`)
			cmd.camera = this.camera.id
		}
		let reply
		try {
			reply = await this._request('POST', '/api/command', cmd, COMMAND_TIMEOUT_MS)
		} catch (e) {
			this._set('offline', null) // the poll finds it again within a second if it is still there
			throw e
		}
		if (reply.status === 401) {
			this._set('pin', null)
			throw new Error('TrackXen asks for a PIN')
		}
		if (reply.status !== 200 || !reply.body || reply.body.ok === false) {
			throw new Error((reply.body && (reply.body.error || reply.body.detail)) || `HTTP ${reply.status}`)
		}
		return reply.body
	}

	// --- polling ---

	async _poll() {
		if (this.closed) return
		try {
			const reply = await this._request('GET', '/api/companion', null, POLL_TIMEOUT_MS)
			if (reply.status === 401) this._set('pin', null)
			else if (reply.status !== 200 || !reply.body || !Array.isArray(reply.body.cameras)) {
				this._set('offline', null, `answered HTTP ${reply.status}`)
			} else {
				this.version = String(reply.body.version || '')
				const cameras = reply.body.cameras
				const camera =
					this.cameraChoice === 'auto'
						? cameras.find((c) => sameHost(c.host, this.cameraHost))
						: cameras.find((c) => c.id === this.cameraChoice)
				this._set(camera ? 'linked' : 'no_camera', camera || null)
			}
		} catch (e) {
			this._set('offline', null, e.message)
		}
		if (this.closed) return
		this.timer = setTimeout(() => this._poll(), this.online ? this.pollMs : this.pollMs * 2)
	}

	_set(state, camera, detail) {
		const before = this.state
		const was = JSON.stringify(this.camera)
		this.state = state
		this.camera = camera
		if (before !== state) {
			const why = detail && state === 'offline' ? ` (${detail})` : ''
			this.log(state === 'linked' ? 'info' : 'debug', `${this.describe()}${why}`)
		}
		if (before !== state || was !== JSON.stringify(camera)) this.emit('change', { state, camera })
	}

	_request(method, path, body, timeout) {
		return new Promise((resolve, reject) => {
			const data = body ? Buffer.from(JSON.stringify(body)) : null
			const headers = { Accept: 'application/json' }
			if (data) {
				headers['Content-Type'] = 'application/json'
				headers['Content-Length'] = data.length
			}
			if (this.pin) headers['X-TrackXen-PIN'] = this.pin
			const req = http.request(
				{ host: this.target.host, port: this.target.port, method, path, headers, agent: this.agent, timeout },
				(res) => {
					const chunks = []
					res.on('data', (c) => chunks.push(c))
					res.on('end', () => {
						let parsed = null
						try {
							parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
						} catch (e) {
							// not JSON: another program on that port
						}
						resolve({ status: res.statusCode, body: parsed })
					})
					res.on('error', reject)
				},
			)
			req.on('timeout', () => req.destroy(new Error('no answer')))
			req.on('error', reject)
			req.end(data || undefined)
		})
	}
}

module.exports = { TrackXenLink, parseAddress, STATES, DEFAULT_PORT }
