import { useTranslation } from 'react-i18next';
import { LANGUAGES, setLanguage } from '../i18n';

export default function LanguageSwitch() {
  const { t, i18n } = useTranslation();
  return (
    <div
      role="group"
      aria-label={t('nav.language')}
      className="flex rounded-xl border border-ink/20"
    >
      {LANGUAGES.map(({ code, label }) => {
        const active = i18n.language === code;
        return (
          <button
            key={code}
            type="button"
            lang={code}
            aria-pressed={active}
            onClick={() => setLanguage(code)}
            className={`min-h-tap min-w-tap rounded-xl px-3 text-sm font-semibold ${
              active ? 'bg-pine text-white' : 'text-ink hover:bg-pine-50'
            }`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
