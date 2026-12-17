import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import PageTitle from '../components/PageTitle';

export default function NotFound() {
  const { t } = useTranslation();
  return (
    <section className="space-y-4">
      <PageTitle title={t('notFound.title')}>{t('notFound.title')}</PageTitle>
      <p>{t('notFound.text')}</p>
      <Link to="/" className="btn-secondary">
        {t('access.goHome')}
      </Link>
    </section>
  );
}
