import test from 'node:test'
import assert from 'node:assert/strict'
import { calendarLabel, fullWeek, projectSettings, settingsEqual, validateProjectSettings, SettingsError } from '../lib/projectSettings'
import { findPlanSaveConflicts, findPlanSaveMismatches } from '../lib/planSaveVerification'
import { reconcilePlanSave, describeSaveDifference } from '../lib/planSaveReconciliation'

test('unconfigured day and hourly plans keep old units and calculations', () => {
  const day = projectSettings()
  assert.equal(day.durationStep, 'day')
  assert.equal(projectSettings(null, true).durationStep, 'hour')
  assert.equal(day.autoSchedule, true)
  assert.equal(day.autoBudget, true)
  assert.equal(calendarLabel(day.calendar), '周日 - 周六 | 0:00-24:00')
  assert.ok(settingsEqual(undefined, null))
  assert.ok(settingsEqual(day, validateProjectSettings(JSON.parse(JSON.stringify(day)))))
})

test('work week, exceptions and breaks are canonical and validated as a whole', () => {
  const calendar = { ...fullWeek(), weekdays: [2, 1, 3, 4, 5], startHour: 9, endHour: 18, breakStart: 12, breakEnd: 13,
    exceptions: [{ date: '2027-01-02', working: true }, { date: '2027-01-01', working: false }] }
  const input = { ...projectSettings(), calendar, workloadMode: 'estimate', resourceCalendar: true }
  const valid = validateProjectSettings(input)
  assert.equal(calendarLabel(valid.calendar), '周一 - 周五 | 9:00-12:00、13:00-18:00')
  assert.equal(valid.calendar.exceptions[0].date, '2027-01-01')
  for (const patch of [
    { weekdays: [] }, { weekdays: [1, 1] }, { weekdays: [-1, 2] }, { weekdays: ['6'] },
    { startHour: 8.5 }, { endHour: 25 }, { endHour: 9 }, { breakStart: null }, { breakEnd: 19 }, { breakEnd: 12 },
    { exceptions: [calendar.exceptions[0], calendar.exceptions[0]] }, { exceptions: [{ date: '2027-02-29', working: false }] },
    { exceptions: [{ date: '2028-02-29', working: 1 }] },
  ]) assert.throws(() => validateProjectSettings({ ...input, calendar: { ...calendar, ...patch } }), SettingsError)
  for (const patch of [
    { autoBudget: 0 }, { autoSchedule: 'true' }, { resourceCalendar: null }, { workloadMode: 'duration' }, { workloadMode: 'both' },
    { workloadMode: 'unknown' }, { progressWeight: 'amount' }, { durationStep: 'minute' }, { invalid: true },
  ]) assert.throws(() => validateProjectSettings({ ...input, ...patch }), SettingsError)
})

test('two competing settings changes require review and save verification', () => {
  const base = { tasks: [], dependencies: [], statusDate: null }
  const remote = { ...base, projectSettings: { ...projectSettings(), autoSchedule: false } }
  const local = { ...base, projectSettings: { ...projectSettings(), autoBudget: false } }
  assert.equal(findPlanSaveConflicts(base, remote, local).length, 1)
  assert.equal(findPlanSaveMismatches(local, remote).length, 1)
  assert.equal(findPlanSaveMismatches(base, { ...base, projectSettings: null }).length, 0)
  const { unresolved } = reconcilePlanSave(base, remote, local)
  assert.equal(unresolved.length, 1)
  assert.match(describeSaveDifference(unresolved[0], 'remote'), /自动调度关闭/)
  assert.match(describeSaveDifference(unresolved[0], 'local'), /手动预算/)
  assert.deepEqual(reconcilePlanSave(base, remote, local, [], { projectSettings: 'remote' }).plan.projectSettings, remote.projectSettings)
})
