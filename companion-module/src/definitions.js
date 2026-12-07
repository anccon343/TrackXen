'use strict'
// Actions, feedbacks, variables and ready-made buttons (presets).

const { messages, PAN_MAX, PRESETS } = require('./visca')

const STATE_LABELS = {
	idle: 'Off',
	no_target: 'No target',
	searching: 'Searching',
	tracking: 'Tracking',
	angle_fixed: 'Fixed shot',
	lost: 'Target lost',
	no_video: 'No video',
}

const DIRECTIONS = {
	up: [0, 1],
	down: [0, -1],
	left: [-1, 0],
	right: [1, 0],
	up_left: [-1, 1],
	up_right: [1, 1],
	down_left: [-1, -1],
	down_right: [1, -1],
}
const DIRECTION_CHOICES = [
	{ id: 'up', label: 'Up' },
	{ id: 'down', label: 'Down' },
	{ id: 'left', label: 'Left' },
	{ id: 'right', label: 'Right' },
	{ id: 'up_left', label: 'Up left' },
	{ id: 'up_right', label: 'Up right' },
	{ id: 'down_left', label: 'Down left' },
	{ id: 'down_right', label: 'Down right' },
]
const ARROWS = {
	up: '↑',
	down: '↓',
	left: '←',
	right: '→',
	up_left: '↖',
	up_right: '↗',
	down_left: '↙',
	down_right: '↘',
}

const EXPOSURE_MODES = [
	{ id: 0x00, label: 'Full auto' },
	{ id: 0x03, label: 'Manual' },
	{ id: 0x0a, label: 'Shutter priority' },
	{ id: 0x0b, label: 'Iris priority' },
	{ id: 0x0d, label: 'Bright' },
]
const EXPOSURE_VALUES = [
	{ id: 0x0b, label: 'Iris' },
	{ id: 0x0c, label: 'Gain' },
	{ id: 0x0a, label: 'Shutter' },
	{ id: 0x0d, label: 'Brightness' },
]
const WHITE_BALANCE = [
	{ id: 0x00, label: 'Auto' },
	{ id: 0x01, label: 'Indoor' },
	{ id: 0x02, label: 'Outdoor' },
	{ id: 0x03, label: 'One push' },
	{ id: 0x04, label: 'Auto tracing (ATW)' },
	{ id: 0x05, label: 'Manual' },
]

const ON_OFF_TOGGLE = [
	{ id: 'on', label: 'On' },
	{ id: 'off', label: 'Off' },
	{ id: 'toggle', label: 'Toggle' },
]

/** @returns {import('@companion-module/base').CompanionInputFieldNumber} */
const speedOption = (max, what) => ({
	type: 'number',
	id: 'speed',
	label: `Speed (1-${max}; 0 = the ${what} speed set with "Speed" buttons)`,
	min: 0,
	max,
	default: 0,
})
/** @type {import('@companion-module/base').CompanionInputFieldNumber} */
const presetOption = {
	type: 'number',
	id: 'preset',
	label: `Preset (1-${PRESETS}, counted like TrackXen and BirdUI)`,
	min: 1,
	max: PRESETS,
	default: 1,
}

