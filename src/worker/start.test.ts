import {expect, test} from 'bun:test'
import {startKind} from './start.ts'

test(
  'start: a reload is an update; a browser ' +
    'update counts as a browser start',
  () => {
    expect(startKind('update')).toBe('Reload')
    expect(startKind('install')).toBe('Install')
    expect(startKind('chrome_update')).toBe('Startup')
    expect(startKind('shared_module_update')).toBe('Startup')
  }
)
