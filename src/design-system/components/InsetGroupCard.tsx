import type { ReactNode } from "react";

export function InsetGroupCard({
  title,
  children,
}: {
  title?: string;
  children: ReactNode;
}) {
  return (
    <section className="dcs-inset-group">
      {title ? <h3 className="dcs-inset-group__title">{title}</h3> : null}
      <div className="dcs-inset-group__card">{children}</div>
    </section>
  );
}

export function InsetRow({
  label,
  description,
  children,
}: {
  label: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="dcs-inset-row">
      <div className="dcs-inset-row__meta">
        <div className="dcs-inset-row__label">{label}</div>
        {description ? (
          <div className="dcs-inset-row__desc">{description}</div>
        ) : null}
      </div>
      <div>{children}</div>
    </div>
  );
}
