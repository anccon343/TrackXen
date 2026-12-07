'use strict'
// The connection as Companion runs it, with a stand-in for @companion-module/base.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createInstanceClass } = require('../src/instance')
const { FakeCamera, FakeTrackXen, camera, sleep, until } = require('./fakes')

const InstanceStatus = {
	Ok: 'ok',
	Connecting: 'connecting',
	BadConfig: 'bad_config',
	ConnectionFailure: 'connection_failure',
	UnknownWarning: 'unknown_warning',
}

class InstanceBase {
	constructor() {
		this.label = 'cam1'
		this.logs = []
		this.statuses = []
		this.variables = {}
	}
	log(level, text) {
		this.logs.push([level, text])
	}
	updateStatus(status, message) {
		this.statuses.push([status, message === undefined ? null : message])
	}
	setActionDefinitions(d) {
		this.actionDefs = d
	}
	setFeedbackDefinitions(d) {
		this.feedbackDefs = d
	}
	setVariableDefinitions(d) {
		this.variableDefs = d
	}
	setPresetDefinitions(d) {
		this.presetDefs = d
	}
	setVariableValues(v) {
		Object.assign(this.variables, v)
	}
	checkFeedbacks() {}
}

const base = {
	InstanceBase,
	InstanceStatus,
	Regex: { IP: '/^ip$/' },
	combineRgb: (r, g, b) => ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff),
}
const Instance = createInstanceClass(base)

async function connection(config) {
	const instance = new Instance()
	await instance.init(config)
	const action = (id, options = {}) => instance.actionDefs[id].callback({ options })
	const feedback = (id, options = {}) => instance.feedbackDefs[id].callback({ options })
	return { instance, action, feedback, status: () => instance.statuses.at(-1) }
}

test('every ready-made button uses actions and feedbacks that exist, with their options', async () => {
	const { instance } = await connection({ host: '' })
	try {
		const { actionDefs, feedbackDefs, presetDefs, variableDefs } = instance
		const variableIds = new Set(variableDefs.map((v) => v.variableId))
		assert.ok(Object.keys(presetDefs).length > 150)
		const categories = [...new Set(Object.values(presetDefs).map((p) => p.category))]
		assert.deepEqual(categories, [
			'Pan/Tilt',
			'Zoom & focus',
			'Presets',
			'Save presets',
			'TrackXen',
			'TrackXen: profiles',
			'TrackXen: loop',
			'White balance',
			'Colour',
			'Exposure',
			'Picture',
			'Dials (Stream Deck +)',
			'Camera',
		])
		for (const [id, preset] of Object.entries(presetDefs)) {
			assert.equal(preset.type, 'button', id)
			for (const step of preset.steps) {
				const turns = [...(step.rotate_left || []), ...(step.rotate_right || [])]
				assert.equal(turns.length > 0, Boolean(preset.options && preset.options.rotaryActions), `${id}: dial`)
				for (const a of [...step.down, ...step.up, ...turns]) {
					const def = actionDefs[a.actionId]
					assert.ok(def, `${id}: action ${a.actionId}`)
					for (const [key, value] of Object.entries(a.options)) {
						const option = def.options.find((o) => o.id === key)
						assert.ok(option, `${id}: ${a.actionId} option ${key}`)
						if (option.choices) {
							assert.ok(
								option.choices.some((c) => c.id === value),
								`${id}: ${a.actionId} ${key} = ${value}`,
							)
						}
					}
				}
			}
			for (const f of preset.feedbacks) {
				const def = feedbackDefs[f.feedbackId]
				assert.ok(def, `${id}: feedback ${f.feedbackId}`)
				// a dragged key gets no default style: the preset carries it
				assert.ok(f.style && Object.keys(f.style).length, `${id}: ${f.feedbackId} has a style`)
				for (const [key, value] of Object.entries(f.options)) {
					const option = def.options.find((o) => o.id === key)
					if (option && option.choices) {
						assert.ok(
							option.choices.some((c) => c.id === value),
							`${id}: ${f.feedbackId} ${key} = ${value}`,
						)
					}
				}
				for (const key of Object.keys(f.options)) {
					assert.ok(
						def.options.some((o) => o.id === key),
						`${id}: ${f.feedbackId} option ${key}`,
					)
				}
			}
			for (const [, name] of String(preset.style.text).matchAll(/\$\(cam1:(\w+)\)/g)) {
				assert.ok(variableIds.has(name), `${id}: variable ${name}`)
			}
			// neat keys: at most three short lines (a dial's strip is wider)
			const textLines = String(preset.style.text).split('\\n')
			const width = preset.options && preset.options.rotaryActions ? 14 : 8
			assert.ok(textLines.length <= 3, `${id}: ${textLines.length} lines`)
			for (const line of textLines) {
				if (!line.includes('$(')) assert.ok(line.length <= width, `${id}: "${line}" is long`)
			}
			assert.ok(preset.style.bgcolor !== undefined && preset.style.color !== undefined, `${id}: colours`)
		}
		for (const [id, def] of Object.entries({ ...actionDefs, ...feedbackDefs })) {
			assert.equal(typeof def.callback, 'function', id)
			assert.ok(def.name, id)
		}
	} finally {
		await instance.destroy()
	}
})

