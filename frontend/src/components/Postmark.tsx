import { useTranslation } from 'react-i18next';
import { formatDate } from '../lib/format';

/** A round postmark: the city and the short date the wish was added. Decoration with real text. */
export default function Postmark({ city, createdAt }: { city: string; createdAt: string }) {
  const { i18n } = useTranslation();
  const date = formatDate(createdAt, i18n.language, true);
  return (
    <div className="postmark">
      <span className="line-clamp-2 break-words">{city}</span>
      {date && <span>{date}</span>}
    </div>
  );
}
