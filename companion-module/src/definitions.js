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
	...Object.entries(SWITCHES).flatMap(([id, w]) => [
		{ id: `${id}=on`, label: `${w.label}: on` },
		{ id: `${id}=off`, label: `${w.label}: off` },
	]),
	...NOISE_LEVELS.map((c) => ({ id: `noise=${c.id}`, label: `Noise reduction: ${c.label}` })),
	...FLICKER.map((c) => ({ id: `flicker=${c.id}`, label: `Anti-flicker: ${c.label}` })),
	{ id: 'focus=auto', label: 'Focus: auto' },
	{ id: 'focus=manual', label: 'Focus: manual' },
	{ id: 'power=on', label: 'Power: on' },
	{ id: 'power=standby', label: 'Power: standby' },
]

/** What the camera reads back after a setting is changed from here. */
const READ_BACK = {
	wb: ['wb', 'red_gain', 'blue_gain', 'colour_temperature'],
	ae: ['ae', 'iris', 'shutter', 'gain', 'brightness'],
	noise: ['noise2d', 'noise3d'],
	exposure_compensation: ['exposure_compensation_on', 'exposure_compensation'],
	focus: ['focus_mode'],
}
const PRESS_WINS_MS = 1500 // a key pressed here shows its new state until the camera has been read again

/**
 * A picture setting as the camera has it (read back over VISCA); just after a press here, or for a camera
 * that doesn't answer that inquiry, as last sent from here. undefined: not known.
 */
function pictureState(self, key) {
	const sent = self.picture[key]
	if (sent !== undefined && Date.now() - (self.pressedAt[key] || 0) < PRESS_WINS_MS) return sent
	const v = self.camera.values || {}
	const onOff = (x, on, off = 'off', yes = 'on') => (x === undefined ? undefined : x === on ? yes : off)
	let actual
	switch (key) {
		case 'wb':
		case 'ae':
		case 'flicker':
			actual = v[key]
			break
		case 'noise':
			if (v.noise2d !== undefined && v.noise3d !== undefined) {
				const n = NOISE_LEVELS.find((c) => c.d2 === v.noise2d && c.d3 === v.noise3d)
				actual = n ? n.id : 'custom'
			}
			break
		case 'exposure_compensation':
			actual = onOff(v.exposure_compensation_on, 0x02)
			break
		case 'black_and_white':
			actual = onOff(v.black_and_white, 0x04)
			break
		case 'focus':
			actual = onOff(v.focus_mode, 0x02, 'manual', 'auto')
			break
		case 'power':
			actual = onOff(v.power, 0x02, 'standby', 'on')
			break
		default: // backlight, sharpness_auto, mirror, flip: 02 on, 03 off
			actual = onOff(v[key], 0x02)
	}
	return actual ?? sent
}

