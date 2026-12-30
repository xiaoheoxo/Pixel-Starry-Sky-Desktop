import { expect, it } from 'vitest'
import { Durations } from './performance'

it('固定分桶保留所有有效样本，少于一千次不报 p99', () => {
  const times = new Durations()
  for (const v of [-1, Infinity, NaN]) times.add(v)
  expect(times.summary()).toEqual({ count: 0 })
  for (let i = 0; i < 999; i++) times.add((i % 100) + 1)
  expect(times.summary()).toMatchObject({ count: 999, p50: 50, p95: 95, max: 100 })
  expect(times.summary()).not.toHaveProperty('p99')
  times.add(200)
  expect(times.summary()).toMatchObject({ count: 1000, p99: 99, max: 200 })
  const tail = new Durations()
  for (const v of [0, 0.2, 80, 100, 512, 700, 9e8]) tail.add(v)
  expect(tail.summary()).toMatchObject({ count: 7, p50: 100, p95: 9e8, max: 9e8 })
})
