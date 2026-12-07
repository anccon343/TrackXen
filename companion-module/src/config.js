'use strict'
// The connection's settings: one Companion connection per camera.

const { PORTS, PAN_MAX } = require('./visca')

const DEFAULTS = { protocol: 'sony', ptSpeed: 6, zoomSpeed: 4 }

/** @returns {import('@companion-module/base').SomeCompanionConfigField[]} */
function configFields(base) {
	const { Regex } = base
	return [
		{
			type: 'static-text',
			id: 'info',
			width: 12,
			label: '',
			value:
				'One connection per camera. The camera works from Companion on its own; when TrackXen runs on ' +
				'the PC below and has this camera, the TrackXen buttons come alive and moves go through TrackXen.',
		},
		{ type: 'textinput', id: 'host', label: 'Camera IP address', width: 6, regex: Regex.IP, default: '' },
		{
			type: 'dropdown',
			id: 'protocol',
			label: 'VISCA',
			width: 6,
			default: DEFAULTS.protocol,
			choices: [
				{ id: 'sony', label: 'Sony VISCA over IP, UDP 52381 (BirdDog P400, Sony)' },
				{ id: 'udp', label: 'Plain VISCA over UDP 1259 (PTZOptics)' },
			],
		},
		{
			type: 'number',
			id: 'port',
			label: 'VISCA port (0 = the usual one: 52381 or 1259)',
			width: 6,
			min: 0,
			max: 65535,
			default: 0,
		},
		{
			type: 'textinput',
			id: 'trackxen',
			label: 'TrackXen PC address (empty: without TrackXen), e.g. 192.168.1.5 or 192.168.1.5:8090',
			width: 12,
			default: '',
		},
		{
			type: 'dropdown',
			id: 'trackxen_camera',
			label: 'Camera in TrackXen',
			width: 6,
			default: 'auto',
			choices: [
				{ id: 'auto', label: 'The one with the same IP address' },
				{ id: 'cam1', label: 'Camera 1' },
				{ id: 'cam2', label: 'Camera 2' },
				{ id: 'cam3', label: 'Camera 3' },
				{ id: 'cam4', label: 'Camera 4' },
			],
		},
		{
			type: 'textinput',
			id: 'pin',
			label: "TrackXen's PIN (only if the PIN is switched on in TrackXen)",
			width: 6,
			default: '',
		},
		{
			type: 'checkbox',
			id: 'route',
			label:
				'While TrackXen runs, move the camera and recall presets through TrackXen (smoothed moves, preset actions)',
			width: 12,
			default: true,
		},
		{
			type: 'checkbox',
			id: 'read_settings',
			label:
				"Read the camera's settings back (white balance, exposure, colour...) so the keys show what the camera has",
			width: 12,
			default: true,
		},
		{
			type: 'number',
			id: 'pt_speed',
			label: `Pan/tilt speed at start (1-${PAN_MAX})`,
			width: 6,
			min: 1,
			max: PAN_MAX,
			default: DEFAULTS.ptSpeed,
		},
		{
			type: 'number',
			id: 'zoom_speed',
			label: 'Zoom speed at start (1-8)',
			width: 6,
			min: 1,
			max: 8,
			default: DEFAULTS.zoomSpeed,
		},
	]
}

const int = (value, low, high, fallback) => {
	const n = Math.round(Number(value))
	return Number.isFinite(n) && n >= low && n <= high ? n : fallback
}

/** The settings with every value checked; anything missing or out of range takes its default. */
function normalize(config = {}) {
	const protocol = config.protocol === 'udp' ? 'udp' : 'sony'
	const camera = ['cam1', 'cam2', 'cam3', 'cam4'].includes(config.trackxen_camera) ? config.trackxen_camera : 'auto'
	return {
		host: String(config.host || '').trim(),
		protocol,
		port: int(config.port, 1, 65535, PORTS[protocol]),
		trackxen: String(config.trackxen || '').trim(),
		trackxenCamera: camera,
		pin: String(config.pin || '').trim(),
		route: config.route !== false,
		readSettings: config.read_settings !== false,
		ptSpeed: int(config.pt_speed, 1, PAN_MAX, DEFAULTS.ptSpeed),
		zoomSpeed: int(config.zoom_speed, 1, 8, DEFAULTS.zoomSpeed),
	}
}

module.exports = { configFields, normalize, DEFAULTS }
