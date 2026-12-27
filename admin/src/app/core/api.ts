import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { AuditEntry, Forecast, Incident, IncidentEvent, Monitor, MonitorInput, Report, Role, User } from './models';

@Injectable({ providedIn: 'root' })
export class Api {
  private http = inject(HttpClient);

  me = () => this.http.get<User>('/api/auth/me');
  login = (email: string, password: string) => this.http.post<User>('/api/auth/login', { email, password });
  demo = () => this.http.post<User>('/api/auth/demo', {});
  logout = () => this.http.post<void>('/api/auth/logout', {});

  monitors = () => this.http.get<Monitor[]>('/api/monitors');
  saveMonitor = (id: number | null, input: MonitorInput) =>
    id ? this.http.put<Monitor>(`/api/monitors/${id}`, input) : this.http.post<Monitor>('/api/monitors', input);
  deleteMonitor = (id: number) => this.http.delete<void>(`/api/monitors/${id}`);
  report = (id: number) => this.http.get<Report>(`/api/monitors/${id}/report`);
  forecast = (id: number) => this.http.get<Forecast>(`/api/monitors/${id}/forecast`);

  incidents = (status: string, before = 0) => this.http.get<Incident[]>('/api/incidents', { params: { status, before } });
  incidentEvents = (id: number) => this.http.get<IncidentEvent[]>(`/api/incidents/${id}/events`);
  setIncident = (id: number, action: 'ack' | 'resolve') => this.http.post<Incident>(`/api/incidents/${id}/${action}`, {});

  audit = (before = 0) => this.http.get<AuditEntry[]>('/api/audit', { params: { before } });
  users = () => this.http.get<User[]>('/api/users');
  createUser = (email: string, password: string, role: Role) => this.http.post<User>('/api/users', { email, password, role });
  setRole = (id: number, role: Role) => this.http.put<void>(`/api/users/${id}/role`, { role });
}