test('without a camera address the connection asks for one', async () => {
	const { instance, status } = await connection({ host: '' })
	try {
		assert.deepEqual(status(), [InstanceStatus.BadConfig, 'Set the camera IP address'])
		assert.ok(instance.getConfigFields().some((f) => f.id === 'host'))
	} finally {
		await instance.destroy()
	}
})

test('without TrackXen: the camera buttons work, the TrackXen ones only say why not', async () => {
	const fake = await new FakeCamera().start()
	const { instance, action, feedback, status } = await connection({ host: '127.0.0.1', port: fake.port })
	try {
		assert.ok(await until(() => status()[0] === InstanceStatus.Ok))
		assert.deepEqual(status(), [InstanceStatus.Ok, null])
		assert.equal(instance.variables.camera, 'answering')
		assert.equal(instance.variables.trackxen, 'TrackXen not used')
		assert.equal(instance.variables.pt_speed, '6')

		action('pt_move', { dir: 'up_left', speed: 0 }) // the speed set in the settings: 6
		await sleep(30)
		action('pt_stop')
		action('pt_speed', { how: 'up', value: 6 })
		assert.equal(instance.variables.pt_speed, '7')
		assert.equal(feedback('speed_is', { what: 'pt', value: 7 }), true)
		assert.equal(feedback('speed_is', { what: 'zoom', value: 7 }), false)
		action('zoom_move', { dir: 'out', speed: 8 })
		action('zoom_stop')
		action('preset_recall', { preset: 4 })
		action('preset_save', { preset: 4 })
		action('focus_mode', { mode: 'auto' })
		action('tx_tracking', { on: 'toggle' })
		await sleep(400)
		assert.deepEqual(fake.commands(), [
			'8101060106060101ff', // ↖ at 6
			'8101060101010303ff',
			'8101040737ff',
			'8101040700ff',
			'8101043f0203ff',
			'8101043f0103ff',
			'8101043802ff',
		])
		assert.ok(instance.logs.some(([level, text]) => level === 'warn' && text === 'Auto tracking: TrackXen not used'))
		assert.equal(feedback('last_preset', { preset: 4 }), true)
		assert.equal(feedback('trackxen_unavailable'), true)
		assert.equal(feedback('tx_tracking'), false)
		assert.equal(instance.variables.tracking, '')
	} finally {
		await instance.destroy()
		fake.close()
	}
})

test('picture buttons: white balance, levels and switches send VISCA and light their buttons', async () => {
	const fake = await new FakeCamera().start()
	const { instance, action, feedback, status } = await connection({ host: '127.0.0.1', port: fake.port })
	try {
		assert.ok(await until(() => status()[0] === InstanceStatus.Ok))
		assert.equal(instance.variables.saturation, '-')
		action('white_balance', { mode: 0x05 })
		action('picture_adjust', { what: 'red_gain', step: 0x02 })
		action('colour_temperature', { kelvin: 3200 })
		action('picture_level', { what: 'saturation', how: 'up' }) // from the default 4
		action('picture_level', { what: 'contrast', how: 'set', value: 9 })
		action('picture_switch', { what: 'mirror', on: 'toggle' })
		action('noise_reduction', { level: 'off' })
		action('picture_set', { what: 'blue_gain', value: 200 })
		await sleep(400)
		assert.deepEqual(fake.commands(), [
			'8101043505ff', // white balance Manual
			'8101040302ff', // red gain up
			'8101043520ff', // colour temperature mode ...
			'810104200007ff', // ... 3200 K
			'8101044900000005ff', // saturation 5
			'810104a200000009ff', // contrast 9
			'8101046102ff', // mirror on
			'8101045300ff',
			'8101045400ff',
			'8101044400000c08ff', // blue gain 200
		])
		assert.equal(instance.variables.saturation, '5')
		assert.equal(instance.variables.contrast, '9')
		assert.equal(instance.variables.white_balance, 'Colour temperature')
		assert.equal(feedback('picture', { state: 'wb=32' }), true) // 0x20
		assert.equal(feedback('picture', { state: 'wb=5' }), false)
		assert.equal(feedback('picture', { state: 'mirror=on' }), true)
		assert.equal(feedback('picture', { state: 'noise=off' }), true)
		action('picture_switch', { what: 'mirror', on: 'toggle' })
		assert.equal(feedback('picture', { state: 'mirror=on' }), false)
	} finally {
		await instance.destroy()
		fake.close()
	}
})

