export function curveSpeed(curve, temperature) {
  if (temperature <= curve[0].temp) return curve[0].speed
  for (let index = 1; index < curve.length; index += 1) {
    const from = curve[index - 1]
    const to = curve[index]
    if (temperature <= to.temp) {
      const ratio = (temperature - from.temp) / (to.temp - from.temp)
      return Math.round(from.speed + ratio * (to.speed - from.speed))
    }
  }
  return curve.at(-1).speed
}

export function followTemperature(previous, current, hysteresis) {
  if (previous === null || current > previous) return current
  return Math.min(previous, current + hysteresis)
}
