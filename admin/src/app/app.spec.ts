import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, UrlTree } from '@angular/router';
import { firstValueFrom, Observable } from 'rxjs';
import { beforeEach, describe, expect, it } from 'vitest';
import { Api } from './core/api';
import { Incident, Role } from './core/models';
import { requireRole, Session, sessionInterceptor } from './core/session';
import { merged } from './pages/incidents';

const user = (role: Role) => ({ id: 1, email: 'a@b.c', role, createdAt: '' });

describe('session', () => {
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'login', children: [] }]),
        provideHttpClient(withInterceptors([sessionInterceptor])),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  const guard = (role: Role) => TestBed.runInInjectionContext(() => requireRole(role)({} as never, {} as never));

  it('sends guests to the login page', async () => {
    const result = firstValueFrom(guard('viewer') as Observable<UrlTree>);
    http.expectOne('/api/auth/me').flush(null, { status: 401, statusText: 'Unauthorized' });
    expect(String(await result)).toBe('/login');
  });

  it('keeps an editor away from admin pages', () => {
    TestBed.inject(Session).user.set(user('editor'));
    expect(guard('editor')).toBe(true);
    expect(String(guard('admin'))).toBe('/monitors');
  });

  it('logs out when the session expires', async () => {
    const session = TestBed.inject(Session);
    session.user.set(user('admin'));
    TestBed.inject(Api).users().subscribe({ error: () => {} });
    http.expectOne('/api/users').flush(null, { status: 401, statusText: 'Unauthorized' });
    expect(session.user()).toBeNull();
    await TestBed.inject(Router).navigateByUrl('/login');
  });
});

describe('merged', () => {
  const incident = (id: number, status: Incident['status']) => ({ id, status }) as Incident;
  const ids = (list: Incident[]) => list.map((i) => `${i.id}:${i.status}`);

  it('adds, replaces and removes by filter', () => {
    const list = [incident(2, 'open'), incident(1, 'open')];
    expect(ids(merged(list, incident(3, 'open'), 'active'))).toEqual(['3:open', '2:open', '1:open']);
    expect(ids(merged(list, incident(1, 'acknowledged'), 'active'))).toEqual(['2:open', '1:acknowledged']);
    expect(ids(merged(list, incident(1, 'resolved'), 'active'))).toEqual(['2:open']);
  });
});