/** Saturation, hue, ...: as the camera has it, or as last sent from here (just after a press, or not read). */
function levelNow(self, id) {
	const sent = self.levels[id]
	if (sent !== undefined && Date.now() - (self.pressedAt[id] || 0) < PRESS_WINS_MS) return sent
	const read = (self.camera.values || {})[id]
	return read ?? sent
}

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
		self.pressedAt[key] = Date.now()
		self.camera.refresh(READ_BACK[key] || [key])
		self.refresh()
	}
	const setSwitch = (what, how) => {
		const w = SWITCHES[what]
		if (!w) return
		const on = how === 'toggle' ? pictureState(self, what) !== 'on' : how === 'on'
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
			callback: ({ options }) => {
				self.camera.command(options.mode === 'manual' ? messages.focusManual() : messages.focusAuto())
				remember('focus', options.mode === 'manual' ? 'manual' : 'auto')
			},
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
			callback: ({ options }) => {
				self.camera.command(messages.power(options.power !== 'standby'))
				remember('power', options.power === 'standby' ? 'standby' : 'on')
			},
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
				self.camera.refresh([options.what])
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
				self.camera.refresh([options.what])
			},
		},
		picture_level: {
			name: 'Picture: saturation, hue, brightness or contrast',
			description:
				"Up/down step from the camera's value (read back), or from the last value sent from here when the camera doesn't say.",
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
				const now = levelNow(self, options.what) ?? l.start
				const next = {
					up: now + 1,
					down: now - 1,
					set: Number(options.value),
					default: l.start,
				}[options.how]
				const value = Math.max(l.min, Math.min(l.max, Math.round(next ?? now)))
				self.levels[options.what] = value
				self.pressedAt[options.what] = Date.now()
				self.camera.refresh([options.what])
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
						{ id: 'toggle', label: 'Toggle' },
						{ id: 'auto', label: 'Follow vMix' },
					],
				},
			],
			callback: ({ options }) =>
				linked('On Air', () => {
					const on = options.on === 'toggle' ? !tracking().on_air : options.on === 'on'
					return self.link.command({ type: 'on_air', on: options.on === 'auto' ? null : on })
				}),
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
			name: 'Picture: lit when the camera has this setting',
			description:
				"Read back from the camera every few seconds (and just after a press here). A camera that doesn't " +
				'answer that question: the last setting sent from here.',
			defaultStyle: { bgcolor: combineRgb(0, 110, 70), color: white },
			options: [{ type: 'dropdown', id: 'state', label: 'Setting', default: 'wb=0', choices: PICTURE_STATES }],
			callback: ({ options }) => {
				const [key, value] = String(options.state).split('=')
				const now = pictureState(self, key)
				return now !== undefined && String(now) === value
			},
		},
		speed_is: {
			type: 'boolean',
			name: "Speed: the move buttons' speed is",
			defaultStyle: { bgcolor: combineRgb(0, 150, 70), color: white },
			options: [
				{
					type: 'dropdown',
					id: 'what',
					label: 'Speed',
					default: 'pt',
					choices: [
						{ id: 'pt', label: 'Pan/tilt' },
						{ id: 'zoom', label: 'Zoom' },
					],
				},
				{ type: 'number', id: 'value', label: 'Speed', min: 1, max: PAN_MAX, default: 6 },
			],
			callback: ({ options }) => (options.what === 'zoom' ? self.zoomSpeed : self.ptSpeed) === Number(options.value),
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
	...Object.entries(LEVELS).map(([id, l]) => ({ variableId: id, name: `${l.label} (the camera's)` })),
	{ variableId: 'red_gain', name: 'Red gain' },
	{ variableId: 'blue_gain', name: 'Blue gain' },
	{ variableId: 'kelvin', name: 'Colour temperature (e.g. 5600K)' },
	{ variableId: 'iris', name: "Iris (position in the camera's table)" },
	{ variableId: 'shutter', name: "Shutter (position in the camera's table)" },
	{ variableId: 'gain', name: "Gain (position in the camera's table)" },
	{ variableId: 'brightness', name: 'Brightness (exposure mode Bright)' },
	{ variableId: 'exposure_compensation', name: 'Exposure compensation (-7 to +7)' },
	{ variableId: 'sharpness', name: 'Sharpness' },
	{ variableId: 'wdr', name: 'WDR strength' },
	{ variableId: 'noise', name: 'Noise reduction (Off / Low / Medium / High / Custom)' },
	{ variableId: 'flicker', name: 'Anti-flicker (Off / 50 Hz / 60 Hz)' },
	{ variableId: 'focus', name: 'Focus (Auto / Manual)' },
	{ variableId: 'power', name: 'Power (On / Standby)' },
	{ variableId: 'zoom_position', name: 'Zoom position (VISCA, from the camera)' },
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
	values.white_balance = label(WHITE_BALANCE, pictureState(self, 'wb'))
	values.exposure_mode = label(EXPOSURE_MODES, pictureState(self, 'ae'))
	for (const id of Object.keys(LEVELS)) {
		const now = levelNow(self, id)
		values[id] = now === undefined ? '-' : String(now)
	}
	const read = self.camera.values || {}
	const show = (x, f = String) => (x === undefined ? '-' : f(x))
	for (const id of [
		'red_gain',
		'blue_gain',
		'iris',
		'shutter',
		'gain',
		'brightness',
		'sharpness',
		'wdr',
		'zoom_position',
	]) {
		values[id] = show(read[id])
	}
	values.kelvin = show(read.colour_temperature, (x) => `${2500 + x * 100}K`)
	values.exposure_compensation = show(read.exposure_compensation, (x) => (x > 7 ? `+${x - 7}` : String(x - 7)))
	const noise = pictureState(self, 'noise')
	values.noise = noise === undefined ? '-' : noise === 'custom' ? 'Custom' : label(NOISE_LEVELS, noise)
	values.flicker = show(pictureState(self, 'flicker'), (x) => label(FLICKER, Number(x)))
	values.focus = show(pictureState(self, 'focus'), (x) => (x === 'auto' ? 'Auto' : 'Manual'))
	values.power = show(pictureState(self, 'power'), (x) => (x === 'on' ? 'On' : 'Standby'))
	return values
}