test("picture keys show the camera's own settings, read back", async () => {
	const fake = await new FakeCamera().start()
	fake.settings = {
		0x00: [0x02],
		0x35: [0x01], // white balance Indoor (set on the camera's own web page, say)
		0x61: [0x02], // mirror on
		0x49: [0x00, 0x00, 0x00, 0x09], // saturation 9
		0x20: [0x01, 0x0f], // 5600 K
		0x4e: [0x00, 0x00, 0x00, 0x09], // exposure compensation +2
		0x53: [0x03],
		0x54: [0x04], // noise: Medium
		0x38: [0x02], // auto focus
	}
	const { instance, action, feedback, status } = await connection({ host: '127.0.0.1', port: fake.port })
	try {
		assert.ok(await until(() => status()[0] === InstanceStatus.Ok))
		assert.ok(await until(() => instance.variables.saturation === '9', 4000), 'saturation read')
		assert.ok(await until(() => instance.variables.noise === 'Medium', 4000))
		assert.equal(feedback('picture', { state: 'wb=1' }), true)
		assert.equal(feedback('picture', { state: 'mirror=on' }), true)
		assert.equal(feedback('picture', { state: 'focus=auto' }), true)
		assert.equal(feedback('picture', { state: 'noise=mid' }), true)
		assert.equal(instance.variables.white_balance, 'Indoor')
		assert.equal(instance.variables.kelvin, '5600K')
		assert.equal(instance.variables.exposure_compensation, '+2')
		assert.equal(instance.variables.focus, 'Auto')
		// a toggle starts from the camera's state: mirror on -> off
		action('picture_switch', { what: 'mirror', on: 'toggle' })
		assert.equal(feedback('picture', { state: 'mirror=off' }), true) // at once, before the read-back
		await until(() => fake.commands().includes('8101046103ff'), 1000)
		assert.ok(fake.commands().includes('8101046103ff'))
		// saturation steps from the camera's 9
		action('picture_level', { what: 'saturation', how: 'up' })
		await until(() => fake.commands().includes('810104490000000aff'), 1000)
		assert.ok(fake.commands().includes('810104490000000aff'))
	} finally {
		await instance.destroy()
		fake.close()
	}
})

