import { Routes } from '@angular/router';
import { requireRole } from './core/session';

export const routes: Routes = [
  { path: 'login', title: 'Pulse: вхід', loadComponent: () => import('./pages/login').then((m) => m.Login) },
  {
    path: '',
    canActivate: [requireRole('viewer')],
    loadComponent: () => import('./shell').then((m) => m.Shell),
    children: [
      { path: 'monitors', title: 'Pulse: монітори', loadComponent: () => import('./pages/monitors').then((m) => m.Monitors) },
      { path: 'monitors/:id', title: 'Pulse: звіт', loadComponent: () => import('./pages/monitor-report').then((m) => m.MonitorReport) },
      { path: 'incidents', title: 'Pulse: інциденти', loadComponent: () => import('./pages/incidents').then((m) => m.Incidents) },
      { path: 'audit', title: 'Pulse: журнал', canActivate: [requireRole('admin')], loadComponent: () => import('./pages/audit').then((m) => m.Audit) },
      { path: 'webhooks', title: 'Pulse: вебхуки', canActivate: [requireRole('admin')], loadComponent: () => import('./pages/webhooks').then((m) => m.Webhooks) },
      { path: 'users', title: 'Pulse: користувачі', canActivate: [requireRole('admin')], loadComponent: () => import('./pages/users').then((m) => m.Users) },
      { path: '**', redirectTo: 'monitors' },
    ],
  },
];
