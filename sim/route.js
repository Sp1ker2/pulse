// The first script of every page of the browser version, see build.mjs.
const inside = /^\/pulse\/admin\/(.+)/.exec(location.pathname)
const wanted = /^#to=(\/pulse\/admin\/.+)/.exec(location.hash)
if (inside && inside[1] !== 'index.html') location.replace(`/pulse/admin/#to=${location.pathname}${location.search}`)
else if (wanted) history.replaceState(null, '', wanted[1])