/** @returns {import('@companion-module/base').CompanionActionDefinitions} */
function actions(self, base) {
	const linked = (what, run) => {
		if (!self.link.linked) {
			self.log('warn', `${what}: ${self.link.describe()}`)
			return
		}
		run().catch((e) => self.log('warn', `${what}: ${e.message}`))
	}
	const tracking = () => self.link.camera || {}
	return {
		// --- the camera on its own ---
		pt_move: {
			name: 'Pan/Tilt: move while held',
			description: 'Put "Pan/Tilt: stop" on the button\'s release.',
			options: [
				{ type: 'dropdown', id: 'dir', label: 'Direction', default: 'up', choices: DIRECTION_CHOICES },
				speedOption(PAN_MAX, 'pan/tilt'),
			],
			callback: ({ options }) => {
				const [x, y] = DIRECTIONS[options.dir] || [0, 0]
				const speed = Number(options.speed) || self.ptSpeed
				self.control.panTilt(x * speed, y * speed)
			},
		},
		pt_stop: { name: 'Pan/Tilt: stop', options: [], callback: () => self.control.panTilt(0, 0) },
		pt_home: {
			name: 'Pan/Tilt: home',
			options: [],
			callback: () => {
				self.control.stop()
				self.camera.command(messages.home())
			},
		},
		zoom_move: {
			name: 'Zoom: in or out while held',
			description: 'Put "Zoom: stop" on the button\'s release.',
			options: [
				{
					type: 'dropdown',
					id: 'dir',
					label: 'Direction',
					default: 'in',
					choices: [
						{ id: 'in', label: 'In (tele)' },
						{ id: 'out', label: 'Out (wide)' },
					],
				},
				speedOption(8, 'zoom'),
			],
			callback: ({ options }) => {
				const speed = Number(options.speed) || self.zoomSpeed
				self.control.zoom(options.dir === 'out' ? -speed : speed)
			},
		},
		zoom_stop: { name: 'Zoom: stop', options: [], callback: () => self.control.zoom(0) },
		stop: { name: 'Stop the camera (pan, tilt and zoom)', options: [], callback: () => self.control.stop() },
		preset_recall: {
			name: 'Preset: recall',
			options: [presetOption],
			callback: ({ options }) => self.control.presetRecall(Number(options.preset)),
		},
		preset_save: {
			name: 'Preset: save the current view',
			options: [presetOption],
			callback: ({ options }) => {
				self.camera.command(messages.presetSave(Number(options.preset)))
				self.log('info', `preset ${options.preset} saved`)
			},
		},
		pt_speed: {
			name: 'Speed: pan/tilt',
			options: [
				{
					type: 'dropdown',
					id: 'how',
					label: 'Change',
					default: 'up',
					choices: [
						{ id: 'up', label: 'Faster (+1)' },
						{ id: 'down', label: 'Slower (-1)' },
						{ id: 'set', label: 'Set to' },
					],
				},
				{ type: 'number', id: 'value', label: `Speed (1-${PAN_MAX}, for "Set to")`, min: 1, max: PAN_MAX, default: 6 },
			],
			callback: ({ options }) => {
				const next = options.how === 'set' ? Number(options.value) : self.ptSpeed + (options.how === 'up' ? 1 : -1)
				self.ptSpeed = Math.max(1, Math.min(PAN_MAX, Math.round(next) || 1))
				self.refresh()
			},
		},
		zoom_speed: {
			name: 'Speed: zoom',
			options: [
				{
					type: 'dropdown',
					id: 'how',
					label: 'Change',
					default: 'up',
					choices: [
						{ id: 'up', label: 'Faster (+1)' },
						{ id: 'down', label: 'Slower (-1)' },
						{ id: 'set', label: 'Set to' },
					],
				},
				{ type: 'number', id: 'value', label: 'Speed (1-8, for "Set to")', min: 1, max: 8, default: 4 },
			],
			callback: ({ options }) => {
				const next = options.how === 'set' ? Number(options.value) : self.zoomSpeed + (options.how === 'up' ? 1 : -1)
				self.zoomSpeed = Math.max(1, Math.min(8, Math.round(next) || 1))
				self.refresh()
			},
		},
		focus_mode: {
			name: 'Focus: auto or manual',
			options: [
				{
					type: 'dropdown',
					id: 'mode',
					label: 'Focus',
					default: 'auto',
					choices: [
						{ id: 'auto', label: 'Auto' },
						{ id: 'manual', label: 'Manual' },
					],
				},
			],
			callback: ({ options }) =>
				self.camera.command(options.mode === 'manual' ? messages.focusManual() : messages.focusAuto()),
		},
		focus_one_push: {
			name: 'Focus: one push (focus once)',
			options: [],
			callback: () => self.camera.command(messages.focusOnePush()),
		},
		focus_move: {
			name: 'Focus: near or far while held (manual focus)',
			description: 'Put "Focus: stop" on the button\'s release.',
			options: [
				{
					type: 'dropdown',
					id: 'dir',
					label: 'Direction',
					default: 'near',
					choices: [
						{ id: 'near', label: 'Near' },
						{ id: 'far', label: 'Far' },
					],
				},
				{ type: 'number', id: 'speed', label: 'Speed (1-8)', min: 1, max: 8, default: 3 },
			],
			callback: ({ options }) => {
				const speed = Number(options.speed) || 3
				self.camera.focus(options.dir === 'far' ? speed : -speed)
			},
		},
		focus_stop: { name: 'Focus: stop', options: [], callback: () => self.camera.focus(0) },
		power: {
			name: 'Power: on or standby',
			options: [
				{
					type: 'dropdown',
					id: 'power',
					label: 'Power',
					default: 'on',
					choices: [
						{ id: 'on', label: 'On' },
						{ id: 'standby', label: 'Standby' },
					],
				},
			],
			callback: ({ options }) => self.camera.command(messages.power(options.power !== 'standby')),
		},
		exposure_mode: {
			name: 'Exposure: mode',
			options: [{ type: 'dropdown', id: 'mode', label: 'Mode', default: 0x00, choices: EXPOSURE_MODES }],
			callback: ({ options }) => self.camera.command(messages.exposureMode(Number(options.mode))),
		},
		exposure_step: {
			name: 'Exposure: iris, gain, shutter or brightness up/down',
			description: 'Works in the exposure modes that set that value by hand (e.g. iris in Manual or Iris priority).',
			options: [
				{ type: 'dropdown', id: 'what', label: 'Value', default: 0x0b, choices: EXPOSURE_VALUES },
				{
					type: 'dropdown',
					id: 'step',
					label: 'Step',
					default: 0x02,
					choices: [
						{ id: 0x02, label: 'Up' },
						{ id: 0x03, label: 'Down' },
						{ id: 0x00, label: 'Reset' },
					],
				},
			],
			callback: ({ options }) =>
				self.camera.command(
					messages.exposureStep(Number(options.what), Number(options.step)),
					Number(options.step) === 0,
				),
		},
		backlight: {
			name: 'Exposure: backlight compensation',
			options: [
				{
					type: 'dropdown',
					id: 'on',
					label: 'Backlight',
					default: 'on',
					choices: [
						{ id: 'on', label: 'On' },
						{ id: 'off', label: 'Off' },
					],
				},
			],
			callback: ({ options }) => self.camera.command(messages.backlight(options.on === 'on')),
		},
		white_balance: {
			name: 'White balance: mode',
			options: [{ type: 'dropdown', id: 'mode', label: 'Mode', default: 0x00, choices: WHITE_BALANCE }],
			callback: ({ options }) => self.camera.command(messages.whiteBalance(Number(options.mode))),
		},
		white_balance_trigger: {
			name: 'White balance: one push now (in One push mode)',
			options: [],
			callback: () => self.camera.command(messages.whiteBalanceTrigger()),
		},

		// --- TrackXen (while it runs and has this camera) ---
		tx_tracking: {
			name: 'TrackXen: Auto tracking',
			options: [{ type: 'dropdown', id: 'on', label: 'Auto tracking', default: 'toggle', choices: ON_OFF_TOGGLE }],
			callback: ({ options }) =>
				linked('Auto tracking', () => {
					const on = options.on === 'toggle' ? !tracking().tracking : options.on === 'on'
					return self.link.command({ type: 'tracking', on })
				}),
		},
		tx_app_settings: {
			name: 'TrackXen: Profile 1-5',
			options: [{ type: 'number', id: 'slot', label: 'Profile (1-5)', min: 1, max: 5, default: 1 }],
			callback: ({ options }) =>
				linked('Profile', () => self.link.command({ type: 'slot', index: Math.round(Number(options.slot)) - 1 })),
		},
		tx_clear_target: {
			name: 'TrackXen: let go of the target',
			options: [],
			callback: () => linked('Let go of the target', () => self.link.command({ type: 'clear_target' })),
		},
		tx_on_air: {
			name: 'TrackXen: On Air',
			description: 'On air the camera moves calmly. "Follow vMix" uses vMix\'s tally again.',
			options: [
				{
					type: 'dropdown',
					id: 'on',
					label: 'On Air',
					default: 'auto',
					choices: [
						{ id: 'on', label: 'On' },
						{ id: 'off', label: 'Off' },
						{ id: 'auto', label: 'Follow vMix' },
					],
				},
			],
			callback: ({ options }) =>
				linked('On Air', () =>
					self.link.command({ type: 'on_air', on: options.on === 'auto' ? null : options.on === 'on' }),
				),
		},
		tx_audio_follow: {
			name: 'TrackXen: Audio follow',
			options: [{ type: 'dropdown', id: 'on', label: 'Audio follow', default: 'toggle', choices: ON_OFF_TOGGLE }],
			callback: ({ options }) =>
				linked('Audio follow', () => {
					const on = options.on === 'toggle' ? !tracking().audio_follow : options.on === 'on'
					return self.link.command({ type: 'audio_follow', on })
				}),
		},
		tx_loop: {
			name: 'TrackXen: Loop between shots A and B',
			description:
				'The camera glides between the two shots set on TrackXen\'s Loop tab, eased, pausing at each end. Stop slows it down softly.',
			options: [
				{
					type: 'dropdown',
					id: 'what',
					label: 'Loop',
					default: 'toggle',
					choices: [
						{ id: 'toggle', label: 'Start / stop the loop' },
						{ id: 'start', label: 'Start the loop' },
						{ id: 'stop', label: 'Stop' },
						{ id: 'ab', label: 'Once A → B' },
						{ id: 'ba', label: 'Once B → A' },
					],
				},
			],
			callback: ({ options }) =>
				linked('Loop', () => {
					const what = options.what
					if (what === 'stop') return self.link.command({ type: 'loop', action: 'stop' })
					if (what === 'toggle') return self.link.command({ type: 'loop', action: 'toggle', mode: 'loop' })
					return self.link.command({ type: 'loop', action: 'start', mode: what === 'start' ? 'loop' : what })
				}),
		},
		tx_view_initial: {
			name: "TrackXen: go to the camera's home position",
			options: [],
			callback: () => linked('Home position', () => self.link.command({ type: 'view', what: 'initial' })),
		},
		tx_stop_all: {
			name: 'TrackXen: STOP ALL',
			description:
				'Auto tracking off and every camera stopped. This camera is also stopped directly, with or without TrackXen.',
			options: [],
			callback: () => {
				self.control.stop()
				self.camera.stopAll()
				if (self.link.online) {
					self.link.command({ type: 'stop_all' }).catch((e) => self.log('warn', `STOP ALL: ${e.message}`))
				}
			},
		},
	}
}

