'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { ViscaCamera } = require('../src/visca')
const { TrackXenLink } = require('../src/trackxen')
const { Control, REPEAT_MS } = require('../src/control')
const { FakeCamera, FakeTrackXen, camera, sleep, until } = require('./fakes')

const LEFT_6 = '8101060106010103ff'
const STOP = '8101060101010303ff'

/** A camera, optionally TrackXen, and the module's pieces wired as the instance wires them. */
async function setup({ trackxen = true, cameras, pin = '', linkPin = pin, cameraChoice = 'auto', route = true } = {}) {
	const fake = await new FakeCamera().start()
	const tx = trackxen ? await new FakeTrackXen(cameras || [camera('cam1', '127.0.0.1')], { pin }).start() : null
	const cam = new ViscaCamera({ host: '127.0.0.1', port: fake.port, protocol: 'sony' })
	const link = new TrackXenLink({
		address: tx ? tx.address : '',
		pin: linkPin,
		camera: cameraChoice,
		cameraHost: '127.0.0.1',
		pollMs: 100,
	})
	const control = new Control({ camera: cam, link, throughTrackXen: route })
	link.on('change', () => control.linkChanged())
	cam.start()
	link.start()
	assert.ok(await until(() => cam.ok), 'the camera answers')
	const close = async () => {
		control.close()
		link.close()
		cam.close()
		fake.close()
		if (tx && tx.server.listening) await tx.stop()
	}
	return { fake, tx, cam, link, control, close }
}

test('without TrackXen the camera is driven directly', async () => {
	const s = await setup({ trackxen: false })
	try {
		assert.equal(s.link.state, 'off')
		s.control.panTilt(-6, 0)
		s.control.zoom(4)
		await sleep(50)
		s.control.stop()
		s.control.presetRecall(3)
		await sleep(300)
		assert.deepEqual(s.fake.commands(), [LEFT_6, '8101040723ff', STOP, '8101040700ff', '8101043f0202ff'])
	} finally {
		await s.close()
	}
})

test('while TrackXen is linked a move is its manual command, repeated while held', async () => {
	const s = await setup()
	try {
		assert.ok(await until(() => s.link.linked))
		assert.equal(s.link.describe(), 'TrackXen linked (Camera 1)')
		s.control.panTilt(-6, 0)
		await sleep(REPEAT_MS * 3 + 60)
		s.control.panTilt(0, 0)
		await sleep(REPEAT_MS * 2)
		const moves = s.tx.commands.filter((c) => c.type === 'manual')
		assert.ok(moves.length >= 3, `repeated (${moves.length})`)
		assert.deepEqual(moves[0], { type: 'manual', pan: -6, tilt: 0, zoom: 0, camera: 'cam1' })
		assert.deepEqual(moves.at(-1), { type: 'manual', pan: 0, tilt: 0, zoom: 0, camera: 'cam1' })
		assert.ok(
			moves.slice(0, -1).every((m) => m.pan === -6),
			'the stop is the last one: no repeat after it',
		)
		assert.deepEqual(s.fake.commands(), [], 'nothing straight to the camera')
	} finally {
		await s.close()
	}
})

test('a preset goes through TrackXen while linked, so its Camera Preset Link applies', async () => {
	const s = await setup()
	try {
		assert.ok(await until(() => s.link.linked))
		s.control.presetRecall(5)
		assert.ok(await until(() => s.tx.commands.length === 1))
		assert.deepEqual(s.tx.commands[0], { type: 'preset', number: 5, camera: 'cam1' })
		assert.equal(s.control.lastPreset, 5)
		assert.deepEqual(s.fake.commands(), [])
	} finally {
		await s.close()
	}
})

test('a preset TrackXen refuses is recalled directly', async () => {
	const s = await setup()
	try {
		assert.ok(await until(() => s.link.linked))
		s.tx.reply = () => ({ ok: false, error: 'camera offline' })
		s.control.presetRecall(2)
		assert.ok(await until(() => s.fake.commands().length === 1))
		assert.deepEqual(s.fake.commands(), ['8101043f0201ff'])
	} finally {
		await s.close()
	}
})