test('with TrackXen: its buttons, feedbacks and variables come alive, and go when it closes', async () => {
	const fake = await new FakeCamera().start()
	const cam = camera('cam1', '127.0.0.1', { tracking: true, state: 'tracking', target: 3, slot: 1, on_air: true })
	const tx = await new FakeTrackXen([cam]).start()
	const { instance, action, feedback, status } = await connection({
		host: '127.0.0.1',
		port: fake.port,
		trackxen: tx.address,
	})
	try {
		assert.ok(await until(() => instance.link.linked))
		assert.ok(await until(() => status()[1] === 'TrackXen linked (Camera 1)'))
		assert.equal(status()[0], InstanceStatus.Ok)
		const v = instance.variables
		assert.deepEqual(
			[v.tracking, v.state, v.target, v.app_settings, v.app_settings_name, v.app_settings_name_3, v.on_air],
			['On', 'Tracking', '3', '2', 'Worship', 'Panel', 'On air'],
		)
		assert.deepEqual([v.pan, v.tilt, v.zoom], ['1.5', '-2.3', '2266'])
		assert.equal(feedback('tx_tracking'), true)
		assert.equal(feedback('tx_state', { state: 'tracking' }), true)
		assert.equal(feedback('tx_app_settings', { slot: 2 }), true)
		assert.equal(feedback('tx_on_air'), true)
		assert.equal(feedback('tx_loop'), false)
		assert.equal(v.loop, 'Off')
		assert.equal(feedback('trackxen_linked'), true)
		assert.equal(feedback('trackxen_unavailable'), false)

		action('tx_tracking', { on: 'toggle' }) // on: so off
		action('tx_app_settings', { slot: 5 })
		action('tx_on_air', { on: 'auto' })
		action('tx_audio_follow', { on: 'on' })
		action('tx_clear_target')
		action('tx_view_initial')
		action('preset_recall', { preset: 7 })
		action('tx_loop', { what: 'ab' })
		assert.ok(await until(() => tx.commands.length === 8))
		const byType = (a, b) => a.type.localeCompare(b.type)
		assert.deepEqual(
			[...tx.commands].sort(byType),
			[
				{ type: 'tracking', on: false, camera: 'cam1' },
				{ type: 'slot', index: 4, camera: 'cam1' },
				{ type: 'on_air', on: null, camera: 'cam1' },
				{ type: 'audio_follow', on: true, camera: 'cam1' },
				{ type: 'clear_target', camera: 'cam1' },
				{ type: 'view', what: 'initial', camera: 'cam1' },
				{ type: 'preset', number: 7, camera: 'cam1' },
				{ type: 'loop', action: 'start', mode: 'ab', camera: 'cam1' },
			].sort(byType),
		) // (sent side by side, so they may arrive in any order)

		action('tx_stop_all')
		assert.ok(await until(() => tx.commands.at(-1).type === 'stop_all'))
		assert.ok(await until(() => fake.commands().includes('8101060101010303ff')), 'stopped directly too')

		cam.tracking = false
		cam.state = 'idle'
		assert.ok(await until(() => v.tracking === 'Off' && v.state === 'Off', 2000))

		await tx.stop() // TrackXen closed
		assert.ok(await until(() => !instance.link.linked, 3000))
		assert.ok(await until(() => status()[1] === 'TrackXen not running'))
		assert.equal(status()[0], InstanceStatus.Ok, 'the camera still works')
		assert.equal(v.tracking, '')
		assert.equal(feedback('trackxen_unavailable'), true)
		assert.equal(feedback('tx_on_air'), false)
	} finally {
		await instance.destroy()
		fake.close()
		if (tx.server.listening) await tx.stop()
	}
})

test('a camera that does not answer is a connection failure; a wrong PIN is a warning', async () => {
	const fake = await new FakeCamera().start()
	fake.answer = false
	const tx = await new FakeTrackXen([camera('cam1', '127.0.0.1')], { pin: '1234' }).start()
	const { instance, status } = await connection({ host: '127.0.0.1', port: fake.port, trackxen: tx.address, pin: '1' })
	try {
		assert.ok(await until(() => instance.link.state === 'pin'))
		assert.ok(await until(() => status()[0] === InstanceStatus.UnknownWarning))
		assert.match(status()[1], /PIN/)
		instance.camera.silentAfterMs = 100
		assert.ok(await until(() => status()[0] === InstanceStatus.ConnectionFailure, 4000))
		assert.equal(status()[1], 'Camera not answering VISCA; TrackXen asks for a PIN')
		await instance.configUpdated({ host: '127.0.0.1', port: fake.port, trackxen: tx.address, pin: '1234' })
		fake.answer = true
		assert.ok(await until(() => instance.link.linked))
		assert.ok(await until(() => status()[0] === InstanceStatus.Ok, 4000))
	} finally {
		await instance.destroy()
		fake.close()
		await tx.stop()
	}
})

test('closing the connection while a button is held stops the camera', async () => {
	const fake = await new FakeCamera().start()
	const { instance, action, status } = await connection({ host: '127.0.0.1', port: fake.port })
	try {
		assert.ok(await until(() => status()[0] === InstanceStatus.Ok))
		action('pt_move', { dir: 'right', speed: 10 })
		await sleep(50)
		await instance.destroy()
		await sleep(50)
		assert.deepEqual(fake.commands(), ['810106010a010203ff', '8101060101010303ff', '8101040700ff'])
	} finally {
		fake.close()
	}
})
