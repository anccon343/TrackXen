'use strict'
// Actions, feedbacks, variables and ready-made buttons (presets).

const { messages, ADJUST, LEVELS, PAN_MAX, PRESETS } = require('./visca')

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
	{ id: 0x20, label: 'Colour temperature' },
]
const NOISE_LEVELS = [
	{ id: 'off', label: 'Off', d2: 0, d3: 0 },
	{ id: 'low', label: 'Low', d2: 1, d3: 2 },
	{ id: 'mid', label: 'Medium', d2: 3, d3: 4 },
	{ id: 'high', label: 'High', d2: 5, d3: 8 },
]
const FLICKER = [
	{ id: 0, label: 'Off' },
	{ id: 1, label: '50 Hz' },
	{ id: 2, label: '60 Hz' },
]
/** Picture switches: the message that sets each, for on/off/toggle. */
const SWITCHES = {
	backlight: { label: 'Backlight compensation', send: messages.backlight },
	exposure_compensation: { label: 'Exposure compensation', send: messages.exposureCompensation },
	sharpness_auto: { label: 'Auto sharpness', send: messages.sharpnessAuto },
	mirror: { label: 'Mirror (left-right)', send: messages.mirror },
	flip: { label: 'Flip (upside down)', send: messages.flip },
	black_and_white: { label: 'Black and white', send: messages.blackAndWhite },
}
const ADJUST_CHOICES = Object.entries(ADJUST).map(([id, a]) => ({ id, label: a.label }))
const LEVEL_CHOICES = Object.entries(LEVELS).map(([id, l]) => ({ id, label: `${l.label} (${l.min}-${l.max})` }))
const SWITCH_CHOICES = Object.entries(SWITCHES).map(([id, w]) => ({ id, label: w.label }))