// --- ready-made buttons ---------------------------------------------------------------------------------
//
// One look for every button: dark keys, a tint per category so a page is easy to tell apart, white text in
// capitals, at most three short lines. A key that switches something shows its state in words (ON / OFF) and
// lights up: green for on or selected, blue for a preset or loop, orange for a profile, red for on air and
// stop. Values the module knows (speeds, saturation, ...) are on the key. Boolean feedbacks carry their style
// in the preset, so a dragged key lights up as shown.

/** Text on a key: lines joined with Companion's line break. */
const lines = (...parts) => parts.filter((p) => p !== '' && p !== undefined).join('\\n')

const UP = '▲'
const DOWN = '▼'

/** @returns {import('@companion-module/base').CompanionPresetDefinitions} */
function presets(self, base) {
	const { combineRgb: rgb } = base
	const C = {
		text: rgb(255, 255, 255),
		soft: rgb(170, 170, 170),
		key: rgb(28, 28, 28), // moves
		stop: rgb(175, 0, 0),
		preset: rgb(16, 42, 74),
		presetOn: rgb(0, 105, 210),
		save: rgb(70, 38, 0),
		saveText: rgb(255, 196, 110),
		tx: rgb(14, 34, 58),
		on: rgb(0, 150, 70), // switched on / the selected one
		profile: rgb(40, 40, 40),
		profileOn: rgb(225, 115, 0),
		air: rgb(205, 0, 0),
		loop: rgb(18, 44, 80),
		loopOn: rgb(35, 110, 215),
		warn: rgb(205, 125, 0),
		lost: rgb(165, 0, 0),
		wb: rgb(14, 48, 58),
		colour: rgb(52, 22, 60),
		exposure: rgb(62, 44, 6),
		picture: rgb(30, 32, 58),
		dial: rgb(36, 36, 36),
		camera: rgb(28, 28, 28),
	}
	const v = (id) => `$(${self.label}:${id})`
	const styles = Object.fromEntries(Object.entries(feedbacks(self, base)).map(([id, f]) => [id, f.defaultStyle || {}]))
	/** @type {import('@companion-module/base').CompanionPresetDefinitions} */
	const out = {}

	/**
	 * One ready-made key.
	 * @param {string} id
	 * @param {string} category
	 * @param {string} name shown in Companion's preset list
	 * @param {{text: string, bg?: number, color?: number, size?: string}} look
	 * @param {{down?: any[], up?: any[], left?: any[], right?: any[], fb?: any[]}} parts
	 */
	const key = (id, category, name, look, { down = [], up = [], left, right, fb = [] } = {}) => {
		const step = { down, up }
		if (left || right) Object.assign(step, { rotate_left: left || [], rotate_right: right || [] })
		out[id] = {
			type: 'button',
			category,
			name,
			style: {
				text: look.text,
				size: look.size || 'auto',
				color: look.color ?? C.text,
				bgcolor: look.bg ?? C.key,
			},
			...(left || right ? { options: { rotaryActions: true } } : {}),
			steps: [step],
			// a boolean feedback's look goes with the preset (a dragged key gets no default style)
			feedbacks: fb.map((f) => ({ ...f, style: { ...styles[f.feedbackId], ...(f.style || {}) } })),
		}
	}
	const act = (actionId, options = {}, delay) => ({ actionId, options, ...(delay ? { delay } : {}) })
	const fb = (feedbackId, options = {}, style) => ({ feedbackId, options, ...(style ? { style } : {}) })
	const unavailable = fb('trackxen_unavailable')

	// --- Pan/Tilt: the arrows as a pad (↖ ↑ ↗ / ← HOME → / ↙ ↓ ↘), then stop and speed ---
	const pad = ['up_left', 'up', 'up_right', 'left', 'home', 'right', 'down_left', 'down', 'down_right']
	for (const dir of pad) {
		if (dir === 'home') {
			key('pt_home', 'Pan/Tilt', 'Home', { text: 'HOME', size: '18' }, { down: [act('pt_home')] })
			continue
		}
		const label = DIRECTION_CHOICES.find((c) => c.id === dir).label
		key(
			`pt_${dir}`,
			'Pan/Tilt',
			`Move ${label.toLowerCase()} (while held)`,
			{ text: ARROWS[dir], size: '44' },
			{ down: [act('pt_move', { dir, speed: 0 })], up: [act('pt_stop')] },
		)
	}
	key('stop', 'Pan/Tilt', 'Stop pan, tilt and zoom', { text: 'STOP', size: '24', bg: C.stop }, { down: [act('stop')] })
	key(
		'pt_slower',
		'Pan/Tilt',
		'Pan/tilt speed down',
		{ text: lines('P/T SPD', DOWN) },
		{
			down: [act('pt_speed', { how: 'down', value: 6 })],
		},
	)
	key('pt_speed_show', 'Pan/Tilt', 'Pan/tilt speed (shows it)', { text: lines('P/T', 'SPEED', v('pt_speed')) })
	key(
		'pt_faster',
		'Pan/Tilt',
		'Pan/tilt speed up',
		{ text: lines('P/T SPD', UP) },
		{
			down: [act('pt_speed', { how: 'up', value: 6 })],
		},
	)
	for (const [name, value] of [
		['SLOW', 3],
		['MEDIUM', 8],
		['FAST', 16],
	]) {
		key(
			`pt_speed_${name.toLowerCase()}`,
			'Pan/Tilt',
			`Pan/tilt speed: ${name.toLowerCase()} (${value})`,
			{
				text: lines('P/T', name),
			},
			{
				down: [act('pt_speed', { how: 'set', value })],
				fb: [fb('speed_is', { what: 'pt', value })],
			},
		)
	}

	// --- Zoom and focus ---
	key(
		'zoom_in',
		'Zoom & focus',
		'Zoom in (while held)',
		{ text: lines('ZOOM', 'IN') },
		{
			down: [act('zoom_move', { dir: 'in', speed: 0 })],
			up: [act('zoom_stop')],
		},
	)
	key(
		'zoom_out',
		'Zoom & focus',
		'Zoom out (while held)',
		{ text: lines('ZOOM', 'OUT') },
		{
			down: [act('zoom_move', { dir: 'out', speed: 0 })],
			up: [act('zoom_stop')],
		},
	)
	key(
		'zoom_slower',
		'Zoom & focus',
		'Zoom speed down',
		{ text: lines('ZOOM SPD', DOWN) },
		{
			down: [act('zoom_speed', { how: 'down', value: 4 })],
		},
	)
	key('zoom_speed_show', 'Zoom & focus', 'Zoom speed (shows it)', { text: lines('ZOOM', 'SPEED', v('zoom_speed')) })
	key(
		'zoom_faster',
		'Zoom & focus',
		'Zoom speed up',
		{ text: lines('ZOOM SPD', UP) },
		{
			down: [act('zoom_speed', { how: 'up', value: 4 })],
		},
	)
	key(
		'focus_auto',
		'Zoom & focus',
		'Auto focus',
		{ text: lines('FOCUS', 'AUTO') },
		{
			down: [act('focus_mode', { mode: 'auto' })],
			fb: [fb('picture', { state: 'focus=auto' }, { bgcolor: C.on, color: C.text })],
		},
	)
	key(
		'focus_manual',
		'Zoom & focus',
		'Manual focus',
		{ text: lines('FOCUS', 'MANUAL') },
		{
			down: [act('focus_mode', { mode: 'manual' })],
			fb: [fb('picture', { state: 'focus=manual' }, { bgcolor: C.on, color: C.text })],
		},
	)
	key(
		'focus_one_push',
		'Zoom & focus',
		'Focus once (one push)',
		{ text: lines('FOCUS', 'ONCE') },
		{
			down: [act('focus_one_push')],
		},
	)
	key(
		'focus_near',
		'Zoom & focus',
		'Focus near (while held, manual focus)',
		{ text: lines('FOCUS', 'NEAR') },
		{
			down: [act('focus_move', { dir: 'near', speed: 3 })],
			up: [act('focus_stop')],
		},
	)
	key(
		'focus_far',
		'Zoom & focus',
		'Focus far (while held, manual focus)',
		{ text: lines('FOCUS', 'FAR') },
		{
			down: [act('focus_move', { dir: 'far', speed: 3 })],
			up: [act('focus_stop')],
		},
	)

	// --- camera presets ---
	for (let n = 1; n <= 16; n++) {
		key(
			`preset_${n}`,
			'Presets',
			`Recall preset ${n}`,
			{ text: lines('PRESET', n), bg: C.preset },
			{
				down: [act('preset_recall', { preset: n })],
				fb: [fb('last_preset', { preset: n }, { bgcolor: C.presetOn, color: C.text })],
			},
		)
	}
	for (let n = 1; n <= 16; n++) {
		key(
			`preset_save_${n}`,
			'Save presets',
			`Save the view as preset ${n}`,
			{
				text: lines('SAVE', n),
				bg: C.save,
				color: C.saveText,
			},
			{ down: [act('preset_save', { preset: n })] },
		)
	}

	// --- TrackXen ---
	key(
		'tx_tracking',
		'TrackXen',
		'Auto tracking on/off',
		{ text: lines('AUTO', 'TRACK', 'OFF'), bg: C.tx },
		{
			down: [act('tx_tracking', { on: 'toggle' })],
			fb: [fb('tx_tracking', {}, { bgcolor: C.on, text: lines('AUTO', 'TRACK', 'ON') }), unavailable],
		},
	)
	key(
		'tx_status',
		'TrackXen',
		'Tracking status (shows it)',
		{ text: v('state'), bg: C.tx, size: '14' },
		{
			fb: [
				fb('tx_state', { state: 'tracking' }, { bgcolor: C.on }),
				fb('tx_state', { state: 'angle_fixed' }, { bgcolor: C.on }),
				fb('tx_state', { state: 'searching' }, { bgcolor: C.warn }),
				fb('tx_state', { state: 'no_target' }, { bgcolor: C.warn }),
				fb('tx_state', { state: 'lost' }, { bgcolor: C.lost }),
				fb('tx_state', { state: 'no_video' }, { bgcolor: C.lost }),
				unavailable,
			],
		},
	)
	key(
		'tx_target',
		'TrackXen',
		'Target number (shows it)',
		{ text: lines('TARGET', v('target')), bg: C.tx },
		{
			fb: [unavailable],
		},
	)
	key(
		'tx_clear_target',
		'TrackXen',
		'Let go of the target',
		{ text: lines('CLEAR', 'TARGET'), bg: C.tx },
		{
			down: [act('tx_clear_target')],
			fb: [unavailable],
		},
	)
	key(
		'tx_on_air',
		'TrackXen',
		'On air on/off (calm moves)',
		{ text: lines('ON AIR', 'OFF'), bg: C.tx },
		{
			down: [act('tx_on_air', { on: 'toggle' })],
			fb: [fb('tx_on_air', {}, { bgcolor: C.air, text: lines('ON AIR', 'ON') }), unavailable],
		},
	)
	key(
		'tx_on_air_auto',
		'TrackXen',
		'On air follows vMix tally',
		{ text: lines('ON AIR', 'VMIX'), bg: C.tx },
		{
			down: [act('tx_on_air', { on: 'auto' })],
			fb: [unavailable],
		},
	)
	key(
		'tx_audio_follow',
		'TrackXen',
		'Audio follow on/off',
		{ text: lines('AUDIO', 'OFF'), bg: C.tx },
		{
			down: [act('tx_audio_follow', { on: 'toggle' })],
			fb: [fb('tx_audio_follow', {}, { bgcolor: C.on, text: lines('AUDIO', 'ON') }), unavailable],
		},
	)
	key(
		'tx_view_initial',
		'TrackXen',
		"Go to the camera's home position",
		{ text: lines('GO TO', 'HOME'), bg: C.tx },
		{
			down: [act('tx_view_initial')],
			fb: [unavailable],
		},
	)
	key(
		'tx_position',
		'TrackXen',
		'Pan, tilt and zoom (shows them)',
		{
			text: lines(`P ${v('pan')}`, `T ${v('tilt')}`, `Z ${v('zoom')}`),
			bg: C.tx,
			size: '14',
		},
		{ fb: [unavailable] },
	)
	key(
		'tx_stop_all',
		'TrackXen',
		'STOP ALL (every camera)',
		{ text: lines('STOP', 'ALL'), bg: C.stop, size: '24' },
		{
			down: [act('tx_stop_all')],
		},
	)

	for (let n = 1; n <= 5; n++) {
		key(
			`tx_app_settings_${n}`,
			'TrackXen: profiles',
			`Profile ${n} (shows its name)`,
			{
				text: lines('PROFILE', `${n}`, v(`app_settings_name_${n}`)),
				bg: C.profile,
				size: '14',
			},
			{
				down: [act('tx_app_settings', { slot: n })],
				fb: [fb('tx_app_settings', { slot: n }, { bgcolor: C.profileOn, color: C.text }), unavailable],
			},
		)
	}
	key(
		'tx_app_settings_now',
		'TrackXen: profiles',
		'Profile in use (shows it)',
		{
			text: lines('PROFILE', v('app_settings_name')),
			bg: C.profile,
			size: '14',
		},
		{ fb: [unavailable] },
	)

	key(
		'tx_loop',
		'TrackXen: loop',
		'Loop: start / stop',
		{ text: lines('LOOP', '►'), bg: C.loop },
		{
			down: [act('tx_loop', { what: 'toggle' })],
			fb: [fb('tx_loop', {}, { bgcolor: C.loopOn, text: lines('LOOP', '■ STOP') }), unavailable],
		},
	)
	key(
		'tx_loop_ab',
		'TrackXen: loop',
		'Loop: once forward (A → B → C → D)',
		{
			text: lines('ONCE', 'A → D'),
			bg: C.loop,
		},
		{ down: [act('tx_loop', { what: 'ab' })], fb: [fb('tx_loop', {}, { bgcolor: C.loopOn }), unavailable] },
	)
	key(
		'tx_loop_ba',
		'TrackXen: loop',
		'Loop: once back (D → C → B → A)',
		{
			text: lines('ONCE', 'D → A'),
			bg: C.loop,
		},
		{ down: [act('tx_loop', { what: 'ba' })], fb: [fb('tx_loop', {}, { bgcolor: C.loopOn }), unavailable] },
	)
	key(
		'tx_loop_status',
		'TrackXen: loop',
		'Loop status (shows it)',
		{ text: lines('LOOP', v('loop')), bg: C.loop, size: '14' },
		{
			fb: [fb('tx_loop', {}, { bgcolor: C.loopOn }), unavailable],
		},
	)

	// --- picture: white balance, colour, exposure, picture ---
	const lit = (state, text) => fb('picture', { state }, { bgcolor: C.on, color: C.text, ...(text ? { text } : {}) })
	const VALUE_OF = { colour_temperature: 'kelvin' } // the variable that shows an ADJUST value
	/** An up/down key: the name, the arrow, and the camera's value (RESET keys: no value). */
	const adjust = (id, category, name, text, what, step, bg) =>
		key(
			id,
			category,
			name,
			{ text: step === 0x00 ? text : lines(text, v(VALUE_OF[what] || what)), bg },
			{ down: [act('picture_adjust', { what, step })] },
		)
	const level = (id, category, name, text, what, how, bg) =>
		key(id, category, name, { text, bg }, { down: [act('picture_level', { what, how, value: 7 })] })
	/** A switch: OFF / ON on the key once it was set from here. */
	const toggle = (id, category, name, label, what, bg) =>
		key(
			id,
			category,
			name,
			{ text: label, bg },
			{
				down: [act('picture_switch', { what, on: 'toggle' })],
				fb: [
					lit(`${what}=on`, lines(label, 'ON')),
					fb('picture', { state: `${what}=off` }, { bgcolor: bg, color: C.text, text: lines(label, 'OFF') }),
				],
			},
		)

	const WB_TEXT = {
		0x00: 'AUTO',
		0x01: 'INDOOR',
		0x02: 'OUTDOOR',
		0x03: 'ONE PUSH',
		0x04: 'ATW',
		0x05: 'MANUAL',
		0x20: 'KELVIN',
	}
	for (const c of WHITE_BALANCE) {
		key(
			`wb_${c.id}`,
			'White balance',
			`White balance: ${c.label}`,
			{ text: lines('WB', WB_TEXT[c.id]), bg: C.wb },
			{
				down: [act('white_balance', { mode: c.id })],
				fb: [lit(`wb=${c.id}`)],
			},
		)
	}
	key(
		'wb_trigger',
		'White balance',
		'One push now (in One push mode)',
		{
			text: lines('ONE PUSH', 'NOW'),
			bg: C.warn,
		},
		{ down: [act('white_balance_trigger')] },
	)
	for (const k of [3200, 4300, 5600, 6500]) {
		key(
			`wb_kelvin_${k}`,
			'White balance',
			`Colour temperature ${k} K`,
			{ text: `${k} K`, bg: C.wb },
			{
				down: [act('colour_temperature', { kelvin: k })],
			},
		)
	}
	adjust(
		'wb_temp_down',
		'White balance',
		'Colour temperature down',
		lines('KELVIN', DOWN),
		'colour_temperature',
		0x03,
		C.wb,
	)
	adjust('wb_temp_up', 'White balance', 'Colour temperature up', lines('KELVIN', UP), 'colour_temperature', 0x02, C.wb)
	adjust('wb_red_down', 'White balance', 'Red gain down (WB Manual)', lines('RED', DOWN), 'red_gain', 0x03, C.wb)
	adjust('wb_red_up', 'White balance', 'Red gain up (WB Manual)', lines('RED', UP), 'red_gain', 0x02, C.wb)
	adjust('wb_red_reset', 'White balance', 'Red gain to the default', lines('RED', 'RESET'), 'red_gain', 0x00, C.wb)
	adjust('wb_blue_down', 'White balance', 'Blue gain down (WB Manual)', lines('BLUE', DOWN), 'blue_gain', 0x03, C.wb)
	adjust('wb_blue_up', 'White balance', 'Blue gain up (WB Manual)', lines('BLUE', UP), 'blue_gain', 0x02, C.wb)
	adjust('wb_blue_reset', 'White balance', 'Blue gain to the default', lines('BLUE', 'RESET'), 'blue_gain', 0x00, C.wb)
	key('wb_show', 'White balance', 'White balance mode (shows it)', {
		text: lines('WB', v('white_balance')),
		bg: C.wb,
		size: '14',
	})

	const LEVEL_TEXT = { saturation: 'SAT', hue: 'HUE', picture_brightness: 'BRIGHT', contrast: 'CONTRAST' }
	for (const [id, l] of Object.entries(LEVELS)) {
		const t = LEVEL_TEXT[id]
		level(`${id}_down`, 'Colour', `${l.label} down`, lines(t, DOWN, v(id)), id, 'down', C.colour)
		level(`${id}_up`, 'Colour', `${l.label} up`, lines(t, UP, v(id)), id, 'up', C.colour)
		level(`${id}_default`, 'Colour', `${l.label} to the camera default`, lines(t, 'DEFAULT'), id, 'default', C.colour)
	}
	toggle('black_and_white', 'Colour', 'Black and white on/off', 'B&W', 'black_and_white', C.colour)

	const AE_TEXT = { 0x00: 'AUTO', 0x03: 'MANUAL', 0x0a: 'SHUTTER', 0x0b: 'IRIS', 0x0d: 'BRIGHT' }
	for (const c of EXPOSURE_MODES) {
		key(
			`ae_${c.id}`,
			'Exposure',
			`Exposure: ${c.label}`,
			{ text: lines('EXP', AE_TEXT[c.id]), bg: C.exposure },
			{
				down: [act('exposure_mode', { mode: c.id })],
				fb: [lit(`ae=${c.id}`)],
			},
		)
	}
	for (const [what, text] of [
		['iris', 'IRIS'],
		['shutter', 'SHUTTER'],
		['gain', 'GAIN'],
		['brightness', 'BRIGHT'],
		['exposure_compensation', 'EXP COMP'],
	]) {
		adjust(`${what}_down`, 'Exposure', `${ADJUST[what].label} down`, lines(text, DOWN), what, 0x03, C.exposure)
		adjust(`${what}_up`, 'Exposure', `${ADJUST[what].label} up`, lines(text, UP), what, 0x02, C.exposure)
	}
	toggle(
		'exposure_compensation',
		'Exposure',
		'Exposure compensation on/off',
		'EXP COMP',
		'exposure_compensation',
		C.exposure,
	)
	toggle('backlight', 'Exposure', 'Backlight compensation on/off', lines('BACK', 'LIGHT'), 'backlight', C.exposure)
	key('ae_show', 'Exposure', 'Exposure mode (shows it)', {
		text: lines('EXP MODE', v('exposure_mode')),
		bg: C.exposure,
		size: '14',
	})

	toggle('sharpness_auto', 'Picture', 'Auto sharpness on/off', lines('AUTO', 'SHARP'), 'sharpness_auto', C.picture)
	adjust('sharpness_down', 'Picture', 'Sharpness down', lines('SHARP', DOWN), 'sharpness', 0x03, C.picture)
	adjust('sharpness_up', 'Picture', 'Sharpness up', lines('SHARP', UP), 'sharpness', 0x02, C.picture)
	adjust('wdr_down', 'Picture', 'WDR strength down', lines('WDR', DOWN), 'wdr', 0x03, C.picture)
	adjust('wdr_up', 'Picture', 'WDR strength up', lines('WDR', UP), 'wdr', 0x02, C.picture)
	for (const c of NOISE_LEVELS) {
		key(
			`noise_${c.id}`,
			'Picture',
			`Noise reduction: ${c.label}`,
			{ text: lines('NOISE', c.label.toUpperCase()), bg: C.picture },
			{
				down: [act('noise_reduction', { level: c.id })],
				fb: [lit(`noise=${c.id}`)],
			},
		)
	}
	for (const c of FLICKER) {
		key(
			`flicker_${c.id}`,
			'Picture',
			`Anti-flicker: ${c.label}`,
			{ text: lines('FLICKER', c.label.toUpperCase()), bg: C.picture },
			{
				down: [act('flicker', { mode: c.id })],
				fb: [lit(`flicker=${c.id}`)],
			},
		)
	}
	toggle('mirror', 'Picture', 'Mirror (left-right) on/off', 'MIRROR', 'mirror', C.picture)
	toggle('flip', 'Picture', 'Flip (upside down, ceiling mount) on/off', 'FLIP', 'flip', C.picture)

	// --- dials (Stream Deck +): turn to change, press for the default ---
	const DIAL = 'Dials (Stream Deck +)'
	const dial = (id, name, text, left, right, press = []) =>
		key(id, DIAL, name, { text, bg: C.dial, size: '14' }, { down: press, left, right })
	dial(
		'dial_pt_speed',
		'Dial: pan/tilt speed',
		lines('P/T', 'SPEED', v('pt_speed')),
		[act('pt_speed', { how: 'down', value: 6 })],
		[act('pt_speed', { how: 'up', value: 6 })],
		[act('pt_speed', { how: 'set', value: 6 })],
	)
	dial(
		'dial_zoom_speed',
		'Dial: zoom speed',
		lines('ZOOM SPEED', v('zoom_speed')),
		[act('zoom_speed', { how: 'down', value: 4 })],
		[act('zoom_speed', { how: 'up', value: 4 })],
		[act('zoom_speed', { how: 'set', value: 4 })],
	)
	// a short zoom or focus move per click: the stop follows 150 ms later
	dial(
		'dial_zoom',
		'Dial: zoom (a little per click)',
		lines('ZOOM', '◄ OUT  IN ►'),
		[act('zoom_move', { dir: 'out', speed: 3 }), act('zoom_stop', {}, 150)],
		[act('zoom_move', { dir: 'in', speed: 3 }), act('zoom_stop', {}, 150)],
		[act('zoom_stop')],
	)
	dial(
		'dial_focus',
		'Dial: focus (manual focus; press for one push)',
		lines('FOCUS', '◄ NEAR  FAR ►'),
		[act('focus_move', { dir: 'near', speed: 2 }), act('focus_stop', {}, 150)],
		[act('focus_move', { dir: 'far', speed: 2 }), act('focus_stop', {}, 150)],
		[act('focus_one_push')],
	)
	for (const [what, text] of [
		['colour_temperature', 'KELVIN'],
		['red_gain', 'RED GAIN'],
		['blue_gain', 'BLUE GAIN'],
		['iris', 'IRIS'],
		['shutter', 'SHUTTER'],
		['gain', 'GAIN'],
		['exposure_compensation', 'EXP COMP'],
		['sharpness', 'SHARPNESS'],
	]) {
		dial(
			`dial_${what}`,
			`Dial: ${ADJUST[what].label.toLowerCase()} (press: default)`,
			lines(text, `${DOWN} ${v(VALUE_OF[what] || what)} ${UP}`),
			[act('picture_adjust', { what, step: 0x03 })],
			[act('picture_adjust', { what, step: 0x02 })],
			[act('picture_adjust', { what, step: 0x00 })],
		)
	}
	for (const [id, l] of Object.entries(LEVELS)) {
		dial(
			`dial_${id}`,
			`Dial: ${l.label.toLowerCase()} (press: default)`,
			lines(LEVEL_TEXT[id], v(id)),
			[act('picture_level', { what: id, how: 'down', value: 7 })],
			[act('picture_level', { what: id, how: 'up', value: 7 })],
			[act('picture_level', { what: id, how: 'default', value: 7 })],
		)
	}

	// --- the camera itself ---
	key(
		'power_on',
		'Camera',
		'Power on',
		{ text: lines('POWER', 'ON'), bg: C.camera },
		{
			down: [act('power', { power: 'on' })],
			fb: [fb('picture', { state: 'power=on' }, { bgcolor: C.on, color: C.text })],
		},
	)
	key(
		'power_standby',
		'Camera',
		'Standby',
		{ text: 'STANDBY', bg: C.camera },
		{
			down: [act('power', { power: 'standby' })],
			fb: [fb('picture', { state: 'power=standby' }, { bgcolor: C.on, color: C.text })],
		},
	)
	key(
		'camera_status',
		'Camera',
		'Camera answering? (shows it)',
		{ text: lines('CAMERA', v('camera')), bg: C.camera, size: '14' },
		{
			fb: [fb('camera_silent', {}, { bgcolor: C.lost, color: C.text })],
		},
	)
	key(
		'trackxen_status',
		'Camera',
		'TrackXen linked? (shows it)',
		{ text: v('trackxen'), bg: C.camera, size: '14' },
		{
			fb: [fb('trackxen_linked', {}, { bgcolor: C.tx, color: C.text })],
		},
	)
	return out
}

module.exports = { actions, feedbacks, presets, VARIABLES, variableValues, STATE_LABELS, DIRECTIONS }
