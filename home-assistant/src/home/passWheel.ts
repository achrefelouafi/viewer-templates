import type { WheelEvent as ReactWheelEvent } from 'react'

/**
 * For buttons that ride on the model (device pins, room tags): a wheel over one zooms the view under
 * it, as it would a pixel away, instead of stopping at the button. The event goes on to the canvas
 * under the pointer, where the orbit controls listen.
 */
export function passWheel(event: ReactWheelEvent<HTMLElement>) {
  const e = event.nativeEvent
  const canvas = document.elementsFromPoint(e.clientX, e.clientY).find((el): el is HTMLCanvasElement => el instanceof HTMLCanvasElement)
  if (!canvas) return
  canvas.dispatchEvent(new WheelEvent('wheel', {
    deltaX: e.deltaX, deltaY: e.deltaY, deltaZ: e.deltaZ, deltaMode: e.deltaMode,
    clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
    ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
    bubbles: true, cancelable: true,
  }))
}
