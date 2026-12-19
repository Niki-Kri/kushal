export const options = {
  larger: 'Larger text',
  contrast: 'Stronger contrast',
  still: 'Reduce motion',
}
export type Option = keyof typeof options

export function setDisplay(key: Option, enabled: boolean, persist: boolean) {
  document.documentElement.classList.toggle(key, enabled)
  if (persist) {
    try { sessionStorage.setItem('kushal.display.' + key, String(enabled)) }
    catch { /* The current document still reflects the preference. */ }
  }
}

export function restoreDisplay() {
  for (const key of Object.keys(options) as Option[]) {
    try { setDisplay(key, sessionStorage.getItem('kushal.display.' + key) === 'true', false) }
    catch { return }
  }
}
