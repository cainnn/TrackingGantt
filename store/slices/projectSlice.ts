import { createSlice, type PayloadAction } from '@reduxjs/toolkit'
import type { Project, ProgressMode, PlanningStatus, TaskCustomField, PlanBaseline } from '@/types'

interface ProjectState {
  projects: Project[]
  currentProject: Project | null
  loading: boolean
  error: string | null
}

const initialState: ProjectState = {
  projects: [],
  currentProject: null,
  loading: false,
  error: null,
}

const projectSlice = createSlice({
  name: 'project',
  initialState,
  reducers: {
    setProjectHealth(state, action: PayloadAction<{ projectId: string; health: import('@/lib/projectWorkspace').ProjectHealth }>) {
      const project = state.projects.find(p => p.id === action.payload.projectId)
      if (project) project.health_status = action.payload.health
      if (state.currentProject?.id === action.payload.projectId) state.currentProject.health_status = action.payload.health
    },
    setPlanBaseline(state, action: PayloadAction<{ projectId: string; baseline: PlanBaseline }>) {
      const { projectId, baseline } = action.payload
      const project = state.projects.find(p => p.id === projectId)
      if (project) project.plan_baseline = baseline
      if (state.currentProject?.id === projectId) state.currentProject.plan_baseline = baseline
    },
    setProjects(state, action: PayloadAction<Project[]>) {
      state.projects = action.payload
    },
    addProject(state, action: PayloadAction<Project>) {
      state.projects.unshift(action.payload)
    },
    updateProject(state, action: PayloadAction<Project>) {
      const idx = state.projects.findIndex(p => p.id === action.payload.id)
      if (idx !== -1) state.projects[idx] = action.payload
      if (state.currentProject?.id === action.payload.id) {
        state.currentProject = action.payload
      }
    },
    deleteProject(state, action: PayloadAction<string>) {
      state.projects = state.projects.filter(p => p.id !== action.payload)
      if (state.currentProject?.id === action.payload) state.currentProject = null
    },
    setCurrentProject(state, action: PayloadAction<Project | null>) {
      state.currentProject = action.payload
    },
    setStatusDate(state, action: PayloadAction<{ projectId: string; statusDate: string | null }>) {
      const { projectId, statusDate } = action.payload
      const project = state.projects.find(p => p.id === projectId)
      if (project) project.status_date = statusDate
      if (state.currentProject?.id === projectId) {
        state.currentProject.status_date = statusDate
      }
    },
    setProjectSettings(state, action: PayloadAction<{ projectId: string; settings: import('../../lib/projectSettings').ProjectSettings | null }>) {
      const { projectId, settings } = action.payload
      const project = state.projects.find(p => p.id === projectId)
      if (project) project.project_settings = settings
      if (state.currentProject?.id === projectId) state.currentProject.project_settings = settings
    },
    setProgressMode(state, action: PayloadAction<{ projectId: string; progressMode: ProgressMode }>) {
      const { projectId, progressMode } = action.payload
      const project = state.projects.find(p => p.id === projectId)
      if (project) project.progress_mode = progressMode
      if (state.currentProject?.id === projectId) state.currentProject.progress_mode = progressMode
    },
    setPlanningStatus(state, action: PayloadAction<{ projectId: string; planningStatus: PlanningStatus }>) {
      const { projectId, planningStatus } = action.payload
      const project = state.projects.find(p => p.id === projectId)
      if (project) project.planning_status = planningStatus
      if (state.currentProject?.id === projectId) state.currentProject.planning_status = planningStatus
    },
    setCustomFields(state, action: PayloadAction<{ projectId: string; fields: TaskCustomField[] }>) {
      const { projectId, fields } = action.payload
      const project = state.projects.find(p => p.id === projectId)
      if (project) project.custom_fields = fields
      if (state.currentProject?.id === projectId) state.currentProject.custom_fields = fields
    },
    setLoading(state, action: PayloadAction<boolean>) {
      state.loading = action.payload
    },
    setError(state, action: PayloadAction<string | null>) {
      state.error = action.payload
    },
  },
})

export const {
  setProjects, addProject, updateProject, deleteProject, setProjectHealth,
  setCurrentProject, setStatusDate, setProjectSettings, setProgressMode, setPlanningStatus, setCustomFields, setPlanBaseline, setLoading, setError,
} = projectSlice.actions
export default projectSlice.reducer
