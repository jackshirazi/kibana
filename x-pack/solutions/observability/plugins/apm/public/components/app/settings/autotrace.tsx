/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { z } from '@kbn/zod/v4';
import React, { useState } from 'react';
import { EuiButton, EuiInMemoryTable, EuiSelect, EuiSpacer, EuiText, EuiTitle } from '@elastic/eui';
import type { EuiBasicTableColumn } from '@elastic/eui';
import { i18n } from '@kbn/i18n';
import type { APIReturnType } from '../../../services/rest/create_call_apm_api';
import { FETCH_STATUS, useFetcher } from '../../../hooks/use_fetcher';
import { useApmPluginContext } from '../../../context/apm_plugin/use_apm_plugin_context';
import { getApmInternalServices } from '../../../plugin';

export const autotraceTitle = i18n.translate('xpack.apm.settings.autotrace', {
  defaultMessage: 'Autotrace',
});
const service = { name: 'elastic-autotrace-poc' };
type Application = APIReturnType<'GET /internal/apm/autotrace/services'>['services'][number];
type Policy = { obi: 'include' | 'exclude'; injector: 'include' | 'exclude' };

const storedRule = z.object({
  match: z.object({ host: z.string(), executable: z.string(), service: z.string() }),
  obi: z.enum(['include', 'exclude']),
  injector: z.enum(['include', 'exclude']),
});

const include = i18n.translate('xpack.apm.autotrace.include', { defaultMessage: 'Include' });
const exclude = i18n.translate('xpack.apm.autotrace.exclude', { defaultMessage: 'Exclude' });
const unset = i18n.translate('xpack.apm.autotrace.unset', { defaultMessage: 'Unconfigured' });
const unknown = i18n.translate('xpack.apm.autotrace.unknown', { defaultMessage: 'Unknown' });

function injectorReason(app: Application) {
  if (app.containerized)
    return i18n.translate('xpack.apm.autotrace.containerized', {
      defaultMessage: 'OBI only (containerized process)',
    });
  if (!app.host || !app.executable)
    return i18n.translate('xpack.apm.autotrace.noSelector', {
      defaultMessage: 'Missing host or executable path',
    });
  if (app.os && app.os.toLowerCase() !== 'linux')
    return i18n.translate('xpack.apm.autotrace.os', { defaultMessage: 'Requires Linux' });
  if (!app.runtime || !/^(java|jvm|node(\.js|js)?|python|ruby|dotnet|\.net)$/i.test(app.runtime))
    return i18n.translate('xpack.apm.autotrace.language', {
      defaultMessage: 'Unsupported or unknown runtime',
    });
}