test('TrackXen closed during a move: the camera goes on directly, and stops when let go', async () => {
	const s = await setup()
	try {
		assert.ok(await until(() => s.link.linked))
		s.control.panTilt(-6, 0)
		await sleep(REPEAT_MS * 2)
		await s.tx.stop()
		assert.ok(await until(() => s.fake.commands().includes(LEFT_6), 2000), 'the move goes on directly')
		assert.ok(!s.link.linked)
		s.control.panTilt(0, 0)
		assert.ok(await until(() => s.fake.commands().includes(STOP)))
	} finally {
		await s.close()
	}
})

test('a TrackXen that starts later takes over with the next move', async () => {
	const s = await setup()
	try {
		await s.tx.stop()
		assert.ok(await until(() => s.link.state === 'offline'))
		s.control.panTilt(6, 0)
		await sleep(50)
		await s.tx.start() // TrackXen opened while the button is held
		assert.ok(await until(() => s.link.linked, 2000))
		await sleep(REPEAT_MS * 2)
		assert.deepEqual(s.tx.commands, [], 'the move under way stays direct')
		s.control.panTilt(0, 0)
		await sleep(50)
		s.control.zoom(-2)
		await sleep(50)
		s.control.zoom(0)
		assert.ok(await until(() => s.tx.commands.some((c) => c.zoom === 0 && c.type === 'manual')))
		assert.deepEqual(s.tx.commands[0], { type: 'manual', pan: 0, tilt: 0, zoom: -2, camera: 'cam1' })
		assert.deepEqual(s.fake.commands(), ['8101060106010203ff', STOP])
	} finally {
		await s.close()
	}
})

test('"through TrackXen" off: moves and presets go directly even while it is linked', async () => {
	const s = await setup({ route: false })
	try {
		assert.ok(await until(() => s.link.linked))
		s.control.panTilt(0, 4)
		await sleep(50)
		s.control.panTilt(0, 0)
		s.control.presetRecall(1)
		await sleep(300)
		assert.deepEqual(s.tx.commands, [])
		assert.deepEqual(s.fake.commands(), ['8101060101040301ff', STOP, '8101043f0200ff'])
	} finally {
		await s.close()
	}
})

test('the PIN: a wrong one is reported, the right one links', async () => {
	const wrong = await setup({ pin: '1234', linkPin: '9' })
	try {
		assert.ok(await until(() => wrong.link.state === 'pin'))
		assert.equal(wrong.link.describe(), 'TrackXen asks for a PIN')
		assert.ok(!wrong.control.viaTrackXen)
	} finally {
		await wrong.close()
	}
	const right = await setup({ pin: '1234' })
	try {
		assert.ok(await until(() => right.link.linked))
	} finally {
		await right.close()
	}
})

test('TrackXen without this camera: TrackXen answers, but moves stay direct', async () => {
	const s = await setup({ cameras: [camera('cam1', '10.0.0.9')] })
	try {
		assert.ok(await until(() => s.link.state === 'no_camera'))
		assert.ok(s.link.online && !s.link.linked)
		assert.equal(s.link.describe(), 'TrackXen does not have this camera')
		s.control.panTilt(-6, 0)
		await sleep(200)
		s.control.stop()
		await sleep(200)
		assert.deepEqual(s.tx.commands, [])
		assert.equal(s.fake.commands()[0], LEFT_6)
		await s.link.command({ type: 'stop_all' }) // STOP ALL still reaches TrackXen
		assert.deepEqual(s.tx.commands, [{ type: 'stop_all' }])
	} finally {
		await s.close()
	}
})

test('the TrackXen camera can be chosen by its number when the addresses differ', async () => {
	const s = await setup({ cameras: [camera('cam1', '10.0.0.9'), camera('cam2', 'p400-2.local')], cameraChoice: 'cam2' })
	try {
		assert.ok(await until(() => s.link.linked))
		assert.equal(s.link.camera.id, 'cam2')
		await s.link.command({ type: 'tracking', on: true })
		assert.deepEqual(s.tx.commands, [{ type: 'tracking', on: true, camera: 'cam2' }])
	} finally {
		await s.close()
	}
})
