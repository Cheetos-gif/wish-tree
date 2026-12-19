import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import type { Group } from '../auth/types';
import PageTitle from './PageTitle';
import { Loading } from './States';

/**
 * Shows children only to signed-in users in `group` (or in any of several groups). The API
 * checks the group again.
 */
export default function RequireGroup({
  group,
  children,
}: {
  group: Group | readonly Group[];
  children: ReactNode;
}) {
  const { status, hasGroup } = useAuth();
  const location = useLocation();
  const { t } = useTranslation();

  if (status === 'loading') return <Loading />;
  if (status === 'signedOut') {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/sign-in?next=${next}`} replace />;
  }
  const groups: readonly Group[] = typeof group === 'string' ? [group] : group;
  if (!groups.some(hasGroup)) {
    const title = group === 'ngo' ? t('access.ngoTitle') : t('access.donorTitle');
    return (
      <section className="space-y-4">
        <PageTitle title={title}>{title}</PageTitle>
        <p>{group === 'ngo' ? t('access.ngoText') : t('access.donorText')}</p>
        <Link to="/" className="btn-secondary">
          {t('access.goHome')}
        </Link>
      </section>
    );
  }
  return <>{children}</>;
}