export function Autotrace() {
  const { core } = useApmPluginContext();
  const inventory = useFetcher((api) => api('GET /internal/apm/autotrace/services'), [], {
    useLegacyCallApmApi: true,
  });
  const configList = useFetcher(
    (api) => api('GET /api/apm/settings/agent-configuration 2023-10-31'),
    []
  );
  const config = configList.data?.configurations.find(
    ({ service: target }) => target.name === service.name && !target.environment
  );
  const published = Object.entries(config?.settings ?? {}).flatMap(([key, value]) => {
    if (!key.startsWith('autotrace_')) return [];
    try {
      const parsed = storedRule.safeParse(JSON.parse(value));
      if (!parsed.success) return [];
      const { match, obi, injector } = parsed.data;
      return [{ key, match, policy: { obi, injector } }];
    } catch {
      return [];
    }
  });
  const [draft, setDraft] = useState<Partial<Record<string, Policy>>>({});
  const [saving, setSaving] = useState(false);
  const editable =
    configList.status === FETCH_STATUS.SUCCESS &&
    Boolean(core.application.capabilities.apm['settings:save']) &&
    !saving;
  function row(app: Application) {
    const match = { host: app.host, executable: app.executable, service: app.name };
    const existing = published.find(
      (rule) =>
        rule.match.host === match.host &&
        rule.match.executable === match.executable &&
        rule.match.service === match.service
    );
    const id = JSON.stringify(match);
    return { match, id, existing, policy: draft[id] ?? existing?.policy };
  }
  function control(app: Application, method: keyof Policy) {
    const { id, policy } = row(app);
    return (
      <EuiSelect
        compressed
        aria-label={i18n.translate('xpack.apm.autotrace.ruleLabel', {
          defaultMessage: '{serviceName} {method} rule',
          values: { serviceName: app.name, method },
        })}
        disabled={
          !editable ||
          !app.host ||
          !app.executable ||
          (method === 'injector' && Boolean(injectorReason(app)))
        }
        value={policy?.[method] ?? ''}
        options={[
          { value: '', text: unset, disabled: true },
          { value: 'include', text: include },
          { value: 'exclude', text: exclude },
        ]}
        onChange={(event) => {
          const value = event.target.value;
          if (value === 'include' || value === 'exclude') {
            setDraft({
              ...draft,
              [id]: {
                obi: policy?.obi ?? 'include',
                injector: policy?.injector ?? 'exclude',
                [method]: value,
              },
            });
          }
        }}
      />
    );
  }
  async function publish() {
    const settings = { ...config?.settings };
    let index = 0;
    for (const app of inventory.data?.services ?? []) {
      const { id, match, existing } = row(app);
      if (!draft[id]) continue;
      while (Object.hasOwn(settings, `autotrace_rule_${index}`)) index++;
      settings[existing?.key ?? `autotrace_rule_${index}`] = JSON.stringify({
        match,
        ...draft[id],
      });
    }
    setSaving(true);
    try {
      await getApmInternalServices().callApmApi(
        'PUT /api/apm/settings/agent-configuration 2023-10-31',
        {
          signal: null,
          params: { query: { overwrite: Boolean(config) }, body: { service, settings } },
        }
      );
      core.notifications.toasts.addSuccess(
        i18n.translate('xpack.apm.autotrace.saved', {
          defaultMessage: 'Autotrace configuration published',
        })
      );
      setDraft({});
      configList.refetch();
    } catch (error) {
      core.notifications.toasts.addError(error, {
        title: i18n.translate('xpack.apm.autotrace.error', {
          defaultMessage: 'Could not publish Autotrace configuration',
        }),
      });
    } finally {
      setSaving(false);
    }
  }
  const columns: Array<EuiBasicTableColumn<Application>> = [
    {
      field: 'name',
      name: i18n.translate('xpack.apm.autotrace.service', { defaultMessage: 'Service' }),
      sortable: true,
    },
    {
      field: 'host',
      name: i18n.translate('xpack.apm.autotrace.host', { defaultMessage: 'Host' }),
      render: (value?: string) => value ?? '—',
    },
    {
      field: 'executable',
      name: i18n.translate('xpack.apm.autotrace.path', { defaultMessage: 'Executable path' }),
      render: (value?: string) => value ?? '—',
    },
    {
      field: 'command',
      name: i18n.translate('xpack.apm.autotrace.command', { defaultMessage: 'Command line' }),
      render: (value?: string) => value ?? '—',
    },
    {
      field: 'pid',
      name: i18n.translate('xpack.apm.autotrace.pid', { defaultMessage: 'PID' }),
      render: (value?: string) => value ?? '—',
    },
    {
      field: 'runtime',
      name: i18n.translate('xpack.apm.autotrace.runtime', { defaultMessage: 'Language / runtime' }),
      render: (value?: string) => value ?? unknown,
    },
    {
      field: 'instrumentation',
      name: i18n.translate('xpack.apm.autotrace.observed', {
        defaultMessage: 'Observed instrumentation',
      }),
      render: (value?: string) => value ?? unknown,
    },
    {
      name: i18n.translate('xpack.apm.autotrace.methods', {
        defaultMessage: 'Instrumentation options',
      }),
      render: (app: Application) =>
        injectorReason(app) ??
        i18n.translate('xpack.apm.autotrace.both', { defaultMessage: 'OBI and Injector' }),
    },
    {
      name: i18n.translate('xpack.apm.autotrace.obiRule', { defaultMessage: 'OBI rule' }),
      render: (app: Application) => control(app, 'obi'),
    },
    {
      name: i18n.translate('xpack.apm.autotrace.injectorRule', {
        defaultMessage: 'Injector on restart',
      }),
      render: (app: Application) => control(app, 'injector'),
    },
  ];
  const services = inventory.data?.services ?? [];
  return (
    <>
      <EuiTitle size="s">
        <h2>
          {i18n.translate('xpack.apm.autotrace.title', {
            defaultMessage: 'Host application instrumentation',
          })}
        </h2>
      </EuiTitle>
      <EuiText size="s">
        {i18n.translate('xpack.apm.autotrace.window', {
          defaultMessage:
            'Services sending traces in the last 24 hours. Host and process fields come from the latest trace event for each service.',
        })}
      </EuiText>
      <EuiSpacer size="s" />
      <EuiButton size="s" onClick={inventory.refetch}>
        {i18n.translate('xpack.apm.autotrace.refresh', { defaultMessage: 'Refresh services' })}
      </EuiButton>
      {inventory.data?.truncated && (
        <EuiText>
          {i18n.translate('xpack.apm.autotrace.limit', {
            defaultMessage: 'Showing the 500 most recently traced services.',
          })}
        </EuiText>
      )}
      <EuiInMemoryTable
        items={services}
        columns={columns}
        itemId="name"
        pagination
        sorting
        loading={inventory.status === FETCH_STATUS.LOADING}
        error={
          inventory.status === FETCH_STATUS.FAILURE
            ? i18n.translate('xpack.apm.autotrace.loadError', {
                defaultMessage: 'Could not load traced services',
              })
            : undefined
        }
        noItemsMessage={i18n.translate('xpack.apm.autotrace.empty', {
          defaultMessage: 'No services sent traces in the last 24 hours.',
        })}
      />
      <EuiSpacer size="s" />
      <EuiButton
        fill
        isDisabled={!editable || !services.some((app) => draft[row(app).id])}
        isLoading={saving}
        onClick={publish}
        data-test-subj="apmAutotracePublish"
      >
        {i18n.translate('xpack.apm.autotrace.publish', { defaultMessage: 'Publish rules' })}
      </EuiButton>
    </>
  );
}
