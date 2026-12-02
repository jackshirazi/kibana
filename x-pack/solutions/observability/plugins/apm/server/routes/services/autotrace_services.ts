/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { ProcessorEvent } from '@kbn/observability-plugin/common';
import { getApmEventClient } from '../../lib/helpers/get_apm_event_client';
import { createApmServerRoute } from '../apm_routes/create_apm_server_route';

const limit = 500;
const fieldNames = [
  'service.name',
  'host.name',
  'process.executable.path',
  'process.command_line',
  'process.command_line.text',
  'process.pid',
  'service.language.name',
  'service.runtime.name',
  'process.runtime.name',
  'telemetry.sdk.language',
  'agent.name',
  'telemetry.sdk.name',
  'telemetry.distro.name',
  'container.id',
  'kubernetes.pod.uid',
  'k8s.pod.uid',
  'os.type',
  'host.os.type',
];

export const autotraceServicesRoute = createApmServerRoute({
  endpoint: 'GET /internal/apm/autotrace/services',
  security: { authz: { requiredPrivileges: ['apm'] } },
  async handler(resources) {
    const client = await getApmEventClient(resources);
    const result = await client.search(
      'autotrace_traced_services',
      {
        apm: { events: [ProcessorEvent.transaction, ProcessorEvent.span] },
        size: limit + 1,
        track_total_hits: false,
        _source: false,
        fields: [...fieldNames, ...fieldNames.map((name) => `resource.attributes.${name}`)],
        query: {
          bool: {
            filter: [
              { range: { '@timestamp': { gte: 'now-24h', lte: 'now' } } },
              { exists: { field: 'service.name' } },
              {
                bool: {
                  should: [
                    { terms: { 'processor.event': ['transaction', 'span'] } },
                    { exists: { field: 'kind' } },
                  ],
                  minimum_should_match: 1,
                },
              },
            ],
          },
        },
        collapse: { field: 'service.name' },
        sort: [{ '@timestamp': 'desc' }],
      },
      { skipProcessorEventFilter: true }
    );
    const hits = result.hits.hits;
    return {
      truncated: hits.length > limit,
      services: hits.slice(0, limit).flatMap(({ fields }) => {
        function read(...names: string[]): string | undefined {
          for (const name of names) {
            const value = fields?.[name]?.[0] ?? fields?.[`resource.attributes.${name}`]?.[0];
            if (typeof value === 'string' && value.length) return value;
            if (typeof value === 'number') return String(value);
          }
        }
        const name = read('service.name');
        return name
          ? [
              {
                name,
                host: read('host.name'),
                executable: read('process.executable.path'),
                command: read('process.command_line', 'process.command_line.text')?.slice(0, 160),
                pid: read('process.pid'),
                runtime: read(
                  'service.language.name',
                  'telemetry.sdk.language',
                  'process.runtime.name',
                  'service.runtime.name'
                ),
                instrumentation: read('telemetry.distro.name', 'agent.name', 'telemetry.sdk.name'),
                containerized: Boolean(read('container.id', 'kubernetes.pod.uid', 'k8s.pod.uid')),
                os: read('host.os.type', 'os.type'),
              },
            ]
          : [];
      }),
    };
  },
});
