import { Routes } from '@angular/router';
import { requireRole } from './core/session';

export const routes: Routes = [
  { path: 'login', title: 'Pulse: вход', loadComponent: () => import('./pages/login').then((m) => m.Login) },
  {
    path: '',
    canActivate: [requireRole('viewer')],
    loadComponent: () => import('./shell').then((m) => m.Shell),
    children: [
      { path: 'monitors', title: 'Pulse: мониторы', loadComponent: () => import('./pages/monitors').then((m) => m.Monitors) },
      { path: 'monitors/:id', title: 'Pulse: отчёт', loadComponent: () => import('./pages/monitor-report').then((m) => m.MonitorReport) },
      { path: 'incidents', title: 'Pulse: инциденты', loadComponent: () => import('./pages/incidents').then((m) => m.Incidents) },
      { path: 'audit', title: 'Pulse: журнал', canActivate: [requireRole('admin')], loadComponent: () => import('./pages/audit').then((m) => m.Audit) },
      { path: 'webhooks', title: 'Pulse: вебхуки', canActivate: [requireRole('admin')], loadComponent: () => import('./pages/webhooks').then((m) => m.Webhooks) },
      { path: 'users', title: 'Pulse: пользователи', canActivate: [requireRole('admin')], loadComponent: () => import('./pages/users').then((m) => m.Users) },
      { path: '**', redirectTo: 'monitors' },
    ],
  },
];