/** @returns {import('@companion-module/base').CompanionFeedbackDefinitions} */
function feedbacks(self, base) {
	const { combineRgb } = base
	const cam = () => (self.link.linked ? self.link.camera : null)
	const white = combineRgb(255, 255, 255)
	const black = combineRgb(0, 0, 0)
	return {
		camera_silent: {
			type: 'boolean',
			name: 'Camera: not answering',
			defaultStyle: { bgcolor: combineRgb(120, 0, 0), color: white },
			options: [],
			callback: () => self.camera.state === 'silent',
		},
		trackxen_linked: {
			type: 'boolean',
			name: 'TrackXen: running and has this camera',
			defaultStyle: { bgcolor: combineRgb(0, 90, 160), color: white },
			options: [],
			callback: () => self.link.linked,
		},
		trackxen_unavailable: {
			type: 'boolean',
			name: 'TrackXen: not running (greys a TrackXen button out)',
			defaultStyle: { color: combineRgb(90, 90, 90), bgcolor: black },
			options: [],
			callback: () => !self.link.linked,
		},
		tx_tracking: {
			type: 'boolean',
			name: 'TrackXen: Auto tracking is on',
			defaultStyle: { bgcolor: combineRgb(0, 140, 50), color: white },
			options: [],
			callback: () => Boolean(cam() && cam().tracking),
		},
		tx_state: {
			type: 'boolean',
			name: 'TrackXen: tracking status is',
			defaultStyle: { bgcolor: combineRgb(0, 140, 50), color: white },
			options: [
				{
					type: 'dropdown',
					id: 'state',
					label: 'Status',
					default: 'tracking',
					choices: Object.entries(STATE_LABELS).map(([id, label]) => ({ id, label })),
				},
			],
			callback: ({ options }) => Boolean(cam() && cam().state === options.state),
		},
		tx_app_settings: {
			type: 'boolean',
			name: 'TrackXen: Profile N is in use',
			defaultStyle: { bgcolor: combineRgb(230, 120, 0), color: white },
			options: [{ type: 'number', id: 'slot', label: 'Profile (1-5)', min: 1, max: 5, default: 1 }],
			callback: ({ options }) => Boolean(cam() && cam().slot === Math.round(Number(options.slot)) - 1),
		},
		tx_on_air: {
			type: 'boolean',
			name: 'TrackXen: the camera is on air',
			defaultStyle: { bgcolor: combineRgb(200, 0, 0), color: white },
			options: [],
			callback: () => Boolean(cam() && cam().on_air),
		},
		tx_audio_follow: {
			type: 'boolean',
			name: 'TrackXen: Audio follow is on',
			defaultStyle: { bgcolor: combineRgb(0, 140, 50), color: white },
			options: [],
			callback: () => Boolean(cam() && cam().audio_follow),
		},
		tx_loop: {
			type: 'boolean',
			name: 'TrackXen: the camera is looping between A and B',
			defaultStyle: { bgcolor: combineRgb(40, 110, 200), color: white },
			options: [],
			callback: () => Boolean(cam() && cam().loop),
		},
		last_preset: {
			type: 'boolean',
			name: 'Preset: the last one recalled from here',
			defaultStyle: { bgcolor: combineRgb(0, 90, 160), color: white },
			options: [presetOption],
			callback: ({ options }) => self.control.lastPreset === Number(options.preset),
		},
	}
}

