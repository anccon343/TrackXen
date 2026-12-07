'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { ViscaCamera, messages, PT, INQUIRIES, inquiryValue } = require('../src/visca')
const { FakeCamera, sleep, until } = require('./fakes')

const hex = (buffer) => Buffer.from(buffer).toString('hex')
const STOP = '8101060101010303ff'

test('messages are the Sony VISCA bytes, speeds and presets in range', () => {
	assert.equal(hex(messages.panTilt(-6, 3)), '8101060106030101ff') // left 6, up 3
	assert.equal(hex(messages.panTilt(30, -2)), '8101060118020202ff') // right at most 24 (0x18), down 2
	assert.equal(hex(messages.panTilt(0, 30, 20)), '8101060101140301ff') // PTZOptics: tilt at most 20
	assert.equal(hex(messages.panTiltStop()), STOP)
	assert.equal(hex(messages.zoom(4)), '8101040723ff') // in, speed 4 = VISCA 3
	assert.equal(hex(messages.zoom(-8)), '8101040737ff') // out, fastest
	assert.equal(hex(messages.zoom(0)), '8101040700ff')
	assert.equal(hex(messages.focus(-2)), '8101040831ff') // near
	assert.equal(hex(messages.presetRecall(1)), '8101043f0200ff') // preset 1 is VISCA 0, as in TrackXen
	assert.equal(hex(messages.presetRecall(128)), '8101043f027fff')
	assert.equal(hex(messages.presetSave(3)), '8101043f0102ff')
	assert.equal(hex(messages.power(false)), '8101040003ff')
})

test('picture messages: white balance, colour, exposure values and switches', () => {
	assert.equal(hex(messages.whiteBalance(0x20)), '8101043520ff') // colour temperature mode
	assert.equal(hex(messages.colourTemperature(5600)), '81010420010fff') // (5600-2500)/100 = 31 = 0x1F
	assert.equal(hex(messages.colourTemperature(2500)), '810104200000ff')
	assert.equal(hex(messages.colourTemperature(9999)), '810104200307ff') // at most 8000 K = 0x37
	assert.equal(hex(messages.adjust(0x03, 0x02)), '8101040302ff') // red gain up
	assert.equal(hex(messages.direct(0x44, 0xa5)), '8101044400000a05ff') // blue gain 165
	assert.equal(hex(messages.direct(0x4e, 300)), '8101044e00000f0fff') // at most 255
	assert.equal(hex(messages.saturation(4)), '8101044900000004ff')
	assert.equal(hex(messages.hue(20)), '8101044f0000000eff') // at most 14
	assert.equal(hex(messages.noise2d(9)), '8101045305ff') // 2D at most 5
	assert.equal(hex(messages.noise3d(8)), '8101045408ff')
	assert.equal(hex(messages.sharpnessAuto(false)), '8101040503ff')
	assert.equal(hex(messages.exposureCompensation(true)), '8101043e02ff')
	assert.equal(hex(messages.flicker(1)), '8101042301ff')
	assert.equal(hex(messages.mirror(true)), '8101046102ff')
	assert.equal(hex(messages.flip(false)), '8101046603ff')
	assert.equal(hex(messages.blackAndWhite(true)), '8101046304ff')
	assert.equal(hex(messages.blackAndWhite(false)), '8101046300ff')
})

async function connected(protocol = 'sony', options = {}) {
	const fake = await new FakeCamera(protocol).start()
	const camera = new ViscaCamera({ host: '127.0.0.1', port: fake.port, protocol, ...options })
	const states = []
	camera.on('status', (s) => states.push(s.state))
	camera.start()
	assert.ok(await until(() => camera.ok), 'the camera answers')
	return { fake, camera, states }
}

test('Sony VISCA over IP: a sequence reset first, then the camera answers', async () => {
	const { fake, camera, states } = await connected()
	try {
		assert.equal(fake.received[0].type, PT.CONTROL) // reset
		assert.equal(fake.received[0].payload, '01')
		assert.ok(fake.received.some((r) => r.type === PT.INQUIRY && r.payload === '81090400ff')) // power inquiry
		assert.deepEqual(states, ['ok'])
		camera.panTilt(4, 0)
		assert.ok(await until(() => fake.commands().length === 1))
		await sleep(400)
		assert.deepEqual(fake.commands(), ['8101060104010203ff']) // acknowledged: sent once
		const seqs = fake.received.map((r) => r.seq)
		assert.deepEqual(
			seqs,
			[...seqs].sort((a, b) => a - b),
		) // sequence numbers go up
	} finally {
		camera.close()
		fake.close()
	}
})

test('a move the camera does not acknowledge is sent again', async () => {
	const { fake, camera } = await connected()
	try {
		fake.dropNext = 1
		camera.panTilt(-5, 0)
		assert.ok(await until(() => fake.commands().length === 2, 1000))
		await sleep(400)
		assert.deepEqual(fake.commands(), ['8101060105010103ff', '8101060105010103ff'])
	} finally {
		camera.close()
		fake.close()
	}
})

test('a lost move is never sent again after its stop', async () => {
	const { fake, camera } = await connected()
	try {
		fake.dropNext = 1
		camera.panTilt(-5, 0)
		await sleep(20)
		camera.panTilt(0, 0) // let go before the move was acknowledged
		await sleep(500)
		assert.deepEqual(fake.commands(), ['8101060105010103ff', STOP])
	} finally {
		camera.close()
		fake.close()
	}
})

