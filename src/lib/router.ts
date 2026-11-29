import { useEffect, useState } from 'react'

export type Route =
  | { view: 'text'; sceneId?: string; resume?: boolean }
  | { view: 'chapters' }
  | { view: 'board' }
  | { view: 'characters' }
  | { view: 'lore' }
  | { view: 'inbox'; organize?: boolean }
  | { view: 'settings'; versions?: boolean }
  | { view: 'library' }
  | { view: 'book' }
  | { view: 'help' }

export function parseHash(hash: string): Route {
  const [, view, id, mode] = hash.replace(/^#/, '').split('/')
  if (view === 'text' && id === 'resume') return { view: 'text', resume: true }
  if (view === 'write' || view === 'text') return mode === 'resume' && id ? { view: 'text', sceneId: id, resume: true } : { view: 'text', sceneId: id || undefined }
  if (view === 'inbox') return id === 'organize' ? { view, organize: true } : { view }
  if (view === 'settings') return id === 'versions' ? { view: 'settings', versions: true } : { view: 'settings' }
  if (view === 'board' || view === 'characters' || view === 'lore' || view === 'chapters' || view === 'library' || view === 'book' || view === 'help') return { view }
  return { view: 'library' }
}

/** Back-compat: old code paths ask for { view: 'write', sceneId }. */
type Target = Route | { view: 'write'; sceneId: string }

export function go(route: Target, { replace = false } = {}) {
  const r: Route = route.view === 'write' ? { view: 'text', sceneId: route.sceneId } : route
  let path: string = r.view
  if (r.view === 'text' && (r.sceneId || r.resume)) {
    path += `/${r.sceneId ?? 'resume'}`
    if (r.sceneId && r.resume) path += '/resume'
  }
  if (r.view === 'inbox' && r.organize) path += '/organize'
  if (r.view === 'settings' && r.versions) path += '/versions'
  const hash = `#/${path}`
  if (location.hash === hash) return
  if (replace) {
    history.replaceState(history.state, '', hash)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  } else location.hash = hash
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseHash(location.hash))
  useEffect(() => {
    const on = () => setRoute(parseHash(location.hash))
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return route
}
