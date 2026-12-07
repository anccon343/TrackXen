'use strict'
const base = require('@companion-module/base')
const { createInstanceClass } = require('./instance')

base.runEntrypoint(createInstanceClass(base), [])
