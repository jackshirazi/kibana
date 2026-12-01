/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import React, { useState } from 'react';
import { EuiButton, EuiCallOut, EuiCodeBlock, EuiPanel, EuiSpacer, EuiSwitch, EuiText, EuiTitle } from '@elastic/eui';
import { i18n } from '@kbn/i18n';
import { FETCH_STATUS, useFetcher } from '../../../hooks/use_fetcher';
import { useApmPluginContext } from '../../../context/apm_plugin/use_apm_plugin_context';
import { getApmInternalServices } from '../../../plugin';

export const autotraceTitle = i18n.translate('xpack.apm.settings.autotrace', { defaultMessage: 'Autotrace' });
const service = { name: 'elastic-autotrace-poc' };
const applications = [
  { host: 'orders-01', serviceName: 'orders.service', executable: '/opt/orders/bin/java', args: '-jar orders.jar', pid: 2134, runtime: 'Java', containerized: false },
  { host: 'orders-01', serviceName: 'worker', executable: '/usr/local/bin/node', args: '/app/worker.js', pid: 3197, runtime: 'Node.js', containerized: true },
];

type Preferences = { injector: boolean; obi: boolean };

function buildRule(app: typeof applications[number], preferences: Preferences) {
  return {
    match: { host: app.host, executable: app.executable, service: app.serviceName },
    injector: preferences.injector ? 'include' : 'exclude',
    obi: preferences.obi ? 'include' : 'exclude',
  };
}

export function Autotrace() {
  const { core } = useApmPluginContext();
  const { data, refetch, status } = useFetcher(
    (callApmApi) => callApmApi('GET /api/apm/settings/agent-configuration 2023-10-31'),
    [],
    { preservePreviousData: false }
  );
  const config = data?.configurations.find(({ service: target }) =>
    target.name === service.name && !target.environment
  );
  const [draft, setDraft] = useState<Record<string, Preferences>>({});
  const [saving, setSaving] = useState(false);
  const settings = { ...config?.settings };
  const rows = applications.map((app) => {
    const key = 'autotrace_' + app.serviceName.replaceAll('.', '_');
    const saved = settings[key];
    // Match the supported rule shapes before replacing an existing setting.
    const options = [false, true].flatMap((obi) => (app.containerized ? [false] : [false, true]).map((injector) => ({ obi, injector })));
    const original = options.find((option) => JSON.stringify(buildRule(app, option)) === saved);
    const preferences = draft[key] ?? original ?? { obi: true, injector: false };
    const rule = buildRule(app, preferences);
    settings[key] = JSON.stringify(rule);
    return { app, key, preferences, rule, invalid: saved !== undefined && !original };
  });
  const editable = status === FETCH_STATUS.SUCCESS && Boolean(core.application.capabilities.apm['settings:save']);
  const canApply = editable &&
    rows.every(({ invalid }) => !invalid) && rows.some(({ key }) => settings[key] !== config?.settings[key]);

  async function apply() {
    setSaving(true);
    try {
      await getApmInternalServices().callApmApi('PUT /api/apm/settings/agent-configuration 2023-10-31', {
        signal: null,
        params: { query: { overwrite: Boolean(config) }, body: { service, settings } },
      });
      core.notifications.toasts.addSuccess(i18n.translate('xpack.apm.autotrace.saved', { defaultMessage: 'Autotrace configuration published' }));
      setDraft({});
      refetch();
    } catch (error) {
      core.notifications.toasts.addError(error, { title: i18n.translate('xpack.apm.autotrace.error', { defaultMessage: 'Could not publish Autotrace configuration' }) });
    } finally {
      setSaving(false);
    }
  }

  return <>
    <EuiTitle size="s"><h2>{i18n.translate('xpack.apm.autotrace.title', { defaultMessage: 'Host application instrumentation' })}</h2></EuiTitle>
    <EuiText><p>{i18n.translate('xpack.apm.autotrace.description', { defaultMessage: 'Sample inventory. Both processes currently use OBI. Preview the desired rules below, then publish them to the elastic-autotrace-poc service through agent central configuration.' })}</p></EuiText>
    {rows.map(({ app, key, preferences, invalid }) => <React.Fragment key={key}>
      <EuiSpacer size="m" />
      <EuiPanel>
        <EuiTitle size="xs"><h3>{app.host} / {app.serviceName}</h3></EuiTitle>
        <EuiText><p>{app.runtime} · PID {app.pid} · <code>{app.executable} {app.args}</code></p></EuiText>
        <EuiSpacer size="s" />
        <EuiSwitch label={i18n.translate('xpack.apm.autotrace.obi', { defaultMessage: 'Include in OBI monitoring' })} checked={preferences.obi} disabled={!editable || saving} onChange={(event) => {
          const obi = event.target.checked;
          setDraft((prev) => ({ ...prev, [key]: { ...preferences, obi } }));
        }} />
        <EuiSpacer size="s" />
        {app.containerized ? <EuiText>{i18n.translate('xpack.apm.autotrace.container', { defaultMessage: 'OBI only. The host Injector cannot instrument a containerized application.' })}</EuiText> :
          <>
            <EuiSwitch label={i18n.translate('xpack.apm.autotrace.injector', { defaultMessage: 'Enable Injector on next service start' })} checked={preferences.injector} disabled={!editable || saving} onChange={(event) => {
              const injector = event.target.checked;
              setDraft((prev) => ({ ...prev, [key]: { ...preferences, injector } }));
            }} />
            <EuiText size="s">{i18n.translate('xpack.apm.autotrace.restart', { defaultMessage: 'After the host receives an Injector change, restart {service} to apply it. OBI can continue tracing until application-agent telemetry arrives.', values: { service: app.serviceName } })}</EuiText>
          </>}
        {invalid && <EuiCallOut color="warning" title={i18n.translate('xpack.apm.autotrace.invalid', { defaultMessage: 'The published rule is incompatible with this POC. Review it in Agent configuration.' })} />}
      </EuiPanel>
    </React.Fragment>)}
    <EuiSpacer size="m" />
    <EuiTitle size="xs"><h3>{i18n.translate('xpack.apm.autotrace.preview', { defaultMessage: 'Rule preview' })}</h3></EuiTitle>
    <EuiCodeBlock language="json">{JSON.stringify(rows.map(({ rule }) => rule), null, 2)}</EuiCodeBlock>
    <EuiSpacer size="s" />
    <EuiButton fill isDisabled={!canApply || saving} isLoading={saving} onClick={apply} data-test-subj="apmAutotracePublish">
      {i18n.translate('xpack.apm.autotrace.publish', { defaultMessage: 'Publish rules' })}
    </EuiButton>
  </>;
}
