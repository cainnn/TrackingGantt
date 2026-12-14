'use client'

import { createContext, useContext } from 'react'
import type { ScheduleOptions } from '../effort'

/** Share one coherent project/calendar/resource snapshot across every editor. */
export const ScheduleContext = createContext<ScheduleOptions>({})
export function useScheduleOptions() {
  return useContext(ScheduleContext)
}
