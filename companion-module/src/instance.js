'use strict'
// The Companion connection: one camera, and TrackXen when it runs.
//
// `createInstanceClass(base)` takes @companion-module/base as an argument, so the tests can run the
// connection with a stand-in for Companion.

const { ViscaCamera } = require('./visca')
const { TrackXenLink } = require('./trackxen')
const { Control } = require('./control')
const { configFields, normalize } = require('./config')
const definitions = require('./definitions')

function createInstanceClass(base) {
	const { InstanceBase, InstanceStatus } = base

	return class TrackXenPtzInstance extends InstanceBase {
		async init(config) {
			this.config = config
			this.start()
		}

		async configUpdated(config) {
			this.stop()
			this.config = config
			this.start()
		}

		async destroy() {
			this.stop()
		}

		getConfigFields() {
			return configFields(base)
		}

		start() {
			const c = normalize(this.config)
			const log = (level, text) => this.log(level, text)
			this.settings = c
			this.ptSpeed = c.ptSpeed
			this.zoomSpeed = c.zoomSpeed
			this.picture = {} // picture settings last sent from here (for feedbacks): {wb: 0x00, mirror: 'on', ...}
			this.levels = {} // saturation, hue, ... last sent from here
			this.pressedAt = {} // when a picture key was last pressed here (its state shows until read back)
			this.camera = new ViscaCamera({
				host: c.host,
				port: c.port,
				protocol: c.protocol,
				log,
				readSettings: c.readSettings,
			})
			this.link = new TrackXenLink({
				address: c.trackxen,
				pin: c.pin,
				camera: c.trackxenCamera,
				cameraHost: c.host,
				log,
			})
			this.control = new Control({
				camera: this.camera,
				link: this.link,
				throughTrackXen: c.route,
				log,
				onChange: () => this.refresh(),
			})
			this.setActionDefinitions(definitions.actions(this, base))
			this.setFeedbackDefinitions(definitions.feedbacks(this, base))
			this.setVariableDefinitions(definitions.VARIABLES)
			this.setPresetDefinitions(definitions.presets(this, base))
			this.camera.on('status', () => this.refresh())
			this.camera.on('values', () => this.refresh())
			this.link.on('change', () => {
				this.control.linkChanged()
				this.refresh()
			})
			if (!c.host) {
				this.updateStatus(InstanceStatus.BadConfig, 'Set the camera IP address')
				return
			}
			this.camera.start()
			this.link.start()
			this.refresh()
		}

		stop() {
			if (!this.camera) return
			if (this.control.moving) this.control.stop() // a button still held: don't leave the camera moving
			this.control.close()
			this.camera.close()
			this.link.close()
		}

		/** Status, variables and feedbacks from the camera's and TrackXen's current state. */
		refresh() {
			if (!this.camera || !this.settings.host) return
			const camera = this.camera.status()
			const withTrackXen = this.link.state === 'off' ? '' : `; ${this.link.describe()}`
			if (camera.state === 'silent') {
				this.updateStatus(InstanceStatus.ConnectionFailure, `Camera not answering VISCA${withTrackXen}`)
			} else if (this.link.state === 'pin') {
				this.updateStatus(
					InstanceStatus.UnknownWarning,
					"TrackXen asks for a PIN: set it in this connection's settings",
				)
			} else if (camera.state === 'connecting') {
				this.updateStatus(InstanceStatus.Connecting, `Connecting${withTrackXen}`)
			} else {
				this.updateStatus(InstanceStatus.Ok, withTrackXen.slice(2) || null)
			}
			this.setVariableValues(definitions.variableValues(this))
			this.checkFeedbacks()
		}
	}
}

module.exports = { createInstanceClass }
