// The browser build: the server is a worker, see ../../sim.
import { start } from '@sim/browser';

start(new Worker(new URL('../../sim/worker.ts', import.meta.url), { type: 'module' }));
void import('./main');
