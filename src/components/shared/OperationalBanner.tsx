export interface OperationalBannerMetric {
  label: string;
  value: string | number;
  valueClassName?: string;
}
interface OperationalBannerProps {
  id: string;
  screenTitle?: string;
  eyebrow: string;
  title: string;
  accent: string;
  description: string;
  metrics: OperationalBannerMetric[];
  isConnected?: boolean;
}

/** Compatibility boundary: keep the accessible screen heading, without a summary UI or registry. */
export function OperationalBanner({ id, screenTitle, title, accent }: OperationalBannerProps) {
  if (screenTitle) {
    return (
      <div className="sr-only">
        <h1 id={id}>{screenTitle}</h1>
        <p>{title} {accent}</p>
      </div>
    );
  }
  return <h1 id={id} className="sr-only">{title}</h1>;
}
