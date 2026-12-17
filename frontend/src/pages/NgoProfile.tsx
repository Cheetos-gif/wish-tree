import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { errorKey, fieldErrors } from '../api/errors';
import { useNgoProfile, useSaveNgoProfile } from '../api/hooks';
import { useAuth } from '../auth/AuthProvider';
import { TextArea, TextField } from '../components/Field';
import PageTitle from '../components/PageTitle';
import { ErrorState, Loading, Notice } from '../components/States';

/** Name, city and the drop-off address donors are sent. Route: /ngo/profile */
export default function NgoProfile() {
  const { t } = useTranslation();
  const { session } = useAuth();
  const linked = Boolean(session?.ngoId);
  const q = useNgoProfile(linked);
  const save = useSaveNgoProfile();
  const [form, setForm] = useState<{ name: string; city: string; address: string } | null>(null);
  const [notified, setNotified] = useState<number | null>(null);

  useEffect(() => {
    if (q.isSuccess && form === null)
      setForm({
        name: q.data?.name ?? '',
        city: q.data?.city ?? '',
        address: q.data?.address ?? '',
      });
  }, [q.isSuccess, q.data, form]);

  const title = t('profile.title');
  if (!linked)
    return (
      <section className="space-y-4">
        <PageTitle title={title}>{title}</PageTitle>
        <Notice tone="warning">{t('profile.noNgo')}</Notice>
      </section>
    );
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!form) return <Loading />;

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm({ ...form, [k]: e.target.value });
    setNotified(null);
    save.reset();
  };
  const errors = fieldErrors(save.error);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await save
      .mutateAsync({ name: form.name.trim(), city: form.city.trim(), address: form.address.trim() })
      .then(
        (r) => setNotified(r.notifiedDonors),
        () => undefined,
      );
  };

  return (
    <section className="max-w-xl space-y-6">
      <PageTitle title={title}>{title}</PageTitle>
      <p className="text-ink-soft">{t('profile.intro')}</p>
      <form className="card space-y-5" onSubmit={onSubmit}>
        <TextField
          label={t('profile.name')}
          value={form.name}
          onChange={set('name')}
          autoComplete="organization"
          required
          maxLength={120}
          error={errors.name}
        />
        <TextField
          label={t('profile.city')}
          value={form.city}
          onChange={set('city')}
          autoComplete="address-level2"
          required
          maxLength={100}
          error={errors.city}
        />
        <TextArea
          label={t('profile.address')}
          hint={t('profile.addressHint')}
          value={form.address}
          onChange={set('address')}
          autoComplete="street-address"
          required
          maxLength={500}
          error={errors.address}
        />
        <button type="submit" className="btn-primary" disabled={save.isPending}>
          {save.isPending ? t('common.saving') : t('profile.save')}
        </button>
      </form>
      {save.isSuccess && (
        <Notice>
          <p>{t('profile.saved')}</p>
          {notified !== null && notified > 0 && <p>{t('profile.notified', { count: notified })}</p>}
        </Notice>
      )}
      {save.isError && <Notice tone="error">{t(errorKey(save.error))}</Notice>}
    </section>
  );
}