/** @type {import('@companion-module/base').CompanionVariableDefinition[]} */
const VARIABLES = [
	{ variableId: 'camera', name: 'Camera: answering / not answering' },
	{ variableId: 'trackxen', name: 'TrackXen: linked, not running, ...' },
	{ variableId: 'tracking', name: 'TrackXen: Auto tracking (On / Off)' },
	{ variableId: 'state', name: 'TrackXen: tracking status' },
	{ variableId: 'target', name: 'TrackXen: target number' },
	{ variableId: 'app_settings', name: 'TrackXen: Profile in use (1-5)' },
	{ variableId: 'app_settings_name', name: 'TrackXen: name of the profile in use' },
	...[1, 2, 3, 4, 5].map((n) => ({
		variableId: `app_settings_name_${n}`,
		name: `TrackXen: name of profile ${n}`,
	})),
	{ variableId: 'on_air', name: 'TrackXen: on air (On air / Off air)' },
	{ variableId: 'loop', name: 'TrackXen: loop (Looping / Off / Set A and B)' },
	{ variableId: 'pan', name: 'TrackXen: pan in degrees' },
	{ variableId: 'tilt', name: 'TrackXen: tilt in degrees' },
	{ variableId: 'zoom', name: 'TrackXen: zoom position' },
	{ variableId: 'pt_speed', name: 'Pan/tilt speed of the move buttons' },
	{ variableId: 'zoom_speed', name: 'Zoom speed of the zoom buttons' },
	{ variableId: 'last_preset', name: 'Last preset recalled from here' },
]

