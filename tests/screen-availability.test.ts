import { it, expect } from 'vitest'
import { availability, batteryMatch, screenMatch } from '../lib/screen-availability'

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

const battery = { id:'c', device_make:'iPhone', device_model:'11', name:'iPhone 11 Battery', quantity:2, category:'battery' }
it('matches only the exact standard battery, including shared models and SE generations', () => {
  expect(batteryMatch([lcd,battery], 'iPhone 11')).toBe(battery)
  expect(batteryMatch([battery], 'iPhone 11 Pro')).toBeNull()
  expect(batteryMatch([battery,battery], 'iPhone 11')).toBeNull()
  expect(batteryMatch([{...battery,name:'Genuine Apple iPhone 11 Battery'}], 'iPhone 11')).toBeNull()
  expect(batteryMatch([{...battery,device_model:'12/12 Pro'}], 'iPhone 12 Pro')).toBeTruthy()
  expect(batteryMatch([{...battery,device_model:'Se2022'}], 'iPhone SE (3rd generation)')).toBeTruthy()
  expect(batteryMatch([{...battery,device_model:'5s'}], 'iPhone 5s')).toBeTruthy()
})
it('reports live stock, order-only or manual check for batteries', () => {
  expect(availability(batteryMatch([battery], 'iPhone 11'), {})).toBe('available')
  expect(availability(batteryMatch([{...battery,quantity:0}], 'iPhone 11'), {})).toBe('order')
  expect(availability(batteryMatch([{...battery,quantity:0,on_order:true}], 'iPhone 11'), {})).toBe('check')
  expect(availability(batteryMatch([battery], 'iPhone 11 Pro Max'), {})).toBe('check')
})