test('a lost stop is sent again, sooner and more often than a move', async () => {
	const { fake, camera } = await connected()
	try {
		fake.dropNext = 2
		camera.panTilt(0, 0)
		assert.ok(await until(() => fake.commands().length === 3, 1000))
		await sleep(300)
		assert.deepEqual(fake.commands(), [STOP, STOP, STOP])
	} finally {
		camera.close()
		fake.close()
	}
})

test('"command buffer full" is tried again shortly after', async () => {
	const { fake, camera } = await connected()
	try {
		fake.errorNext = 0x03
		camera.presetRecall(2)
		assert.ok(await until(() => fake.commands().length === 2, 1000))
		await sleep(400)
		assert.deepEqual(fake.commands(), ['8101043f0201ff', '8101043f0201ff'])
	} finally {
		camera.close()
		fake.close()
	}
})

test('relative steps (iris up) are never repeated', async () => {
	const { fake, camera } = await connected()
	try {
		fake.dropNext = 1
		camera.command(messages.exposureStep(0x0b, 0x02), false)
		await sleep(500)
		assert.deepEqual(fake.commands(), ['8101040b02ff'])
	} finally {
		camera.close()
		fake.close()
	}
})

test('a camera that stops answering is reported, and again when it is back', async () => {
	const { fake, camera, states } = await connected('sony', { keepaliveMs: 50, silentAfterMs: 200 })
	try {
		fake.answer = false
		assert.ok(await until(() => camera.state === 'silent', 1000))
		fake.answer = true
		assert.ok(await until(() => camera.state === 'ok', 1000))
		assert.deepEqual(states, ['ok', 'silent', 'ok'])
	} finally {
		camera.close()
		fake.close()
	}
})

test('plain VISCA over UDP (PTZOptics): no header, replies matched to the oldest command', async () => {
	const { fake, camera } = await connected('udp')
	try {
		assert.ok(fake.received.every((r) => r.payload.startsWith('81')))
		camera.zoom(2)
		camera.panTilt(0, 25)
		await sleep(400)
		assert.deepEqual(fake.commands(), ['8101040721ff', '8101060101140301ff'])
	} finally {
		camera.close()
		fake.close()
	}
})

test('inquiry replies: a mode byte as it is, numbers from their nibbles', () => {
	assert.equal(inquiryValue(Buffer.from([0x20]), 1), 0x20)
	assert.equal(inquiryValue(Buffer.from([0x00, 0x00, 0x0a, 0x05]), 4), 0xa5)
	assert.equal(inquiryValue(Buffer.from([0x01, 0x02, 0x03, 0x04]), 4), 0x1234) // zoom position
	assert.equal(inquiryValue(Buffer.from([0x01, 0x0f]), INQUIRIES.colour_temperature.size), 0x1f)
	assert.equal(inquiryValue(Buffer.from([0x02]), 4), null) // not what this inquiry answers: ignored
})

for (const protocol of ['sony', 'udp']) {
	test(`${protocol}: the camera's settings are read back; ones it doesn't know are left out`, async () => {
		const fake = await new FakeCamera(protocol).start()
		fake.settings = {
			0x00: [0x02], // power on
			0x35: [0x05], // white balance Manual
			0x43: [0x00, 0x00, 0x08, 0x00], // red gain 128
			0x38: [0x03], // manual focus
		}
		const camera = new ViscaCamera({ host: '127.0.0.1', port: fake.port, protocol, pollMs: 300 })
		const seen = []
		camera.on('values', (v) => seen.push(v))
		camera.start()
		try {
			assert.ok(await until(() => camera.values.red_gain === 128 && camera.values.wb === 5), 'values read')
			assert.equal(camera.values.focus_mode, 3)
			assert.equal(camera.values.power, 2)
			assert.ok(seen.some((v) => v.wb === 5))
			// no answer but "syntax error": asked twice, then no more
			assert.ok(await until(() => camera.unsupported.has('hue'), 4000), 'hue left out')
			const asked = fake.inquiries().filter((q) => q === '8109044fff').length
			assert.equal(asked, 2)
			// a setting changed: read again soon
			fake.settings[0x35] = [0x00]
			camera.command(messages.whiteBalance(0x00))
			camera.refresh(['wb'])
			assert.ok(await until(() => camera.values.wb === 0, 1000))
			// commands still matched to their own replies while asking (nothing waits, nothing sent twice)
			const before = fake.commands().length
			camera.panTilt(3, 0)
			await sleep(400)
			assert.equal(fake.commands().length - before, 1)
		} finally {
			camera.close()
			fake.close()
		}
	})
}

test('reading the settings can be switched off: only the power keepalive is asked', async () => {
	const fake = await new FakeCamera().start()
	const camera = new ViscaCamera({ host: '127.0.0.1', port: fake.port, readSettings: false, keepaliveMs: 100 })
	camera.start()
	try {
		await sleep(500)
		assert.ok(fake.inquiries().length >= 2)
		assert.ok(fake.inquiries().every((q) => q === '81090400ff'))
	} finally {
		camera.close()
		fake.close()
	}
})
