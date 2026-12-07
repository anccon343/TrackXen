'use strict'
// Stand-ins for a camera and for TrackXen, on this computer.

const dgram = require('node:dgram')
const http = require('node:http')
const { frame, unframe, PT } = require('../src/visca')

/** A VISCA camera on 127.0.0.1: records what it gets, and answers like a P400 (or not, as told). */
class FakeCamera {
	constructor(protocol = 'sony') {
		this.protocol = protocol
		this.received = [] // {type, seq, payload (hex string)}
		this.answer = true // ACK and complete commands
		this.dropNext = 0 // ignore this many of the next commands entirely
		this.errorNext = null // answer the next command with this VISCA error code
		// inquiry code -> the reply's data bytes; an inquiry not listed gets "syntax error"
		this.settings = { 0x00: [0x02] }
	}

	/** The inquiries received (hex). */
	inquiries() {
		return this.received.filter((r) => r.type === PT.INQUIRY).map((r) => r.payload)
	}

	start() {
		return new Promise((resolve) => {
			this.socket = dgram.createSocket('udp4')
			this.socket.on('message', (data, rinfo) => this._onPacket(data, rinfo))
			this.socket.bind(0, '127.0.0.1', () => {
				this.port = this.socket.address().port
				resolve(this)
			})
		})
	}

	close() {
		this.socket.close()
	}

	/** The VISCA commands (not inquiries or control) received, as hex strings. */
	commands() {
		return this.received.filter((r) => r.type === PT.COMMAND || r.type === null).map((r) => r.payload)
	}

	_onPacket(data, rinfo) {
		let type = null
		let seq = 0
		let payload = data
		if (this.protocol === 'sony') {
			const p = unframe(data)
			;({ type, seq, payload } = p)
		} else if (data[1] === 0x09) {
			type = PT.INQUIRY
		}
		const hex = Buffer.from(payload).toString('hex')
		if (this.protocol === 'sony' && type === PT.CONTROL) {
			this.received.push({ type, seq, payload: hex })
			this._send(PT.CONTROL_REPLY, Buffer.from([0x01]), seq, rinfo)
			return
		}
		if (type === PT.INQUIRY) {
			this.received.push({ type, seq, payload: hex })
			if (!this.answer) return
			const data = this.settings[payload[3]]
			const reply = data ? [0x90, 0x50, ...data, 0xff] : [0x90, 0x60, 0x02, 0xff]
			this._send(PT.REPLY, Buffer.from(reply), seq, rinfo)
			return
		}
		this.received.push({ type: this.protocol === 'sony' ? type : null, seq, payload: hex })
		if (this.dropNext > 0) {
			this.dropNext -= 1
			return
		}
		if (!this.answer) return
		if (this.errorNext !== null) {
			const code = this.errorNext
			this.errorNext = null
			this._send(PT.REPLY, Buffer.from([0x90, 0x60, code, 0xff]), seq, rinfo)
			return
		}
		this._send(PT.REPLY, Buffer.from([0x90, 0x41, 0xff]), seq, rinfo)
		this._send(PT.REPLY, Buffer.from([0x90, 0x51, 0xff]), seq, rinfo)
	}

	_send(type, payload, seq, rinfo) {
		const packet = this.protocol === 'sony' ? frame(type, payload, seq) : payload
		this.socket.send(packet, rinfo.port, rinfo.address)
	}
}

/** TrackXen's HTTP API as the module uses it: /api/companion and /api/command. */
class FakeTrackXen {
	constructor(cameras, { pin = '' } = {}) {
		this.cameras = cameras
		this.pin = pin
		this.commands = []
		this.reply = () => ({ ok: true })
	}

	start() {
		return new Promise((resolve) => {
			this.sockets = new Set()
			this.server = http.createServer((req, res) => this._handle(req, res))
			this.server.on('connection', (s) => {
				this.sockets.add(s)
				s.on('close', () => this.sockets.delete(s))
			})
			this.server.listen(this.port || 0, '127.0.0.1', () => {
				this.port = this.server.address().port
				resolve(this)
			})
		})
	}

	/** TrackXen closed: the port stops answering, open connections are cut. */
	stop() {
		return new Promise((resolve) => {
			for (const s of this.sockets) s.destroy()
			this.server.close(() => resolve())
		})
	}

	get address() {
		return `127.0.0.1:${this.port}`
	}

	_handle(req, res) {
		const chunks = []
		req.on('data', (c) => chunks.push(c))
		req.on('end', () => {
			const json = (status, body) => {
				res.writeHead(status, { 'Content-Type': 'application/json' })
				res.end(JSON.stringify(body))
			}
			if (this.pin && req.headers['x-trackxen-pin'] !== this.pin) return json(401, { detail: 'PIN required' })
			if (req.method === 'GET' && req.url === '/api/companion') {
				return json(200, { app: 'TrackXen', version: '0.1.0', build: 7, cameras: this.cameras })
			}
			if (req.method === 'POST' && req.url === '/api/command') {
				const cmd = JSON.parse(Buffer.concat(chunks).toString('utf8'))
				this.commands.push(cmd)
				return json(200, this.reply(cmd))
			}
			json(404, { detail: 'Not Found' })
		})
	}
}

function camera(id, host, fields = {}) {
	return {
		id,
		name: `Camera ${id.slice(3)}`,
		host,
		visca_port: 52381,
		camera_ok: true,
		tracking: false,
		state: 'idle',
		target: null,
		slot: 0,
		slot_names: ['Sermon', 'Worship', 'Panel', 'Profile 4', 'Profile 5'],
		on_air: false,
		on_air_manual: null,
		audio_follow: false,
		loop: false,
		loop_ready: true,
		pose: { pan: 1.5, tilt: -2.25, zoom: 2266 },
		...fields,
	}
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(condition, timeout = 3000) {
	const deadline = Date.now() + timeout
	while (Date.now() < deadline) {
		if (condition()) return true
		await sleep(10)
	}
	return condition()
}

module.exports = { FakeCamera, FakeTrackXen, camera, sleep, until }
