interface Props {
  title: string;
  description: string;
}

export default function PagePlaceholder({ title, description }: Props) {
  return (
    <section>
      <h1 className="text-3xl font-bold text-ink">{title}</h1>
      <p className="mt-2 text-ink/70">{description}</p>
      <p className="mt-6 font-wish text-2xl text-berry">TODO: build this screen</p>
    </section>
  );
}
