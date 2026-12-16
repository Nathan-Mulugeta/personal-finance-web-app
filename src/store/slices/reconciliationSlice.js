import { createSlice } from '@reduxjs/toolkit'

const initialState = {
  latestBalances: [],
  lastCheck: null,
}

const reconciliationSlice = createSlice({
  name: 'reconciliation',
  initialState,
  reducers: {
    setDeviceReconciliationState: (state, action) => {
      const value = action.payload || {}
      state.latestBalances = Array.isArray(value.latestBalances)
        ? value.latestBalances
        : state.latestBalances
      state.lastCheck = value.lastCheck || null
    },
    setLatestBankBalances: (state, action) => {
      state.latestBalances = Array.isArray(action.payload) ? action.payload : []
    },
    setLastReconciliationCheck: (state, action) => {
      state.lastCheck = action.payload || null
    },
  },
})

export const {
  setDeviceReconciliationState,
  setLatestBankBalances,
  setLastReconciliationCheck,
} = reconciliationSlice.actions

export default reconciliationSlice.reducer
