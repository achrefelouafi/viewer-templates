import { expect, test } from '@playwright/test'
import { lightColor, lightReportsColour, type HassEntity } from '../../src/home/entities'

/* A coloured bulb glows its colour in 3D and tints its room in 2D, whatever colour mode it runs
   in. Home Assistant reports `rgb_color` in every colour mode; Hue and most Zigbee bulbs run in
   hs or xy, so reading it only in rgb mode left them warm white. No browser: `npm run test:link`. */

const light = (attributes: Record<string, unknown>) => ({ entity_id: 'light.bulb', state: 'on', attributes }) as unknown as HassEntity

test('a coloured bulb shows its colour in every colour mode', () => {
  // as Home Assistant reports a Hue bulb set to red from its colour wheel
  expect(lightColor(light({ color_mode: 'hs', hs_color: [0, 100], rgb_color: [255, 0, 0], xy_color: [0.701, 0.299], color_temp_kelvin: null }))).toBe('rgb(255,0,0)')
  expect(lightColor(light({ color_mode: 'xy', xy_color: [0.136, 0.04], rgb_color: [0, 0, 255], color_temp_kelvin: null }))).toBe('rgb(0,0,255)')
  expect(lightColor(light({ color_mode: 'rgb', rgb_color: [150, 110, 255] }))).toBe('rgb(150,110,255)')
  expect(lightColor(light({ color_mode: 'rgbw', rgbw_color: [0, 255, 0, 0], rgb_color: [0, 255, 0] }))).toBe('rgb(0,255,0)')
  expect(lightColor(light({ color_mode: 'rgbww', rgbww_color: [255, 0, 255, 0, 0], rgb_color: [255, 0, 255] }))).toBe('rgb(255,0,255)')
})

test('a white bulb shows its colour temperature, even when it also reports an rgb_color', () => {
  // Home Assistant fills rgb_color in color_temp mode too; that is the white, not a colour
  const warm = lightColor(light({ color_mode: 'color_temp', color_temp_kelvin: 2700, rgb_color: [255, 166, 87] }))
  const cool = lightColor(light({ color_mode: 'color_temp', color_temp_kelvin: 6500, rgb_color: [255, 249, 253] }))
  expect(warm).toMatch(/^rgb\(255,/)
  expect(cool).not.toBe(warm)
  expect(lightColor(light({ color_mode: 'brightness' }))).toBe(lightColor(light({ color_mode: 'color_temp', color_temp_kelvin: 2700 })))
})

test('only a light that reports a colour or a white temperature recolours its lamp model', () => {
  expect(lightReportsColour(light({ color_mode: 'hs', rgb_color: [255, 0, 0] }))).toBe(true)
  expect(lightReportsColour(light({ color_mode: 'color_temp', color_temp_kelvin: 3000 }))).toBe(true)
  // a dimmer (and an on/off switch) says nothing of its colour: the model keeps its own white
  expect(lightReportsColour(light({ color_mode: 'brightness', brightness: 200 }))).toBe(false)
  expect(lightReportsColour(light({ color_mode: 'onoff' }))).toBe(false)
  expect(lightReportsColour(light({}))).toBe(false)
})