/** @returns {import('@companion-module/base').CompanionVariableValues} */
function variableValues(self) {
	const cam = self.link.linked ? self.link.camera : null
	const names = (cam && cam.slot_names) || []
	const values = {
		camera: self.camera.status().message,
		trackxen: self.link.describe(),
		tracking: cam ? (cam.tracking ? 'On' : 'Off') : '',
		state: cam ? STATE_LABELS[cam.state] || cam.state : '',
		target: cam && cam.target !== null && cam.target !== undefined ? String(cam.target) : '',
		app_settings: cam ? String(cam.slot + 1) : '',
		app_settings_name: cam ? names[cam.slot] || '' : '',
		on_air: cam ? (cam.on_air ? 'On air' : 'Off air') : '',
		loop: cam ? (cam.loop ? 'Looping' : cam.loop_ready === false ? 'Set A and B' : 'Off') : '',
		pan: cam && cam.pose ? cam.pose.pan.toFixed(1) : '',
		tilt: cam && cam.pose ? cam.pose.tilt.toFixed(1) : '',
		zoom: cam && cam.pose ? String(cam.pose.zoom) : '',
		pt_speed: String(self.ptSpeed),
		zoom_speed: String(self.zoomSpeed),
		last_preset: self.control.lastPreset ? String(self.control.lastPreset) : '',
	}
	for (let n = 1; n <= 5; n++) values[`app_settings_name_${n}`] = names[n - 1] || `Profile ${n}`
	return values
}

