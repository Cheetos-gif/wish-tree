import { Check } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { formatDate } from '../lib/format';

export interface Step {
  label: string;
  /** ISO date the step happened, if it has. */
  at?: string;
}

/** The gift's journey: claimed, received by the NGO, delivered to the child. */
export default function ProgressSteps({ steps, label }: { steps: Step[]; label: string }) {
  const { t, i18n } = useTranslation();
  const current = steps.reduce((last, s, i) => (s.at ? i : last), -1);
  return (
    <ol aria-label={label} className="space-y-0">
      {steps.map((s, i) => {
        const done = Boolean(s.at);
        const date = formatDate(s.at, i18n.language);
        return (
          <li
            key={s.label}
            aria-current={i === current ? 'step' : undefined}
            className="relative flex gap-4 pb-6 last:pb-0"
          >
            {i < steps.length - 1 && (
              <span
                aria-hidden="true"
                className={`absolute left-[15px] top-8 h-[calc(100%-2rem)] w-0.5 ${done ? 'bg-pine' : 'bg-ink/20'}`}
              />
            )}
            <span
              aria-hidden="true"
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 font-bold ${
                done ? 'border-pine bg-pine text-white' : 'border-ink/30 bg-card text-ink-soft'
              }`}
            >
              {done ? <Check size={18} weight="bold" aria-hidden="true" /> : i + 1}
            </span>
            <div>
              <p className={`font-semibold ${done ? 'text-ink' : 'text-ink-soft'}`}>{s.label}</p>
              <p className="text-sm text-ink-soft">
                {date ? t('common.on', { date }) : t('common.notYet')}
                {i === current && <span className="sr-only"> ({t('track.current')})</span>}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
