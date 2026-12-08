'use client'

import {useEffect,useState} from 'react'
import {Provider} from 'react-redux'
import {store} from './index'
import {setCredentials} from './slices/authSlice'

export function StoreProvider({children}:{children:React.ReactNode}) {
  const [ready,setReady]=useState(false)
  useEffect(()=>{
    let current=true
    if(!/^\/(dashboard|projects)(\/|$)/.test(window.location.pathname)||store.getState().auth.user){setReady(true);return}
    fetch('/api/auth/session',{credentials:'include',cache:'no-store'}).then(async r=>{
      if(r.ok){const d=await r.json();if(current&&d.ok)store.dispatch(setCredentials(d.value))}
    }).catch(()=>{}).finally(()=>{if(current)setReady(true)})
    return()=>{current=false}
  },[])
  return <Provider store={store}>{ready?children:<main aria-busy="true">正在打开工作区…</main>}</Provider>
}