/** @returns {import('@companion-module/base').CompanionPresetDefinitions} */
function presets(self, base) {
	const { combineRgb } = base
	const white = combineRgb(255, 255, 255)
	const black = combineRgb(0, 0, 0)
	const grey = combineRgb(50, 50, 50)
	const v = (id) => `$(${self.label}:${id})`
	/** @type {import('@companion-module/base').CompanionPresetDefinitions} */
	const out = {}
	const button = (id, category, name, text, down, up = [], fb = [], style = {}) => {
		out[id] = {
			type: 'button',
			category,
			name,
			style: { text, size: 'auto', color: white, bgcolor: black, ...style },
			steps: [{ down, up }],
			feedbacks: fb,
		}
	}
	const unavailable = { feedbackId: 'trackxen_unavailable', options: {} }

	for (const choice of DIRECTION_CHOICES) {
		button(
			`pt_${choice.id}`,
			'Pan/Tilt',
			choice.label,
			ARROWS[choice.id],
			[{ actionId: 'pt_move', options: { dir: choice.id, speed: 0 } }],
			[{ actionId: 'pt_stop', options: {} }],
			[],
			{ size: '30' },
		)
	}
	button('pt_home', 'Pan/Tilt', 'Home', 'HOME', [{ actionId: 'pt_home', options: {} }])
	button('stop', 'Pan/Tilt', 'Stop', 'STOP', [{ actionId: 'stop', options: {} }])
	button('pt_faster', 'Pan/Tilt', 'Faster', `P/T\\nSPEED +\\n${v('pt_speed')}`, [
		{ actionId: 'pt_speed', options: { how: 'up', value: 6 } },
	])
	button('pt_slower', 'Pan/Tilt', 'Slower', `P/T\\nSPEED -\\n${v('pt_speed')}`, [
		{ actionId: 'pt_speed', options: { how: 'down', value: 6 } },
	])

	button(
		'zoom_in',
		'Zoom',
		'Zoom in',
		'ZOOM\\nIN',
		[{ actionId: 'zoom_move', options: { dir: 'in', speed: 0 } }],
		[{ actionId: 'zoom_stop', options: {} }],
	)
	button(
		'zoom_out',
		'Zoom',
		'Zoom out',
		'ZOOM\\nOUT',
		[{ actionId: 'zoom_move', options: { dir: 'out', speed: 0 } }],
		[{ actionId: 'zoom_stop', options: {} }],
	)
	button('zoom_faster', 'Zoom', 'Faster', `ZOOM\\nSPEED +\\n${v('zoom_speed')}`, [
		{ actionId: 'zoom_speed', options: { how: 'up', value: 4 } },
	])
	button('zoom_slower', 'Zoom', 'Slower', `ZOOM\\nSPEED -\\n${v('zoom_speed')}`, [
		{ actionId: 'zoom_speed', options: { how: 'down', value: 4 } },
	])

	button('focus_auto', 'Focus', 'Auto focus', 'AUTO\\nFOCUS', [{ actionId: 'focus_mode', options: { mode: 'auto' } }])
	button('focus_manual', 'Focus', 'Manual focus', 'MANUAL\\nFOCUS', [
		{ actionId: 'focus_mode', options: { mode: 'manual' } },
	])
	button('focus_one_push', 'Focus', 'One push', 'ONE PUSH\\nFOCUS', [{ actionId: 'focus_one_push', options: {} }])
	button(
		'focus_near',
		'Focus',
		'Near',
		'FOCUS\\nNEAR',
		[{ actionId: 'focus_move', options: { dir: 'near', speed: 3 } }],
		[{ actionId: 'focus_stop', options: {} }],
	)
	button(
		'focus_far',
		'Focus',
		'Far',
		'FOCUS\\nFAR',
		[{ actionId: 'focus_move', options: { dir: 'far', speed: 3 } }],
		[{ actionId: 'focus_stop', options: {} }],
	)

	for (let n = 1; n <= 12; n++) {
		button(
			`preset_${n}`,
			'Presets',
			`Recall preset ${n}`,
			`PRESET\\n${n}`,
			[{ actionId: 'preset_recall', options: { preset: n } }],
			[],
			[{ feedbackId: 'last_preset', options: { preset: n } }],
		)
	}
	for (let n = 1; n <= 12; n++) {
		button(
			`preset_save_${n}`,
			'Save presets',
			`Save preset ${n}`,
			`SAVE\\n${n}`,
			[{ actionId: 'preset_save', options: { preset: n } }],
			[],
			[],
			{ bgcolor: combineRgb(90, 30, 0) },
		)
	}

	button('power_on', 'Camera', 'Power on', 'POWER\\nON', [{ actionId: 'power', options: { power: 'on' } }])
	button('power_standby', 'Camera', 'Standby', 'STANDBY', [{ actionId: 'power', options: { power: 'standby' } }])
	button(
		'camera_status',
		'Camera',
		'Camera status',
		`CAMERA\\n${v('camera')}`,
		[],
		[],
		[{ feedbackId: 'camera_silent', options: {} }],
	)

	button(
		'tx_tracking',
		'TrackXen',
		'Auto tracking on/off',
		'AUTO\\nTRACKING',
		[{ actionId: 'tx_tracking', options: { on: 'toggle' } }],
		[],
		[{ feedbackId: 'tx_tracking', options: {} }, unavailable],
	)
	button(
		'tx_status',
		'TrackXen',
		'Tracking status',
		v('state'),
		[],
		[],
		[
			{ feedbackId: 'tx_state', options: { state: 'tracking' }, style: { bgcolor: combineRgb(0, 140, 50) } },
			{ feedbackId: 'tx_state', options: { state: 'angle_fixed' }, style: { bgcolor: combineRgb(0, 140, 50) } },
			{ feedbackId: 'tx_state', options: { state: 'searching' }, style: { bgcolor: combineRgb(200, 120, 0) } },
			{ feedbackId: 'tx_state', options: { state: 'no_target' }, style: { bgcolor: combineRgb(200, 120, 0) } },
			{ feedbackId: 'tx_state', options: { state: 'lost' }, style: { bgcolor: combineRgb(170, 0, 0) } },
			{ feedbackId: 'tx_state', options: { state: 'no_video' }, style: { bgcolor: combineRgb(170, 0, 0) } },
			unavailable,
		],
		{ size: '14' },
	)
	for (let n = 1; n <= 5; n++) {
		button(
			`tx_app_settings_${n}`,
			'TrackXen',
			`Profile ${n}`,
			v(`app_settings_name_${n}`),
			[{ actionId: 'tx_app_settings', options: { slot: n } }],
			[],
			[{ feedbackId: 'tx_app_settings', options: { slot: n } }, unavailable],
			{ size: '14', bgcolor: grey },
		)
	}
	button(
		'tx_clear_target',
		'TrackXen',
		'Let go of the target',
		'CLEAR\\nTARGET',
		[{ actionId: 'tx_clear_target', options: {} }],
		[],
		[unavailable],
	)
	button(
		'tx_view_initial',
		'TrackXen',
		'Go to the home position',
		'GO\\nHOME',
		[{ actionId: 'tx_view_initial', options: {} }],
		[],
		[unavailable],
	)
	button(
		'tx_on_air',
		'TrackXen',
		'On Air on',
		'ON AIR',
		[{ actionId: 'tx_on_air', options: { on: 'on' } }],
		[],
		[{ feedbackId: 'tx_on_air', options: {} }, unavailable],
	)
	button(
		'tx_on_air_auto',
		'TrackXen',
		'On Air follows vMix',
		'ON AIR\\nVMIX',
		[{ actionId: 'tx_on_air', options: { on: 'auto' } }],
		[],
		[unavailable],
	)
	button(
		'tx_loop',
		'TrackXen',
		'Loop A ↔ B: start / stop',
		'LOOP\\nA ↔ B',
		[{ actionId: 'tx_loop', options: { what: 'toggle' } }],
		[],
		[{ feedbackId: 'tx_loop', options: {} }, unavailable],
	)
	button(
		'tx_loop_ab',
		'TrackXen',
		'Loop: once A → B',
		'ONCE\\nA → B',
		[{ actionId: 'tx_loop', options: { what: 'ab' } }],
		[],
		[{ feedbackId: 'tx_loop', options: {} }, unavailable],
	)
	button(
		'tx_loop_ba',
		'TrackXen',
		'Loop: once B → A',
		'ONCE\\nB → A',
		[{ actionId: 'tx_loop', options: { what: 'ba' } }],
		[],
		[{ feedbackId: 'tx_loop', options: {} }, unavailable],
	)
	button('tx_stop_all', 'TrackXen', 'STOP ALL', 'STOP\\nALL', [{ actionId: 'tx_stop_all', options: {} }], [], [], {
		bgcolor: combineRgb(200, 0, 0),
	})
	return out
}

module.exports = { actions, feedbacks, presets, VARIABLES, variableValues, STATE_LABELS, DIRECTIONS }
