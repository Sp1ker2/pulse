// docker run --rm -i --network pulse_default -e BASE_URL=http://web grafana/k6 run - < load/public.js
import http from 'k6/http'
import { check } from 'k6'

const BASE = __ENV.BASE_URL || 'http://web'
const RATE = Number(__ENV.RATE || 1000)

export const options = {
  scenarios: {
    visitors: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: '30s', preAllocatedVUs: 100, maxVUs: 500 },
  },
  thresholds: { http_req_failed: ['rate<0.01'], http_req_duration: ['p(95)<100'], dropped_iterations: ['count<100'] },
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
}

export default function () {
  const paths = ['/api/public/overview', '/api/public/incidents', `/api/public/monitors/${1 + (__ITER % 6)}/series?range=15m`]
  const res = http.get(BASE + paths[__ITER % 3], { tags: { name: paths[__ITER % 3].replace(/\d+\/series.*/, 'id/series') } })
  check(res, { 'status 200': (r) => r.status === 200 })
}
