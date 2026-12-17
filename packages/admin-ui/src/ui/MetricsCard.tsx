import React from 'react';
import { useTranslation } from 'react-i18next';
import type { MetricsDto } from '../lib/adminApi';

interface MetricsCardProps {
  title: string;
  subtitle?: string;
  metrics: Array<{
    label: string;
    value: string | number;
    variant?: 'success' | 'warning' | 'danger' | 'neutral';
  }>;
  loading?: boolean;
}

export function MetricsCard({ title, subtitle, metrics, loading }: MetricsCardProps) {
  return (
    <div className="card metricsCard">
      <div className="cardHeader">
        <div className="metricsCardTitleStack">
          <div className="h2" role="heading" aria-level={2}>
            {title}
          </div>
          {subtitle ? <div className="help">{subtitle}</div> : null}
        </div>
      </div>
      <div className="cardBody">
        {loading ? (
          <div className="metricsGrid" aria-hidden="true">
            {metrics.map((metric) => (
              <div key={metric.label} className="skeleton skeletonMetricTile" />
            ))}
          </div>
        ) : (
          <dl className="metricsGrid" aria-label={title}>
            {metrics.map((metric, i) => (
              <div key={`${metric.label}-${i}`} className="metricTile">
                <dt className="metricLabel">{metric.label}</dt>
                <dd className="metricValue" data-variant={metric.variant || 'neutral'}>
                  {metric.value}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  );
}

export function RecentErrorsCard({
  errors,
  loading,
  onViewErrors
}: {
  errors?: MetricsDto['recentErrors'];
  loading: boolean;
  onViewErrors: () => void;
}) {
  const { t } = useTranslation('overview');
  return (
    <section className="card recentErrors">
      <div className="cardHeader">
        <h2 className="h2">{t('errors.title')}</h2>
        <button type="button" className="btn" onClick={onViewErrors}>
          {t('errors.view')}
        </button>
      </div>
      {loading ? (
        <div className="skeleton skeletonTableRow" />
      ) : errors?.length ? (
        <ul>
          {errors.map((error) => (
            <li key={error.id}>
              <code>{error.toolName}</code>
              <time dateTime={error.timestamp}>{new Date(error.timestamp).toLocaleTimeString()}</time>
              <div>{error.errorMessage || t('errors.unknown')}</div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="help">{errors ? t('errors.none') : t('metrics.unavailable')}</p>
      )}
    </section>
  );
}
