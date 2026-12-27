import { HttpInterceptorFn } from '@angular/common/http';
import { computed, inject, Injectable, signal } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { catchError, map, of, tap, throwError } from 'rxjs';
import { Api } from './api';
import { Role, User } from './models';

const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3 };

@Injectable({ providedIn: 'root' })
export class Session {
  readonly user = signal<User | null>(null);
  readonly canEdit = computed(() => this.has('editor'));
  readonly isAdmin = computed(() => this.has('admin'));

  /** Only hides controls that would fail anyway: the server checks every request. */
  has(role: Role): boolean {
    const user = this.user();
    return !!user && RANK[user.role] >= RANK[role];
  }
}

export const requireRole = (role: Role): CanActivateFn => () => {
  const session = inject(Session);
  const router = inject(Router);
  const decide = () => session.has(role) || router.parseUrl(session.user() ? '/monitors' : '/login');
  if (session.user()) return decide();
  return inject(Api).me().pipe(
    tap((user) => session.user.set(user)),
    map(decide),
    catchError(() => of(router.parseUrl('/login'))),
  );
};

/** An expired session sends the user to the login page from any request. */
export const sessionInterceptor: HttpInterceptorFn = (req, next) => {
  const session = inject(Session);
  const router = inject(Router);
  return next(req).pipe(
    catchError((err) => {
      if (err.status === 401 && session.user()) {
        session.user.set(null);
        void router.navigateByUrl('/login');
      }
      return throwError(() => err);
    }),
  );
};
