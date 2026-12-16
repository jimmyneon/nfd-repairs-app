import { it, expect } from 'vitest'
import { availability, screenMatch } from '../lib/screen-availability'

const lcd = { id:'a', device_make:'iPhone', device_model:'12/12 Pro', name:'iPhone 12/12 Pro LCD Screen', quantity:1, category:'screen' }
const oled = { ...lcd, id:'b', name:'iPhone 12 OLED Screen', device_model:'12', quantity:0 }
it('matches shared models without crossing screen grades', () => {
  expect(screenMatch([lcd, oled], 'iPhone 12 Pro', 'lcd')).toBe(lcd)
  expect(screenMatch([lcd, oled], 'iPhone 12 Pro', 'oled')).toBeNull()
  expect(screenMatch([lcd, oled], 'iPhone 12', 'oled')).toBe(oled)
  expect(screenMatch([lcd, lcd], 'iPhone 12', 'lcd')).toBeNull()
  expect(screenMatch([{ ...lcd, name:'White LCD Screen' }], 'iPhone 12', 'lcd')).toBeNull()
  expect(screenMatch([{ ...lcd, device_model:'8/SE2020/SE2022' }], 'iPhone SE (3rd generation)', 'lcd')).toBeTruthy()
})
it('never asks for deposits on held, ambiguous or incoming screens', () => {
  expect(availability(null, {})).toBe('check')
  expect(availability(lcd, {})).toBe('available')
  expect(availability(lcd, {a:1})).toBe('check')
  expect(availability(oled, {})).toBe('order')
  expect(availability({...oled,on_order:true}, {})).toBe('check')
})
