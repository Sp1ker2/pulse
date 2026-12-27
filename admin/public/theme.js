// Loaded before the first paint, so a saved theme does not flash.
// A separate file because the CSP forbids inline scripts.
try {
  const saved = localStorage.getItem('pulse-theme')
  if (saved === 'dark' || saved === 'light') document.documentElement.dataset.theme = saved
} catch {}