/** What a "Picture: lit when ..." feedback can check: the setting last sent from this connection. */
const PICTURE_STATES = [
	...WHITE_BALANCE.map((c) => ({ id: `wb=${c.id}`, label: `White balance: ${c.label}` })),
	...EXPOSURE_MODES.map((c) => ({ id: `ae=${c.id}`, label: `Exposure: ${c.label}` })),
	...Object.entries(SWITCHES).map(([id, w]) => ({ id: `${id}=on`, label: `${w.label}: on` })),
	...NOISE_LEVELS.map((c) => ({ id: `noise=${c.id}`, label: `Noise reduction: ${c.label}` })),
	...FLICKER.map((c) => ({ id: `flicker=${c.id}`, label: `Anti-flicker: ${c.label}` })),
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
	const remember = (key, value) => {
		self.picture[key] = value
		self.refresh()
	}
	const setSwitch = (what, how) => {
		const w = SWITCHES[what]
		if (!w) return
		const on = how === 'toggle' ? self.picture[what] !== 'on' : how === 'on'
		self.camera.command(w.send(on))
		remember(what, on ? 'on' : 'off')
	}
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
			callback: ({ options }) => {
				self.camera.command(messages.exposureMode(Number(options.mode)))
				remember('ae', Number(options.mode))
			},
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
					choices: ON_OFF_TOGGLE,
				},
			],
			callback: ({ options }) => setSwitch('backlight', options.on),
		},
		white_balance: {
			name: 'White balance: mode',
			options: [{ type: 'dropdown', id: 'mode', label: 'Mode', default: 0x00, choices: WHITE_BALANCE }],
			callback: ({ options }) => {
				self.camera.command(messages.whiteBalance(Number(options.mode)))
				remember('wb', Number(options.mode))
			},
		},
		white_balance_trigger: {
			name: 'White balance: one push now (in One push mode)',
			options: [],
			callback: () => self.camera.command(messages.whiteBalanceTrigger()),
		},
		colour_temperature: {
			name: 'White balance: colour temperature (kelvin)',
			description: 'Also switches white balance to the mode "Colour temperature".',
			options: [
				{ type: 'number', id: 'kelvin', label: 'Kelvin (2500-8000, 100 K steps)', min: 2500, max: 8000, default: 5600 },
			],
			callback: ({ options }) => {
				self.camera.command(messages.whiteBalance(0x20))
				self.camera.command(messages.colourTemperature(Number(options.kelvin)))
				remember('wb', 0x20)
			},
		},
		picture_adjust: {
			name: 'Picture: value up/down',
			description:
				'Red/blue gain need white balance Manual; iris, shutter, gain and brightness need an exposure mode that ' +
				'sets them by hand; exposure compensation needs it on; sharpness needs auto sharpness off.',
			options: [
				{ type: 'dropdown', id: 'what', label: 'Value', default: 'red_gain', choices: ADJUST_CHOICES },
				{
					type: 'dropdown',
					id: 'step',
					label: 'Step',
					default: 0x02,
					choices: [
						{ id: 0x02, label: 'Up' },
						{ id: 0x03, label: 'Down' },
						{ id: 0x00, label: 'Reset (camera default)' },
					],
				},
			],
			callback: ({ options }) => {
				const a = ADJUST[options.what]
				if (!a) return
				// a step is never sent twice: a lost acknowledgement would step twice
				self.camera.command(messages.adjust(a.step, Number(options.step)), Number(options.step) === 0)
			},
		},
		picture_set: {
			name: 'Picture: set a value',
			description:
				'Ranges differ between camera models; red/blue gain 0-255, exposure compensation 0-14 (7 = none), ' +
				"sharpness 0-15. Iris, shutter and gain are positions in the camera's own table.",
			options: [
				{
					type: 'dropdown',
					id: 'what',
					label: 'Value',
					default: 'red_gain',
					choices: ADJUST_CHOICES.filter((c) => ADJUST[c.id].direct !== null),
				},
				{ type: 'number', id: 'value', label: 'Value', min: 0, max: 255, default: 0 },
			],
			callback: ({ options }) => {
				const a = ADJUST[options.what]
				if (!a || a.direct === null) return
				self.camera.command(messages.direct(a.direct, Math.min(a.max, Number(options.value))))
			},
		},
		picture_level: {
			name: 'Picture: saturation, hue, brightness or contrast',
			description:
				'Up/down step from the last value sent from here (the camera default at first): the camera is not asked.',
			options: [
				{ type: 'dropdown', id: 'what', label: 'Setting', default: 'saturation', choices: LEVEL_CHOICES },
				{
					type: 'dropdown',
					id: 'how',
					label: 'Change',
					default: 'up',
					choices: [
						{ id: 'up', label: 'Up (+1)' },
						{ id: 'down', label: 'Down (-1)' },
						{ id: 'set', label: 'Set to' },
						{ id: 'default', label: 'Camera default' },
					],
				},
				{ type: 'number', id: 'value', label: 'Value (for "Set to")', min: 0, max: 14, default: 7 },
			],
			callback: ({ options }) => {
				const l = LEVELS[options.what]
				if (!l) return
				const now = self.levels[options.what] ?? l.start
				const next = {
					up: now + 1,
					down: now - 1,
					set: Number(options.value),
					default: l.start,
				}[options.how]
				const value = Math.max(l.min, Math.min(l.max, Math.round(next ?? now)))
				self.levels[options.what] = value
				if (options.what === 'saturation') self.camera.command(messages.saturation(value))
				else if (options.what === 'hue') self.camera.command(messages.hue(value))
				else self.camera.command(messages.direct(l.direct, value))
				self.refresh()
			},
		},
		picture_switch: {
			name: 'Picture: on/off settings (mirror, flip, black and white, ...)',
			options: [
				{ type: 'dropdown', id: 'what', label: 'Setting', default: 'mirror', choices: SWITCH_CHOICES },
				{ type: 'dropdown', id: 'on', label: 'Set', default: 'toggle', choices: ON_OFF_TOGGLE },
			],
			callback: ({ options }) => setSwitch(options.what, options.on),
		},
		noise_reduction: {
			name: 'Picture: noise reduction',
			description: 'Sets 2D and 3D noise reduction together.',
			options: [{ type: 'dropdown', id: 'level', label: 'Level', default: 'mid', choices: NOISE_LEVELS }],
			callback: ({ options }) => {
				const n = NOISE_LEVELS.find((c) => c.id === options.level)
				if (!n) return
				self.camera.command(messages.noise2d(n.d2))
				self.camera.command(messages.noise3d(n.d3))
				remember('noise', n.id)
			},
		},
		flicker: {
			name: 'Picture: anti-flicker (match the mains frequency of the lights)',
			options: [{ type: 'dropdown', id: 'mode', label: 'Anti-flicker', default: 1, choices: FLICKER }],
			callback: ({ options }) => {
				self.camera.command(messages.flicker(Number(options.mode)))
				remember('flicker', Number(options.mode))
			},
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
			name: 'TrackXen: Loop through shots A-D',
			description:
				"The camera glides through the shots set on TrackXen's Loop tab (A and B, C and D if set), eased, pausing at each. Stop slows it down softly.",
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
						{ id: 'ab', label: 'Once forward (A → B → C → D)' },
						{ id: 'ba', label: 'Once back (D → C → B → A)' },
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
			name: 'TrackXen: the camera is looping',
			defaultStyle: { bgcolor: combineRgb(40, 110, 200), color: white },
			options: [],
			callback: () => Boolean(cam() && cam().loop),
		},
		picture: {
			type: 'boolean',
			name: 'Picture: lit when this setting was the last one sent from here',
			description: 'The camera is not asked: a change made elsewhere (web page, remote) does not show.',
			defaultStyle: { bgcolor: combineRgb(0, 110, 70), color: white },
			options: [{ type: 'dropdown', id: 'state', label: 'Setting', default: 'wb=0', choices: PICTURE_STATES }],
			callback: ({ options }) => {
				const [key, value] = String(options.state).split('=')
				return self.picture[key] !== undefined && String(self.picture[key]) === value
			},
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
	{ variableId: 'loop', name: 'TrackXen: loop (Looping / Off / Set two shots)' },
	{ variableId: 'pan', name: 'TrackXen: pan in degrees' },
	{ variableId: 'tilt', name: 'TrackXen: tilt in degrees' },
	{ variableId: 'zoom', name: 'TrackXen: zoom position' },
	{ variableId: 'pt_speed', name: 'Pan/tilt speed of the move buttons' },
	{ variableId: 'zoom_speed', name: 'Zoom speed of the zoom buttons' },
	{ variableId: 'last_preset', name: 'Last preset recalled from here' },
	{ variableId: 'white_balance', name: 'White balance mode last set from here' },
	{ variableId: 'exposure_mode', name: 'Exposure mode last set from here' },
	...Object.entries(LEVELS).map(([id, l]) => ({ variableId: id, name: `${l.label} last set from here` })),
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
		loop: cam ? (cam.loop ? 'Looping' : cam.loop_ready === false ? 'Set two shots' : 'Off') : '',
		pan: cam && cam.pose ? cam.pose.pan.toFixed(1) : '',
		tilt: cam && cam.pose ? cam.pose.tilt.toFixed(1) : '',
		zoom: cam && cam.pose ? String(cam.pose.zoom) : '',
		pt_speed: String(self.ptSpeed),
		zoom_speed: String(self.zoomSpeed),
		last_preset: self.control.lastPreset ? String(self.control.lastPreset) : '',
	}
	for (let n = 1; n <= 5; n++) values[`app_settings_name_${n}`] = names[n - 1] || `Profile ${n}`
	const label = (list, id) => (id === undefined ? '' : (list.find((c) => c.id === id) || {}).label || '')
	values.white_balance = label(WHITE_BALANCE, self.picture.wb)
	values.exposure_mode = label(EXPOSURE_MODES, self.picture.ae)
	for (const id of Object.keys(LEVELS)) values[id] = self.levels[id] === undefined ? '-' : String(self.levels[id])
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

	// --- picture: white balance, colour, exposure ---
	const lit = (state) => [{ feedbackId: 'picture', options: { state } }]
	const step = (id, category, name, text, what, dir) =>
		button(id, category, name, text, [{ actionId: 'picture_adjust', options: { what, step: dir } }])
	const level = (id, category, name, text, what, how, value = 7) =>
		button(id, category, name, text, [{ actionId: 'picture_level', options: { what, how, value } }])
	const toggle = (id, category, name, text, what) =>
		button(
			id,
			category,
			name,
			text,
			[{ actionId: 'picture_switch', options: { what, on: 'toggle' } }],
			[],
			lit(`${what}=on`),
		)

	const WB_TEXT = {
		0x00: 'AUTO',
		0x01: 'INDOOR',
		0x02: 'OUTDOOR',
		0x03: 'ONE PUSH\\nMODE',
		0x04: 'ATW',
		0x05: 'MANUAL',
		0x20: 'KELVIN\\nMODE',
	}
	for (const c of WHITE_BALANCE) {
		button(
			`wb_${c.id}`,
			'White balance',
			`White balance: ${c.label}`,
			`WB\\n${WB_TEXT[c.id]}`,
			[{ actionId: 'white_balance', options: { mode: c.id } }],
			[],
			lit(`wb=${c.id}`),
		)
	}
	button(
		'wb_trigger',
		'White balance',
		'One push now',
		'WB\\nONE PUSH\\nNOW',
		[{ actionId: 'white_balance_trigger', options: {} }],
		[],
		[],
		{ bgcolor: combineRgb(90, 70, 0) },
	)
	for (const k of [3200, 4300, 5600, 6500]) {
		button(`wb_kelvin_${k}`, 'White balance', `Colour temperature ${k} K`, `${k} K`, [
			{ actionId: 'colour_temperature', options: { kelvin: k } },
		])
	}
	step('wb_temp_up', 'White balance', 'Colour temperature up', 'KELVIN\\n+', 'colour_temperature', 0x02)
	step('wb_temp_down', 'White balance', 'Colour temperature down', 'KELVIN\\n-', 'colour_temperature', 0x03)
	step('wb_red_up', 'White balance', 'Red gain up (Manual)', 'RED\\n+', 'red_gain', 0x02)
	step('wb_red_down', 'White balance', 'Red gain down (Manual)', 'RED\\n-', 'red_gain', 0x03)
	step('wb_red_reset', 'White balance', 'Red gain reset', 'RED\\nRESET', 'red_gain', 0x00)
	step('wb_blue_up', 'White balance', 'Blue gain up (Manual)', 'BLUE\\n+', 'blue_gain', 0x02)
	step('wb_blue_down', 'White balance', 'Blue gain down (Manual)', 'BLUE\\n-', 'blue_gain', 0x03)
	step('wb_blue_reset', 'White balance', 'Blue gain reset', 'BLUE\\nRESET', 'blue_gain', 0x00)

	const LEVEL_TEXT = { saturation: 'SAT', hue: 'HUE', picture_brightness: 'BRIGHT', contrast: 'CONTR' }
	for (const [id, l] of Object.entries(LEVELS)) {
		const t = LEVEL_TEXT[id]
		level(`${id}_up`, 'Colour', `${l.label} up`, `${t} +\\n${v(id)}`, id, 'up')
		level(`${id}_down`, 'Colour', `${l.label} down`, `${t} -\\n${v(id)}`, id, 'down')
		level(`${id}_default`, 'Colour', `${l.label} to the camera default`, `${t}\\nDEFAULT`, id, 'default')
	}
	toggle('black_and_white', 'Colour', 'Black and white on/off', 'B&W', 'black_and_white')

	for (const c of EXPOSURE_MODES) {
		button(
			`ae_${c.id}`,
			'Exposure',
			`Exposure: ${c.label}`,
			`EXPOSURE\\n${c.label.toUpperCase()}`,
			[{ actionId: 'exposure_mode', options: { mode: c.id } }],
			[],
			lit(`ae=${c.id}`),
		)
	}
	for (const [what, text] of [
		['iris', 'IRIS'],
		['shutter', 'SHUTTER'],
		['gain', 'GAIN'],
		['brightness', 'BRIGHT'],
		['exposure_compensation', 'EXP COMP'],
	]) {
		step(`${what}_up`, 'Exposure', `${ADJUST[what].label} up`, `${text}\\n+`, what, 0x02)
		step(`${what}_down`, 'Exposure', `${ADJUST[what].label} down`, `${text}\\n-`, what, 0x03)
	}
	toggle(
		'exposure_compensation',
		'Exposure',
		'Exposure compensation on/off',
		'EXP COMP\\nON/OFF',
		'exposure_compensation',
	)
	toggle('backlight', 'Exposure', 'Backlight compensation on/off', 'BACK\\nLIGHT', 'backlight')

	toggle('sharpness_auto', 'Picture', 'Auto sharpness on/off', 'AUTO\\nSHARP', 'sharpness_auto')
	step('sharpness_up', 'Picture', 'Sharpness up', 'SHARP\\n+', 'sharpness', 0x02)
	step('sharpness_down', 'Picture', 'Sharpness down', 'SHARP\\n-', 'sharpness', 0x03)
	step('wdr_up', 'Picture', 'WDR strength up', 'WDR\\n+', 'wdr', 0x02)
	step('wdr_down', 'Picture', 'WDR strength down', 'WDR\\n-', 'wdr', 0x03)
	for (const c of NOISE_LEVELS) {
		button(
			`noise_${c.id}`,
			'Picture',
			`Noise reduction: ${c.label}`,
			`NOISE\\n${c.label.toUpperCase()}`,
			[{ actionId: 'noise_reduction', options: { level: c.id } }],
			[],
			lit(`noise=${c.id}`),
		)
	}
	for (const c of FLICKER) {
		button(
			`flicker_${c.id}`,
			'Picture',
			`Anti-flicker: ${c.label}`,
			`FLICKER\\n${c.label.toUpperCase()}`,
			[{ actionId: 'flicker', options: { mode: c.id } }],
			[],
			lit(`flicker=${c.id}`),
		)
	}
	toggle('mirror', 'Picture', 'Mirror on/off', 'MIRROR', 'mirror')
	toggle('flip', 'Picture', 'Flip (upside down) on/off', 'FLIP', 'flip')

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
		'Loop: start / stop',
		'LOOP',
		[{ actionId: 'tx_loop', options: { what: 'toggle' } }],
		[],
		[{ feedbackId: 'tx_loop', options: {} }, unavailable],
	)
	button(
		'tx_loop_ab',
		'TrackXen',
		'Loop: once forward (A → B → C → D)',
		'ONCE\\nFORWARD',
		[{ actionId: 'tx_loop', options: { what: 'ab' } }],
		[],
		[{ feedbackId: 'tx_loop', options: {} }, unavailable],
	)
	button(
		'tx_loop_ba',
		'TrackXen',
		'Loop: once back (D → C → B → A)',
		'ONCE\\nBACK',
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
