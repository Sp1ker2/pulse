import { ref } from 'vue'

const system = matchMedia('(prefers-color-scheme: dark)')
const current = () => {
  const chosen = document.documentElement.dataset.theme
  return chosen ? chosen === 'dark' : system.matches
}

/** Follows the system until the visitor makes a choice. The admin shares it. */
export const dark = ref(current())
system.addEventListener('change', () => (dark.value = current()))

export function toggleTheme() {
  const next = dark.value ? 'light' : 'dark'
  document.documentElement.dataset.theme = next
  try {
    localStorage.setItem('pulse-theme', next)
  } catch {
    // Storage is blocked: the choice lasts until the page is closed.
  }
  dark.value = current()
}
